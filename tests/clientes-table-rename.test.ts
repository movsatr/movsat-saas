import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const migration = await readFile(
  new URL('../supabase/migrations/20261230210000_rename_associados_to_clientes.sql', import.meta.url),
  'utf8',
);

const applicationFiles = [
  '../src/lib/associados/repository.ts',
  '../src/lib/insights.ts',
  '../src/pages/Associados.tsx',
  '../src/pages/Financeiro.tsx',
  '../src/pages/OrdensServico.tsx',
  '../src/pages/Veiculos.tsx',
  '../src/pages/Rastreadores.tsx',
  '../src/pages/OperadorDashboard.tsx',
  '../src/pages/Tarefas.tsx',
  '../src/pages/Inteligencia.tsx',
  '../src/components/GlobalSearch.tsx',
];

test('customer table is renamed in place without copying or deleting customer records', () => {
  assert.match(migration, /ALTER TABLE public\.associados RENAME TO clientes/);
  assert.doesNotMatch(migration, /\b(?:INSERT INTO|DELETE FROM|TRUNCATE)\s+public\.clientes\b/i);
  assert.match(migration, /COMMENT ON TABLE public\.clientes/);
  assert.match(migration, /CREATE VIEW public\.associados[\s\S]*?AS SELECT \* FROM public\.clientes/);
  assert.match(migration, /security_invoker = true/);
});

test('foreign-key payload columns remain compatible while the referenced table changes', () => {
  assert.match(migration, /associado_id \/ related_customer\) intentionally remain unchanged/);
  assert.match(migration, /FROM public\.clientes AS c/);
  assert.match(migration, /FROM public\.clientes\s+WHERE id = NEW\.associado_id/);
});

test('all active application queries use the clientes table', async () => {
  const sources = await Promise.all(
    applicationFiles.map((path) => readFile(new URL(path, import.meta.url), 'utf8')),
  );

  for (const source of sources) {
    assert.doesNotMatch(source, /\.from\(['"]associados['"]\)/);
    assert.doesNotMatch(source, /associado:associados(?:!inner)?\(/);
  }
});

test('lifecycle routines reference clientes after the table rename', () => {
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.gerar_mensalidades_recorrentes/);
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.prevent_inactive_associate_new_operations/);
  assert.doesNotMatch(migration, /FROM public\.associados\b/);
  assert.match(migration, /FROM public\.clientes\s+WHERE id = NEW\.associado_id/);
  assert.match(migration, /trg_cliente_billing_start_on_reactivation/);
});
