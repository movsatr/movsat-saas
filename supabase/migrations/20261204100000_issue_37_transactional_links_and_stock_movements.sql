-- Issue #37: keep the canonical vehicle -> tracker link consistent and make OS
-- completion atomic. This migration is additive and does not rewrite existing rows.

-- Do not block this migration when legacy plate duplicates exist. Add the
-- constraint only when the current data satisfies it; otherwise leave a clear
-- database notice so the duplicates can be reviewed without mass-changing data.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM public.veiculos
    WHERE placa IS NOT NULL
    GROUP BY upper(regexp_replace(trim(placa), '[^[:alnum:]]', '', 'g'))
    HAVING count(*) > 1
  ) THEN
    CREATE UNIQUE INDEX IF NOT EXISTS uq_veiculos_placa_normalizada
      ON public.veiculos (upper(regexp_replace(trim(placa), '[^[:alnum:]]', '', 'g')))
      WHERE placa IS NOT NULL;
  ELSE
    RAISE NOTICE 'Issue #37: duplicate normalized vehicle plates exist; unique plate index was not created. Resolve duplicates through an approved operational process first.';
  END IF;
END;
$$;

-- The vehicle's rastreador_id is the official vehicle-device relationship.
-- When that relationship is established, keep the tracker owner aligned with
-- the vehicle owner in the same database transaction.
CREATE OR REPLACE FUNCTION public.sync_tracker_owner_from_vehicle()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.rastreador_id IS NOT NULL THEN
    UPDATE public.rastreadores
       SET associado_id = NEW.associado_id
     WHERE id = NEW.rastreador_id
       AND associado_id IS DISTINCT FROM NEW.associado_id;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.sync_tracker_owner_from_vehicle() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_sync_tracker_owner_from_vehicle ON public.veiculos;
CREATE TRIGGER trg_sync_tracker_owner_from_vehicle
AFTER INSERT OR UPDATE OF rastreador_id, associado_id ON public.veiculos
FOR EACH ROW
EXECUTE FUNCTION public.sync_tracker_owner_from_vehicle();

-- A removal OS can identify its vehicle from the selected tracker. This keeps
-- the existing removal form usable while storing the resolved vehicle FK.
CREATE OR REPLACE FUNCTION public.resolve_removal_vehicle()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_vehicle_id uuid;
BEGIN
  IF NEW.tipo = 'remocao' AND NEW.rastreador_id IS NOT NULL THEN
    SELECT v.id INTO v_vehicle_id
      FROM public.veiculos AS v
     WHERE v.rastreador_id = NEW.rastreador_id
     LIMIT 1;

    IF NEW.veiculo_id IS NULL THEN
      NEW.veiculo_id := v_vehicle_id;
    ELSIF v_vehicle_id IS NOT NULL AND NEW.veiculo_id <> v_vehicle_id THEN
      RAISE EXCEPTION 'O rastreador selecionado não está instalado no veículo informado.'
        USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.resolve_removal_vehicle() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_resolve_removal_vehicle ON public.ordens_servico;
CREATE TRIGGER trg_resolve_removal_vehicle
BEFORE INSERT OR UPDATE OF tipo, rastreador_id, veiculo_id ON public.ordens_servico
FOR EACH ROW
EXECUTE FUNCTION public.resolve_removal_vehicle();

-- Complete the OS and change vehicle/tracker links atomically. Any failed
-- constraint, permission check, or update aborts the whole OS transaction.
CREATE OR REPLACE FUNCTION public.apply_completed_os_tracker_link()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_current_tracker uuid;
  v_linked_vehicle uuid;
  v_associated_id uuid;
  v_date date;
