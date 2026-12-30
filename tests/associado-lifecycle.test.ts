import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const migration = await readFile(
  new URL('../supabase/migrations/20261230200000_associado_lifecycle_status.sql', import.meta.url),
  'utf8',
);
const associatesPage = await readFile(new URL('../src/pages/Associados.tsx', import.meta.url), 'utf8');
const financePage = await readFile(new URL('../src/pages/Financeiro.tsx', import.meta.url), 'utf8');
const osPage = await readFile(new URL('../src/pages/OrdensServico.tsx', import.meta.url), 'utf8');

test('associate lifecycle has an explicit active/inactive status with safe default', () => {
  assert.match(migration, /ADD COLUMN IF NOT EXISTS status text NOT NULL DEFAULT 'ativo'/);
  assert.match(migration, /CHECK \(status IN \('ativo', 'inativo'\)\)/);
  assert.match(associatesPage, /handleToggleStatus/);
  assert.match(associatesPage, /Associado inativado/);
  assert.match(associatesPage, /Associado reativado/);
});

test('lifecycle migration uses valid dollar-quoted PL/pgSQL bodies', () => {
  assert.match(migration, /DO \$\$[\s\S]*?END;\s*\$\$;/);
  assert.doesNotMatch(migration, /\bDO \$(?!\$)/);
  assert.doesNotMatch(migration, /AS \$(?!\$)/);
  assert.match(migration, /RETURNS integer[\s\S]*?LANGUAGE plpgsql[\s\S]*?AS \$\$/);
});

test('inactive associates do not receive recurring monthly charges', () => {
  assert.match(migration, /WHERE a\.status = 'ativo'[\s\S]*?COALESCE\(a\.valor_mensalidade, 0\) > 0/);
  assert.match(migration, /trg_associado_billing_start_on_reactivation/);
  assert.match(migration, /NEW\.cobranca_desde := \(now\(\) AT TIME ZONE 'America\/Sao_Paulo'\)::date/);
  assert.match(migration, /date_trunc\('month', a\.cobranca_desde\)/);
  assert.match(migration, /ON CONFLICT \(associado_id, competencia\)[\s\S]*?DO NOTHING/);
});

test('inactive associates cannot receive new finance records or service orders', () => {
  assert.match(migration, /trg_prevent_inactive_associate_os_insert/);
  assert.match(migration, /trg_prevent_inactive_associate_financeiro_insert/);
  assert.match(financePage, /Associado inativo não pode receber novos lançamentos financeiros/);
  assert.match(osPage, /Associado inativo não pode receber novas ordens de serviço/);
});
