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

/** Consulta a frota V5 e complementa cada veículo com seus vínculos de dispositivo e usuário. */
export async function fetchSoftruckFleet(token: string): Promise<SoftruckFleetSnapshot> {
  const baseUrl = import.meta.env.VITE_SUPABASE_URL + '/functions/v1/softruck-v5-api';
  const headers = { apikey: import.meta.env.VITE_SUPABASE_ANON_KEY, Authorization: 'Bearer ' + token };
  const fetchResource = async (resource: string, page: number, id?: string, limit = 100) => {
    const query = new URLSearchParams({ resource, page: String(page), limit: String(limit) });
    if (id) query.set('id', id);
    if (resource === 'vehicles') {
      // Reproduz os includes usados pelo próprio painel web da Softruck V5.
      query.set('count', 'true');
      query.set('attributes', '*');
      query.set('includes[last_gps]', '*');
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

  // Busca paginada de toda a frota retornada pela API Softruck V5.
  const pageSize = 100;
  const firstResponse = await fetchResource('vehicles', 1, undefined, pageSize);
  const reportedTotal = totalFrom(firstResponse);
  const vehicles = [...rowsFrom(firstResponse)];
  let page = 2;
  let lastPageSize = vehicles.length;
  // Continua até atingir o total informado pela API; sem total, segue enquanto houver página cheia.
  while (
    page <= 1000 &&
    (reportedTotal !== null ? vehicles.length < reportedTotal : lastPageSize === pageSize)
  ) {
    const pageResponse = await fetchResource('vehicles', page, undefined, pageSize);
    const pageRows = rowsFrom(pageResponse);
    if (pageRows.length === 0) break;
    vehicles.push(...pageRows);
    lastPageSize = pageRows.length;
    page += 1;
  }
  // Complementa os includes da listagem pelas duas rotas de associação V5 já validadas.
  // Limita a concorrência para não disparar centenas de requisições simultâneas.
  const associationBatchSize = 5;
  for (let start = 0; start < vehicles.length; start += associationBatchSize) {
    const batch = vehicles.slice(start, start + associationBatchSize);
    await Promise.all(batch.map(async (vehicle) => {
      const vehicleId = softruckId(vehicle);
      if (!vehicleId) return;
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
  const totalCount = reportedTotal ?? vehicles.length;
  return { vehicles, totalCount };
}