BEGIN
  IF NEW.status <> 'concluida'
     OR (TG_OP = 'UPDATE' AND OLD.status = 'concluida')
     OR NEW.tipo NOT IN ('instalacao', 'remocao') THEN
    RETURN NEW;
  END IF;

  IF NEW.associado_id IS NULL OR NEW.rastreador_id IS NULL OR NEW.veiculo_id IS NULL THEN
    RAISE EXCEPTION 'Para concluir instalação ou remoção, informe associado, rastreador e veículo.'
      USING ERRCODE = '23502';
  END IF;

  SELECT v.rastreador_id, v.associado_id
    INTO v_current_tracker, v_associated_id
    FROM public.veiculos AS v
   WHERE v.id = NEW.veiculo_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Veículo da ordem de serviço não encontrado.'
      USING ERRCODE = '23503';
  END IF;
  IF v_associated_id IS NOT NULL AND v_associated_id <> NEW.associado_id THEN
    RAISE EXCEPTION 'O veículo não pertence ao associado selecionado na OS.'
      USING ERRCODE = '23514';
  END IF;

  PERFORM 1 FROM public.rastreadores WHERE id = NEW.rastreador_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Rastreador da ordem de serviço não encontrado.'
      USING ERRCODE = '23503';
  END IF;

  IF NEW.tipo = 'instalacao' THEN
    IF v_current_tracker IS NOT NULL AND v_current_tracker <> NEW.rastreador_id THEN
      UPDATE public.rastreadores
         SET status = 'inativo',
             associado_id = NULL,
             veiculo_placa = NULL
       WHERE id = v_current_tracker;
    END IF;

    SELECT v.id INTO v_linked_vehicle
      FROM public.veiculos AS v
     WHERE v.rastreador_id = NEW.rastreador_id
     FOR UPDATE;
    IF v_linked_vehicle IS NOT NULL AND v_linked_vehicle <> NEW.veiculo_id THEN
      RAISE EXCEPTION 'O rastreador já está vinculado a outro veículo.'
        USING ERRCODE = '23505';
    END IF;

    UPDATE public.veiculos
       SET rastreador_id = NEW.rastreador_id,
           associado_id = NEW.associado_id
     WHERE id = NEW.veiculo_id;

    v_date := COALESCE(NEW.data_conclusao, CURRENT_DATE);
    UPDATE public.rastreadores
       SET status = 'ativo',
           data_instalacao = v_date,
           associado_id = NEW.associado_id
     WHERE id = NEW.rastreador_id;
  ELSE
    IF v_current_tracker IS DISTINCT FROM NEW.rastreador_id THEN
      RAISE EXCEPTION 'O rastreador informado não está vinculado ao veículo da OS.'
        USING ERRCODE = '23514';
    END IF;
    UPDATE public.veiculos SET rastreador_id = NULL WHERE id = NEW.veiculo_id;
    UPDATE public.rastreadores
       SET status = 'inativo',
           associado_id = NULL,
           veiculo_placa = NULL
     WHERE id = NEW.rastreador_id;
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.apply_completed_os_tracker_link() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_apply_completed_os_tracker_link ON public.ordens_servico;
CREATE TRIGGER trg_apply_completed_os_tracker_link
AFTER INSERT OR UPDATE OF status, tipo, associado_id, rastreador_id, veiculo_id, data_conclusao
ON public.ordens_servico
FOR EACH ROW
EXECUTE FUNCTION public.apply_completed_os_tracker_link();

-- Append-only stock movements. No OS completion automatically consumes stock:
-- an authorized user must explicitly identify item, quantity, movement type,
-- OS and idempotency key through registrar_movimentacao_estoque().
CREATE TABLE IF NOT EXISTS public.estoque_movimentacoes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  estoque_id uuid NOT NULL REFERENCES public.estoque(id) ON DELETE RESTRICT,
  ordem_servico_id uuid REFERENCES public.ordens_servico(id) ON DELETE RESTRICT,
  tipo text NOT NULL CHECK (tipo IN ('entrada', 'consumo', 'retorno')),
  quantidade integer NOT NULL CHECK (quantidade > 0),
  saldo_anterior integer NOT NULL CHECK (saldo_anterior >= 0),
  saldo_posterior integer NOT NULL CHECK (saldo_posterior >= 0),
  chave_idempotencia text NOT NULL UNIQUE,
  observacoes text,
  usuario_id uuid NOT NULL DEFAULT auth.uid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT estoque_movimentacoes_saldo_delta CHECK (
    (tipo IN ('entrada', 'retorno') AND saldo_posterior = saldo_anterior + quantidade)
    OR (tipo = 'consumo' AND saldo_posterior = saldo_anterior - quantidade)
  )
);

