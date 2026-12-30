-- Keep the commercial/operational lifecycle separate from payment and equipment status.
ALTER TABLE public.associados
  ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'ativo';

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
    date_trunc('month', COALESCE(a.data_cadastro, (a.created_at AT TIME ZONE 'America/Sao_Paulo')::date))::date,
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
          EXTRACT(DAY FROM COALESCE(a.data_cadastro, (a.created_at AT TIME ZONE 'America/Sao_Paulo')::date))::integer,
          EXTRACT(DAY FROM (m.competencia + interval '1 month - 1 day'))::integer
        ) - 1
    )::date AS data_vencimento
  ) AS vencimento
  WHERE a.status = 'ativo'
    AND COALESCE(a.valor_mensalidade, 0) > 0
    AND COALESCE(a.data_cadastro, (a.created_at AT TIME ZONE 'America/Sao_Paulo')::date) <= v_hoje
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
