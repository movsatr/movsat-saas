import {
  rowsFrom,
  totalFrom,
  softruckId,
  type SoftruckRecord,
} from '@/lib/softruck/normalizers';

export interface SoftruckFleetSnapshot {
  vehicles: SoftruckRecord[];
  totalCount: number;
}

/** Consulta a frota V5, valida a paginação e complementa os vínculos de dispositivo e usuário. */
export async function fetchSoftruckFleet(token: string): Promise<SoftruckFleetSnapshot> {
  const functionName = import.meta.env.VITE_SOFTRUCK_API_FUNCTION_NAME || 'softruck-v5-api';
  const baseUrl = import.meta.env.VITE_SUPABASE_URL + '/functions/v1/' + functionName;
  const headers = { apikey: import.meta.env.VITE_SUPABASE_ANON_KEY, Authorization: 'Bearer ' + token };
  const fetchResource = async (resource: string, page: number, id?: string, limit = 100) => {
    const query = new URLSearchParams({ resource, page: String(page), limit: String(limit) });
    if (id) query.set('id', id);
    if (resource === 'vehicles') {
      query.set('count', 'true');
      query.set('attributes', '*');
      query.set('includes', 'last_gps');
      query.set('includes[enterprise]', 'name,cnpj');
      query.set('includes[devices]', 'name,imei,code');
      query.set('includes[tags]', '*');
      query.set('sort[plate]', '1');
    }
    const response = await fetch(baseUrl + '?' + query.toString(), {
      headers,
      signal: AbortSignal.timeout(45000),
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok || payload?.ok !== true) {
      const detail = String(payload?.error ?? ('HTTP ' + response.status));
      if (detail === 'softruck_credentials_not_configured') {
        throw new Error('Credenciais da API Softruck não configuradas nos Secrets do Supabase.');
      }
      throw new Error('Falha na consulta Softruck (' + resource + '): ' + detail);
    }
    return payload.data;
  };

  // A contagem oficial é a referência. Nunca somar páginas sem deduplicar por ID.
  // Usar exatamente o limite da consulta V5 já validada no painel Softruck.
  const pageSize = 20;
  const firstResponse = await fetchResource('vehicles', 1, undefined, pageSize);
  const reportedTotal = totalFrom(firstResponse);
  const firstRows = rowsFrom(firstResponse);
  const vehiclesById = new Map<string, SoftruckRecord>();

  const addUniqueVehicles = (rows: SoftruckRecord[], pageNumber: number) => {
    const pageIds: string[] = [];
    for (const vehicle of rows) {
      const id = softruckId(vehicle);
      if (!id) {
        throw new Error(`A Softruck retornou veículo sem identificador na página ${pageNumber}. Importação bloqueada para evitar duplicidades.`);
      }
      pageIds.push(id);
      if (!vehiclesById.has(id)) vehiclesById.set(id, vehicle);
    }
    return pageIds;
  };

  const firstIds = addUniqueVehicles(firstRows, 1);
  const pageFingerprints = new Set<string>([firstIds.join('|')]);
  let page = 2;
  let lastPageSize = firstRows.length;

  while (
    page <= 1000 &&
    (reportedTotal !== null ? vehiclesById.size < reportedTotal : lastPageSize === pageSize)
  ) {
    const pageResponse = await fetchResource('vehicles', page, undefined, pageSize);
    const pageRows = rowsFrom(pageResponse);
    if (pageRows.length === 0) break;

    const repeatedOnly = pageRows.every((vehicle) => {
      const id = softruckId(vehicle);
      return !!id && vehiclesById.has(id);
    });
    const ids = addUniqueVehicles(pageRows, page);
    const fingerprint = ids.join('|');
    if (pageFingerprints.has(fingerprint) || repeatedOnly) {
      throw new Error(`A Softruck repetiu a página ${page}. Foram encontrados ${vehiclesById.size} veículos únicos, mas a API informou ${reportedTotal ?? 'um total não informado'}. Consulta interrompida; nenhum dado deve ser importado.`);
    }
    pageFingerprints.add(fingerprint);
    lastPageSize = pageRows.length;
    page += 1;
  }

  if (reportedTotal !== null && vehiclesById.size !== reportedTotal) {
    throw new Error(`Frota incompleta: a Softruck informou ${reportedTotal} veículos, mas foram encontrados ${vehiclesById.size} IDs únicos. Importação bloqueada.`);
  }
  if (page > 1000) {
    throw new Error('Limite de paginação excedido na Softruck. Importação bloqueada.');
  }

  const vehicles = [...vehiclesById.values()];

  // Só consultar associações depois de validar a frota completa e sem páginas repetidas.
  const associationBatchSize = 5;
  for (let start = 0; start < vehicles.length; start += associationBatchSize) {
    const batch = vehicles.slice(start, start + associationBatchSize);
    await Promise.all(batch.map(async (vehicle) => {
      const vehicleId = softruckId(vehicle);
      const [deviceResponse, userResponse] = await Promise.all([
        fetchResource('vehicle_devices', 1, vehicleId, pageSize),
        fetchResource('vehicle_users', 1, vehicleId, pageSize),
      ]);
      const devices = rowsFrom(deviceResponse);
      const users = rowsFrom(userResponse);
      if (devices.length) vehicle.__devices = devices;
      if (users.length) vehicle.__users = users;
    }));
  }

  return { vehicles, totalCount: reportedTotal ?? vehicles.length };
}
