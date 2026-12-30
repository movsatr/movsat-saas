import { useState, useEffect } from 'react';
import { Plus, Pencil, Trash2 } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { businessDate } from '@/lib/dates';
import { useAuth } from '@/contexts/AuthContext';
import { toast } from '@/lib/toast';
import { friendlyError } from '@/lib/errors';
import { DataTable, PageHeader, type Column } from '@/components/DataTable';
import { CaseView } from '@/components/CaseView';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Button, StatusBadge, PriorityBadge, LoadingSpinner, formatDate } from '@/components/ui';
import type { OrdemServico, Associado, Rastreador, Prestador, Veiculo } from '@/types';

type OSWithRelations = OrdemServico & {
  associado?: { nome: string } | null;
  rastreador?: { imei: string } | null;
  veiculo?: { placa: string; modelo: string }[] | null;
  prestador?: { nome: string } | null;
};

export function OrdensServico() {
  const { profile } = useAuth();
  const role = profile?.role;
  const canCreate = role === 'operador' || role === 'supervisor' || role === 'diretoria' || role === 'administrador';
  const canEdit = role === 'supervisor' || role === 'diretoria' || role === 'administrador';
  const canDelete = role === 'diretoria' || role === 'administrador';

  const [data, setData] = useState<OSWithRelations[]>([]);
  const [associados, setAssociados] = useState<Associado[]>([]);
  const [rastreadores, setRastreadores] = useState<Rastreador[]>([]);
  const [veiculos, setVeiculos] = useState<Veiculo[]>([]);
  const [prestadores, setPrestadores] = useState<Prestador[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<OSWithRelations | null>(null);
  const [creating, setCreating] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<OSWithRelations | null>(null);
  const [form, setForm] = useState<Partial<OrdemServico>>({});

  const loadData = async () => {
    const [osRes, assocRes, rastRes, veicRes, prestRes] = await Promise.all([
      supabase.from('ordens_servico').select('*, associado:associados(nome), rastreador:rastreadores(imei), veiculo:veiculos(placa,modelo), prestador:prestadores(nome)').order('data_abertura', { ascending: false }),
      supabase.from('associados').select('id, nome, status').order('nome'),
      supabase.from('rastreadores').select('id, imei, associado_id, status').order('imei'),
      supabase.from('veiculos').select('id, placa, modelo, ano, associado_id, rastreador_id').order('placa'),
      supabase.from('prestadores').select('id, nome, especialidade, status').order('nome'),
    ]);
    setData((osRes.data || []) as OSWithRelations[]);
    setAssociados((assocRes.data || []) as Associado[]);
    setRastreadores((rastRes.data || []) as Rastreador[]);
    setVeiculos((veicRes.data || []) as Veiculo[]);
    setPrestadores((prestRes.data || []) as Prestador[]);
    setLoading(false);
  };

  useEffect(() => { loadData(); }, []);

  const openCreate = () => {
    const now = new Date();
    const numero = `OS-${now.getFullYear()}-${String(now.getTime()).slice(-4)}`;
    setForm({
      numero,
      tipo: 'instalacao',
      status: 'aberta',
      prioridade: 'normal',
      data_abertura: businessDate(),
    });
    setCreating(true);
    setEditing(null);
  };

  const openEdit = (row: OSWithRelations) => {
    const { associado, rastreador, veiculo, prestador, ...rest } = row;
    void associado; void rastreador; void veiculo; void prestador;
    setForm(rest);
    setEditing(row);
    setCreating(false);
  };

  const closeDrawer = () => {
    setCreating(false);
    setEditing(null);
    setForm({});
  };

  const handleSave = async () => {
    if (editing?.status === 'concluida' && (
      form.status !== editing.status ||
      form.tipo !== editing.tipo ||
      form.associado_id !== editing.associado_id ||
      form.rastreador_id !== editing.rastreador_id ||
      form.veiculo_id !== editing.veiculo_id
    )) {
      toast.error('Uma OS concluída não pode ter seus vínculos ou status alterados. Abra uma nova OS para corrigir a instalação ou remoção.');
      return;
    }
    if (!form.numero?.trim()) { toast.error('Número da OS é obrigatório'); return; }
    if (!form.associado_id) { toast.error('Selecione um associado'); return; }
    if (creating && associados.find((item) => item.id === form.associado_id)?.status !== 'ativo') {
      toast.error('Associado inativo não pode receber novas ordens de serviço. Reative o cadastro antes de abrir uma OS.');
      return;
    }
    if ((form.tipo === 'instalacao' || form.tipo === 'remocao') && !form.rastreador_id) { toast.error('Selecione um rastreador para esta operação'); return; }
    if (form.tipo === 'instalacao' && !form.veiculo_id) { toast.error('Selecione um veículo para a instalação'); return; }
    const payload: Record<string, unknown> = { ...form };
    delete payload.id;
    delete payload.created_at;
    delete payload.updated_at;
    Object.keys(payload).forEach((k) => { if (payload[k] === '') payload[k] = null; });

    const isConcludingInstallation =
      payload.status === 'concluida' && form.tipo === 'instalacao' &&
      editing?.status !== 'concluida';

    if (payload.status === 'concluida' && !payload.data_conclusao) {
      payload.data_conclusao = businessDate();
    }

    if (isConcludingInstallation && form.rastreador_id && form.veiculo_id) {
      const selectedVeiculo = veiculos.find((v) => v.id === form.veiculo_id);
      if (selectedVeiculo?.rastreador_id && selectedVeiculo.rastreador_id !== form.rastreador_id) {
        const linkedRast = rastreadores.find((r) => r.id === selectedVeiculo.rastreador_id);
        toast.error(`O veículo ${selectedVeiculo.placa} já possui o rastreador ${linkedRast?.imei ?? selectedVeiculo.rastreador_id}. Remova o vínculo antes de concluir.`);
        return;
      }

      const existingVeiculo = veiculoOfRastreador(form.rastreador_id);
      if (existingVeiculo && existingVeiculo.id !== form.veiculo_id) {
        toast.error(`O rastreador já está vinculado ao veículo ${existingVeiculo.placa}. Remova o vínculo antes de concluir.`);
        return;
      }

      const selectedRastreador = rastreadores.find((r) => r.id === form.rastreador_id);
      if (selectedRastreador?.associado_id && selectedRastreador.associado_id !== form.associado_id) {
        const linkedAssoc = associados.find((a) => a.id === selectedRastreador.associado_id);
        toast.error(`O rastreador pertence ao associado ${linkedAssoc?.nome ?? selectedRastreador.associado_id}. Não é possível concluir a instalação.`);
        return;
      }
    }

    const { error } = editing
      ? await supabase.from('ordens_servico').update(payload).eq('id', editing.id)
      : await supabase.from('ordens_servico').insert(payload);

    if (error) { toast.error(friendlyError(error, 'ordens de servico')); return; }

    toast.success(editing ? 'Ordem de serviço atualizada com sucesso' : 'Ordem de serviço criada com sucesso');
    closeDrawer();
    loadData();
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    const { error } = await supabase.from('ordens_servico').delete().eq('id', deleteTarget.id);
    if (error) { toast.error(friendlyError(error, 'ordens de servico')); return; }
    toast.success('Ordem de serviço excluída com sucesso');
    setDeleteTarget(null);
    loadData();
  };

  const filteredRastreadores = form.associado_id
    ? rastreadores.filter((r) => r.associado_id === form.associado_id || !r.associado_id)
    : rastreadores;

  const filteredVeiculos = form.associado_id
    ? veiculos.filter((v) => v.associado_id === form.associado_id || !v.associado_id)
    : veiculos;

  const veiculoOfRastreador = (rastreadorId: string): Veiculo | undefined =>
    veiculos.find((v) => v.rastreador_id === rastreadorId);

  const activePrestadores = prestadores.filter((p) => p.status === 'ativo');

  const columns: Column<OSWithRelations>[] = [
    { key: 'numero', header: 'Número', sortable: true, render: (r) => <span className="font-mono text-xs font-semibold text-slate-900 dark:text-white">{r.numero}</span> },
    { key: 'associado', header: 'Associado', sortable: true, sortValue: (r) => r.associado?.nome ?? '', render: (r) => r.associado?.nome || <span className="text-slate-400">—</span> },
    { key: 'rastreador', header: 'Rastreador', sortable: true, sortValue: (r) => r.rastreador?.imei ?? '', render: (r) => r.rastreador?.imei ? <span className="font-mono text-xs">{r.rastreador.imei}</span> : '-' },
    { key: 'veiculo', header: 'Veículo', sortable: true, sortValue: (r) => r.veiculo?.[0]?.placa ?? '', render: (r) => r.veiculo?.[0] ? <span className="font-mono text-xs uppercase">{r.veiculo[0].placa}</span> : '-' },
    { key: 'prestador', header: 'Prestador', render: (r) => r.prestador?.nome || '-' },
    { key: 'tipo', header: 'Tipo', sortable: true, render: (r) => <span className="capitalize">{r.tipo}</span> },
    { key: 'status', header: 'Status', sortable: true, render: (r) => <StatusBadge status={r.status} /> },
    { key: 'prioridade', header: 'Prioridade', sortable: true, render: (r) => <PriorityBadge priority={r.prioridade} /> },
    { key: 'data_abertura', header: 'Abertura', sortable: true, sortValue: (r) => r.data_abertura, render: (r) => formatDate(r.data_abertura) },
    { key: 'data_conclusao', header: 'Conclusão', render: (r) => formatDate(r.data_conclusao) },
    {
      key: 'actions', header: '', render: (row) => (
        <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
          {canEdit && <button onClick={() => openEdit(row)} className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors" title="Editar"><Pencil className="w-4 h-4 text-slate-500" /></button>}
          {canDelete && <button onClick={() => setDeleteTarget(row)} className="p-1.5 rounded-lg hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors" title="Excluir"><Trash2 className="w-4 h-4 text-red-500" /></button>}
        </div>
      ),
    },
  ];

  if (loading) return <LoadingSpinner />;

  return (
    <div>
      <PageHeader
        title="Ordens de Serviço"
        subtitle="Solicitações de instalação, manutenção e remoção"
        action={canCreate ? <Button onClick={openCreate}><Plus className="w-4 h-4" /> Nova OS</Button> : undefined}
      />
      <DataTable
        data={data}
        columns={columns}
        searchKeys={['numero', 'descricao']}
        onRowClick={openEdit}
        emptyMessage="Nenhuma ordem de serviço encontrada"
      />

      <CaseView
        open={creating || !!editing}
        title={editing ? `Editar OS ${editing.numero}` : 'Nova Ordem de Serviço'}
        onClose={closeDrawer}
        footer={
          <>
            <Button variant="secondary" onClick={closeDrawer}>Cancelar</Button>
            {(canEdit || canCreate) && <Button variant="primary" onClick={handleSave}>Salvar</Button>}
          </>
        }
      >
        <div className="space-y-4">
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="label">Número *</label>
              <input className="input font-mono" disabled={!(canEdit || creating)} value={form.numero ?? ''} onChange={(e) => setForm({ ...form, numero: e.target.value })} placeholder="OS-2024-0001" />
            </div>
            <div>
              <label className="label">Tipo</label>
              <select className="input" disabled={!(canEdit || creating)} value={form.tipo ?? 'instalacao'} onChange={(e) => setForm({ ...form, tipo: e.target.value as OrdemServico['tipo'] })}>
                <option value="instalacao">Instalação</option>
                <option value="manutencao">Manutenção</option>
                <option value="remocao">Remoção</option>
                <option value="consultoria">Consultoria</option>
              </select>
            </div>
          </div>
          <div>
            <label className="label">Associado *</label>
            <select className="input" disabled={!(canEdit || creating)} value={form.associado_id ?? ''} onChange={(e) => setForm({ ...form, associado_id: e.target.value, rastreador_id: null, veiculo_id: null })}>
              <option value="">Selecione...</option>
              {associados.filter((a) => a.status === 'ativo' || a.id === form.associado_id).map((a) => <option key={a.id} value={a.id}>{a.nome}{a.status === 'inativo' ? ' (inativo — OS existente)' : ''}</option>)}
            </select>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="label">Rastreador {form.tipo === 'instalacao' ? '*' : ''}</label>
              <select className="input" disabled={!(canEdit || creating) || !form.associado_id} value={form.rastreador_id ?? ''} onChange={(e) => setForm({ ...form, rastreador_id: e.target.value || null })}>
                <option value="">{form.associado_id ? 'Selecione...' : 'Selecione um associado'}</option>
                {filteredRastreadores.map((r) => {
                  const linkedVeic = veiculoOfRastreador(r.id);
                  const labelParts = [r.imei];
                  if (!r.associado_id) labelParts.push('(livre)');
                  if (linkedVeic) labelParts.push(`(veículo: ${linkedVeic.placa})`);
                  return (
                    <option key={r.id} value={r.id}>
                      {labelParts.join(' ')}
                    </option>
                  );
                })}
              </select>
            </div>
            <div>
              <label className="label">Prestador</label>
              <select className="input" disabled={!(canEdit || creating)} value={form.prestador_id ?? ''} onChange={(e) => setForm({ ...form, prestador_id: e.target.value || null })}>
                <option value="">Sem prestador</option>
                {activePrestadores.map((p) => <option key={p.id} value={p.id}>{p.nome} ({p.especialidade})</option>)}
              </select>
            </div>
          </div>
          {form.tipo === 'instalacao' && (
            <div>
              <label className="label">Veículo *</label>
              <select className="input" disabled={!(canEdit || creating) || !form.associado_id} value={form.veiculo_id ?? ''} onChange={(e) => setForm({ ...form, veiculo_id: e.target.value || null })}>
                <option value="">{form.associado_id ? 'Selecione...' : 'Selecione um associado'}</option>
                {filteredVeiculos.map((v) => {
                  const labelParts = [`${v.placa} — ${v.modelo} (${v.ano})`];
                  if (!v.associado_id) labelParts.push('(sem associado)');
                  if (v.rastreador_id) {
                    const linkedRast = rastreadores.find((r) => r.id === v.rastreador_id);
                    labelParts.push(`(rastreador: ${linkedRast?.imei ?? '?'})`);
                  }
                  return (
                    <option key={v.id} value={v.id}>
                      {labelParts.join(' ')}
                    </option>
                  );
                })}
              </select>
            </div>
          )}
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="label">Status</label>
              <select className="input" disabled={!(canEdit || creating)} value={form.status ?? 'aberta'} onChange={(e) => setForm({ ...form, status: e.target.value as OrdemServico['status'] })}>
                <option value="aberta">Aberta</option>
                <option value="em_andamento">Em andamento</option>
                <option value="concluida">Concluída</option>
                <option value="cancelada">Cancelada</option>
              </select>
            </div>
            <div>
              <label className="label">Prioridade</label>
              <select className="input" disabled={!(canEdit || creating)} value={form.prioridade ?? 'normal'} onChange={(e) => setForm({ ...form, prioridade: e.target.value as OrdemServico['prioridade'] })}>
                <option value="baixa">Baixa</option>
                <option value="normal">Normal</option>
                <option value="alta">Alta</option>
                <option value="urgente">Urgente</option>
              </select>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="label">Data de Abertura</label>
              <input className="input" type="date" disabled={!(canEdit || creating)} value={form.data_abertura ?? ''} onChange={(e) => setForm({ ...form, data_abertura: e.target.value })} />
            </div>
            <div>
              <label className="label">Data de Conclusão</label>
              <input className="input" type="date" disabled={!(canEdit || creating)} value={form.data_conclusao ?? ''} onChange={(e) => setForm({ ...form, data_conclusao: e.target.value || null })} />
            </div>
          </div>
          <div>
            <label className="label">Descrição</label>
            <textarea className="input" rows={3} disabled={!(canEdit || creating)} value={form.descricao ?? ''} onChange={(e) => setForm({ ...form, descricao: e.target.value || null })} placeholder="Descreva o problema ou solicitação" />
          </div>
          <div>
            <label className="label">Solução</label>
            <textarea className="input" rows={3} disabled={!(canEdit || creating)} value={form.solucao ?? ''} onChange={(e) => setForm({ ...form, solucao: e.target.value || null })} placeholder="Descreva a solução aplicada" />
          </div>
          <div>
            <label className="label">Observações</label>
            <textarea className="input" rows={2} disabled={!(canEdit || creating)} value={form.observacoes ?? ''} onChange={(e) => setForm({ ...form, observacoes: e.target.value || null })} placeholder="Notas adicionais" />
          </div>
        </div>
      </CaseView>

      <ConfirmDialog
        open={!!deleteTarget}
        title="Excluir Ordem de Serviço"
        message={`Tem certeza que deseja excluir a OS "${deleteTarget?.numero}"? Esta ação não pode ser desfeita.`}
        confirmLabel="Excluir"
        onConfirm={handleDelete}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
