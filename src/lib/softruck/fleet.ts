import {
  rowsFrom,
  totalFrom,
  softruckId,
  type SoftruckRecord,
  relationRows,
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

  const addUniqueVehicles = (rows: SoftruckRecord[]) => {
    for (const vehicle of rows) {
      const id = softruckId(vehicle);
      // Sem ID/UUID: ignora somente este registro e continua com os próximos.
      // Não inventa identificador usando placa ou chassi.
      if (!id) continue;
      if (!vehiclesById.has(id)) vehiclesById.set(id, vehicle);
    }
  };

  let missingVehicleIds = firstRows.filter((vehicle) => !softruckId(vehicle)).length;
  addUniqueVehicles(firstRows);
  const pageFingerprints = new Set<string>([
    firstRows.map((vehicle) => softruckId(vehicle) || JSON.stringify(vehicle)).join('|'),
  ]);
  let page = 2;

  // A contagem informada pela API é apenas informativa: não pode bloquear
  // a sincronização por registros sem ID ou IDs repetidos entre páginas.
  // Percorremos as páginas até a API devolver uma página vazia/menor.
  while (page <= 1000) {
    const pageResponse = await fetchResource('vehicles', page, undefined, pageSize);
    const pageRows = rowsFrom(pageResponse);
    if (pageRows.length === 0) break;
    missingVehicleIds += pageRows.filter((vehicle) => !softruckId(vehicle)).length;

    const fingerprint = pageRows
      .map((vehicle) => softruckId(vehicle) || JSON.stringify(vehicle))
      .join('|');
    if (pageFingerprints.has(fingerprint)) {
      throw new Error('A Softruck repetiu uma página durante a consulta. A frota foi considerada incompleta e a importação foi bloqueada para evitar vínculos incorretos.');
    }
    pageFingerprints.add(fingerprint);
    addUniqueVehicles(pageRows);
    page += 1;
  }

  if (page > 1000) {
    throw new Error('A consulta Softruck ultrapassou o limite de segurança de páginas. A importação foi bloqueada porque a frota pode estar incompleta.');
  }

  const vehicles = [...vehiclesById.values()];
  if (missingVehicleIds > 0) {
    throw new Error('A Softruck retornou ' + missingVehicleIds + ' veículo(s) sem identificador. Nenhuma importação foi liberada.');
  }
  if (reportedTotal !== null && vehicles.length !== reportedTotal) {
    throw new Error('Frota Softruck incompleta: API informou ' + reportedTotal + ' veículos, mas foram identificados ' + vehicles.length + '. Consulte novamente antes de importar.');
  }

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
      const [userResult, deviceResult] = await Promise.allSettled([
        fetchResource('vehicle_users', 1, id, 100),
        fetchResource('vehicle_devices', 1, id, 100),
      ]);

      if (userResult.status === 'fulfilled') {
        const associations = rowsFrom(userResult.value);
        vehicle.__users = associations.flatMap((association) =>
          relationRows(association, ['user', 'users']).map((user) => ({
            ...user,
            association: {
              id: association.id,
              uuid: association.uuid,
              deleted: association.deleted,
              deleted_at: association.deleted_at,
              created_at: association.created_at,
            },
          }))
        );
      } else {
        // Mantém user_names e os demais atributos retornados pela listagem V5.
        vehicle.__users = [];
        vehicle.__usersLookupFailed = true;
        console.warn('Softruck user association unavailable; keeping vehicle data', {
          vehicleId: id,
          message: userResult.reason instanceof Error ? userResult.reason.message : String(userResult.reason),
        });
      }

      if (deviceResult.status === 'fulfilled') {
        const associations = rowsFrom(deviceResult.value);
        vehicle.__devices = associations.flatMap((association) =>
          relationRows(association, ['device', 'devices']).map((device) => ({
            ...device,
            association: {
              id: association.id,
              uuid: association.uuid,
              deleted: association.deleted,
              deleted_at: association.deleted_at,
              created_at: association.created_at,
            },
          }))
        );
      } else {
        // A ausência de rastreador não invalida o veículo nem interrompe a frota.
        vehicle.__devices = [];
        vehicle.__devicesLookupFailed = true;
        console.warn('Softruck device association unavailable; keeping vehicle data', {
          vehicleId: id,
          message: deviceResult.reason instanceof Error ? deviceResult.reason.message : String(deviceResult.reason),
        });
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(2, vehicles.length) }, () => worker()));

  // The service contract is fail-closed: a failed association lookup is not
  // equivalent to a confirmed empty association. Keep the vehicle details in
  // memory for diagnostics, but never return an importable snapshot.
  const failedLookup = vehicles.find((vehicle) =>
    vehicle.__usersLookupFailed === true || vehicle.__devicesLookupFailed === true
  );
  if (failedLookup) {
    const failedId = softruckId(failedLookup);
    const failedParts = [
      failedLookup.__usersLookupFailed === true ? 'usuário' : '',
      failedLookup.__devicesLookupFailed === true ? 'dispositivo' : '',
    ].filter(Boolean).join(' e ');
    throw new Error(
      'A Softruck não confirmou a associação de ' + failedParts +
      ' do veículo ' + failedId + '. Consulte novamente; ausência de resposta não será tratada como vínculo vazio.'
    );
  }

  return { vehicles, totalCount: reportedTotal ?? vehicles.length };
}
