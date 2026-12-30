-- Atomic Softruck fleet import.
-- The entire batch runs in one PostgreSQL transaction: any conflict aborts all writes.

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.veiculos
    WHERE placa IS NOT NULL
    GROUP BY upper(regexp_replace(trim(placa), '[^[:alnum:]]', '', 'g'))
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Existem placas duplicadas após normalização. Corrija os registros antes de aplicar a importação transacional.';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.rastreadores
    WHERE imei IS NOT NULL
    GROUP BY regexp_replace(trim(imei), '\s+', '', 'g')
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'Existem IMEIs duplicados após normalização. Corrija os registros antes de aplicar a importação transacional.';
  END IF;
END;
$$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_veiculos_placa_normalizada
  ON public.veiculos (upper(regexp_replace(trim(placa), '[^[:alnum:]]', '', 'g')));

CREATE UNIQUE INDEX IF NOT EXISTS uq_rastreadores_imei_normalizado
  ON public.rastreadores (regexp_replace(trim(imei), '\s+', '', 'g'));

CREATE OR REPLACE FUNCTION public.import_softruck_fleet(p_vehicles jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v jsonb;
  v_plate text;
  v_plate_key text;
  v_model text;
  v_brand text;
  v_color text;
  v_year integer;
  v_imei text;
  v_imei_key text;
  v_user_name text;
  v_user_cpf text;
  v_user_email text;
  v_user_phone text;
  v_tracker_model text;
  v_associado_id uuid;
  v_tracker_id uuid;
  v_vehicle_id uuid;
  v_existing_tracker_plate text;
  v_existing_vehicle_tracker uuid;
  v_existing_vehicle_associado uuid;
  v_count integer;
  v_associates_created integer := 0;
  v_trackers_created integer := 0;
  v_vehicles_created integer := 0;
  v_links_updated integer := 0;
  v_skipped integer := 0;
BEGIN
  IF auth.uid() IS NULL OR public.get_user_role() NOT IN ('diretoria', 'administrador') THEN
    RAISE EXCEPTION 'Sem permissão para importar a frota Softruck.'
      USING ERRCODE = '42501';
  END IF;

  IF p_vehicles IS NULL OR jsonb_typeof(p_vehicles) <> 'array' THEN
    RAISE EXCEPTION 'O lote da Softruck deve ser uma lista de veículos.'
      USING ERRCODE = '22023';
  END IF;

  IF jsonb_array_length(p_vehicles) = 0 OR jsonb_array_length(p_vehicles) > 2000 THEN
    RAISE EXCEPTION 'Quantidade de veículos fora do limite permitido para importação.'
      USING ERRCODE = '22023';
  END IF;

  -- Serialize complete fleet imports so concurrent batches cannot race on links.
  PERFORM pg_advisory_xact_lock(hashtextextended('movsat-softruck-fleet-import', 0));

  -- Reject duplicate normalized plates or IMEIs inside the incoming batch.
  IF EXISTS (
    SELECT 1
      FROM jsonb_array_elements(p_vehicles) AS entries(item)
     WHERE nullif(regexp_replace(upper(trim(coalesce(item->>'plate', ''))), '[^[:alnum:]]', '', 'g'), '') IS NOT NULL
     GROUP BY regexp_replace(upper(trim(item->>'plate')), '[^[:alnum:]]', '', 'g')
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'A frota recebida contém placas repetidas após normalização. Nenhum dado foi gravado.'
      USING ERRCODE = '23505';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM jsonb_array_elements(p_vehicles) AS entries(item)
     WHERE nullif(regexp_replace(trim(coalesce(item->>'imei', '')), '\s+', '', 'g'), '') IS NOT NULL
     GROUP BY regexp_replace(trim(item->>'imei'), '\s+', '', 'g')
    HAVING count(*) > 1
  ) THEN
    RAISE EXCEPTION 'A frota recebida contém IMEIs repetidos. Nenhum dado foi gravado.'
      USING ERRCODE = '23505';
  END IF;

  FOR v IN SELECT value FROM jsonb_array_elements(p_vehicles)
  LOOP
    v_plate := upper(regexp_replace(trim(coalesce(v->>'plate', '')), '[^[:alnum:]]', '', 'g'));
    v_plate_key := v_plate;
    v_model := nullif(trim(coalesce(v->>'model', '')), '');
    v_brand := nullif(trim(coalesce(v->>'brand', '')), '');
    v_color := nullif(trim(coalesce(v->>'color', '')), '');
    v_imei := nullif(trim(coalesce(v->>'imei', '')), '');
    v_imei_key := regexp_replace(coalesce(v_imei, ''), '\s+', '', 'g');
    v_user_name := nullif(trim(coalesce(v->>'user_name', '')), '');
    v_user_cpf := nullif(trim(coalesce(v->>'user_cpf', '')), '');
    v_user_email := nullif(lower(trim(coalesce(v->>'user_email', ''))), '');
    v_user_phone := nullif(trim(coalesce(v->>'user_phone', '')), '');
    v_tracker_model := nullif(trim(coalesce(v->>'tracker_model', '')), '');

    v_year := NULL;
    IF coalesce(v->>'year', '') ~ '^[0-9]{4}$' THEN
      v_year := (v->>'year')::integer;
    END IF;

    v_associado_id := NULL;
    IF v_user_name IS NOT NULL THEN
      IF v_user_cpf IS NOT NULL THEN
        SELECT count(*) INTO v_count
          FROM public.associados
         WHERE regexp_replace(coalesce(cpf_cnpj, ''), '[^0-9A-Za-z]', '', 'g')
             = regexp_replace(v_user_cpf, '[^0-9A-Za-z]', '', 'g');
      ELSIF v_user_email IS NOT NULL THEN
        SELECT count(*) INTO v_count
          FROM public.associados
         WHERE lower(trim(coalesce(email, ''))) = v_user_email;
      ELSE
        SELECT count(*) INTO v_count
          FROM public.associados
         WHERE lower(trim(nome)) = lower(trim(v_user_name));
      END IF;

      IF v_count > 1 THEN
        RAISE EXCEPTION 'Há mais de um associado correspondente a "%". Corrija a duplicidade antes de importar a frota.', v_user_name
          USING ERRCODE = '23505';
      END IF;

      IF v_count = 1 AND v_user_cpf IS NOT NULL THEN
        SELECT id INTO v_associado_id
          FROM public.associados
         WHERE regexp_replace(coalesce(cpf_cnpj, ''), '[^0-9A-Za-z]', '', 'g')
             = regexp_replace(v_user_cpf, '[^0-9A-Za-z]', '', 'g')
         LIMIT 1 FOR UPDATE;
      ELSIF v_count = 1 AND v_user_email IS NOT NULL THEN
        SELECT id INTO v_associado_id
          FROM public.associados
         WHERE lower(trim(coalesce(email, ''))) = v_user_email
         LIMIT 1 FOR UPDATE;
      ELSIF v_count = 1 THEN
        SELECT id INTO v_associado_id
          FROM public.associados
         WHERE lower(trim(nome)) = lower(trim(v_user_name))
         LIMIT 1 FOR UPDATE;
      END IF;

      IF v_associado_id IS NULL THEN
        INSERT INTO public.associados (nome, cpf_cnpj, email, telefone)
        VALUES (v_user_name, v_user_cpf, v_user_email, v_user_phone)
        RETURNING id INTO v_associado_id;
        v_associates_created := v_associates_created + 1;
      ELSE
        UPDATE public.associados
           SET cpf_cnpj = coalesce(v_user_cpf, cpf_cnpj),
               email = coalesce(v_user_email, email),
               telefone = coalesce(v_user_phone, telefone)
         WHERE id = v_associado_id;
      END IF;
    END IF;

    -- Resolve the vehicle before the tracker so existing owner/link data can be preserved.
    v_vehicle_id := NULL;
    v_existing_vehicle_tracker := NULL;
    v_existing_vehicle_associado := NULL;
    IF v_plate_key <> '' THEN
      SELECT id, rastreador_id, associado_id
        INTO v_vehicle_id, v_existing_vehicle_tracker, v_existing_vehicle_associado
        FROM public.veiculos
       WHERE upper(regexp_replace(trim(placa), '[^[:alnum:]]', '', 'g')) = v_plate_key
       LIMIT 1
       FOR UPDATE;
    END IF;

    IF v_associado_id IS NULL THEN
      v_associado_id := v_existing_vehicle_associado;
    END IF;

    v_tracker_id := NULL;
    v_existing_tracker_plate := NULL;
    IF v_imei IS NOT NULL THEN
      SELECT id, veiculo_placa
        INTO v_tracker_id, v_existing_tracker_plate
        FROM public.rastreadores
       WHERE regexp_replace(trim(imei), '\s+', '', 'g') = v_imei_key
       LIMIT 1
       FOR UPDATE;

      IF v_existing_vehicle_tracker IS NOT NULL AND (v_tracker_id IS NULL OR v_existing_vehicle_tracker <> v_tracker_id) THEN
        RAISE EXCEPTION 'A placa % já possui outro rastreador. Faça a troca por uma OS antes de importar.', v_plate_key
          USING ERRCODE = '23505';
      END IF;

      IF v_tracker_id IS NOT NULL THEN
        IF v_plate_key <> ''
           AND nullif(regexp_replace(upper(trim(coalesce(v_existing_tracker_plate, ''))), '[^[:alnum:]]', '', 'g'), '') IS NOT NULL
           AND regexp_replace(upper(trim(v_existing_tracker_plate)), '[^[:alnum:]]', '', 'g') <> v_plate_key THEN
          RAISE EXCEPTION 'O IMEI % já está registrado para a placa %. A importação não pode substituir esse vínculo.', v_imei, v_existing_tracker_plate
            USING ERRCODE = '23505';
        END IF;

        IF EXISTS (
          SELECT 1 FROM public.veiculos
           WHERE rastreador_id = v_tracker_id
             AND (v_vehicle_id IS NULL OR id <> v_vehicle_id)
        ) THEN
          RAISE EXCEPTION 'O IMEI % já está vinculado a outro veículo.', v_imei
            USING ERRCODE = '23505';
        END IF;

        UPDATE public.rastreadores
           SET modelo = coalesce(v_tracker_model, modelo),
               veiculo_modelo = coalesce(nullif(concat_ws(' ', v_brand, v_model), ''), veiculo_modelo),
               veiculo_cor = coalesce(v_color, veiculo_cor),
               associado_id = coalesce(v_associado_id, associado_id)
         WHERE id = v_tracker_id;
      ELSE
        INSERT INTO public.rastreadores (
          imei, modelo, associado_id, veiculo_placa, veiculo_modelo, veiculo_cor
        ) VALUES (
          v_imei, coalesce(v_tracker_model, 'Não informado'), v_associado_id,
          NULL, nullif(concat_ws(' ', v_brand, v_model), ''), v_color
        )
        RETURNING id INTO v_tracker_id;
        v_trackers_created := v_trackers_created + 1;
      END IF;
    END IF;

    IF v_plate_key <> '' AND v_vehicle_id IS NOT NULL THEN
      -- Existing local vehicles keep their identity even when Softruck omits
      -- optional model/year fields; only valid external values replace them.
      UPDATE public.veiculos
         SET modelo = coalesce(nullif(concat_ws(' ', v_brand, v_model), ''), modelo),
             ano = CASE WHEN v_year BETWEEN 1900 AND 2100 THEN v_year ELSE ano END,
             associado_id = coalesce(v_associado_id, associado_id),
             rastreador_id = coalesce(v_tracker_id, rastreador_id)
       WHERE id = v_vehicle_id;
      v_links_updated := v_links_updated + 1;
    ELSIF v_plate_key <> '' AND v_model IS NOT NULL AND v_year BETWEEN 1900 AND 2100 THEN
      INSERT INTO public.veiculos (placa, modelo, ano, associado_id, rastreador_id)
      VALUES (v_plate_key, coalesce(nullif(concat_ws(' ', v_brand, v_model), ''), v_model), v_year, v_associado_id, v_tracker_id)
      RETURNING id INTO v_vehicle_id;
      v_vehicles_created := v_vehicles_created + 1;
    ELSE
      v_skipped := v_skipped + 1;
    END IF;

    -- A tracker receives the local plate only after a matching local vehicle
    -- exists. This prevents orphaned/phantom plate links when required vehicle
    -- details are missing from the external response.
    IF v_tracker_id IS NOT NULL AND v_vehicle_id IS NOT NULL THEN
      UPDATE public.rastreadores
         SET veiculo_placa = nullif(v_plate_key, ''),
             associado_id = coalesce(v_associado_id, associado_id)
       WHERE id = v_tracker_id;
    END IF;
  END LOOP;

  RETURN jsonb_build_object(
    'associates_created', v_associates_created,
    'trackers_created', v_trackers_created,
    'vehicles_created', v_vehicles_created,
    'links_updated', v_links_updated,
    'skipped', v_skipped
  );
END;
$$;

REVOKE ALL ON FUNCTION public.import_softruck_fleet(jsonb) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.import_softruck_fleet(jsonb) TO authenticated;
