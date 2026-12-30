-- Keep role changes and their audit record in one transaction.
-- Client-side INSERT on atividades remains revoked; this SECURITY DEFINER RPC
-- writes only the authenticated administrator's own audit event.

CREATE OR REPLACE FUNCTION public.set_user_role(
  p_user_id uuid,
  p_role text
)
RETURNS public.profiles
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $function$
DECLARE
  v_caller_role text;
  v_caller_name text;
  v_target_name text;
  v_previous_role text;
  v_admin_count integer;
  v_profile public.profiles;
BEGIN
  SELECT role, name
    INTO v_caller_role, v_caller_name
  FROM public.profiles
  WHERE id = auth.uid();

  IF v_caller_role IS DISTINCT FROM 'administrador' THEN
    RAISE EXCEPTION 'only administrators may change user roles';
  END IF;

  -- Serializa mudanças no quadro de administradores para evitar remoção simultânea do último acesso.
  PERFORM pg_advisory_xact_lock(hashtext('movsat_admin_roster'));

  IF p_user_id IS NULL THEN
    RAISE EXCEPTION 'target user is required';
  END IF;

  IF p_role IS NULL OR p_role NOT IN ('operador', 'supervisor', 'diretoria', 'administrador') THEN
    RAISE EXCEPTION 'invalid role';
  END IF;

  IF p_user_id = auth.uid() THEN
    RAISE EXCEPTION 'administrators cannot change their own role';
  END IF;

  SELECT name, role
    INTO v_target_name, v_previous_role
  FROM public.profiles
  WHERE id = p_user_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'profile not found';
  END IF;

  IF v_previous_role = 'administrador' AND p_role <> 'administrador' THEN
    SELECT count(*) INTO v_admin_count
    FROM public.profiles
    WHERE role = 'administrador';

    IF v_admin_count <= 1 THEN
      RAISE EXCEPTION 'the last administrator cannot be demoted';
    END IF;
  END IF;

  IF v_previous_role = p_role THEN
    RETURN (SELECT p FROM public.profiles p WHERE p.id = p_user_id);
  END IF;

  UPDATE public.profiles
  SET role = p_role,
      updated_at = now()
  WHERE id = p_user_id
  RETURNING * INTO v_profile;

  INSERT INTO public.atividades (
    tipo,
    descricao,
    modulo,
    usuario_id,
    usuario_name
  ) VALUES (
    'usuario_perfil_alterado',
    format(
      'Perfil de %s alterado de %s para %s.',
      COALESCE(v_target_name, p_user_id::text),
      v_previous_role,
      p_role
    ),
    'administrador',
    auth.uid(),
    COALESCE(v_caller_name, 'Administrador')
  );

  RETURN v_profile;
END;
$function$;

-- The same transaction-level lock is used by role changes and profile deletion.
-- This database guard is the final invariant, including service-role deletes.
CREATE OR REPLACE FUNCTION public.prevent_last_admin_profile_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $trigger$
DECLARE
  v_remaining_admins integer;
BEGIN
  IF OLD.role = 'administrador' THEN
    PERFORM pg_advisory_xact_lock(hashtext('movsat_admin_roster'));

    SELECT count(*) INTO v_remaining_admins
      FROM public.profiles
     WHERE role = 'administrador'
       AND id <> OLD.id;

    IF v_remaining_admins = 0 THEN
      RAISE EXCEPTION 'the last administrator cannot be deleted'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN OLD;
END;
$trigger$;

REVOKE ALL ON FUNCTION public.prevent_last_admin_profile_delete() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_prevent_last_admin_profile_delete ON public.profiles;
CREATE TRIGGER trg_prevent_last_admin_profile_delete
BEFORE DELETE ON public.profiles
FOR EACH ROW
EXECUTE FUNCTION public.prevent_last_admin_profile_delete();

REVOKE ALL ON FUNCTION public.set_user_role(uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.set_user_role(uuid, text) TO authenticated;
