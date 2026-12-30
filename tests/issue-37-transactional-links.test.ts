import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const migration = await readFile(
  new URL('../supabase/migrations/20261204100000_issue_37_transactional_links_and_stock_movements.sql', import.meta.url),
  'utf8',
);

test('Issue 37 database migration makes OS tracker transitions atomic', () => {
  assert.match(migration, /AFTER INSERT OR UPDATE OF status[\s\S]*?ON public\.ordens_servico/);
  assert.match(migration, /FOR UPDATE/);
  assert.match(migration, /RAISE EXCEPTION/);
  assert.match(migration, /NEW\.tipo = 'instalacao'/);
  assert.match(migration, /ELSE\s+IF v_current_tracker IS DISTINCT FROM NEW\.rastreador_id/);
});

test('Issue 37 stock movements are auditable and idempotent without automatic OS deductions', () => {
  assert.match(migration, /CREATE TABLE IF NOT EXISTS public\.estoque_movimentacoes/);
  assert.match(migration, /chave_idempotencia text NOT NULL UNIQUE/);
  assert.match(migration, /pg_advisory_xact_lock/);
  assert.match(migration, /Saldo insuficiente/i);
  assert.match(migration, /No OS completion automatically consumes stock/);
});

test('Issue 37 migration preserves task owner/history and validates its OS links', () => {
  assert.match(migration, /CREATE OR REPLACE FUNCTION public\.validate_task_business_links/);
  assert.match(migration, /NEW\.related_customer := v_associado_id/);
  assert.match(migration, /NEW\.related_tracker := v_rastreador_id/);
  assert.match(migration, /not rewritten/);
});

const osPage = await readFile(
  new URL('../src/pages/OrdensServico.tsx', import.meta.url),
  'utf8',
);

test('OS screen delegates tracker link changes to the atomic database trigger', () => {
  assert.match(osPage, /form\.tipo === 'instalacao' \|\| form\.tipo === 'remocao'/);
  assert.doesNotMatch(osPage, /supabase\.from\('veiculos'\)\.update\(\{\s*rastreador_id:/);
  assert.doesNotMatch(osPage, /supabase\.from\('rastreadores'\)\.update\(/);
});

test('OS removal and tracker replacement clear the denormalized tracker plate', () => {
  assert.match(migration, /SET status = 'inativo',[\\s\\S]*?veiculo_placa = NULL/);
});

const adminMigration = await readFile(
  new URL('../supabase/migrations/20261230190000_audit_admin_role_changes.sql', import.meta.url),
  'utf8',
);
const deleteUserFunction = await readFile(
  new URL('../supabase/functions/delete-user/index.ts', import.meta.url),
  'utf8',
);

test('last administrator cannot be demoted or deleted, including concurrent account deletions', () => {
  assert.match(adminMigration, /pg_advisory_xact_lock\\(hashtext\\('movsat_admin_roster'\\)\\)/);
  assert.match(adminMigration, /CREATE TRIGGER trg_prevent_last_admin_profile_delete/);
  assert.match(adminMigration, /the last administrator cannot be deleted/);
  assert.match(deleteUserFunction, /from\\("profiles"\\)\\.delete\\(\\)\\.eq\\("id", targetId\\)/);
  assert.match(deleteUserFunction, /auth\\.admin\\.deleteUser\\(targetId\\)/);
  assert.ok(deleteUserFunction.indexOf('profiles").delete()') < deleteUserFunction.indexOf('auth.admin.deleteUser(targetId)'));
});
