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

  // A Softruck exige uma chamada separada para o histórico de usuários de cada
  // veículo. Limitamos a concorrência para evitar rajadas e respeitar rate limits.
  let nextIndex = 0;
  const worker = async () => {
    while (true) {
      const index = nextIndex++;
      if (index >= vehicles.length) return;
      const vehicle = vehicles[index];
      const id = softruckId(vehicle);
      let associationPayload: unknown;
      try {
        associationPayload = await fetchResource('vehicle_users', 1, id, 5);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        throw new Error('Falha ao localizar o associado do veículo ' + id + ': ' + message);
      }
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
    }
  };
  await Promise.all(Array.from({ length: Math.min(2, vehicles.length) }, () => worker()));

  return { vehicles, totalCount: reportedTotal ?? vehicles.length };
}
