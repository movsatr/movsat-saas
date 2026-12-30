-- Rename the customer master table without copying or recreating records.
-- PostgreSQL preserves row IDs, indexes, grants, RLS policies, triggers and FK targets.
DO $$
BEGIN
  IF to_regclass('public.associados') IS NOT NULL
     AND to_regclass('public.clientes') IS NULL THEN
    ALTER TABLE public.associados RENAME TO clientes;
  ELSIF to_regclass('public.clientes') IS NOT NULL
        AND to_regclass('public.associados') IS NULL THEN
    NULL; -- Safe on environments where the rename was already completed.
  ELSE
    RAISE EXCEPTION 'Estado inesperado: tabela associados/clientes ausente ou nomes em conflito.';
  END IF;
END;
$$;

COMMENT ON TABLE public.clientes IS
  'Cadastro principal de clientes MovSat. Mantém os IDs históricos usados por financeiro, veículos, rastreadores, tarefas e ordens de serviço.';

-- Backward-compatible, automatically updatable view for legacy database routines
-- (including the atomic Softruck importer) that still use public.associados.
-- security_invoker keeps the underlying clientes RLS policies in force.
CREATE VIEW public.associados
WITH (security_invoker = true)
AS SELECT * FROM public.clientes;

GRANT SELECT, INSERT, UPDATE, DELETE ON public.associados TO authenticated;
COMMENT ON VIEW public.associados IS
  'Compatibilidade temporária: a tabela principal é public.clientes. Novos módulos devem consultar clientes.';

-- Keep schema object names aligned with the new table name.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
     WHERE conname = 'associados_status_check'
       AND conrelid = 'public.clientes'::regclass
  ) THEN
    ALTER TABLE public.clientes
      RENAME CONSTRAINT associados_status_check TO clientes_status_check;
  END IF;

  IF to_regclass('public.idx_associados_status') IS NOT NULL
     AND to_regclass('public.idx_clientes_status') IS NULL THEN
    ALTER INDEX public.idx_associados_status RENAME TO idx_clientes_status;
  END IF;
END;
$$;

-- Repoint lifecycle routines: PL/pgSQL function source is not rewritten by a table rename.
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
    c.id,
    'mensalidade',
    'Mensalidade ' || to_char(m.competencia, 'MM/YYYY'),
    c.valor_mensalidade,
    CASE WHEN vencimento.data_vencimento < v_hoje THEN 'atrasado' ELSE 'pendente' END,
    vencimento.data_vencimento,
    m.competencia
  FROM public.clientes AS c
  CROSS JOIN LATERAL generate_series(
    date_trunc('month', c.cobranca_desde)::date,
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
          EXTRACT(DAY FROM c.cobranca_desde)::integer,
          EXTRACT(DAY FROM (m.competencia + interval '1 month - 1 day'))::integer
        ) - 1
    )::date AS data_vencimento
  ) AS vencimento
  WHERE c.status = 'ativo'
    AND COALESCE(c.valor_mensalidade, 0) > 0
    AND c.cobranca_desde <= v_hoje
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
    FROM public.clientes
   WHERE id = NEW.associado_id;

  IF v_status IS DISTINCT FROM 'ativo' THEN
    RAISE EXCEPTION 'Cliente inativo não pode receber novas operações ou cobranças.'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.prevent_inactive_associate_new_operations()
  FROM PUBLIC, anon, authenticated;

-- Rebind the reactivation trigger to the renamed table.
DROP TRIGGER IF EXISTS trg_associado_billing_start_on_reactivation ON public.clientes;
DROP TRIGGER IF EXISTS trg_cliente_billing_start_on_reactivation ON public.clientes;
CREATE TRIGGER trg_cliente_billing_start_on_reactivation
BEFORE UPDATE OF status ON public.clientes
FOR EACH ROW
EXECUTE FUNCTION public.set_associado_billing_start_on_reactivation();

-- Existing FK columns (associado_id / related_customer) intentionally remain unchanged
-- in this migration to preserve API payloads and all historical relationships.
