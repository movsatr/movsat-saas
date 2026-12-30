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
import { fetchAssociados } from '@/lib/associados/repository';
import { fetchSoftruckFleet } from '@/lib/softruck/fleet';

import { asRecord, firstText, relationRows, softruckPlate, softruckId, softruckLabel } from '@/lib/softruck/normalizers';
import type { SoftruckRecord } from '@/lib/softruck/normalizers';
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
  const [softruckTotalCount, setSoftruckTotalCount] = useState(0);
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
      const allAssociados = await fetchAssociados();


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
  }, []);

  const loadSoftruckFleet = async () => {
    if (role !== 'administrador' && role !== 'diretoria') return;
    setSoftruckLoading(true);
    setSoftruckLoaded(false);
    setSoftruckVehicles([]);
    setSoftruckTotalCount(0);
    setSoftruckError(null);
    try {
      const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
      const token = sessionData.session?.access_token;
      if (sessionError || !token) throw new Error('Sessão inválida. Entre novamente para consultar a Softruck.');

      const { vehicles, totalCount } = await fetchSoftruckFleet(token);


      // Cache guarda veículos junto dos dispositivos e usuários associados.
      const snapshot = { vehicles, count: totalCount };
      const { error: cacheError } = await supabase.from('softruck_fleet_cache').upsert({
        cache_key: 'full_fleet', payload: snapshot, updated_at: new Date().toISOString(),
      }, { onConflict: 'cache_key' });
      if (cacheError) throw new Error('Consulta feita, mas falhou ao salvar a frota: ' + cacheError.message);
      setSoftruckVehicles(vehicles);
      setSoftruckTotalCount(totalCount);
      setSoftruckLoaded(true);
      toast.success('Frota Softruck carregada: ' + vehicles.length + ' de ' + totalCount + ' veículos.');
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
    if (!softruckLoaded || !softruckVehicles.length || (softruckTotalCount > 0 && softruckVehicles.length !== softruckTotalCount)) {
      toast.error('Consulte novamente a frota completa da Softruck antes de importar.');
      return;
    }
    setSoftruckLoading(true);
    const failedAssociationLookup = softruckVehicles.find((vehicle) =>
      vehicle.__usersLookupFailed === true || vehicle.__devicesLookupFailed === true
    );
    if (failedAssociationLookup) {
      const plate = softruckPlate(failedAssociationLookup) || softruckId(failedAssociationLookup);
      setSoftruckLoading(false);
      toast.error('A Softruck não confirmou as associações de usuário/equipamento do veículo ' + plate + '. Consulte novamente; ausência de resposta não será tratada como vínculo vazio.');
      return;
    }
    let associatesCreated = 0;
    let trackersCreated = 0;
    let vehiclesCreated = 0;
    let linksUpdated = 0;
    let skipped = 0;
    try {
      // Validação integral antes de qualquer gravação: o mesmo IMEI não pode
      // aparecer em duas placas, nem uma placa pode receber dois IMEIs na mesma carga.
      const plannedByImei = new Map<string, { imei: string; plate: string }>();
      const plannedByPlate = new Map<string, { imei: string; plate: string }>();
      for (const sourceVehicle of softruckVehicles) {
        const plate = softruckPlate(sourceVehicle);
        const attrs = asRecord(sourceVehicle.attributes);
        const devices = relationRows(sourceVehicle, ['__devices', 'devices', 'device']);
        const activeDevices = devices.filter((item) => {
          const association = asRecord(item.association);
          return association.deleted !== true && !association.deleted_at;
        });
        const device = activeDevices.sort((a, b) => {
          const aDate = firstText(asRecord(a.association).created_at);
          const bDate = firstText(asRecord(b.association).created_at);
          return (bDate ? new Date(bDate).getTime() : 0) - (aDate ? new Date(aDate).getTime() : 0);
        })[0] ?? null;
        const deviceAttrs = asRecord(device?.attributes);
        const imei = device
          ? firstText(deviceAttrs.imei, deviceAttrs.serial, device.imei, device.serial, device.identifier, attrs.imei, sourceVehicle.imei)
          : firstText(attrs.imei, sourceVehicle.imei, sourceVehicle.serial, sourceVehicle.identifier);
        const normalizedPlate = plate.toUpperCase().replace(/[^A-Z0-9]/g, '');
        if (!normalizedPlate || !imei) continue;
        const normalizedImei = imei.replace(/\s+/g, '');
        const byImei = plannedByImei.get(normalizedImei);
        if (byImei && byImei.plate !== normalizedPlate) {
          throw new Error('IMEI ' + imei + ' aparece associado às placas ' + byImei.plate + ' e ' + normalizedPlate + '. Importação bloqueada para impedir reaproveitamento de equipamento.');
        }
        const byPlate = plannedByPlate.get(normalizedPlate);
        if (byPlate && byPlate.imei !== normalizedImei) {
          throw new Error('A placa ' + normalizedPlate + ' aparece com mais de um IMEI na Softruck. Importação bloqueada para evitar vínculo ambíguo.');
        }
        plannedByImei.set(normalizedImei, { imei: normalizedImei, plate: normalizedPlate });
        plannedByPlate.set(normalizedPlate, { imei: normalizedImei, plate: normalizedPlate });
      }

      // Confere os vínculos já existentes no MovSat antes de começar a gravar.
      const plannedImeis = [...plannedByImei.keys()];
      const existingTrackers: { id: string; imei: string; veiculo_placa: string | null }[] = [];
      for (let index = 0; index < plannedImeis.length; index += 100) {
        const chunk = plannedImeis.slice(index, index + 100);
        const { data: rows, error } = await supabase
          .from('rastreadores')
          .select('id, imei, veiculo_placa')
          .in('imei', chunk);
        if (error) throw error;
        existingTrackers.push(...(rows ?? []));
      }
      const trackerByImei = new Map(existingTrackers.map((tracker) => [tracker.imei.replace(/\s+/g, ''), tracker]));
      const trackerIds = existingTrackers.map((tracker) => tracker.id);
      const existingLinks: { id: string; placa: string; rastreador_id: string | null }[] = [];
      for (let index = 0; index < trackerIds.length; index += 100) {
        const chunk = trackerIds.slice(index, index + 100);
        const { data: rows, error } = await supabase
          .from('veiculos')
          .select('id, placa, rastreador_id')
          .in('rastreador_id', chunk);
        if (error) throw error;
        existingLinks.push(...(rows ?? []));
      }
      for (const [imei, planned] of plannedByImei) {
        const tracker = trackerByImei.get(imei);
        const storedPlate = tracker?.veiculo_placa
          ? tracker.veiculo_placa.toUpperCase().replace(/[^A-Z0-9]/g, '')
          : '';
        const linkedVehicle = existingLinks.find((vehicle) => vehicle.rastreador_id === tracker?.id);
        const linkedPlate = linkedVehicle?.placa
          ? linkedVehicle.placa.toUpperCase().replace(/[^A-Z0-9]/g, '')
          : '';
        if ((storedPlate && storedPlate !== planned.plate) || (linkedPlate && linkedPlate !== planned.plate)) {
          throw new Error('O IMEI ' + planned.imei + ' já está vinculado à placa ' + (linkedPlate || storedPlate) + ' no MovSat. Nenhum dado foi importado.');
        }
      }

      // Também impede que uma importação substitua silenciosamente o rastreador
      // que já está instalado em um veículo do MovSat. Trocas físicas devem
      // passar pelo fluxo de OS, que atualiza os dois lados do vínculo.
      const existingVehiclesByPlate = new Map<string, { id: string; placa: string; rastreador_id: string | null }>();
      for (let page = 0; page < 100; page += 1) {
        const { data: rows, error } = await supabase
          .from('veiculos')
          .select('id, placa, rastreador_id')
          .order('id')
          .range(page * 1000, page * 1000 + 999);
        if (error) throw error;
        for (const vehicle of rows ?? []) {
          const normalizedPlate = (vehicle.placa ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
          if (!normalizedPlate) continue;
          if (existingVehiclesByPlate.has(normalizedPlate)) {
            throw new Error('Há placas duplicadas no cadastro do MovSat (' + normalizedPlate + '). Resolva a duplicidade antes de importar a frota.');
          }
          existingVehiclesByPlate.set(normalizedPlate, vehicle);
        }
        if (!rows || rows.length < 1000) break;
        if (page === 99) {
          throw new Error('O cadastro local de veículos ultrapassou o limite de conferência. Importação bloqueada para evitar vínculos incorretos.');
        }
      }
      for (const planned of plannedByPlate.values()) {
        const existingVehicle = existingVehiclesByPlate.get(planned.plate);
        if (!existingVehicle?.rastreador_id) continue;
        const incomingTracker = trackerByImei.get(planned.imei);
        if (!incomingTracker || incomingTracker.id !== existingVehicle.rastreador_id) {
          throw new Error('A placa ' + planned.plate + ' já possui outro rastreador vinculado no MovSat. Faça a troca por uma OS antes de importar o novo equipamento.');
        }
      }

      for (const sourceVehicle of softruckVehicles) {
        const attrs = asRecord(sourceVehicle.attributes);
        const plate = softruckPlate(sourceVehicle);
        const model = firstText(attrs.model_name, attrs.model, attrs.vehicle_model, sourceVehicle.model_name, sourceVehicle.model, sourceVehicle.vehicle_model, attrs.name);
        const brand = firstText(attrs.brand_name, attrs.brand, sourceVehicle.brand_name, sourceVehicle.brand);
        const yearText = firstText(attrs.year, attrs.model_year, attrs.fabrication_year, sourceVehicle.year);
        const year = Number(yearText);
        const color = firstText(attrs.color, sourceVehicle.color);
        const users = relationRows(sourceVehicle, ['__users', 'users', 'user', 'owners']);
        const activeUsers = users.filter((item) => {
          const association = asRecord(item.association);
          return association.deleted !== true && !association.deleted_at;
        });
        activeUsers.sort((a, b) => {
          const aDate = firstText(asRecord(a.association).created_at);
          const bDate = firstText(asRecord(b.association).created_at);
          return (bDate ? new Date(bDate).getTime() : 0) - (aDate ? new Date(aDate).getTime() : 0);
        });
        const selectedUser = activeUsers[0] ?? null;
        const userAttrs = asRecord(selectedUser?.attributes);
        const userName = selectedUser
          ? firstText(userAttrs.name, userAttrs.full_name, userAttrs.display_name, userAttrs.username, selectedUser.name, selectedUser.full_name, selectedUser.display_name, selectedUser.username)
          : firstText(attrs.user_names, sourceVehicle.user_names, sourceVehicle.user_name, sourceVehicle.owner_name);
        const userCpf = selectedUser ? firstText(userAttrs.cpf, userAttrs.cnpj, userAttrs.document_number, selectedUser.cpf, selectedUser.cnpj, selectedUser.document_number) : '';
        const userEmail = selectedUser ? firstText(userAttrs.email, selectedUser.email) : '';
        const userPhone = selectedUser ? firstText(userAttrs.phone1, userAttrs.phone, userAttrs.mobile, selectedUser.phone1, selectedUser.phone, selectedUser.mobile) : '';

        let associadoId: string | null = null;
        if (userName) {
          let assocQuery = supabase.from('associados').select('id').limit(1);
          if (userCpf) assocQuery = assocQuery.eq('cpf_cnpj', userCpf);
          else if (userEmail) assocQuery = assocQuery.eq('email', userEmail);
          else assocQuery = assocQuery.ilike('nome', userName);
          const { data: existingAssoc, error: assocReadError } = await assocQuery.maybeSingle();
          if (assocReadError) throw assocReadError;
          if (existingAssoc?.id) {
            associadoId = existingAssoc.id;
            const updates: Record<string, unknown> = {};
            if (userCpf) updates.cpf_cnpj = userCpf;
            if (userEmail) updates.email = userEmail;
            if (userPhone) updates.telefone = userPhone;
            if (Object.keys(updates).length) {
              const { error } = await supabase.from('associados').update(updates).eq('id', associadoId);
              if (error) throw error;
            }
          } else {
            const { data: insertedAssoc, error } = await supabase.from('associados').insert({
              nome: userName,
              cpf_cnpj: userCpf || null,
              email: userEmail || null,
              telefone: userPhone || null,
            }).select('id').single();
            if (error) throw error;
            associadoId = insertedAssoc.id;
            associatesCreated += 1;
          }
        }

        const devices = relationRows(sourceVehicle, ['__devices', 'devices', 'device']);
        const activeDevices = devices.filter((item) => {
          const association = asRecord(item.association);
          return association.deleted !== true && !association.deleted_at;
        });
        activeDevices.sort((a, b) => {
          const aDate = firstText(asRecord(a.association).created_at);
          const bDate = firstText(asRecord(b.association).created_at);
          return (bDate ? new Date(bDate).getTime() : 0) - (aDate ? new Date(aDate).getTime() : 0);
        });
        const device = activeDevices[0] ?? null;
        const deviceAttrs = asRecord(device?.attributes);
        const imei = device
          ? firstText(deviceAttrs.imei, deviceAttrs.serial, device.imei, device.serial, device.identifier, attrs.imei, sourceVehicle.imei)
          : firstText(attrs.imei, sourceVehicle.imei, sourceVehicle.serial, sourceVehicle.identifier);
        let rastreadorId: string | null = null;
        if (imei) {
          const trackerModel = device ? firstText(deviceAttrs.name, deviceAttrs.model, device.name, device.model, device.code) : '';
          const trackerPayload: Record<string, unknown> = {
            imei,
            modelo: trackerModel || 'Não informado',
            veiculo_placa: plate || null,
            veiculo_modelo: [brand, model].filter(Boolean).join(' ') || null,
            veiculo_cor: color || null,
            ...(associadoId ? { associado_id: associadoId } : {}),
          };
          const { data: existingTracker, error: trackerReadError } = await supabase.from('rastreadores').select('id').eq('imei', imei).maybeSingle();
          if (trackerReadError) throw trackerReadError;
          if (existingTracker?.id) {
            rastreadorId = existingTracker.id;
            const { error } = await supabase.from('rastreadores').update(trackerPayload).eq('id', rastreadorId);
            if (error) throw error;
          } else {
            const { data: insertedTracker, error } = await supabase.from('rastreadores').insert(trackerPayload).select('id').single();
            if (error) throw error;
            rastreadorId = insertedTracker.id;
            trackersCreated += 1;
          }
        }

        if (plate && model && Number.isInteger(year) && year >= 1900 && year <= 2100) {
          const { data: existingVehicle, error: vehicleReadError } = await supabase.from('veiculos').select('id').eq('placa', plate).limit(1).maybeSingle();
          if (vehicleReadError) throw vehicleReadError;
          const vehiclePayload: Record<string, unknown> = {
            placa: plate,
            modelo: [brand, model].filter(Boolean).join(' '),
            ano: year,
            ...(associadoId ? { associado_id: associadoId } : {}),
            ...(rastreadorId ? { rastreador_id: rastreadorId } : {}),
          };
          if (existingVehicle?.id) {
            const { error } = await supabase.from('veiculos').update(vehiclePayload).eq('id', existingVehicle.id);
            if (error) throw error;
            linksUpdated += 1;
          } else {
            const { error } = await supabase.from('veiculos').insert(vehiclePayload);
            if (error) throw error;
            vehiclesCreated += 1;
          }
        } else if (!plate || (!model || !Number.isInteger(year) || year < 1900 || year > 2100)) {
          skipped += 1;
        }
      }
      toast.success('Dados aproveitados no MovSat: ' + associatesCreated + ' associados, ' + trackersCreated + ' rastreadores, ' + vehiclesCreated + ' veículos novos e ' + linksUpdated + ' vínculos atualizados. ' + skipped + ' veículos sem dados mínimos foram ignorados.');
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
      const cachedVehicles = Array.isArray(snapshot.vehicles) ? snapshot.vehicles.map(asRecord) : [];
      const cachedCount = Number(snapshot.count ?? cachedVehicles.length);
      if (cachedCount > 0 && cachedVehicles.length !== cachedCount) {
        setSoftruckError('O cache salvo contém uma frota incompleta (' + cachedVehicles.length + ' de ' + cachedCount + '). Consulte a Softruck novamente antes de importar.');
        return;
      }
      setSoftruckVehicles(cachedVehicles);
      setSoftruckTotalCount(cachedCount || cachedVehicles.length);
      setSoftruckLoaded(cachedVehicles.length > 0 && cachedVehicles.length === (cachedCount || cachedVehicles.length));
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
          <table className="min-w-[920px] w-full table-fixed text-sm">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-700 bg-slate-50/50 dark:bg-slate-800/30">
                <th className="text-left px-3 py-3 text-xs font-semibold text-slate-500 uppercase tracking-wide w-8"></th>
                <th className="text-left px-4 py-3 text-xs font-semibold text-slate-500 uppercase tracking-wide w-[240px]">Nome</th>
                <th className="text-left px-4 py-3 text-xs font-semibold text-slate-500 uppercase tracking-wide w-[150px]">Telefone</th>
                <th className="text-left px-4 py-3 text-xs font-semibold text-slate-500 uppercase tracking-wide w-[120px]">Plano</th>
                <th className="text-left px-4 py-3 text-xs font-semibold text-slate-500 uppercase tracking-wide w-[190px]">Vínculos operacionais</th>
                <th className="text-left px-4 py-3 text-xs font-semibold text-slate-500 uppercase tracking-wide w-[140px]">Pagamento</th>
                <th className="text-right px-4 py-3 text-xs font-semibold text-slate-500 uppercase tracking-wide w-20"></th>
              </tr>
            </thead>
            <tbody>
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-slate-400">
                    {search ? 'Nenhum resultado para a busca.' : 'Nenhum associado cadastrado.'}
                  </td>
                </tr>
              ) : (
                filtered.map((row) => {
                  const isExpanded = expandedRows.has(row.id);
                  const linkedTrackers = row.veiculos.filter((vehicle) => !!vehicle.rastreador_id).length;
                  const hasPendingLink = row.veiculos.length === 0 || linkedTrackers !== row.veiculos.length || row.rastreadores.length !== linkedTrackers;
                  return (
                    <Fragment key={row.id}>
                      <tr
                        className="cursor-pointer border-b border-slate-100 transition-colors hover:bg-slate-50 dark:border-slate-800 dark:hover:bg-slate-800/50"
                        onClick={() => toggleRow(row.id)}
                      >
                        <td className="px-3 py-3 text-slate-400">
                          {isExpanded ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                        </td>
                        <td className="px-4 py-3 font-medium text-slate-900 dark:text-white break-words">{row.nome}</td>
                        <td className="px-4 py-3 text-slate-600 dark:text-slate-300 whitespace-nowrap">{row.telefone || '-'}</td>
                        <td className="px-4 py-3">{row.plano}</td>
                        <td className="px-4 py-3">
                          <div className="space-y-1">
                            <p className="text-xs font-medium text-slate-700 dark:text-slate-200">{row.veiculos.length} placa(s) · {row.rastreadores.length} rastreador(es)</p>
                            <Badge color={hasPendingLink ? "yellow" : "green"}>{hasPendingLink ? "Conferir vínculo" : "Vínculos registrados"}</Badge>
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
                      {isExpanded && (
                        <tr className="bg-slate-50/75 dark:bg-slate-800/20">
                          <td></td>
                          <td colSpan={6} className="px-4 py-4">
                            <div className="mb-4 grid gap-3 rounded-lg border border-slate-200 bg-white p-3 text-sm dark:border-slate-700 dark:bg-slate-900 sm:grid-cols-2 lg:grid-cols-3">
                              <div><span className="text-xs text-slate-500">CPF/CNPJ</span><p className="font-medium">{row.cpf_cnpj || 'Não informado'}</p></div>
                              <div><span className="text-xs text-slate-500">Cidade</span><p className="font-medium">{[row.cidade, row.estado].filter(Boolean).join('/') || 'Não informada'}</p></div>
                              <div><span className="text-xs text-slate-500">E-mail</span><p className="font-medium break-all">{row.email || 'Não informado'}</p></div>
                              <div><span className="text-xs text-slate-500">Equipamento</span><p className="flex items-center gap-2 font-medium">{equipIcon(row.status_equipamento)}{row.status_equipamento.replace(/_/g, ' ')}</p></div>
                              <div><span className="text-xs text-slate-500">Mensalidade</span><p className="font-medium">{formatCurrency(row.valor_mensalidade)}</p></div>
                              <div><span className="text-xs text-slate-500">Data de cadastro</span><p className="font-medium">{formatDate(row.data_cadastro)}</p></div>
                              {row.endereco && <div className="sm:col-span-2 lg:col-span-3"><span className="text-xs text-slate-500">Endereço</span><p className="font-medium">{row.endereco}</p></div>}
                            </div>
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

      {(role === 'administrador' || role === 'diretoria') && (
        <details className="mt-8 rounded-lg border border-slate-200 bg-white dark:border-slate-700 dark:bg-slate-900">
          <summary className="flex cursor-pointer list-none items-center justify-between gap-3 px-3 py-3 [&::-webkit-details-marker]:hidden">
            <span className="flex min-w-0 items-center gap-2">
              <span className="text-sm font-medium text-slate-700 dark:text-slate-200">Consulta Softruck</span>
              {softruckLoaded && softruckVehicles.length === softruckTotalCount && <Badge color="green">frota completa</Badge>}
              {softruckLoaded && <span className="text-xs text-slate-500">{softruckVehicles.length.toLocaleString('pt-BR')} veículos</span>}
            </span>
            <ChevronDown className="h-4 w-4 shrink-0 text-slate-400" />
          </summary>
          <div className="border-t border-slate-100 px-3 py-3 dark:border-slate-800">
            <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-slate-500">Consulta e importação da frota Softruck.</p>
              <Button variant="secondary" onClick={loadSoftruckFleet} disabled={softruckLoading}>
              {softruckLoading ? 'Consultando Softruck…' : softruckLoaded ? 'Atualizar dados Softruck' : 'Consultar Softruck'}
            </Button>
          </div>
          {softruckError && <p className="mb-3 text-sm text-red-600">{softruckError}</p>}
          {softruckLoading && <p className="mb-3 text-sm text-slate-500">Consultando todas as páginas da frota Softruck…</p>}
          {softruckLoaded && (
            <>
              <div className="mb-4 grid grid-cols-1 gap-3">
                <div className="rounded-lg bg-slate-50 p-3 dark:bg-slate-800">
                  <p className="text-xs text-slate-500">Veículos carregados da Softruck</p>
                  <p className="mt-1 text-xl font-semibold">{softruckVehicles.length.toLocaleString('pt-BR')} <span className="text-sm font-normal text-slate-500">de {(softruckTotalCount || softruckVehicles.length).toLocaleString('pt-BR')}</span></p>
                </div>
              </div>
              <div className="mb-3 flex flex-wrap items-center gap-2">
                <Button variant="primary" onClick={importSoftruckData} disabled={softruckLoading || !softruckLoaded || !softruckVehicles.length || softruckVehicles.length !== softruckTotalCount}>Aproveitar dados no MovSat</Button>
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
                        const activeDevices = embeddedDevices.filter((item) => {
                          const association = asRecord(item.association);
                          return association.deleted !== true && !association.deleted_at;
                        }).sort((a, b) => {
                          const aDate = firstText(asRecord(a.association).created_at);
                          const bDate = firstText(asRecord(b.association).created_at);
                          return (bDate ? new Date(bDate).getTime() : 0) - (aDate ? new Date(aDate).getTime() : 0);
                        });
                        const activeUsers = embeddedUsers.filter((item) => {
                          const association = asRecord(item.association);
                          return association.deleted !== true && !association.deleted_at;
                        }).sort((a, b) => {
                          const aDate = firstText(asRecord(a.association).created_at);
                          const bDate = firstText(asRecord(b.association).created_at);
                          return (bDate ? new Date(bDate).getTime() : 0) - (aDate ? new Date(aDate).getTime() : 0);
                        });
                        const linkedDevice = activeDevices[0] ?? null;
                        const linkedUser = activeUsers[0] ?? null;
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
              <p className="mt-2 text-xs text-slate-500">Quando a Softruck retorna vários usuários no mesmo veículo, o vínculo ativo mais recente é considerado como associado. O IMEI identifica o rastreador; registros existentes são atualizados em vez de duplicados. Veículos sem placa, modelo ou ano válido não são cadastrados.</p>
            </>
          )}
          </div>
        </details>
      )}

    </div>
  );
}