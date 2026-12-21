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

test('Softruck fleet integration uses 100-row pages and no longer requests associations per vehicle', async () => {
  const fleet = await readFile(new URL('../src/lib/softruck/fleet.ts', import.meta.url), 'utf8');
  assert.match(fleet, /const pageSize = 100/);
  assert.doesNotMatch(fleet, /fetchResource\('vehicle_devices'/);
  assert.doesNotMatch(fleet, /fetchResource\('vehicle_users'/);
});