CREATE INDEX IF NOT EXISTS idx_estoque_movimentacoes_item_created
  ON public.estoque_movimentacoes (estoque_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_estoque_movimentacoes_os
  ON public.estoque_movimentacoes (ordem_servico_id)
  WHERE ordem_servico_id IS NOT NULL;

ALTER TABLE public.estoque_movimentacoes ENABLE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS select_estoque_movimentacoes ON public.estoque_movimentacoes;
CREATE POLICY select_estoque_movimentacoes
  ON public.estoque_movimentacoes FOR SELECT TO authenticated
  USING (public.get_user_role() IN ('operador', 'supervisor', 'diretoria', 'administrador'));
DROP POLICY IF EXISTS insert_estoque_movimentacoes ON public.estoque_movimentacoes;
CREATE POLICY insert_estoque_movimentacoes
  ON public.estoque_movimentacoes FOR INSERT TO authenticated
  WITH CHECK (
    public.get_user_role() IN ('supervisor', 'diretoria', 'administrador')
    AND usuario_id = auth.uid()
  );
GRANT SELECT, INSERT ON public.estoque_movimentacoes TO authenticated;

CREATE OR REPLACE FUNCTION public.registrar_movimentacao_estoque(
  p_estoque_id uuid,
  p_tipo text,
  p_quantidade integer,
  p_chave_idempotencia text,
  p_ordem_servico_id uuid DEFAULT NULL,
  p_observacoes text DEFAULT NULL
)
RETURNS public.estoque_movimentacoes
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_existing public.estoque_movimentacoes%ROWTYPE;
  v_movement public.estoque_movimentacoes%ROWTYPE;
  v_before integer;
  v_after integer;
  v_delta integer;
BEGIN
  IF public.get_user_role() NOT IN ('supervisor', 'diretoria', 'administrador') THEN
    RAISE EXCEPTION 'Sem permissão para registrar movimentações de estoque.'
      USING ERRCODE = '42501';
  END IF;
  IF p_quantidade IS NULL OR p_quantidade <= 0 THEN
    RAISE EXCEPTION 'A quantidade da movimentação deve ser maior que zero.'
      USING ERRCODE = '22023';
  END IF;
  IF p_tipo NOT IN ('entrada', 'consumo', 'retorno') THEN
    RAISE EXCEPTION 'Tipo de movimentação inválido.' USING ERRCODE = '22023';
  END IF;
  IF p_chave_idempotencia IS NULL OR length(trim(p_chave_idempotencia)) = 0 THEN
    RAISE EXCEPTION 'Informe uma chave de idempotência para evitar baixa duplicada.'
      USING ERRCODE = '22023';
  END IF;

  -- Serialize retries for the same key before checking or changing the balance.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_chave_idempotencia, 0));
  SELECT * INTO v_existing
    FROM public.estoque_movimentacoes
   WHERE chave_idempotencia = p_chave_idempotencia;
  IF FOUND THEN
    IF v_existing.estoque_id <> p_estoque_id
       OR v_existing.tipo <> p_tipo
       OR v_existing.quantidade <> p_quantidade
       OR v_existing.ordem_servico_id IS DISTINCT FROM p_ordem_servico_id THEN
      RAISE EXCEPTION 'A chave de idempotência já foi usada em outra movimentação.'
        USING ERRCODE = '23505';
    END IF;
    RETURN v_existing;
  END IF;

  IF p_ordem_servico_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM public.ordens_servico
     WHERE id = p_ordem_servico_id AND status = 'cancelada'
  ) THEN
    RAISE EXCEPTION 'Não é possível movimentar estoque em uma OS cancelada.'
      USING ERRCODE = '23514';
  END IF;

  v_delta := CASE WHEN p_tipo = 'consumo' THEN -p_quantidade ELSE p_quantidade END;
  UPDATE public.estoque
     SET quantidade = quantidade + v_delta
   WHERE id = p_estoque_id
     AND quantidade + v_delta >= 0
   RETURNING quantidade - v_delta, quantidade INTO v_before, v_after;
  IF NOT FOUND THEN
    IF EXISTS (SELECT 1 FROM public.estoque WHERE id = p_estoque_id) THEN
      RAISE EXCEPTION 'Saldo insuficiente para realizar o consumo.'
        USING ERRCODE = '23514';
    END IF;
    RAISE EXCEPTION 'Item de estoque não encontrado.' USING ERRCODE = '23503';
  END IF;

  INSERT INTO public.estoque_movimentacoes (
    estoque_id, ordem_servico_id, tipo, quantidade,
    saldo_anterior, saldo_posterior, chave_idempotencia,
    observacoes, usuario_id
  ) VALUES (
    p_estoque_id, p_ordem_servico_id, p_tipo, p_quantidade,
    v_before, v_after, p_chave_idempotencia,
    p_observacoes, auth.uid()
  ) RETURNING * INTO v_movement;

  RETURN v_movement;
END;
$$;

REVOKE ALL ON FUNCTION public.registrar_movimentacao_estoque(uuid, text, integer, text, uuid, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.registrar_movimentacao_estoque(uuid, text, integer, text, uuid, text) TO authenticated;

-- Fill task links from the selected OS when omitted, and reject contradictory
-- links. Existing tasks and their owners/status/history are not rewritten.
CREATE OR REPLACE FUNCTION public.validate_task_business_links()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_associado_id uuid;
  v_rastreador_id uuid;
BEGIN
  IF NEW.related_os IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT associado_id, rastreador_id
    INTO v_associado_id, v_rastreador_id
    FROM public.ordens_servico
   WHERE id = NEW.related_os;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Ordem de serviço da tarefa não encontrada.' USING ERRCODE = '23503';
  END IF;

  IF NEW.related_customer IS NULL THEN
    NEW.related_customer := v_associado_id;
  ELSIF v_associado_id IS NOT NULL AND NEW.related_customer <> v_associado_id THEN
    RAISE EXCEPTION 'O associado da tarefa não corresponde ao associado da OS.' USING ERRCODE = '23514';
  END IF;
  IF NEW.related_tracker IS NULL THEN
    NEW.related_tracker := v_rastreador_id;
  ELSIF v_rastreador_id IS NOT NULL AND NEW.related_tracker <> v_rastreador_id THEN
    RAISE EXCEPTION 'O rastreador da tarefa não corresponde ao rastreador da OS.' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.validate_task_business_links() FROM PUBLIC, anon, authenticated;
DROP TRIGGER IF EXISTS trg_validate_task_business_links ON public.tasks;
CREATE TRIGGER trg_validate_task_business_links
BEFORE INSERT OR UPDATE OF related_os, related_customer, related_tracker ON public.tasks
FOR EACH ROW
EXECUTE FUNCTION public.validate_task_business_links();
