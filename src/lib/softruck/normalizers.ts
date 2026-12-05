/**
 * Normalizadores puros para respostas da API Softruck.
 * Mantidos fora da tela para separar parsing de dados da interface.
 */
export type SoftruckRecord = Record<string, unknown>;

export function asRecord(value: unknown): SoftruckRecord {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as SoftruckRecord : {};
}

export function firstText(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return '';
}

export function rowsFrom(value: unknown): SoftruckRecord[] {
  if (Array.isArray(value)) return value.map(asRecord);
  const record = asRecord(value);
  for (const key of ['results', 'items', 'records', 'vehicles', 'devices', 'users']) {
    if (Array.isArray(record[key])) return (record[key] as unknown[]).map(asRecord);
  }
  if (Array.isArray(record.data)) return (record.data as unknown[]).map(asRecord);
  if (record.data && typeof record.data === 'object') return rowsFrom(record.data);
  return [];
}


export function totalFrom(value: unknown, depth = 0): number | null {
  if (depth > 4) return null;
  const record = asRecord(value);
  for (const key of ['count', 'total', 'total_count', 'totalCount']) {
    const candidate = Number(record[key]);
    if (record[key] !== undefined && Number.isFinite(candidate) && candidate >= 0) return candidate;
  }
  for (const key of ['meta', 'pagination', 'data', 'results']) {
    const nested = record[key];
    if (nested && typeof nested === 'object') {
      const found = totalFrom(nested, depth + 1);
      if (found !== null) return found;
    }
  }
  return null;
}

export function relationRows(record: SoftruckRecord, keys: string[]): SoftruckRecord[] {
  for (const key of keys) {
    const value = record[key];
    if (Array.isArray(value)) return value.map(asRecord);
    const nested = asRecord(value);
    if (Array.isArray(nested.data)) return (nested.data as unknown[]).map(asRecord);
    if (nested.data && typeof nested.data === 'object') return [asRecord(nested.data)];
    if (Object.keys(nested).length) return [nested];
  }

  // Softruck V5 embeds relations directly, e.g. relationships.devices: [{ id, attributes }].
  const relationships = asRecord(record.relationships);
  for (const key of keys) {
    const value = relationships[key];
    if (Array.isArray(value)) return value.map(asRecord);
    const nested = asRecord(value);
    if (Array.isArray(nested.data)) return (nested.data as unknown[]).map(asRecord);
    if (nested.data && typeof nested.data === 'object') return [asRecord(nested.data)];
    if (Object.keys(nested).length) return [nested];
  }
  return [];
}

export function softruckPlate(record: SoftruckRecord): string {
  const attributes = asRecord(record.attributes);
  return firstText(record.plate, record.license_plate, record.licensePlate, record.registration, record.vehicle_plate, attributes.plate, attributes.license_plate).toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export function softruckId(record: SoftruckRecord): string {
  return firstText(record.id, record.uuid, record.vehicle_id, record.device_id);
}

export function softruckLabel(record: SoftruckRecord, fields: string[]): string {
  const attributes = asRecord(record.attributes);
  return firstText(...fields.map((field) => record[field]), ...fields.map((field) => attributes[field]));
}
