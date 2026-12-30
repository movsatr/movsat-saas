import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { relationRows, rowsFrom } from '../src/lib/softruck/normalizers.ts';

test('Softruck vehicle relationships resolve included users and devices by ID', () => {
  const payload = {
    data: [{
      type: 'vehicles',
      id: 'vehicle-1',
      attributes: { plate: 'ABC1234', user_names: 'Maria' },
      relationships: {
        users: { data: [{ type: 'users', id: 'user-1' }] },
        devices: { data: [{ type: 'devices', id: 'device-1' }] },
      },
    }],
    included: [
      { type: 'users', id: 'user-1', attributes: { name: 'Maria', cpf: '123' } },
      { type: 'devices', id: 'device-1', attributes: { name: 'Rastreador', imei: '123456789012345' } },
    ],
    meta: { count: 1 },
  };

  const [vehicle] = rowsFrom(payload);
  const [user] = relationRows(vehicle, ['__users', 'users', 'user']);
  const [device] = relationRows(vehicle, ['__devices', 'devices', 'device']);

  assert.equal(user.id, 'user-1');
  assert.equal((user.attributes as Record<string, unknown>).name, 'Maria');
  assert.equal(device.id, 'device-1');
  assert.equal((device.attributes as Record<string, unknown>).imei, '123456789012345');
});

test('Softruck fleet loads users from the dedicated V5 association endpoint', async () => {
  const fleet = await readFile(new URL('../src/lib/softruck/fleet.ts', import.meta.url), 'utf8');
  const edge = await readFile(new URL('../supabase/functions/softruck-v5-api/index.ts', import.meta.url), 'utf8');
  assert.match(fleet, /fetchResource\('vehicle_users', 1, id, 100\)/);
  assert.match(fleet, /fetchResource\('vehicle_devices', 1, id, 100\)/);
  assert.match(fleet, /Promise\.allSettled/);
  assert.match(fleet, /while \(page <= 1000\)/);
  assert.doesNotMatch(fleet, /lastPageSize === pageSize/);
  assert.match(fleet, /Math\.min\(2, vehicles\.length\)/);
  assert.match(edge, /associations\/users/);
  assert.ok(edge.includes('"&includes[user]=name,username,email,phone1,deleted_at"'));
  assert.ok(edge.includes('"&sort[created_at]=-1"'));
  assert.match(fleet, /if \(!id\) continue/);
  assert.match(fleet, /reportedTotal !== null && vehicles.length !== reportedTotal/);
  assert.match(fleet, /missingVehicleIds > 0/);
  assert.match(fleet, /repetiu uma página/);
  assert.doesNotMatch(fleet, /continuing with records already received/);
  assert.match(edge, /"&attributes=\*"/);
  assert.doesNotMatch(edge, /"&includes=last_gps"/);
  assert.doesNotMatch(edge, /"&includes\[devices\]=/);
  assert.doesNotMatch(edge, /"&includes\[enterprise\]=/);
});

test('Softruck import chooses the newest active user association', async () => {
  const page = await readFile(new URL('../src/pages/Associados.tsx', import.meta.url), 'utf8');
  assert.match(page, /const activeUsers = users\.filter/);
  assert.match(page, /activeUsers\.sort\(\(a, b\) =>/);
  assert.match(page, /const selectedUser = activeUsers\[0\] \?\? null/);
  assert.match(page, /plannedByImei/);
  assert.match(page, /plannedByPlate/);
  assert.match(page, /existingLinks/);
  assert.match(page, /existingVehiclesByPlate/);
  assert.match(page, /já possui outro rastreador vinculado no MovSat/);
  assert.match(page, /já está vinculado à placa/);
  assert.match(page, /!softruckLoaded \|\| !softruckVehicles\.length/);
  assert.match(page, /cachedVehicles\.length !== cachedCount/);
});

const importMigration = await readFile(
  new URL('../supabase/migrations/20261230180000_atomic_softruck_fleet_import.sql', import.meta.url),
  'utf8',
);

test('Softruck import never assigns a tracker plate without a local vehicle', () => {
  assert.match(importMigration, /v_imei, coalesce\(v_tracker_model, 'Não informado'\), v_associado_id,\s+NULL,/);
  assert.match(importMigration, /IF v_tracker_id IS NOT NULL AND v_vehicle_id IS NOT NULL THEN[\s\S]*?SET veiculo_placa = nullif\(v_plate_key, ''\)/);
  assert.match(importMigration, /IF v_plate_key <> '' AND v_vehicle_id IS NOT NULL THEN[\s\S]*?rastreador_id = coalesce\(v_tracker_id, rastreador_id\)/);
});
