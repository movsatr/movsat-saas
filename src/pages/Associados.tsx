import { Fragment, useState, useEffect, useRef, useCallback } from 'react';
import { Plus, Pencil, Trash2, ChevronDown, ChevronRight, Truck, Satellite, TriangleAlert as AlertTriangle, CircleCheck as CheckCircle2, Circle as XCircle } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/contexts/AuthContext';
import { toast } from '@/lib/toast';
import { friendlyError } from '@/lib/errors';
import { PageHeader } from '@/components/DataTable';
import { CaseView } from '@/components/CaseView';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Button, StatusBadge, LoadingSpinner, Badge, formatCurrency, formatDate } from '@/components/ui';
import type { Associado, AssociadoWithRelations } from '@/types';

type SoftruckRecord = Record<string, unknown>;

function asRecord(value: unknown): SoftruckRecord {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as SoftruckRecord : {};
}

function firstText(...values: unknown[]): string {
  for (const value of values) {
    if (typeof value === 'string' && value.trim()) return value.trim();
    if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  }
  return '';
}

function normalizeDocument(value: unknown): string {
  return String(value ?? '').replace(/\D/g, '');
}

function normalizeEmail(value: unknown): string {
  return String(value ?? '').trim().toLowerCase();
}

function usableEmail(value: unknown): string {
  const email = normalizeEmail(value);
  if (!email || ['naotem@gmail.com', 'nao informado', 'não informado', 'sem email', 'sem e-mail'].includes(email)) return '';
  return email;
}

