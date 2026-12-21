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

/** Consulta a frota V5 e busca o histórico de usuários pelo endpoint próprio de cada veículo. */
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
    }
    const response = await fetch(baseUrl + '?' + query.toString(), {
      headers,
      signal: AbortSignal.timeout(45000),
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok || payload?.ok !== true) {
      const detail = [
        payload?.error ?? ('HTTP ' + response.status),
        payload?.upstream_status ? 'status=' + payload.upstream_status : '',
        payload?.upstream_path ? 'path=' + payload.upstream_path : '',
        payload?.upstream_query ? 'query=' + payload.upstream_query : '',
        payload?.upstream_detail ? 'detail=' + payload.upstream_detail : '',
      ].filter(Boolean).join(' | ');
      if (payload?.error === 'softruck_credentials_not_configured') {
        throw new Error('Credenciais da API Softruck não configuradas nos Secrets do Supabase.');
      }
      throw new Error('Falha na consulta Softruck (' + resource + '): ' + detail);
    }
    return payload.data;
  };

  // A listagem traz somente os veículos. A associação de usuários é consultada
  // separadamente no endpoint V5 /vehicles/{id}/associations/users.
  const pageSize = 20;
  const firstResponse = await fetchResource('vehicles', 1, undefined, pageSize);
  const reportedTotal = totalFrom(firstResponse);
  const firstRows = rowsFrom(firstResponse);
  const vehiclesById = new Map<string, SoftruckRecord>();

  const addUniqueVehicles = (rows: SoftruckRecord[], pageNumber: number) => {
    const pageIds: string[] = [];
    for (const [rowIndex, vehicle] of rows.entries()) {
      const id = softruckId(vehicle);
      const attributes = vehicle.attributes && typeof vehicle.attributes === 'object'
        ? vehicle.attributes as Record<string, unknown>
        : {};
      // Registros sem ID não podem ser descartados: a Softruck pode retornar
      // UUID, placa/VIN ou somente atributos. A chave alternativa é estável
      // sempre que houver dados identificadores e não altera o ID original.
      const fallbackKey = [
        String(vehicle.uuid ?? ''),
        String(attributes.plate ?? vehicle.plate ?? ''),
        String(attributes.vin ?? vehicle.vin ?? ''),
        String(attributes.reference_code ?? vehicle.reference_code ?? ''),
      ].map((part) => part.trim().toUpperCase()).filter(Boolean).join(':');
      const key = id || (fallbackKey ? 'fallback:' + fallbackKey : 'page:' + pageNumber + ':row:' + rowIndex);
      pageIds.push(key);
      if (!vehiclesById.has(key)) vehiclesById.set(key, vehicle);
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

  // O nome do associado já vem em attributes.user_names. Buscamos o vínculo
  // detalhado somente quando há ID real para consultar; falhas nessa consulta
  // não descartam o veículo nem impedem a importação da frota.
  let nextIndex = 0;
  const worker = async () => {
    while (true) {
      const index = nextIndex++;
      if (index >= vehicles.length) return;
      const vehicle = vehicles[index];
      const id = softruckId(vehicle);
      if (!id) {
        vehicle.__users = [];
        continue;
      }
      try {
        const associationPayload = await fetchResource('vehicle_users', 1, id, 5);
        const associations = rowsFrom(associationPayload);
        const users = associations
          .map((association) => {
            const relationships = association.relationships && typeof association.relationships === 'object'
              ? association.relationships as Record<string, unknown>
              : {};
            const user = relationships.user;
            if (!user || typeof user !== 'object' || Array.isArray(user)) return null;
            const userRecord = user as SoftruckRecord;
            return {
              ...userRecord,
              association: {
                id: association.id,
                uuid: association.uuid,
                deleted: association.deleted,
                deleted_at: association.deleted_at,
                created_at: association.created_at,
              },
            };
          })
          .filter((user): user is SoftruckRecord => user !== null);
        vehicle.__users = users;
      } catch (error) {
        // Mantém user_names e os demais atributos já retornados pela V5.
        vehicle.__users = [];
        console.warn('Softruck user association unavailable; keeping vehicle data', {
          vehicleId: id,
          message: error instanceof Error ? error.message : String(error),
        });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(2, vehicles.length) }, () => worker()));

  return { vehicles, totalCount: reportedTotal ?? vehicles.length };
}
