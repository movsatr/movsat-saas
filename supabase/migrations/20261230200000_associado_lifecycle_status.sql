-- Keep the commercial/operational lifecycle separate from payment and equipment status.
ALTER TABLE public.associados
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'ativo',
  ADD COLUMN IF NOT EXISTS cobranca_desde date;

UPDATE public.associados
   SET cobranca_desde = COALESCE(data_cadastro, (created_at AT TIME ZONE 'America/Sao_Paulo')::date)
 WHERE cobranca_desde IS NULL;

ALTER TABLE public.associados
  ALTER COLUMN cobranca_desde SET DEFAULT ((now() AT TIME ZONE 'America/Sao_Paulo')::date),
  ALTER COLUMN cobranca_desde SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
      FROM pg_constraint
     WHERE conname = 'associados_status_check'
       AND conrelid = 'public.associados'::regclass
  ) THEN
    ALTER TABLE public.associados
      ADD CONSTRAINT associados_status_check
      CHECK (status IN ('ativo', 'inativo'));
  END IF;
END;
$$;

CREATE INDEX IF NOT EXISTS idx_associados_status
  ON public.associados (status);

-- Only active associates receive newly generated recurring monthly charges.
-- Existing financial records remain untouched and can still be settled/edited.
CREATE OR REPLACE FUNCTION public.gerar_mensalidades_recorrentes()
RETURNS integer
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = public
AS $$
DECLARE
  v_hoje date := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  v_inseridas integer := 0;
BEGIN
  INSERT INTO public.financeiro (
    associado_id, tipo, descricao, valor, status, data_vencimento, competencia
  )
  SELECT
    a.id,
    'mensalidade',
    'Mensalidade ' || to_char(m.competencia, 'MM/YYYY'),
    a.valor_mensalidade,
    CASE WHEN vencimento.data_vencimento < v_hoje THEN 'atrasado' ELSE 'pendente' END,
    vencimento.data_vencimento,
    m.competencia
  FROM public.associados AS a
  CROSS JOIN LATERAL generate_series(
    date_trunc('month', a.cobranca_desde)::date,
    date_trunc('month', v_hoje)::date,
    interval '1 month'
  ) AS serie(mes)
  CROSS JOIN LATERAL (
    SELECT serie.mes::date AS competencia
  ) AS m
  CROSS JOIN LATERAL (
    SELECT (
      m.competencia
      + LEAST(
          EXTRACT(DAY FROM a.cobranca_desde)::integer,
          EXTRACT(DAY FROM (m.competencia + interval '1 month - 1 day'))::integer
        ) - 1
    )::date AS data_vencimento
  ) AS vencimento
  WHERE a.status = 'ativo'
    AND COALESCE(a.valor_mensalidade, 0) > 0
    AND a.cobranca_desde <= v_hoje
  ON CONFLICT (associado_id, competencia)
    WHERE tipo = 'mensalidade'
      AND associado_id IS NOT NULL
      AND competencia IS NOT NULL
  DO NOTHING;

  GET DIAGNOSTICS v_inseridas = ROW_COUNT;
  RETURN v_inseridas;
END;
$$;

REVOKE ALL ON FUNCTION public.gerar_mensalidades_recorrentes() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.gerar_mensalidades_recorrentes() TO authenticated;

-- Reactivation starts a new billing cycle from the local business date.
-- This prevents missed inactive months from being generated retroactively.
CREATE OR REPLACE FUNCTION public.set_associado_billing_start_on_reactivation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF OLD.status = 'inativo' AND NEW.status = 'ativo' THEN
    NEW.cobranca_desde := (now() AT TIME ZONE 'America/Sao_Paulo')::date;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.set_associado_billing_start_on_reactivation() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_associado_billing_start_on_reactivation ON public.associados;
CREATE TRIGGER trg_associado_billing_start_on_reactivation
BEFORE UPDATE OF status ON public.associados
FOR EACH ROW
EXECUTE FUNCTION public.set_associado_billing_start_on_reactivation();

-- A client cannot bypass the lifecycle rule by writing directly to the API.
-- Existing financial records may still be updated/settled after deactivation.
CREATE OR REPLACE FUNCTION public.prevent_inactive_associate_new_operations()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  v_status text;
BEGIN
  IF NEW.associado_id IS NULL THEN
    RETURN NEW;
  END IF;

  SELECT status INTO v_status
    FROM public.associados
   WHERE id = NEW.associado_id;

  IF v_status IS DISTINCT FROM 'ativo' THEN
    RAISE EXCEPTION 'Associado inativo não pode receber novas operações ou cobranças.'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.prevent_inactive_associate_new_operations() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS trg_prevent_inactive_associate_os_insert ON public.ordens_servico;
CREATE TRIGGER trg_prevent_inactive_associate_os_insert
BEFORE INSERT ON public.ordens_servico
FOR EACH ROW
EXECUTE FUNCTION public.prevent_inactive_associate_new_operations();

DROP TRIGGER IF EXISTS trg_prevent_inactive_associate_financeiro_insert ON public.financeiro;
CREATE TRIGGER trg_prevent_inactive_associate_financeiro_insert
BEFORE INSERT ON public.financeiro
FOR EACH ROW
EXECUTE FUNCTION public.prevent_inactive_associate_new_operations();
