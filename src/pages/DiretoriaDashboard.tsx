import { useState, useEffect } from 'react';
import {
  DollarSign, TrendingUp, TrendingDown, Users, Truck,
  Wallet, Banknote, AlertTriangle, Activity, CalendarClock,
} from 'lucide-react';
import { loadDiretoriaData, type DiretoriaKPIs, type DiretoriaChartData } from '@/lib/insights';
import type { Associado, Rastreador, FinanceiroRecord } from '@/types';
import { MetricCard, LoadingSpinner, formatCurrency, StatusBadge } from '@/components/ui';
import { CaseView } from '@/components/CaseView';
import { ChartCard, GroupedBarChart, LineChart, DonutChart, HorizontalBarChart } from '@/components/Charts';

export function DiretoriaDashboard() {
  const [kpis, setKpis] = useState<DiretoriaKPIs | null>(null);
  const [charts, setCharts] = useState<DiretoriaChartData | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [records, setRecords] = useState<{ customers: Associado[]; trackers: Rastreador[]; finance: FinanceiroRecord[] } | null>(null);
  const [detailKey, setDetailKey] = useState<string | null>(null);

  useEffect(() => {
    let mounted = true;

    loadDiretoriaData()
      .then((data) => {
        if (!mounted) return;
        setKpis(data.kpis);
        setCharts(data.charts);
        setRecords(data.records);
      })
      .catch((error: unknown) => {
        if (!mounted) return;
        console.error('Falha ao carregar indicadores da diretoria:', error);
        setLoadError(error instanceof Error ? error.message : 'Não foi possível consultar os dados do dashboard.');
      })
      .finally(() => {
        if (mounted) setLoading(false);
      });

    return () => {
      mounted = false;
    };
  }, []);

  if (loading) return <LoadingSpinner />;

  if (loadError || !kpis || !charts || !records) {
    return (
      <div className="card p-6">
        <h2 className="text-base font-semibold text-slate-900 dark:text-white">Não foi possível carregar os indicadores</h2>
        <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">
          {loadError || 'Os dados necessários não foram retornados. Tente atualizar a página.'}
        </p>
        <button
          type="button"
          onClick={() => window.location.reload()}
          className="mt-4 rounded-lg bg-red-600 px-4 py-2 text-sm font-medium text-white hover:bg-red-700"
        >
          Tentar novamente
        </button>
      </div>
    );
  }

  const fmt = (v: number) => formatCurrency(v);
  const growthTrend = kpis.growthVsLastMonth >= 0 ? 'up' : 'down' as 'up' | 'down';
  const activeCustomers = records.customers.filter((customer) => customer.status_pagamento !== 'inadimplente');
  const paidInvoices = records.finance.filter((item) => item.status === 'pago');
  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const overdueInvoices = records.finance.filter((item) =>
    item.status === 'atrasado' || (item.status === 'pendente' && !!item.data_vencimento && item.data_vencimento < today)
  );
  const pendingInvoices = records.finance.filter((item) =>
    item.status === 'pendente' && (!item.data_vencimento || item.data_vencimento >= today)
  );
  const recoveredInvoices = records.finance.filter((item) =>
    item.status === 'pago' && !!item.data_pagamento && !!item.data_vencimento && item.data_vencimento < item.data_pagamento
  );
  const cancelledInvoices = records.finance.filter((item) => item.status === 'cancelado');
  const lastMonthBoundary = new Date();
  lastMonthBoundary.setDate(1);
  lastMonthBoundary.setHours(0, 0, 0, 0);
  const yearBoundary = new Date();
  yearBoundary.setFullYear(yearBoundary.getFullYear() - 1);

  const detailTitles: Record<string, string> = {
    mrr: 'Clientes que compõem a receita recorrente',
    annualRevenue: 'Clientes considerados na receita anual',
    revenueReceived: 'Cobranças recebidas',
    revenueAtRisk: 'Cobranças em atraso',
    revenuePending: 'Cobranças pendentes',
    revenueRecovered: 'Cobranças recuperadas',
    revenueLost: 'Cobranças canceladas',
    recoveryRate: 'Cobranças vencidas e recuperadas',
    growthMonthly: 'Base de clientes do cálculo de crescimento mensal',
    growthYearly: 'Base de clientes do cálculo de crescimento anual',
    activeCustomers: 'Clientes ativos',
    activeVehicles: 'Rastreadores ativos',
  };

  const detailItems = (() => {
    const customerRows = (items: Associado[]) => items.map((item) => ({
      id: item.id,
      name: item.nome,
      detail: [item.telefone, item.plano].filter(Boolean).join(' • ') || 'Sem informações adicionais',
      amount: formatCurrency(item.valor_mensalidade),
      status: item.status_pagamento,
    }));
    const financeRows = (items: FinanceiroRecord[]) => items.map((item) => ({
      id: item.id,
      name: item.descricao || 'Cobrança',
      detail: [records.customers.find((customer) => customer.id === item.associado_id)?.nome, item.data_vencimento ? 'Vencimento: ' + new Date(item.data_vencimento + 'T00:00:00').toLocaleDateString('pt-BR') : 'Sem vencimento'].filter(Boolean).join(' • '),
      amount: formatCurrency(Number(item.valor)),
      status: item.status,
    }));
    const trackerRows = (items: Rastreador[]) => items.map((item) => ({
      id: item.id,
      name: item.imei,
      detail: [item.modelo, item.veiculo_placa, records.customers.find((customer) => customer.id === item.associado_id)?.nome].filter(Boolean).join(' • ') || 'Sem vínculo informado',
      amount: '',
      status: item.status,
    }));

    switch (detailKey) {
      case 'mrr':
      case 'annualRevenue':
        return customerRows(activeCustomers);
      case 'activeCustomers':
        return customerRows(activeCustomers);
      case 'growthMonthly':
        return customerRows(activeCustomers.filter((item) => new Date(item.created_at) < lastMonthBoundary));
      case 'growthYearly':
        return customerRows(activeCustomers.filter((item) => new Date(item.created_at) < yearBoundary));
      case 'revenueReceived':
        return financeRows(paidInvoices);
      case 'revenueAtRisk':
        return financeRows(overdueInvoices);
      case 'revenuePending':
        return financeRows(pendingInvoices);
      case 'revenueRecovered':
        return financeRows(recoveredInvoices);
      case 'revenueLost':
        return financeRows(cancelledInvoices);
      case 'recoveryRate':
        return financeRows([...overdueInvoices, ...recoveredInvoices]);
      case 'activeVehicles':
        return trackerRows(records.trackers.filter((item) => item.status === 'ativo'));
      default:
        return [];
    }
  })();



  return (
    <div className="space-y-5">
      {/* Executive summary banner */}
      <div className="card p-5 bg-gradient-to-r from-slate-900 to-red-950 dark:from-slate-900 dark:to-slate-950 border-0">
        <div className="flex items-center justify-between flex-wrap gap-4">
          <div>
            <h2 className="text-lg font-bold text-white">Visão Executiva</h2>
            <p className="text-sm text-red-300/70 mt-0.5">Indicadores estratégicos da operação</p>
          </div>
          <div className="flex items-center gap-6">
            <div>
              <p className="text-xs text-red-300/60 uppercase tracking-wide">Receita recorrente mensal</p>
              <p className="text-xl font-bold text-white">{fmt(kpis.mrr)}</p>
            </div>
            <div className="w-px h-10 bg-red-800/50" />
            <div>
              <p className="text-xs text-red-300/60 uppercase tracking-wide">Crescimento</p>
              <p className={`text-xl font-bold ${kpis.growthVsLastMonth >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                {kpis.growthVsLastMonth >= 0 ? '+' : ''}{kpis.growthVsLastMonth.toFixed(1)}%
              </p>
            </div>
            <div className="w-px h-10 bg-red-800/50" />
            <div>
              <p className="text-xs text-red-300/60 uppercase tracking-wide">Inadimplência</p>
              <p className="text-xl font-bold text-white">{kpis.churnRate.toFixed(1)}%</p>
            </div>
          </div>
        </div>
      </div>

      {/* Primary KPIs — most important only */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <MetricCard label="Receita recorrente mensal" value={fmt(kpis.mrr)} icon={DollarSign} accent="green" sublabel="Soma das mensalidades dos clientes não inadimplentes" onClick={() => setDetailKey('mrr')} />
        <MetricCard label="Projeção anual recorrente" value={fmt(kpis.annualRevenue)} icon={CalendarClock} accent="green" sublabel="Receita mensal recorrente multiplicada por 12" onClick={() => setDetailKey('annualRevenue')} />
        <MetricCard label="Total recebido" value={fmt(kpis.revenueReceived)} icon={Banknote} accent="green" sublabel="Cobranças registradas como pagas" onClick={() => setDetailKey('revenueReceived')} />
        <MetricCard label="Cobranças vencidas" value={fmt(kpis.revenueAtRisk)} icon={AlertTriangle} accent="red" sublabel={`${overdueInvoices.length} cobranças ainda não pagas após o vencimento`} onClick={() => setDetailKey('revenueAtRisk')} />
      </div>

      {/* Secondary KPIs */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <MetricCard label="Cobranças pendentes" value={fmt(kpis.revenuePending)} icon={Wallet} accent="yellow" sublabel="Cobranças ainda não marcadas como pagas" onClick={() => setDetailKey('revenuePending')} />
        <MetricCard label="Valor recuperado" value={fmt(kpis.revenueRecovered)} icon={Activity} accent="green" sublabel="Cobranças pagas depois do vencimento" onClick={() => setDetailKey('revenueRecovered')} />
        <MetricCard label="Cobranças canceladas" value={fmt(kpis.revenueLost)} icon={TrendingDown} accent="red" sublabel="Valor das cobranças canceladas no financeiro" onClick={() => setDetailKey('revenueLost')} />
        <MetricCard label="Índice de recuperação" value={`${kpis.recoveryRate.toFixed(0)}%`} icon={Activity} accent="orange" sublabel="Percentual das cobranças vencidas que foram pagas" onClick={() => setDetailKey('recoveryRate')} />
      </div>

     

      {/* Growth & customers */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <MetricCard label="Crescimento Mensal" value={`${kpis.growthVsLastMonth >= 0 ? '+' : ''}${kpis.growthVsLastMonth.toFixed(1)}%`} icon={growthTrend === 'up' ? TrendingUp : TrendingDown} accent={growthTrend === 'up' ? 'green' : 'red'} trendValue={`Meta: ${kpis.goals.growthTarget}%`} sublabel="Estimativa baseada na mensalidade dos clientes cadastrados antes do mês atual" onClick={() => setDetailKey('growthMonthly')} />
        <MetricCard label="Crescimento anual" value={`${kpis.yearlyGrowth >= 0 ? '+' : ''}${kpis.yearlyGrowth.toFixed(1)}%`} icon={kpis.yearlyGrowth >= 0 ? TrendingUp : TrendingDown} accent={kpis.yearlyGrowth >= 0 ? 'green' : 'red'} sublabel="Estimativa comparada à base de clientes cadastrada há mais de 12 meses" onClick={() => setDetailKey('growthYearly')} />
        <MetricCard label="Clientes ativos" value={kpis.activeCustomers} icon={Users} accent="red" sublabel={`De ${kpis.totalCustomers} clientes cadastrados`} onClick={() => setDetailKey('activeCustomers')} />
        <MetricCard label="Rastreadores ativos" value={kpis.activeVehicles} icon={Truck} accent="red" sublabel={`De ${kpis.totalVehicles} rastreadores cadastrados`} onClick={() => setDetailKey('activeVehicles')} />
      </div>

      {/* Charts row 1 */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <ChartCard title="Evolução de Receita" subtitle="Recebido, pendente e atrasado (6 meses)">
          <GroupedBarChart
            data={charts.revenueEvolution.map((d) => ({ label: d.month, values: { recebido: d.recebido, pendente: d.pendente, atrasado: d.atrasado } }))}
            series={[
              { key: 'recebido', color: 'green', label: 'Recebido' },
              { key: 'pendente', color: 'amber', label: 'Pendente' },
              { key: 'atrasado', color: 'red', label: 'Atrasado' },
            ]}
          />
        </ChartCard>

        <ChartCard title="Evolução da inadimplência" subtitle="Percentual de clientes inadimplentes nos últimos 6 meses">
          <LineChart
            data={charts.churnEvolution.map((d) => ({ label: d.month, value: d.rate }))}
            color="red"
            valueFormat={(v) => `${v.toFixed(1)}%`}
          />
        </ChartCard>
      </div>

      {/* Charts row 2 */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <ChartCard title="Crescimento de Clientes" subtitle="Total e ativos (6 meses)">
          <GroupedBarChart
            data={charts.customerGrowth.map((d) => ({ label: d.month, values: { total: d.total, ativos: d.ativos } }))}
            series={[
              { key: 'total', color: 'red', label: 'Total' },
              { key: 'ativos', color: 'green', label: 'Ativos' },
            ]}
          />
        </ChartCard>

        <ChartCard title="Fluxo de caixa" subtitle="Valores previstos e recebidos nos últimos 6 meses">
          <GroupedBarChart
            data={charts.cashFlow.map((d) => ({ label: d.month, values: { previsto: d.previsto, realizado: d.realizado } }))}
            series={[
              { key: 'previsto', color: 'red', label: 'Previsto' },
              { key: 'realizado', color: 'green', label: 'Realizado' },
            ]}
          />
        </ChartCard>
      </div>

      {/* Charts row 3 — geographic and segment */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        <ChartCard title="Receita por Segmento" subtitle="Distribuição por plano">
          {charts.revenueBySegment.length > 0 ? (
            <DonutChart
              data={charts.revenueBySegment.slice(0, 5).map((d, i) => ({
                label: d.segment,
                value: d.revenue,
                color: (['red', 'green', 'amber', 'slate', 'orange'] as const)[i % 5],
              }))}
            />
          ) : <div className="text-sm text-slate-400 text-center py-8">Sem dados</div>}
        </ChartCard>

        <ChartCard title="Receita por Cidade" subtitle="Distribuição geográfica">
          {charts.revenueByCity.length > 0 ? (
            <HorizontalBarChart
              data={charts.revenueByCity.slice(0, 6).map((d) => ({ label: d.city, value: d.revenue }))}
              color="red"
              valueFormat={fmt}
            />
          ) : <div className="text-sm text-slate-400 text-center py-8">Sem dados</div>}
        </ChartCard>

        <ChartCard title="Receita por Estado" subtitle="Distribuição estadual">
          {charts.revenueByState && charts.revenueByState.length > 0 ? (
            <HorizontalBarChart
              data={charts.revenueByState.slice(0, 6).map((d) => ({ label: d.state, value: d.revenue }))}
              color="green"
              valueFormat={fmt}
            />
          ) : <div className="text-sm text-slate-400 text-center py-8">Sem dados</div>}
        </ChartCard>
      </div>

      {/* Top 20 customers table */}
      <ChartCard title="Top 20 Clientes por Receita" subtitle="Ranking completo">
        <div className="overflow-x-auto -mx-5">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-200 dark:border-slate-700">
                <th className="text-left px-5 py-2 text-xs font-semibold text-slate-400 uppercase">#</th>
                <th className="text-left px-5 py-2 text-xs font-semibold text-slate-400 uppercase">Cliente</th>
                <th className="text-right px-5 py-2 text-xs font-semibold text-slate-400 uppercase">Receita Anual</th>
                <th className="text-right px-5 py-2 text-xs font-semibold text-slate-400 uppercase">% do Total</th>
              </tr>
            </thead>
            <tbody>
              {charts.topCustomers.map((c, i) => {
                const total = charts.topCustomers.reduce((s, x) => s + x.revenue, 0) || 1;
                const pct = (c.revenue / total) * 100;
                return (
                  <tr key={i} className="border-b border-slate-100 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors">
                    <td className="px-5 py-2 text-slate-400">{i + 1}</td>
                    <td className="px-5 py-2 font-medium text-slate-900 dark:text-white">{c.nome}</td>
                    <td className="px-5 py-2 text-right font-semibold text-slate-900 dark:text-white">{fmt(c.revenue)}</td>
                    <td className="px-5 py-2 text-right text-slate-500">{pct.toFixed(1)}%</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </ChartCard>

      <CaseView open={!!detailKey} title={detailKey ? detailTitles[detailKey] : 'Detalhes'} onClose={() => setDetailKey(null)}>
        {detailKey && (
          <div className="space-y-3">
            <p className="text-xs text-slate-500">{detailItems.length.toLocaleString('pt-BR')} registros encontrados para este indicador.</p>
            {detailItems.length === 0 ? (
              <div className="rounded-lg border border-dashed border-slate-200 p-8 text-center text-sm text-slate-500 dark:border-slate-700">Nenhum registro encontrado.</div>
            ) : (
              <div className="overflow-hidden rounded-lg border border-slate-200 dark:border-slate-700">
                {detailItems.map((item) => (
                  <div key={item.id} className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 px-3 py-3 last:border-0 dark:border-slate-800">
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium text-slate-900 dark:text-white">{item.name}</p>
                      <p className="mt-0.5 text-xs text-slate-500">{item.detail}</p>
                    </div>
                    <div className="flex shrink-0 items-center gap-3">
                      {item.amount && <span className="text-sm font-semibold tabular-nums">{item.amount}</span>}
                      <StatusBadge status={item.status} />
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </CaseView>
    </div>
  );
}

