import { useState, useEffect } from 'react';
import { Plus, Pencil, Trash2, Package, AlertTriangle, ArrowDownToLine } from 'lucide-react';
import { supabase } from '@/lib/supabase';
import { useAuth } from '@/contexts/AuthContext';
import { toast } from '@/lib/toast';
import { friendlyError } from '@/lib/errors';
import { DataTable, PageHeader, type Column } from '@/components/DataTable';
import { CaseView } from '@/components/CaseView';
import { ConfirmDialog } from '@/components/ConfirmDialog';
import { Button, Badge, LoadingSpinner, formatCurrency, MetricCard } from '@/components/ui';
import type { EstoqueItem } from '@/types';

const categoriaLabels: Record<EstoqueItem['categoria'], string> = {
  rastreador: 'Rastreador',
  acessorio: 'Acessório',
  simcard: 'SIM Card',
  ferramenta: 'Ferramenta',
};

const categoriaColors: Record<EstoqueItem['categoria'], 'blue' | 'purple' | 'green' | 'orange'> = {
  rastreador: 'blue',
  acessorio: 'purple',
  simcard: 'green',
  ferramenta: 'orange',
};

export function Estoque() {
  const { profile } = useAuth();
  const role = profile?.role;
  const canCreate = role === 'operador' || role === 'supervisor' || role === 'diretoria' || role === 'administrador';
  const canEdit = role === 'supervisor' || role === 'diretoria' || role === 'administrador';
  const canDelete = role === 'diretoria' || role === 'administrador';

  const [data, setData] = useState<EstoqueItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [editing, setEditing] = useState<EstoqueItem | null>(null);
  const [creating, setCreating] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<EstoqueItem | null>(null);
  const [form, setForm] = useState<Partial<EstoqueItem>>({});
  const [stockFilter, setStockFilter] = useState<'all' | 'low' | 'empty'>('all');
  const [movementTarget, setMovementTarget] = useState<EstoqueItem | null>(null);
  const [movementType, setMovementType] = useState<'entrada' | 'consumo' | 'retorno'>('entrada');
  const [movementQuantity, setMovementQuantity] = useState(1);
  const [movementNotes, setMovementNotes] = useState('');
  const [movementSaving, setMovementSaving] = useState(false);
  const [movementKey, setMovementKey] = useState('');
  const canChangeForm = creating ? canCreate : canEdit;

  const loadData = async () => {
    const { data: rows } = await supabase.from('estoque').select('*').order('nome');
    setData((rows || []) as EstoqueItem[]);
    setLoading(false);
  };

  useEffect(() => { loadData(); }, []);

  const openCreate = () => {
    setForm({ categoria: 'rastreador', quantidade: 0, quantidade_minima: 0, preco_unitario: 0 });
    setCreating(true);
    setEditing(null);
  };

  const openEdit = (row: EstoqueItem) => {
    setForm(row);
    setEditing(row);
    setCreating(false);
  };

  const closeDrawer = () => {
    setCreating(false);
    setEditing(null);
    setForm({});
  };

  const handleSave = async () => {
    if (!(creating ? canCreate : canEdit)) { toast.error('Você não tem permissão para esta operação.'); return; }
    if (!form.nome?.trim()) { toast.error('Nome é obrigatório'); return; }
    const payload: Record<string, unknown> = { ...form };
    delete payload.id;
    delete payload.created_at;
    delete payload.updated_at;
    Object.keys(payload).forEach((k) => { if (payload[k] === '') payload[k] = null; });
    // O saldo nunca é editado diretamente. Toda alteração passa pela RPC de movimentação.
    if (editing) delete payload.quantidade;
    else payload.quantidade = 0;
    if (payload.quantidade_minima != null) payload.quantidade_minima = Number(payload.quantidade_minima);
    if (payload.preco_unitario != null) payload.preco_unitario = Number(payload.preco_unitario);

    const { error } = editing
      ? await supabase.from('estoque').update(payload).eq('id', editing.id)
      : await supabase.from('estoque').insert(payload);

    if (error) { toast.error(friendlyError(error, 'estoque')); return; }
    toast.success(editing ? 'Item atualizado com sucesso' : 'Item criado com sucesso');
    closeDrawer();
    loadData();
  };

  const handleMovement = async () => {
    if (!movementTarget || !canEdit) return;
    if (!Number.isInteger(movementQuantity) || movementQuantity <= 0) {
      toast.error('Informe uma quantidade inteira maior que zero.');
      return;
    }
    setMovementSaving(true);
    const { error } = await supabase.rpc('registrar_movimentacao_estoque', {
      p_estoque_id: movementTarget.id,
      p_tipo: movementType,
      p_quantidade: movementQuantity,
      p_chave_idempotencia: movementKey,
      p_ordem_servico_id: null,
      p_observacoes: movementNotes.trim() || null,
    });
    setMovementSaving(false);
    if (error) {
      toast.error(friendlyError(error, 'estoque'));
      return;
    }
    toast.success('Movimentação registrada e saldo atualizado.');
    setMovementTarget(null);
    setMovementQuantity(1);
    setMovementNotes('');
    await loadData();
  };

  const handleDelete = async () => {
    if (!deleteTarget) return;
    const { error } = await supabase.from('estoque').delete().eq('id', deleteTarget.id);
    if (error) { toast.error(friendlyError(error, 'estoque')); return; }
    toast.success('Item excluído com sucesso');
    setDeleteTarget(null);
    loadData();
  };

  const lowStockCount = data.filter((d) => d.quantidade <= d.quantidade_minima).length;
  const outOfStockCount = data.filter((d) => d.quantidade === 0).length;
  const totalValue = data.reduce((sum, d) => sum + d.quantidade * d.preco_unitario, 0);
  const visibleData = stockFilter === 'low'
    ? data.filter((item) => item.quantidade <= item.quantidade_minima)
    : stockFilter === 'empty'
      ? data.filter((item) => item.quantidade === 0)
      : data;

  const columns: Column<EstoqueItem>[] = [
    { key: 'nome', header: 'Item', sortable: true, render: (r) => (
      <div className="flex items-center gap-2">
        <span className="font-medium text-slate-900 dark:text-white">{r.nome}</span>
        {r.quantidade === 0 && <Badge color="red">Esgotado</Badge>}
        {r.quantidade > 0 && r.quantidade <= r.quantidade_minima && <Badge color="yellow">Baixo</Badge>}
      </div>
    ) },
    { key: 'categoria', header: 'Categoria', sortable: true, render: (r) => <Badge color={categoriaColors[r.categoria]}>{categoriaLabels[r.categoria]}</Badge> },
    { key: 'quantidade', header: 'Qtd', sortable: true, sortValue: (r) => r.quantidade, render: (r) => {
      const isLow = r.quantidade <= r.quantidade_minima;
      return <span className={`font-semibold ${isLow ? 'text-red-600 dark:text-red-400' : 'text-slate-900 dark:text-white'}`}>{r.quantidade}</span>;
    } },
    { key: 'quantidade_minima', header: 'Mín', sortable: true, sortValue: (r) => r.quantidade_minima, render: (r) => <span className="text-slate-400">{r.quantidade_minima}</span> },
    { key: 'preco_unitario', header: 'Preço Unit.', sortable: true, sortValue: (r) => r.preco_unitario, render: (r) => formatCurrency(r.preco_unitario) },
    { key: 'fornecedor', header: 'Fornecedor', render: (r) => r.fornecedor || '-' },
    {
      key: 'actions', header: '', render: (row) => (
        <div className="flex items-center gap-1" onClick={(e) => e.stopPropagation()}>
          {canEdit && <button onClick={() => { setMovementTarget(row); setMovementType('entrada'); setMovementQuantity(1); setMovementNotes(''); setMovementKey(crypto.randomUUID()); }} className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors" title="Movimentar saldo"><ArrowDownToLine className="w-4 h-4 text-emerald-600" /></button>}
          {canEdit && <button onClick={() => openEdit(row)} className="p-1.5 rounded-lg hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors" title="Editar dados do item"><Pencil className="w-4 h-4 text-slate-500" /></button>}
          {canDelete && <button onClick={() => setDeleteTarget(row)} className="p-1.5 rounded-lg hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors" title="Excluir"><Trash2 className="w-4 h-4 text-red-500" /></button>}
        </div>
      ),
    },
  ];

  if (loading) return <LoadingSpinner />;

  return (
    <div>
      <PageHeader
        title="Estoque"
        subtitle="Controle de equipamentos e insumos"
        action={canCreate ? <Button onClick={openCreate}><Plus className="w-4 h-4" /> Novo Item</Button> : undefined}
      />

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-4">
        <MetricCard label="Total de Itens" value={data.length} icon={Package} accent="blue" onClick={() => setStockFilter('all')} />
        <MetricCard label="Itens em Baixa" value={lowStockCount} icon={AlertTriangle} accent="yellow" onClick={() => setStockFilter('low')} />
        <MetricCard label="Esgotados" value={outOfStockCount} icon={AlertTriangle} accent="red" onClick={() => setStockFilter('empty')} />
        <MetricCard label="Valor em Estoque" value={formatCurrency(totalValue)} icon={Package} accent="green" onClick={() => setStockFilter('all')} />
      </div>

      <DataTable
        data={visibleData}
        columns={columns}
        searchKeys={['nome', 'fornecedor']}
        onRowClick={openEdit}
        emptyMessage="Nenhum item em estoque"
      />

      <CaseView
        open={creating || !!editing}
        title={editing ? 'Editar Item' : 'Novo Item'}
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
            <input className="input" disabled={!canChangeForm} value={form.nome ?? ''} onChange={(e) => setForm({ ...form, nome: e.target.value })} placeholder="Nome do item" />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <div>
              <label className="label">Categoria</label>
              <select className="input" disabled={!canChangeForm} value={form.categoria ?? 'rastreador'} onChange={(e) => setForm({ ...form, categoria: e.target.value as EstoqueItem['categoria'] })}>
                <option value="rastreador">Rastreador</option>
                <option value="acessorio">Acessório</option>
                <option value="simcard">SIM Card</option>
                <option value="ferramenta">Ferramenta</option>
              </select>
            </div>
            <div>
              <label className="label">Fornecedor</label>
              <input className="input" disabled={!canEdit} value={form.fornecedor ?? ''} onChange={(e) => setForm({ ...form, fornecedor: e.target.value })} placeholder="Nome do fornecedor" />
            </div>
          </div>
          <div className="grid grid-cols-3 gap-4">
            <div>
              <label className="label">Saldo atual</label>
              <input className="input" type="number" disabled value={editing?.quantidade ?? 0} />
              <p className="text-xs text-slate-500 mt-1">O saldo só muda por movimentação registrada.</p>
            </div>
            <div>
              <label className="label">Qtd. Mínima</label>
              <input className="input" type="number" disabled={!canEdit} value={form.quantidade_minima ?? 0} onChange={(e) => setForm({ ...form, quantidade_minima: e.target.value === '' ? 0 : Number(e.target.value) })} />
            </div>
            <div>
              <label className="label">Preço Unit. (R$)</label>
              <input className="input" type="number" step="0.01" disabled={!canEdit} value={form.preco_unitario ?? 0} onChange={(e) => setForm({ ...form, preco_unitario: e.target.value === '' ? 0 : Number(e.target.value) })} />
            </div>
          </div>
          <div>
            <label className="label">Observações</label>
            <textarea className="input" rows={3} disabled={!canEdit} value={form.observacoes ?? ''} onChange={(e) => setForm({ ...form, observacoes: e.target.value || null })} placeholder="Notas sobre o item" />
          </div>
        </div>
      </CaseView>

      <CaseView
        open={!!movementTarget}
        title="Movimentação de estoque"
        onClose={() => setMovementTarget(null)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setMovementTarget(null)}>Cancelar</Button>
            <Button variant="primary" disabled={movementSaving} onClick={handleMovement}>{movementSaving ? 'Registrando...' : 'Confirmar movimentação'}</Button>
          </>
        }
      >
        <div className="space-y-4">
          <div>
            <label className="label">Item</label>
            <input className="input" disabled value={movementTarget?.nome ?? ''} />
          </div>
          <div>
            <label className="label">Tipo de movimentação</label>
            <select className="input" value={movementType} onChange={(e) => setMovementType(e.target.value as typeof movementType)}>
              <option value="entrada">Entrada — compra/recebimento</option>
              <option value="consumo">Consumo — saída/instalação</option>
              <option value="retorno">Retorno — equipamento devolvido</option>
            </select>
          </div>
          <div>
            <label className="label">Quantidade</label>
            <input className="input" type="number" min="1" step="1" value={movementQuantity} onChange={(e) => setMovementQuantity(Number(e.target.value))} />
          </div>
          <div>
            <label className="label">Observações</label>
            <textarea className="input" rows={3} value={movementNotes} onChange={(e) => setMovementNotes(e.target.value)} placeholder="Motivo, fornecedor ou referência da movimentação" />
          </div>
        </div>
      </CaseView>

      <ConfirmDialog
        open={!!deleteTarget}
        title="Excluir Item"
        message={`Tem certeza que deseja excluir "${deleteTarget?.nome}"? Esta ação não pode ser desfeita.`}
        confirmLabel="Excluir"
        onConfirm={handleDelete}
        onCancel={() => setDeleteTarget(null)}
      />
    </div>
  );
}