function normalizeIdentity(value: unknown): string {
  return String(value ?? '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function rowsFrom(value: unknown): SoftruckRecord[] {
  if (Array.isArray(value)) return value.map(asRecord);
  const record = asRecord(value);
  for (const key of ['results', 'items', 'records', 'vehicles', 'devices', 'users']) {
    if (Array.isArray(record[key])) return (record[key] as unknown[]).map(asRecord);
  }
  if (Array.isArray(record.data)) return (record.data as unknown[]).map(asRecord);
  if (record.data && typeof record.data === 'object') return rowsFrom(record.data);
  return [];
}


function totalFrom(value: unknown, depth = 0): number | null {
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

function relationRows(record: SoftruckRecord, keys: string[]): SoftruckRecord[] {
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

function softruckPlate(record: SoftruckRecord): string {
  const attributes = asRecord(record.attributes);
  return firstText(record.plate, record.license_plate, record.licensePlate, record.registration, record.vehicle_plate, attributes.plate, attributes.license_plate).toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function softruckId(record: SoftruckRecord): string {
  return firstText(record.id, record.uuid, record.vehicle_id);
}

function softruckActiveState(record: SoftruckRecord): boolean | null {
  const attributes = asRecord(record.attributes);
  for (const key of ['deactivated_at', 'disabled_at', 'deleted_at']) {
    if (Object.prototype.hasOwnProperty.call(attributes, key)) return attributes[key] == null || attributes[key] === '';
    if (Object.prototype.hasOwnProperty.call(record, key)) return record[key] == null || record[key] === '';
  }
  for (const key of ['active', 'enabled', 'is_active']) {
    const value = attributes[key] ?? record[key];
    if (typeof value === 'boolean') return value;
    if (typeof value === 'number' && (value === 0 || value === 1)) return value === 1;
    if (typeof value === 'string' && /^(true|false|1|0)$/i.test(value.trim())) return /^(true|1)$/i.test(value.trim());
  }
  const status = firstText(attributes.status, record.status).toLowerCase();
  if (['active', 'ativo', 'enabled', 'habilitado'].includes(status)) return true;
  if (['inactive', 'inativo', 'disabled', 'desativado', 'deleted', 'excluido'].includes(status)) return false;
  return null;
}

function softruckRecordKey(record: SoftruckRecord): string {
  return firstText(record.id, record.uuid, record.vehicle_id);
}

function softruckRelationId(record: SoftruckRecord, kind: 'user' | 'device'): string {
  const relationId = kind === 'user' ? record.user_id : record.device_id;
  return firstText(relationId, record.id, record.uuid);
}

function uniqueSoftruckVehicles(records: SoftruckRecord[]): SoftruckRecord[] {
  const byIdentity = new Map<string, SoftruckRecord>();
  const withoutIdentity: SoftruckRecord[] = [];
  for (const record of records) {
    const keys = [record.id, record.uuid, record.vehicle_id].map((value) => firstText(value)).filter(Boolean);
    const existingKey = keys.map((key) => byIdentity.has(key) ? key : '').find(Boolean);
    if (!keys.length) { withoutIdentity.push(record); continue; }
    const key = existingKey || keys[0];
    const existing = byIdentity.get(key);
    if (!existing) {
      byIdentity.set(key, record);
      for (const alias of keys) byIdentity.set(alias, record);
      continue;
    }
    // Mescla a cópia mais completa sem perder relações já obtidas em outra página.
    const merged = { ...existing, ...record, attributes: { ...asRecord(existing.attributes), ...asRecord(record.attributes) },
      relationships: { ...asRecord(existing.relationships), ...asRecord(record.relationships) } };
    for (const alias of keys) byIdentity.set(alias, merged);
    for (const [alias, value] of byIdentity) if (value === existing) byIdentity.set(alias, merged);
  }
  return [...new Set(byIdentity.values()), ...withoutIdentity];
}

function duplicatePlateKeys(records: SoftruckRecord[]): Set<string> {
  const byPlate = new Map<string, Set<string>>();
  for (const record of records) {
    const plate = softruckPlate(record);
    const id = softruckRecordKey(record);
    if (!plate || !id) continue;
    const ids = byPlate.get(plate) ?? new Set<string>();
    ids.add(id);
    byPlate.set(plate, ids);
  }
  return new Set([...byPlate.entries()].filter(([, ids]) => ids.size > 1).map(([plate]) => plate));
}

function uniqueResourceRecords(records: SoftruckRecord[]): SoftruckRecord[] {
  const byIdentity = new Map<string, SoftruckRecord>();
  const withoutIdentity: SoftruckRecord[] = [];
  for (const record of records) {
    const keys = [record.id, record.uuid, record.user_id, record.device_id]
      .map((value) => firstText(value)).filter(Boolean);
    if (!keys.length) { withoutIdentity.push(record); continue; }
    const existingKey = keys.find((key) => byIdentity.has(key));
    const existing = existingKey ? byIdentity.get(existingKey) : undefined;
    const merged = existing
      ? { ...existing, ...record, attributes: { ...asRecord(existing.attributes), ...asRecord(record.attributes) } }
      : record;
    for (const key of keys) byIdentity.set(key, merged);
    if (existing) {
      for (const [alias, value] of byIdentity) if (value === existing) byIdentity.set(alias, merged);
    }
  }
  return [...new Set(byIdentity.values()), ...withoutIdentity];
}

function softruckLabel(record: SoftruckRecord, fields: string[]): string {
  const attributes = asRecord(record.attributes);
  return firstText(...fields.map((field) => record[field]), ...fields.map((field) => attributes[field]));
}

const PAGE_SIZE = 50;

export function Associados() {

  const { profile } = useAuth();
  const role = profile?.role;
  const canCreate = role === 'operador' || role === 'supervisor' || role === 'diretoria' || role === 'administrador';
  const canEdit = role === 'supervisor' || role === 'diretoria' || role === 'administrador';
  const canDelete = role === 'diretoria' || role === 'administrador';
  const canSeeFinancial = role === 'diretoria' || role === 'administrador';

  const [data, setData] = useState<AssociadoWithRelations[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [expandedRows, setExpandedRows] = useState<Set<string>>(new Set());
  const [search, setSearch] = useState('');
  const [editing, setEditing] = useState<Associado | null>(null);
  const [creating, setCreating] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Associado | null>(null);
  const [form, setForm] = useState<Partial<Associado>>({});
  const [softruckVehicles, setSoftruckVehicles] = useState<SoftruckRecord[]>([]);
  const [softruckInactiveVehicles, setSoftruckInactiveVehicles] = useState<SoftruckRecord[]>([]);
  const [softruckInactiveCount, setSoftruckInactiveCount] = useState(0);
  const [softruckUnknownCount, setSoftruckUnknownCount] = useState(0);
  const [softruckVehicleTotal, setSoftruckVehicleTotal] = useState<number | null>(null);
  const [softruckVehicleRawTotal, setSoftruckVehicleRawTotal] = useState<number | null>(null);
  const [softruckDeviceTotal, setSoftruckDeviceTotal] = useState<number | null>(null);
  const [softruckDeviceActive, setSoftruckDeviceActive] = useState<number | null>(null);
  const [softruckUserTotal, setSoftruckUserTotal] = useState<number | null>(null);
  const [softruckUserActive, setSoftruckUserActive] = useState<number | null>(null);
  const [softruckActiveDeviceIds, setSoftruckActiveDeviceIds] = useState<Set<string>>(new Set());
  const [softruckActiveUserIds, setSoftruckActiveUserIds] = useState<Set<string>>(new Set());
  const [softruckRelationsReady, setSoftruckRelationsReady] = useState(false);
  const [softruckLinkSchemaReady, setSoftruckLinkSchemaReady] = useState(false);
  const [softruckDuplicatePlates, setSoftruckDuplicatePlates] = useState<string[]>([]);
  const [softruckLoading, setSoftruckLoading] = useState(false);
  const [softruckLoaded, setSoftruckLoaded] = useState(false);
  const [softruckError, setSoftruckError] = useState<string | null>(null);
  const [softruckSearch, setSoftruckSearch] = useState('');

  const canChangeForm = creating ? canCreate : canEdit;
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const loadData = useCallback(async () => {
    setLoading(true);
    setLoadError(null);
    try {
      const allAssociados: AssociadoWithRelations[] = [];
      let offset = 0;
      let hasMore = true;

      while (hasMore) {
        const { data: page, error } = await supabase
          .from('associados')
          .select(`
            *,
            rastreadores:rastreadores(
              id, imei, modelo, status, data_instalacao,
              veiculo:veiculos(id, placa, modelo, ano)
            ),
            veiculos:veiculos(
              id, placa, modelo, ano, id_externo, associado_id, rastreador_id, status,
              rastreador:rastreadores(id, imei, status)
            )
          `)
          .order('nome')
          .range(offset, offset + PAGE_SIZE - 1);

        if (error) throw error;
        if (!page || page.length === 0) { hasMore = false; break; }

        allAssociados.push(...(page as unknown as AssociadoWithRelations[]));

        if (page.length < PAGE_SIZE) { hasMore = false; }
        else { offset += PAGE_SIZE; }
      }


      if (mountedRef.current) {
        setData(allAssociados);
      }
    } catch (err) {
      if (mountedRef.current) {
        setLoadError(err instanceof Error ? err.message : 'Falha ao carregar associados.');
      }
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [role]);

  const loadSoftruckFleet = async () => {
    if (role !== 'administrador' && role !== 'diretoria') return;
    setSoftruckLoading(true);
    setSoftruckError(null);
    try {
      const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      if (sessionError || !token) throw new Error('Sessão inválida. Entre novamente para consultar a Softruck.');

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
      const fetchAllResource = async (resource: string) => {
        const all: SoftruckRecord[] = [];
        const signatures = new Set<string>();
        let reported: number | null = null;
        let page = 1;
        while (page <= 1000) {
          const response = await fetchResource(resource, page, undefined, 100);
          if (page === 1) reported = totalFrom(response);
          const rows = rowsFrom(response);
          if (!rows.length) break;
          const signature = rows.map(softruckRecordKey).filter(Boolean).join('|');
          if (signature && signatures.has(signature)) throw new Error('A Softruck repetiu uma página de ' + resource + '. Consulta interrompida para evitar totais incorretos.');
          if (signature) signatures.add(signature);
          all.push(...rows);
          if (rows.length < 100) break;
          page += 1;
        }
        if (page > 1000) throw new Error('A consulta de ' + resource + ' ultrapassou o limite de segurança.');
        return { records: uniqueResourceRecords(all), rawCount: all.length, reportedTotal: reported };
      };

      // As associações por veículo continuam paginadas para preservar todos os vínculos.
      const fetchAllAssociations = async (resource: string, vehicleId: string) => {
        const all: SoftruckRecord[] = [];
        const pageSignatures = new Set<string>();
        let page = 1;
        while (page <= 1000) {
          const response = await fetchResource(resource, page, vehicleId, 100);
          const rows = rowsFrom(response);
          if (!rows.length) break;
          const signature = rows.map((row) => firstText(row.id, row.uuid, row.device_id, row.user_id)).filter(Boolean).join('|');
          if (signature && pageSignatures.has(signature)) {
            throw new Error('A Softruck repetiu uma página de associações (' + resource + ') para o veículo ' + vehicleId + '. Consulta interrompida para evitar vínculos incompletos.');
          }
          if (signature) pageSignatures.add(signature);
          all.push(...rows);
          if (rows.length < 100) break;
          page += 1;
        }
        if (page > 1000) throw new Error('A consulta de associações (' + resource + ') ultrapassou o limite de segurança de 1.000 páginas.');
        return all;
      };

      // Busca paginada de toda a frota retornada pela API Softruck V5.
      const pageSize = 100;
      const firstResponse = await fetchResource('vehicles', 1, undefined, pageSize);
      const reportedTotal = totalFrom(firstResponse);
      const rawVehicles = [...rowsFrom(firstResponse)];
      const pageSignatures = new Set<string>();
      const firstSignature = rawVehicles.map(softruckId).filter(Boolean).join('|');
      if (firstSignature) pageSignatures.add(firstSignature);
      let page = 2;
      let lastPageSize = rawVehicles.length;
      // Continua até a última página efetivamente retornada. O count informado
      // não encerra a busca, pois páginas sobrepostas podem inflar a contagem.
      while (page <= 1000 && lastPageSize === pageSize) {
        const pageResponse = await fetchResource('vehicles', page, undefined, pageSize);
        const pageRows = rowsFrom(pageResponse);
        if (pageRows.length === 0) break;
        const signature = pageRows.map(softruckId).filter(Boolean).join('|');
        if (signature && pageSignatures.has(signature)) {
          throw new Error('A Softruck repetiu uma página inteira de veículos. Consulta interrompida para evitar importar uma frota incompleta.');
        }
        if (signature) pageSignatures.add(signature);
        rawVehicles.push(...pageRows);
        lastPageSize = pageRows.length;
        page += 1;
      }
      const vehicles = uniqueSoftruckVehicles(rawVehicles);
      const activeVehicles = vehicles.filter((vehicle) => softruckActiveState(vehicle) === true);
      const inactiveVehicles = vehicles.filter((vehicle) => softruckActiveState(vehicle) === false);
      const unknownVehicles = vehicles.filter((vehicle) => softruckActiveState(vehicle) === null);
      const inactiveCount = inactiveVehicles.length;
      const repeatedPlates = duplicatePlateKeys(activeVehicles);
      // Consulta também os cadastros gerais: o painel da Softruck contabiliza
      // dispositivos e usuários independentemente dos vínculos por veículo.
      const [deviceResult, userResult] = await Promise.all([
        fetchAllResource('devices'),
        fetchAllResource('users'),
      ]);
      const activeDeviceIds = deviceResult.records.filter((record) => softruckActiveState(record) === true).map(softruckRecordKey).filter(Boolean);
      const activeUserIds = userResult.records.filter((record) => softruckActiveState(record) === true).map(softruckRecordKey).filter(Boolean);
      const activeDeviceCount = activeDeviceIds.length;
      const activeUserCount = activeUserIds.length;
      const deviceUnknownCount = deviceResult.records.filter((record) => softruckActiveState(record) === null).length;
      const userUnknownCount = userResult.records.filter((record) => softruckActiveState(record) === null).length;
      if (deviceUnknownCount || userUnknownCount) {
        throw new Error('A Softruck retornou registros sem indicador de status em dispositivos (' + deviceUnknownCount + ') ou usuários (' + userUnknownCount + '). Totais ativos não serão presumidos.');
      }
      // Complementa os includes da listagem pelas duas rotas de associação V5 já validadas.
      // Limita a concorrência para não disparar centenas de requisições simultâneas.
      const associationBatchSize = 5;
      for (let start = 0; start < activeVehicles.length; start += associationBatchSize) {
        const batch = activeVehicles.slice(start, start + associationBatchSize);
        await Promise.all(batch.map(async (vehicle) => {
          const vehicleId = softruckId(vehicle);
          if (!vehicleId) return;
          const [devices, users] = await Promise.all([
            fetchAllAssociations('vehicle_devices', vehicleId),
            fetchAllAssociations('vehicle_users', vehicleId),
          ]);
          if (devices.length) vehicle.__devices = devices;
          if (users.length) vehicle.__users = users;
        }));
      }

      const { error: linkSchemaError } = await supabase.from('softruck_vehicle_links').select('id').limit(1);
      const linkSchemaReady = !linkSchemaError;
      const totalCount = vehicles.length;
      // Preserva a resposta bruta e todos os estados; somente registros explicitamente ativos
      // ficam disponíveis para importação. IDs repetidos são consolidados; placas ambíguas são sinalizadas.
      const snapshot = {
        vehicles, activeVehicles, inactiveVehicles, unknownVehicles,
        count: totalCount, reportedTotal, activeCount: activeVehicles.length, inactiveCount,
        unknownCount: unknownVehicles.length, rawCount: rawVehicles.length,
        devicesReportedTotal: deviceResult.reportedTotal,
        devicesRawCount: deviceResult.rawCount, devicesCount: deviceResult.records.length,
        devicesActiveCount: activeDeviceCount, devicesActiveIds: activeDeviceIds,
        usersReportedTotal: userResult.reportedTotal,
        usersRawCount: userResult.rawCount, usersCount: userResult.records.length,
        usersActiveCount: activeUserCount, usersActiveIds: activeUserIds,
        duplicatePlates: [...repeatedPlates],
      };
      const { error: cacheError } = await supabase.from('softruck_fleet_cache').upsert({
        cache_key: 'full_fleet', payload: snapshot, updated_at: new Date().toISOString(),
      }, { onConflict: 'cache_key' });
      if (cacheError) throw new Error('Consulta feita, mas falhou ao salvar a frota: ' + cacheError.message);
      setSoftruckVehicles(activeVehicles);
      setSoftruckInactiveVehicles(inactiveVehicles);
      setSoftruckInactiveCount(inactiveCount);
      setSoftruckUnknownCount(unknownVehicles.length);
      setSoftruckVehicleTotal(totalCount);
      setSoftruckVehicleRawTotal(rawVehicles.length);
      setSoftruckDeviceTotal(deviceResult.reportedTotal ?? deviceResult.records.length);
      setSoftruckDeviceActive(activeDeviceCount);
      setSoftruckUserTotal(userResult.reportedTotal ?? userResult.records.length);
      setSoftruckUserActive(activeUserCount);
      setSoftruckActiveDeviceIds(new Set(activeDeviceIds));
      setSoftruckActiveUserIds(new Set(activeUserIds));
      setSoftruckRelationsReady(true);
      setSoftruckLinkSchemaReady(linkSchemaReady);
      setSoftruckDuplicatePlates([...repeatedPlates]);
      setSoftruckLoaded(true);
      toast.success('Softruck consultada: ' + activeVehicles.length + ' veículos ativos, ' + activeDeviceCount + ' dispositivos ativos e ' + activeUserCount + ' usuários ativos.');
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Falha ao consultar a Softruck.';
      setSoftruckError(message);
      toast.error(message);
    } finally {
      setSoftruckLoading(false);
    }
  };


  const importSoftruckData = async () => {
    if (role !== 'administrador' && role !== 'diretoria') return;
    if (!softruckVehicles.length && !softruckInactiveVehicles.length) return;
    if (!softruckRelationsReady) {
      toast.error('Atualize a consulta Softruck antes de importar: o cache não contém os vínculos completos de usuários e dispositivos.');
      return;
    }
    if (!softruckLinkSchemaReady) {
      toast.error('Importação bloqueada: a estrutura de vínculos Softruck ainda não foi aplicada ao banco.');
      return;
    }
    setSoftruckLoading(true);
    let associatesCreated = 0;
    let associatesSkippedAmbiguous = 0;
    let trackersCreated = 0;
    let vehiclesCreated = 0;
    let vehiclesDeactivated = 0;
    let linksUpdated = 0;
    let skipped = 0;
    let skippedAmbiguousPlates = 0;
    try {
      // Carrega os cadastros existentes uma única vez. As comparações normalizadas
      // evitam duplicidade por máscara de CPF, caixa do e-mail ou formatação da placa/IMEI.
      const [
        { data: existingAssociates, error: associatesError },
        { data: existingTrackers, error: trackersError },
        { data: existingVehicles, error: vehiclesError },
      ] = await Promise.all([
        supabase.from('associados').select('id, nome, cpf_cnpj, email'),
        supabase.from('rastreadores').select('id, imei, modelo, veiculo_placa, veiculo_modelo, veiculo_cor'),
        supabase.from('veiculos').select('id, placa, id_externo, modelo, ano, status'),
      ]);
      if (associatesError) throw associatesError;
      if (trackersError) throw trackersError;
      if (vehiclesError) throw vehiclesError;

      const associateCache = existingAssociates ?? [];
      const trackerCache = existingTrackers ?? [];
      const vehicleCache = existingVehicles ?? [];

      // Desativar somente registros já existentes que correspondam a veículos
      // explicitamente desativados na Softruck. Nunca criar registros históricos.
      for (const inactiveSource of softruckInactiveVehicles) {
        const externalId = softruckId(inactiveSource);
        const inactivePlate = softruckPlate(inactiveSource);
        if (!externalId && !inactivePlate) continue;
        const externalMatches = externalId
          ? vehicleCache.filter((item) => String(item.id_externo ?? '') === externalId)
          : [];
        const matches = externalMatches.length
          ? externalMatches
          : vehicleCache.filter((item) => normalizeIdentity(item.placa) === normalizeIdentity(inactivePlate));
        if (matches.length > 1) {
          throw new Error('Mais de um veículo do MovSat corresponde ao registro desativado da Softruck: ' + (inactivePlate || externalId));
        }
        const existingVehicle = matches[0];
        if (existingVehicle && existingVehicle.status !== 'inativo') {
          const { error } = await supabase.from('veiculos').update({ status: 'inativo' }).eq('id', existingVehicle.id);
          if (error) throw error;
          existingVehicle.status = 'inativo';
          vehiclesDeactivated += 1;
        }
      }

      for (const sourceVehicle of softruckVehicles) {
        const attrs = asRecord(sourceVehicle.attributes);
        const plate = softruckPlate(sourceVehicle);
        const plateKey = normalizeIdentity(plate);
        if (plateKey && softruckDuplicatePlates.includes(plateKey)) {
          skippedAmbiguousPlates += 1;
          continue;
        }
        const externalVehicleId = softruckId(sourceVehicle);
        const model = firstText(attrs.model_name, attrs.model, attrs.vehicle_model, sourceVehicle.model_name, sourceVehicle.model, sourceVehicle.vehicle_model, attrs.name);
        const brand = firstText(attrs.brand_name, attrs.brand, sourceVehicle.brand_name, sourceVehicle.brand);
        const yearText = firstText(attrs.year, attrs.model_year, attrs.fabrication_year, sourceVehicle.year);
        const color = firstText(attrs.color, sourceVehicle.color);
        const sourceUserRows = relationRows(sourceVehicle, ['__users', 'users', 'user', 'owners']);
        const userRows = sourceUserRows.filter((row) => {
          const nested = relationRows(row, ['user', 'owner', 'person', 'customer'])[0] ?? row;
          const id = softruckRelationId(nested, 'user') || softruckRelationId(row, 'user');
          return id ? softruckActiveUserIds.has(id) : softruckActiveState(nested) === true;
        });
        const userLinks: Array<{ externalId: string; associadoId: string | null; source: SoftruckRecord }> = [];
        let associadoId: string | null = null;
        // Um veículo pode ter vários usuários. Importa todos e mantém o primeiro
        // vínculo válido no campo principal do veículo (a tabela atual aceita um associado).
        const usersToImport = userRows.length
          ? userRows
          : sourceUserRows.length
            ? []
            : [{
                name: firstText(attrs.user_names, sourceVehicle.user_names, sourceVehicle.user_name, sourceVehicle.owner_name),
              }];
        for (const userRow of usersToImport) {
          const nestedUser = relationRows(userRow, ['user', 'owner', 'person', 'customer'])[0] ?? userRow;
          const userAttrs = asRecord(nestedUser.attributes);
          const userName = firstText(userAttrs.name, userAttrs.full_name, userAttrs.display_name, userAttrs.username, nestedUser.name, nestedUser.full_name, nestedUser.display_name, nestedUser.username);
          const userCpf = firstText(userAttrs.cpf, userAttrs.cnpj, userAttrs.document_number, nestedUser.cpf, nestedUser.cnpj, nestedUser.document_number);
          const userEmail = usableEmail(firstText(userAttrs.email, nestedUser.email));
          const userPhone = firstText(userAttrs.phone1, userAttrs.phone, userAttrs.mobile, nestedUser.phone1, nestedUser.phone, nestedUser.mobile);
          const externalUserId = softruckRelationId(nestedUser, 'user') || softruckRelationId(userRow, 'user');
          if (!userName) {
            if (externalUserId) userLinks.push({ externalId: externalUserId, associadoId: null, source: nestedUser });
            continue;
          }

          const cpfKey = normalizeDocument(userCpf);
          const emailKey = usableEmail(userEmail);
          const nameKey = normalizeIdentity(userName);
          let matches = cpfKey
            ? associateCache.filter((item) => normalizeDocument(item.cpf_cnpj) === cpfKey)
            : emailKey
              ? associateCache.filter((item) => usableEmail(item.email) === emailKey)
              : associateCache.filter((item) => normalizeIdentity(item.nome) === nameKey);
          if (cpfKey && matches.length === 0 && emailKey) {
            matches = associateCache.filter((item) => usableEmail(item.email) === emailKey && !normalizeDocument(item.cpf_cnpj));
          }
          if (matches.length > 1) {
            associatesSkippedAmbiguous += 1;
            if (externalUserId) userLinks.push({ externalId: externalUserId, associadoId: null, source: nestedUser });
            continue;
          }
          let currentAssociateId: string | null = null;
          if (matches.length === 1) {
            const existingAssoc = matches[0];
            currentAssociateId = existingAssoc.id;
            const updates: Record<string, unknown> = {};
            if (userCpf && !normalizeDocument(existingAssoc.cpf_cnpj)) updates.cpf_cnpj = userCpf;
            if (userEmail && !usableEmail(existingAssoc.email)) updates.email = userEmail;
            if (userPhone) updates.telefone = userPhone;
            if (Object.keys(updates).length) {
              const { error } = await supabase.from('associados').update(updates).eq('id', currentAssociateId);
              if (error) throw error;
              Object.assign(existingAssoc, updates);
            }
          } else if (cpfKey || emailKey || nameKey) {
            const { data: insertedAssoc, error } = await supabase.from('associados').insert({
              nome: userName, cpf_cnpj: userCpf || null, email: userEmail || null, telefone: userPhone || null,
            }).select('id').single();
            if (error) throw error;
            currentAssociateId = insertedAssoc.id;
            associateCache.push({ id: currentAssociateId, nome: userName, cpf_cnpj: userCpf || null, email: userEmail || null });
            associatesCreated += 1;
          }
          if (externalUserId) userLinks.push({ externalId: externalUserId, associadoId: currentAssociateId, source: nestedUser });
          if (!associadoId && currentAssociateId) associadoId = currentAssociateId;
        }

        const sourceDeviceRows = relationRows(sourceVehicle, ['__devices', 'devices', 'device']);
        const deviceRows = sourceDeviceRows.filter((row) => {
          const nested = relationRows(row, ['device', 'tracker'])[0] ?? row;
          const id = softruckRelationId(nested, 'device') || softruckRelationId(row, 'device');
          return id ? softruckActiveDeviceIds.has(id) : softruckActiveState(nested) === true;
        });
        const deviceLinks: Array<{ externalId: string; rastreadorId: string | null; source: SoftruckRecord }> = [];
        let rastreadorId: string | null = null;
        const devicesToImport = deviceRows.length
          ? deviceRows
          : sourceDeviceRows.length
            ? []
            : [{
                imei: firstText(attrs.imei, sourceVehicle.imei, sourceVehicle.serial, sourceVehicle.identifier),
              }];
        for (const deviceRow of devicesToImport) {
          const nestedDevice = relationRows(deviceRow, ['device', 'tracker'])[0] ?? deviceRow;
          const deviceAttrs = asRecord(nestedDevice.attributes);
          const imei = firstText(deviceAttrs.imei, deviceAttrs.serial, nestedDevice.imei, nestedDevice.serial, nestedDevice.identifier, nestedDevice.code);
          const externalDeviceId = softruckRelationId(nestedDevice, 'device') || softruckRelationId(deviceRow, 'device');
          const imeiKey = normalizeIdentity(imei);
          if (!imeiKey) {
            if (externalDeviceId) deviceLinks.push({ externalId: externalDeviceId, rastreadorId: null, source: nestedDevice });
            continue;
          }
          const trackerModel = firstText(deviceAttrs.name, deviceAttrs.model, nestedDevice.name, nestedDevice.model, nestedDevice.code);
          const trackerMatches = trackerCache.filter((item) => normalizeIdentity(item.imei) === imeiKey);
          if (trackerMatches.length > 1) throw new Error('Mais de um rastreador possui o mesmo IMEI normalizado: ' + imei);
          const existingTracker = trackerMatches[0];
          const trackerPayload: Record<string, unknown> = {
            imei,
            modelo: trackerModel || existingTracker?.modelo || 'Não informado',
            veiculo_placa: plate || existingTracker?.veiculo_placa || null,
            veiculo_modelo: [brand, model].filter(Boolean).join(' ') || existingTracker?.veiculo_modelo || null,
            veiculo_cor: color || existingTracker?.veiculo_cor || null,
            ...(associadoId ? { associado_id: associadoId } : {}),
          };
          let currentTrackerId: string;
          if (existingTracker) {
            currentTrackerId = existingTracker.id;
            const { error } = await supabase.from('rastreadores').update(trackerPayload).eq('id', currentTrackerId);
            if (error) throw error;
          } else {
            const { data: insertedTracker, error } = await supabase.from('rastreadores').insert(trackerPayload).select('id').single();
            if (error) throw error;
            currentTrackerId = insertedTracker.id;
            trackerCache.push({ id: currentTrackerId, imei });
            trackersCreated += 1;
          }
          if (externalDeviceId) deviceLinks.push({ externalId: externalDeviceId, rastreadorId: currentTrackerId, source: nestedDevice });
          if (!rastreadorId) rastreadorId = currentTrackerId;
        }

        if (plate) {
          const externalIdMatches = externalVehicleId
            ? vehicleCache.filter((item) => String(item.id_externo ?? '') === externalVehicleId)
            : [];
          const vehicleMatches = externalIdMatches.length
            ? externalIdMatches
            : vehicleCache.filter((item) => normalizeIdentity(item.placa) === plateKey);
          if (vehicleMatches.length > 1) throw new Error('Mais de um veículo existente corresponde à placa/ID Softruck: ' + plate);
          const normalizedYear = Number(yearText);
          const validYear = Number.isInteger(normalizedYear) && normalizedYear >= 1900 && normalizedYear <= 2100;
          const existingVehicle = vehicleMatches[0];
          const resolvedYear = validYear ? normalizedYear : (existingVehicle?.ano ?? null);
          const vehiclePayload: Record<string, unknown> = {
            placa: plate,
            modelo: [brand, model].filter(Boolean).join(' ') || existingVehicle?.modelo || 'Não informado',
            ano: resolvedYear,
            status: 'ativo',
            ...(externalVehicleId ? { id_externo: externalVehicleId } : {}),
            ...(associadoId ? { associado_id: associadoId } : {}),
            ...(rastreadorId ? { rastreador_id: rastreadorId } : {}),
          };
          let localVehicleId: string;
          if (existingVehicle) {
            localVehicleId = existingVehicle.id;
            const { error } = await supabase.from('veiculos').update(vehiclePayload).eq('id', localVehicleId);
            if (error) throw error;
            Object.assign(existingVehicle, vehiclePayload);
            linksUpdated += 1;
          } else {
            const { data: insertedVehicle, error } = await supabase.from('veiculos').insert(vehiclePayload).select('id').single();
            if (error) throw error;
            localVehicleId = insertedVehicle.id;
            vehicleCache.push({ id: localVehicleId, placa: plate, id_externo: externalVehicleId || null });
            vehiclesCreated += 1;
          }

          // Guarda todos os vínculos da Softruck em estrutura N:N; as colunas legadas
          // continuam recebendo o primeiro vínculo como atalho para telas antigas.
          const associationLinks = [
            ...userLinks.map((link) => ({
              vehicle_id: localVehicleId, association_type: 'user', external_id: link.externalId,
              associado_id: link.associadoId, rastreador_id: null, is_active: true, source_payload: { id: link.source.id, uuid: link.source.uuid, type: link.source.type },
            })),
            ...deviceLinks.map((link) => ({
              vehicle_id: localVehicleId, association_type: 'device', external_id: link.externalId,
              associado_id: null, rastreador_id: link.rastreadorId, is_active: true, source_payload: { id: link.source.id, uuid: link.source.uuid, type: link.source.type },
            })),
          ];
          if (associationLinks.length) {
            const { error } = await supabase.from('softruck_vehicle_links').upsert(associationLinks, {
              onConflict: 'vehicle_id,association_type,external_id',
            });
            if (error) throw new Error('Falha ao salvar vínculos completos da Softruck: ' + error.message);
          }
        } else {
          skipped += 1;
        }
      }
      toast.success('Dados aproveitados no MovSat: ' + associatesCreated + ' associados, ' + trackersCreated + ' rastreadores, ' + vehiclesCreated + ' veículos novos, ' + vehiclesDeactivated + ' veículos desativados e ' + linksUpdated + ' vínculos atualizados. ' + associatesSkippedAmbiguous + ' associados ambíguos não foram vinculados. ' + skippedAmbiguousPlates + ' veículos com placa ambígua foram ignorados. ' + skipped + ' veículos sem placa foram ignorados.');
      await loadData();
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Falha ao aproveitar os dados da Softruck.';
      setSoftruckError('Falha ao aproveitar os dados: ' + message);
      toast.error('Falha ao aproveitar dados da Softruck: ' + message);
    } finally {
      setSoftruckLoading(false);
    }
  };

  useEffect(() => { void loadData(); }, [loadData]);

  useEffect(() => {
    if (role !== 'administrador' && role !== 'diretoria') return;
    let active = true;
    void (async () => {
      const { data: cached, error } = await supabase.from('softruck_fleet_cache')
        .select('payload').eq('cache_key', 'full_fleet').maybeSingle();
      if (!active || error || !cached?.payload) return;
      const snapshot = asRecord(cached.payload);
      const { error: linkSchemaError } = await supabase.from('softruck_vehicle_links').select('id').limit(1);
      if (!active) return;
      setSoftruckLinkSchemaReady(!linkSchemaError);
      const cachedVehicles = uniqueSoftruckVehicles((Array.isArray(snapshot.vehicles) ? snapshot.vehicles : []).map(asRecord));
      const activeVehicles = cachedVehicles.filter((vehicle) => softruckActiveState(vehicle) === true);
      const inactiveVehicles = cachedVehicles.filter((vehicle) => softruckActiveState(vehicle) === false);
      const unknownVehicles = cachedVehicles.filter((vehicle) => softruckActiveState(vehicle) === null);
      const duplicatePlates = duplicatePlateKeys(activeVehicles);
      setSoftruckVehicles(activeVehicles);
      setSoftruckInactiveVehicles(inactiveVehicles);
      setSoftruckInactiveCount(inactiveVehicles.length);
      setSoftruckUnknownCount(unknownVehicles.length);
      setSoftruckVehicleTotal(cachedVehicles.length);
      setSoftruckVehicleRawTotal(typeof snapshot.rawCount === 'number' ? snapshot.rawCount : cachedVehicles.length);
      setSoftruckDeviceTotal(typeof snapshot.devicesReportedTotal === 'number' ? snapshot.devicesReportedTotal : typeof snapshot.devicesCount === 'number' ? snapshot.devicesCount : null);
      setSoftruckDeviceActive(typeof snapshot.devicesActiveCount === 'number' ? snapshot.devicesActiveCount : null);
      setSoftruckUserTotal(typeof snapshot.usersReportedTotal === 'number' ? snapshot.usersReportedTotal : typeof snapshot.usersCount === 'number' ? snapshot.usersCount : null);
      setSoftruckUserActive(typeof snapshot.usersActiveCount === 'number' ? snapshot.usersActiveCount : null);
      const hasCachedRelations = Array.isArray(snapshot.devicesActiveIds) && Array.isArray(snapshot.usersActiveIds);
      setSoftruckActiveDeviceIds(new Set((Array.isArray(snapshot.devicesActiveIds) ? snapshot.devicesActiveIds : []).filter((id): id is string => typeof id === 'string')));
      setSoftruckActiveUserIds(new Set((Array.isArray(snapshot.usersActiveIds) ? snapshot.usersActiveIds : []).filter((id): id is string => typeof id === 'string')));
      setSoftruckRelationsReady(hasCachedRelations);
      setSoftruckDuplicatePlates([...duplicatePlates]);
      setSoftruckLoaded(true);
    })();
    return () => { active = false; };
  }, [role]);

  const toggleRow = (id: string) => {
    setExpandedRows((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });  };

  const openCreate = () => {
    setForm({
      plano: 'Basico',
      status_pagamento: 'em_dia',
      status_equipamento: 'sem_equipamento',
      valor_mensalidade: 0,
      data_cadastro: new Date().toISOString().slice(0, 10),
    });
    setCreating(true);
    setEditing(null);
  };

  const openEdit = (row: AssociadoWithRelations) => {
    const { rastreadores: _r, veiculos: _v, ...rest } = row;
    void _r; void _v;
    setForm(rest);
    setEditing(rest);
    setCreating(false);
  };

  const closeDrawer = () => {
    setCreating(false);
    setEditing(null);
    setForm({});
  };

  const handleSave = async () => {
    if (editing && !canEdit) {
      toast.error('Seu perfil não pode editar associados');
      return;
    }
    if (creating && !canCreate) {
      toast.error('Seu perfil não pode criar associados');
      return;
    }

    const nome = form.nome?.trim() ?? '';
    if (!nome) {
      toast.error('Nome é obrigatório');
      return;
    }

    const cpfCnpj = form.cpf_cnpj?.trim() ?? '';
    if (cpfCnpj) {
      const digits = cpfCnpj.replace(/\D/g, '');
      if (digits.length !== 11 && digits.length !== 14) {
        toast.error('CPF/CNPJ inválido');
        return;
      }
    }

    const email = form.email?.trim() ?? '';
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      toast.error('E-mail inválido');
      return;
    }

    const mensalidade = Number(form.valor_mensalidade ?? 0);
    if (!Number.isFinite(mensalidade) || mensalidade < 0) {
      toast.error('Mensalidade inválida');
      return;
    }

    const payload: Record<string, unknown> = {
      ...form,
      nome,
      cpf_cnpj: cpfCnpj || null,
      email: email || null,
      valor_mensalidade: mensalidade,
    };
    delete payload.id;
    delete payload.created_at;
    delete payload.updated_at;
    Object.keys(payload).forEach((k) => { if (payload[k] === '') payload[k] = null; });
    if (payload.valor_mensalidade != null) payload.valor_mensalidade = Number(payload.valor_mensalidade);

    const { error } = editing
      ? await supabase.from('associados').update(payload).eq('id', editing.id)
      : await supabase.from('associados').insert(payload);

    if (error) { toast.error(friendlyError(error, 'associados')); return; }
    toast.success(editing ? 'Associado atualizado com sucesso' : 'Associado criado com sucesso');
    closeDrawer();
    loadData();
  };

  const handleDelete = async () => {
    if (!canDelete) {
      toast.error('Seu perfil não pode excluir associados');
      setDeleteTarget(null);
      return;
    }
    if (!deleteTarget) return;
    const { error } = await supabase.from('associados').delete().eq('id', deleteTarget.id);
    if (error) { toast.error(friendlyError(error, 'associados')); return; }
    toast.success('Associado excluído com sucesso');
    setDeleteTarget(null);
    loadData();
  };

  const filtered = search
    ? data.filter((r) => {
        const q = search.toLowerCase();
        return (
          r.nome.toLowerCase().includes(q) ||
          (r.cpf_cnpj ?? '').toLowerCase().includes(q) ||
          (r.telefone ?? '').toLowerCase().includes(q) ||
          (r.email ?? '').toLowerCase().includes(q) ||
          (r.cidade ?? '').toLowerCase().includes(q) ||
          r.rastreadores.some((rt) => rt.imei.toLowerCase().includes(q)) ||
          r.veiculos.some((v) => v.placa.toLowerCase().includes(q))
        );
      })
    : data;

  const equipIcon = (status: string) => {
    if (status === 'ok') return <CheckCircle2 className="w-4 h-4 text-emerald-500" />;
    if (status === 'com_problema') return <AlertTriangle className="w-4 h-4 text-amber-500" />;
    return <XCircle className="w-4 h-4 text-slate-400" />;
  };

  if (loading) return <LoadingSpinner />;

  return (
    <div>
      <PageHeader
        title="Associados"
        subtitle={`${data.length} associados cadastrados${search ? ` • ${filtered.length} na busca` : ''}`}
        action={canCreate ? <Button onClick={openCreate}><Plus className="w-4 h-4" /> Novo Associado</Button> : undefined}
      />


      {(role === 'administrador' || role === 'diretoria') && (
        <section className="mb-6 rounded-xl border border-slate-200 bg-white p-5 dark:border-slate-700 dark:bg-slate-900">
          <div className="mb-4 flex flex-wrap items-start justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-sm font-semibold uppercase tracking-wide text-slate-500">Integração Softruck</h2>
                <Badge color="green">frota completa</Badge>
              </div>
              <p className="mt-1 text-sm text-slate-500">Consulte os veículos e aproveite os usuários, rastreadores e IMEIs retornados para criar ou atualizar os vínculos correspondentes no MovSat.</p>
            </div>
            <Button variant="secondary" onClick={loadSoftruckFleet} disabled={softruckLoading}>
              {softruckLoading ? 'Consultando Softruck…' : softruckLoaded ? 'Atualizar dados Softruck' : 'Consultar Softruck'}
            </Button>
          </div>
          {softruckError && <p className="mb-3 text-sm text-red-600">{softruckError}</p>}
          {softruckLoading && <p className="mb-3 text-sm text-slate-500">Consultando todas as páginas da frota Softruck…</p>}
          {softruckLoaded && (
            <>
              <div className="mb-4 grid grid-cols-1 gap-3 md:grid-cols-3">
                <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-800">
                  <p className="text-xs text-slate-500">Veículos ativos confirmados / total único</p>
                  <p className="mt-1 text-xl font-semibold">{softruckVehicles.length.toLocaleString('pt-BR')} / {(softruckVehicleTotal ?? 0).toLocaleString('pt-BR')}</p>
                  <p className="mt-1 text-xs text-slate-500">{softruckInactiveCount.toLocaleString('pt-BR')} desativados; {softruckUnknownCount.toLocaleString('pt-BR')} sem status. Brutos recebidos: {(softruckVehicleRawTotal ?? 0).toLocaleString('pt-BR')}.</p>
                </div>
                <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-800">
                  <p className="text-xs text-slate-500">Dispositivos ativos / total</p>
                  <p className="mt-1 text-xl font-semibold">{softruckDeviceActive == null ? '—' : softruckDeviceActive.toLocaleString('pt-BR')} / {softruckDeviceTotal == null ? '—' : softruckDeviceTotal.toLocaleString('pt-BR')}</p>
                </div>
                <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-800">
                  <p className="text-xs text-slate-500">Usuários ativos / total</p>
                  <p className="mt-1 text-xl font-semibold">{softruckUserActive == null ? '—' : softruckUserActive.toLocaleString('pt-BR')} / {softruckUserTotal == null ? '—' : softruckUserTotal.toLocaleString('pt-BR')}</p>
                </div>
              </div>
              {(softruckUnknownCount > 0 || softruckDuplicatePlates.length > 0) && (
                <div className="mb-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-200">
                  {softruckUnknownCount > 0 && <p>{softruckUnknownCount} veículos sem status explícito; não serão importados.</p>}
                  {softruckDuplicatePlates.length > 0 && <p>{softruckDuplicatePlates.length} placas vinculadas a IDs distintos; somente esses registros serão ignorados para evitar mesclagem indevida.</p>}
                </div>
              )}
              {!softruckRelationsReady && <p className="mb-3 text-sm text-amber-700 dark:text-amber-300">Este cache é anterior à consulta completa de dispositivos e usuários. Atualize a consulta antes de importar.</p>}
              {!softruckLinkSchemaReady && <p className="mb-3 text-sm text-amber-700 dark:text-amber-300">A estrutura de múltiplos vínculos ainda não está aplicada no banco. A importação permanece bloqueada para evitar gravação parcial.</p>}
              <div className="mb-3 flex flex-wrap items-center gap-2">
                <Button variant="primary" onClick={importSoftruckData} disabled={softruckLoading || !softruckRelationsReady || !softruckLinkSchemaReady}>Aproveitar dados no MovSat</Button>
                <span className="text-xs text-slate-500">Usa somente a frota completa consultada.</span>
              </div>
              <div className="mb-3 max-w-sm">
                <input className="input" value={softruckSearch} onChange={(event) => setSoftruckSearch(event.target.value)} placeholder="Buscar placa, modelo ou titular na Softruck..." />
              </div>
              <div className="max-h-[520px] overflow-auto rounded-lg border border-slate-200 dark:border-slate-700">
                <table className="w-full text-left text-sm">
                  <thead className="sticky top-0 bg-slate-50 text-xs uppercase tracking-wide text-slate-500 dark:bg-slate-800">
                    <tr>
                      <th className="px-3 py-3">Placa</th>
                      <th className="px-3 py-3">Veículo</th>
                      <th className="px-3 py-3">Dispositivo</th>
                      <th className="px-3 py-3">Titular / vínculo</th>
                    </tr>
                  </thead>
                  <tbody>
                    {softruckVehicles
                      .filter((vehicle) => {
                        const plate = softruckPlate(vehicle);
                        const model = softruckLabel(vehicle, ['model_name', 'model', 'vehicle_model', 'name', 'description']);
                        const holder = softruckLabel(vehicle, ['user_names']) || relationRows(vehicle, ['__users', 'users', 'user', 'owners']).map((user) => softruckLabel(user, ['name', 'full_name', 'display_name', 'username'])).join(' ');
                        const query = softruckSearch.trim().toLowerCase();
                        return !query || [plate, model, holder].join(' ').toLowerCase().includes(query);
                      })
                      .map((vehicle, index) => {
                        const plate = softruckPlate(vehicle);
                        const vehicleId = softruckId(vehicle);
                        const embeddedDevices = relationRows(vehicle, ['__devices', 'devices', 'device']);
                        const embeddedUsers = relationRows(vehicle, ['__users', 'users', 'user', 'owners']);
                        const deviceId = firstText(vehicle.device_id, vehicle.deviceId, vehicle.main_device_id);
                        const userId = firstText(vehicle.user_id, vehicle.userId, vehicle.owner_id);
                        const linkedDevice = embeddedDevices[0];
                        const linkedUser = embeddedUsers.length ? embeddedUsers[embeddedUsers.length - 1] : null;
                        const tracker = linkedDevice ? softruckLabel(linkedDevice, ['imei', 'serial', 'identifier', 'code', 'name', 'device_id']) : firstText(vehicle.imei, vehicle.serial, vehicle.identifier);
                        const holder = linkedUser ? softruckLabel(linkedUser, ['name', 'full_name', 'display_name', 'username']) : softruckLabel(vehicle, ['user_names', 'user_name', 'owner_name', 'holder_name']);
                        const enterprise = softruckLabel(vehicle, ['enterprise_name', 'enterprise', 'company_name', 'company']);
                        return (
                          <tr key={vehicleId || (plate + '-' + index)} className="border-t border-slate-100 dark:border-slate-800">
                            <td className="px-3 py-3 font-mono font-semibold">{plate || 'Placa não retornada'}</td>
                            <td className="px-3 py-3">
                              <div className="font-medium">{[softruckLabel(vehicle, ['brand_name', 'brand', 'assembler', 'manufacturer']), softruckLabel(vehicle, ['model_name', 'model', 'vehicle_model', 'name'])].filter(Boolean).join(' ') || 'Não informado'}</div>
                              <div className="mt-1 text-xs text-slate-500">{[softruckLabel(vehicle, ['year', 'model_year', 'fabrication_year']), softruckLabel(vehicle, ['type_name', 'type', 'category']), softruckLabel(vehicle, ['color'])].filter(Boolean).join(' • ')}</div>
                              <div className="mt-1 text-xs text-slate-500">Chassi/VIN: {softruckLabel(vehicle, ['vin', 'chassi', 'chassis']) || '—'} · Código: {softruckLabel(vehicle, ['code', 'reference_code', 'registration_number']) || '—'}</div>
                            </td>
                            <td className="px-3 py-3">
                              <div className="font-mono text-xs">{tracker || 'Vínculo não retornado pela API'}</div>
                              {linkedDevice && <div className="mt-1 text-xs text-slate-500">{softruckLabel(linkedDevice, ['name', 'code', 'batch'])}</div>}
                            </td>
                            <td className="px-3 py-3">
                              <div className="text-xs text-slate-500">Último usuário vinculado na Softruck</div>
                              <div>{holder || 'Usuário não retornado pela API'}</div>
                              {enterprise && <div className="mt-1 text-xs text-slate-500">Empresa/frota: {enterprise}</div>}
                              {linkedUser && <div className="mt-1 text-xs text-slate-500">{[softruckLabel(linkedUser, ['cpf', 'document_number']), softruckLabel(linkedUser, ['email', 'phone1'])].filter(Boolean).join(' • ')}</div>}
                            </td>
                          </tr>
                        );
                      })}
                    {softruckVehicles.length === 0 && <tr><td colSpan={4} className="px-3 py-8 text-center text-slate-500">A API não retornou veículos.</td></tr>}
                  </tbody>
                </table>
              </div>
              <p className="mt-2 text-xs text-slate-500">A importação considera somente veículos ativos com placa. Veículos desativados permanecem no cache histórico e não são apagados do MovSat. O ID externo da Softruck é a chave principal para evitar duplicidade.</p>
            </>
          )}
        </section>
      )}

      {loadError && (
        <div className="mb-4 rounded-lg border border-red-200 bg-red-50 p-4 dark:border-red-800 dark:bg-red-900/20">          <p className="text-sm text-red-700 dark:text-red-400">{loadError}</p>
          <Button variant="secondary" className="mt-2" onClick={loadData}>Tentar novamente</Button>
        </div>
      )}

      <div className="mb-4 relative max-w-xs">
        <input
          type="text"
          placeholder="Buscar por nome, CPF, IMEI, placa..."
          value={search}
          onChange={(e) => setSearch(e.target.value)}
          className="input"
        />
      </div>

      <div className="card overflow-hidden">
        <div className="overflow-x-auto">
          <table className="min-w-[1450px] w-full table-fixed text-sm">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-800/30">
                <th className="text-left px-3 py-3 text-xs font-semibold text-slate-500 uppercase tracking-wide w-8"></th>
                <th className="text-left px-4 py-3 text-xs font-semibold text-slate-500 uppercase tracking-wide w-[240px]">Nome</th>
                <th className="text-left px-4 py-3 text-xs font-semibold text-slate-500 uppercase tracking-wide w-[190px]">CPF/CNPJ</th>
                <th className="text-left px-4 py-3 text-xs font-semibold text-slate-500 uppercase tracking-wide w-[150px]">Telefone</th>
                <th className="text-left px-4 py-3 text-xs font-semibold text-slate-500 uppercase tracking-wide w-[180px]">Cidade</th>
                <th className="text-left px-4 py-3 text-xs font-semibold text-slate-500 uppercase tracking-wide w-[140px]">Plano</th>
                <th className="text-left px-4 py-3 text-xs font-semibold text-slate-500 uppercase tracking-wide w-[220px]">Veículos</th>
                <th className="text-left px-4 py-3 text-xs font-semibold text-slate-500 uppercase tracking-wide w-[220px]">Rastreadores</th>
                <th className="text-left px-4 py-3 text-xs font-semibold text-slate-500 uppercase tracking-wide w-[100px]">Equip.</th>
                <th className="text-left px-4 py-3 text-xs font-semibold text-slate-500 uppercase tracking-wide w-[150px]">Pagamento</th>
                <th className="text-right px-4 py-3 text-xs font-semibold text-slate-500 uppercase tracking-wide w-20"></th>
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={11} className="py-12 text-center text-slate-400">
                    {search ? 'Nenhum resultado para a busca.' : 'Nenhum associado cadastrado.'}
                  </td>
                </tr>
              ) : (
                filtered.map((row) => {
                  const isExpanded = expandedRows.has(row.id);
                  const hasRelations = row.rastreadores.length > 0 || row.veiculos.length > 0;
                  const placas = row.veiculos.map((v) => v.placa).join(', ');
                  const imeis = row.rastreadores.map((r) => r.imei).join(', ');
                  return (
                    <Fragment key={row.id}>
                      <tr
                        className={`border-b border-slate-100 dark:border-slate-800 transition-colors ${hasRelations ? 'cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50' : ''}`}
                        onClick={() => hasRelations && toggleRow(row.id)}
                      >
                        <td className="px-3 py-3 text-slate-400">
                          {hasRelations && (isExpanded ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />)}
                        </td>
                        <td className="px-4 py-3 font-medium text-slate-900 dark:text-white break-words">{row.nome}</td>
                        <td className="px-4 py-3 text-slate-600 dark:text-slate-300 whitespace-nowrap">{row.cpf_cnpj || '-'}</td>
                        <td className="px-4 py-3 text-slate-600 dark:text-slate-300 whitespace-nowrap">{row.telefone || '-'}</td>
                        <td className="px-4 py-3 text-slate-600 dark:text-slate-300">
                          {[row.cidade, row.estado].filter(Boolean).join('/') || '-'}
                        </td>
                        <td className="px-4 py-3">{row.plano}</td>
                        <td className="px-4 py-3">
                          {row.veiculos.length > 0 ? (
                            <span className="font-mono text-xs uppercase">{placas}</span>
                          ) : (
                            <span className="text-slate-400">-</span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          {row.rastreadores.length > 0 ? (
                            <span className="font-mono text-xs">{imeis}</span>
                          ) : (
                            <span className="text-slate-400">-</span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-1.5">
                            {equipIcon(row.status_equipamento)}
                            <span className="text-xs text-slate-500">{row.rastreadores.length}</span>
                          </div>
                        </td>
                        <td className="px-4 py-3"><StatusBadge status={row.status_pagamento} /></td>
                        <td className="px-4 py-3" onClick={(e) => e.stopPropagation()}>
                          <div className="flex items-center gap-1 justify-end">
                            {canEdit && <button onClick={() => openEdit(row)} className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors" title="Editar"><Pencil className="w-4 h-4 text-slate-500" /></button>}
                            {canDelete && <button onClick={() => setDeleteTarget(row)} className="p-1.5 rounded-lg hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors" title="Excluir"><Trash2 className="w-4 h-4 text-red-500" /></button>}
                          </div>
                        </td>
                      </tr>
                      {isExpanded && hasRelations && (
                        <tr className="bg-slate-50/75 dark:bg-slate-800/20">
                          <td></td>
                          <td colSpan={10} className="px-4 py-4">
                            <div className="grid gap-4 md:grid-cols-2">
                              <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-4">
                                <div className="flex items-center gap-2 mb-3">
                                  <Truck className="w-4 h-4 text-blue-500" />
                                  <h4 className="text-sm font-semibold text-slate-700 dark:text-slate-200">Veículos ({row.veiculos.length})</h4>
                                </div>
                                {row.veiculos.length === 0 ? (
                                  <p className="text-xs text-slate-400">Nenhum veículo cadastrado.</p>
                                ) : (
                                  <div className="space-y-2">
                                    {row.veiculos.map((v) => {
                                      const linkedRast = row.rastreadores.find((r) => r.id === v.rastreador_id);
                                      return (
                                        <div key={v.id} className="flex items-center justify-between rounded-md border border-slate-100 dark:border-slate-800 px-3 py-2">
                                          <div>
                                            <span className="font-mono text-sm font-semibold uppercase">{v.placa}</span>
                                            <span className="text-slate-500 ml-2 text-sm">{v.modelo} ({v.ano})</span>
                                          </div>
                                          <div className="flex items-center gap-2">
                                            <Badge color={v.status === 'ativo' ? 'green' : 'slate'}>{v.status}</Badge>
                                            {linkedRast && <Badge color="blue">Rastreador: {linkedRast.imei}</Badge>}
                                          </div>
                                        </div>
                                      );
                                    })}
                                  </div>
                                )}
                              </div>

                              <div className="rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-4">
                                <div className="flex items-center gap-2 mb-3">
                                  <Satellite className="w-4 h-4 text-green-500" />
                                  <h4 className="text-sm font-semibold text-slate-700 dark:text-slate-200">Rastreadores ({row.rastreadores.length})</h4>
                                </div>
                                {row.rastreadores.length === 0 ? (
                                  <p className="text-xs text-slate-400">Nenhum rastreador vinculado.</p>
                                ) : (
                                  <div className="space-y-2">
                                    {row.rastreadores.map((r) => {
                                      const linkedVeic = r.veiculo?.[0];
                                      return (
                                        <div key={r.id} className="flex items-center justify-between rounded-md border border-slate-100 dark:border-slate-800 px-3 py-2">
                                          <div>
                                            <span className="font-mono text-sm font-semibold">{r.imei}</span>
                                            {r.modelo && <span className="text-slate-500 ml-2 text-sm">{r.modelo}</span>}
                                          </div>
                                          <div className="flex items-center gap-2">
                                            <StatusBadge status={r.status} />
                                            {linkedVeic && <Badge color="blue">Veículo: {linkedVeic.placa}</Badge>}
                                            {r.data_instalacao && <span className="text-xs text-slate-400">{formatDate(r.data_instalacao)}</span>}
                                          </div>
                                        </div>
                                      );
                                    })}
                                  </div>
                                )}
                              </div>
                            </div>

                            {(canSeeFinancial || row.observacoes) && (
                              <div className="mt-4 flex flex-wrap gap-4 text-xs text-slate-500">
                                {canSeeFinancial && <span>Mensalidade: {formatCurrency(row.valor_mensalidade)}</span>}
                                <span>Cadastro: {formatDate(row.data_cadastro)}</span>
                                {row.observacoes && <span className="italic">Obs: {row.observacoes}</span>}
                              </div>
                            )}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      <CaseView
        open={creating || !!editing}
        title={editing ? 'Editar Associado' : 'Novo Associado'}
        onClose={closeDrawer}
        footer={
          <>
            <Button variant="secondary" onClick={closeDrawer}>Cancelar</Button>
            {canChangeForm && <Button variant="primary" onClick={handleSave}>Salvar</Button>}
          </>
        }
      >
        <div className="space-y-4">
          <div>
            <label className="label">Nome *</label>
            <input className="input" disabled={!canChangeForm} value={form.nome ?? ''} onChange={(e) => setForm({ ...form, nome: e.target.value })} placeholder="Nome do associado" />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="label">CPF/CNPJ</label>
              <input className="input" disabled={!canChangeForm} value={form.cpf_cnpj ?? ''} onChange={(e) => setForm({ ...form, cpf_cnpj: e.target.value })} placeholder="000.000.000-00" />
            </div>
            <div>
              <label className="label">Telefone</label>
              <input className="input" disabled={!canChangeForm} value={form.telefone ?? ''} onChange={(e) => setForm({ ...form, telefone: e.target.value })} placeholder="(77) 99999-9999" />
            </div>
          </div>
          <div>
            <label className="label">E-mail</label>
            <input className="input" type="email" disabled={!canChangeForm} value={form.email ?? ''} onChange={(e) => setForm({ ...form, email: e.target.value })} placeholder="email@exemplo.com" />
          </div>          <div>
            <label className="label">Endereço</label>
            <input className="input" disabled={!canChangeForm} value={form.endereco ?? ''} onChange={(e) => setForm({ ...form, endereco: e.target.value })} placeholder="Rua, número, bairro" />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="label">Cidade</label>
              <input className="input" disabled={!canChangeForm} value={form.cidade ?? ''} onChange={(e) => setForm({ ...form, cidade: e.target.value })} placeholder="Cidade" />
            </div>
            <div>
              <label className="label">Estado</label>
              <input className="input" disabled={!canChangeForm} value={form.estado ?? ''} onChange={(e) => setForm({ ...form, estado: e.target.value })} placeholder="UF" />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="label">Plano</label>
              <select className="input" disabled={!canChangeForm} value={form.plano ?? 'Basico'} onChange={(e) => setForm({ ...form, plano: e.target.value })}>
                <option value="Basico">Básico</option>
                <option value="Intermediario">Intermediário</option>
                <option value="Premium">Premium</option>
                <option value="Empresarial">Empresarial</option>
              </select>
            </div>
            {canSeeFinancial && (
              <div>
                <label className="label">Mensalidade (R$)</label>
                <input className="input" type="number" min="0" step="0.01" disabled={!canChangeForm} value={form.valor_mensalidade ?? 0} onChange={(e) => setForm({ ...form, valor_mensalidade: e.target.value === '' ? 0 : Number(e.target.value) })} />
              </div>
            )}
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="label">Status Pagamento</label>
              <select className="input" disabled={!canChangeForm} value={form.status_pagamento ?? 'em_dia'} onChange={(e) => setForm({ ...form, status_pagamento: e.target.value as Associado['status_pagamento'] })}>
                <option value="em_dia">Em dia</option>
                <option value="atrasado">Atrasado</option>
                <option value="inadimplente">Inadimplente</option>
              </select>
            </div>
            <div>
              <label className="label">Status Equipamento</label>
              <select className="input" disabled={!canChangeForm} value={form.status_equipamento ?? 'sem_equipamento'} onChange={(e) => setForm({ ...form, status_equipamento: e.target.value as Associado['status_equipamento'] })}>
                <option value="ok">OK</option>
                <option value="com_problema">Com problema</option>
                <option value="sem_equipamento">Sem equipamento</option>
              </select>
            </div>
          </div>          <div>
            <label className="label">Observações</label>
            <textarea className="input" rows={3} disabled={!canChangeForm} value={form.observacoes ?? ''} onChange={(e) => setForm({ ...form, observacoes: e.target.value || null })} placeholder="Notas internas" />
          </div>
        </div>
      </CaseView>

      <ConfirmDialog
        open={!!deleteTarget}
        title="Excluir Associado"
        message={`Tem certeza que deseja excluir "${deleteTarget?.nome}"? Esta ação não pode ser desfeita.`}
        confirmLabel="Excluir"
        onConfirm={handleDelete}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}