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

/** Consulta a frota V5 com os relacionamentos de usuário e dispositivo incluídos na própria listagem. */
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
      query.set('includes[users]', 'name,username,cpf,email,phone1');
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

  // A API aceita até 100 registros por página. Os relacionamentos vêm no mesmo payload.
  // A contagem oficial continua sendo conferida e os veículos são deduplicados por ID.
  const pageSize = 100;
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

  // Não fazer consultas individuais por veículo: usuários e dispositivos devem
  // ser resolvidos pelos includes recebidos junto de cada registro da frota.
  return { vehicles, totalCount: reportedTotal ?? vehicles.length };
}
