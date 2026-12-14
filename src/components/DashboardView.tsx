import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  CalendarClock,
  CheckCircle2,
  Clock,
  RefreshCw,
} from 'lucide-react';
import type { CanonicalDatasetPublic, FinancialTransaction } from '../../shared/types.ts';
import {
  computeContractAlerts,
  computeDashboardMetrics,
  computeExpensesByCategory,
  computeMonthlyFilterMetrics,
  computeMonthlySeries,
} from '../lib/metrics.ts';
import { formatBRL, formatDateBR } from '../../shared/utils.ts';
import {
  ExpenseCategoryChart,
  MonthlyResultChart,
  OccupancyDonutChart,
  PendingBreakdownChart,
  RevenueEvolutionChart,
  RevenueVsExpensesChart,
} from './Charts.tsx';
import { PageHeader, SectionSurface, UI_BTN_SECONDARY, UI_SELECT } from './ui.tsx';

interface DashboardViewProps {
  dataset: CanonicalDatasetPublic;
  onSettleTransaction: (tx: FinancialTransaction) => Promise<void> | void;
  onNavigate: (tab: 'units' | 'residents' | 'finance' | 'reports' | 'settings' | 'sync') => void;
  onRefresh?: () => Promise<void>;
}

export const DashboardView: React.FC<DashboardViewProps> = ({
  dataset,
  onSettleTransaction,
  onNavigate,
  onRefresh,
}) => {
  const { availableMonths, monthsWithData } = useMemo(() => {
    const withData = new Set<string>();
    for (const tx of dataset.financialTransactions) {
      if (/^\d{4}-\d{2}/.test(tx.dataVencimento)) {
        withData.add(tx.dataVencimento.slice(0, 7));
      }
    }
    const all = new Set<string>(withData);
    const todayMonth = new Date().toISOString().slice(0, 7);
    all.add(todayMonth);
    return {
      availableMonths: Array.from(all).sort().reverse(),
      monthsWithData: Array.from(withData).sort().reverse(),
    };
  }, [dataset.financialTransactions]);

  const [selectedMonth, setSelectedMonth] = useState<string>(() => {
    const todayMonth = new Date().toISOString().slice(0, 7);
    return monthsWithData.includes(todayMonth)
      ? todayMonth
      : monthsWithData[0] || availableMonths[0] || todayMonth;
  });
  const [refreshing, setRefreshing] = useState(false);
  const [settlingId, setSettlingId] = useState<string | null>(null);
  const [settleError, setSettleError] = useState<string | null>(null);

  useEffect(() => {
    if (!availableMonths.includes(selectedMonth)) {
      setSelectedMonth(monthsWithData[0] || availableMonths[0] || selectedMonth);
    }
  }, [availableMonths, monthsWithData, selectedMonth]);

  const metrics = useMemo(
    () => computeDashboardMetrics(dataset.units, dataset.financialTransactions),
    [dataset.units, dataset.financialTransactions]
  );

  const monthlySeries = useMemo(
    () => computeMonthlySeries(dataset.financialTransactions, false),
    [dataset.financialTransactions]
  );

  const expenseCategories = useMemo(
    () => computeExpensesByCategory(dataset.financialTransactions),
    [dataset.financialTransactions]
  );

  const contractAlerts = useMemo(
    () =>
      computeContractAlerts(
        dataset.units,
        dataset.settings.alertaContratoVencendoDias || 60
      ),
    [dataset.units, dataset.settings.alertaContratoVencendoDias]
  );

  const monthlyFlow = useMemo(
    () => computeMonthlyFilterMetrics(dataset.financialTransactions, selectedMonth),
    [dataset.financialTransactions, selectedMonth]
  );

  const recentTransactions = useMemo(() => {
    return [...dataset.financialTransactions]
      .sort((a, b) => b.dataVencimento.localeCompare(a.dataVencimento))
      .slice(0, 8);
  }, [dataset.financialTransactions]);

  const unitLabelMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const u of dataset.units) {
      map.set(u.idUnidade, u.codigoExibicao);
    }
    return map;
  }, [dataset.units]);

  const maintenanceCount = dataset.units.filter((u) => u.disponibilidade === 'Manutenção').length;
  const openDiscrepancies = dataset.discrepancies.filter((d) => d.status === 'open').length;
  const activeResidentsCount = dataset.residents.filter((r) => r.status === 'Ativo').length;

  const handleRefreshClick = async () => {
    if (!onRefresh) return;
    setRefreshing(true);
    try {
      await onRefresh();
    } finally {
      setRefreshing(false);
    }
  };

  const handleSettleClick = async (tx: FinancialTransaction) => {
    setSettleError(null);
    setSettlingId(tx.idLancamento);
    try {
      await onSettleTransaction(tx);
    } catch (err) {
      setSettleError(err instanceof Error ? err.message : 'Erro ao liquidar lançamento.');
    } finally {
      setSettlingId(null);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="Painel Financeiro e Operacional"
        description="Acompanhamento consolidado de ocupação, receitas liquidadas, extras, despesas, contas a vencer e vigência de contratos."
        meta={
          <>
            <span>Competência mensal: {selectedMonth.split('-').reverse().join('/')}</span>
            <span aria-hidden="true">·</span>
            <span>{dataset.financialTransactions.length} lançamentos na base</span>
          </>
        }
        actions={
          <>
            {onRefresh && (
              <button
                type="button"
                onClick={handleRefreshClick}
                disabled={refreshing}
                className={UI_BTN_SECONDARY}
              >
                <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin' : ''}`} />
                <span>Atualizar</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => onNavigate('reports')}
              className={UI_BTN_SECONDARY}
            >
              <span>Relatórios</span>
              <ArrowRight className="w-4 h-4" />
            </button>
          </>
        }
      />

      {openDiscrepancies > 0 && (
        <div className="bg-white dark:bg-[#12202B] border border-[#B78A4A]/45 rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div className="flex items-start gap-3 text-sm text-[#172A3A] dark:text-[#EFF2EF]">
            <AlertTriangle className="w-4 h-4 text-[#B78A4A] shrink-0 mt-0.5" />
            <span>
              A auditoria histórica sinalizou{' '}
              <strong className="font-semibold">{openDiscrepancies} observações abertas</strong>{' '}
              (como duplicidade de numeração nas unidades originais e {metrics.unclassifiedCount} multas históricas sem tipo). Os registros originais seguem preservados.
            </span>
          </div>
          <button
            type="button"
            onClick={() => onNavigate('sync')}
            className="text-xs font-semibold text-[#172A3A] dark:text-[#CFA262] underline underline-offset-4 hover:opacity-80 whitespace-nowrap shrink-0 self-start sm:self-center cursor-pointer"
          >
            Revisar Auditoria
          </button>
        </div>
      )}

      {/* Unified Financial KPI Strip (Focal Anchor) */}
      <section
        aria-label="Indicadores financeiros consolidados"
        className="bg-white dark:bg-[#12202B] border border-[#E2E5DF] dark:border-[#233748] rounded-xl overflow-hidden"
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-[#E2E5DF] dark:divide-[#233748]">
          <div className="p-5">
            <div className="text-xs font-medium text-[#687783] dark:text-[#8698A6]">
              Resultado Líquido
            </div>
            <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-[#27836B] dark:text-[#45B698]">
              {formatBRL(metrics.resultadoLiquido)}
            </div>
            <div className="mt-1 text-xs text-[#687783] dark:text-[#8698A6]">
              Receita Bruta − Despesas
            </div>
          </div>

          <div className="p-5">
            <div className="text-xs font-medium text-[#687783] dark:text-[#8698A6]">
              Receita Bruta (Liquidada + Extras)
            </div>
            <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-[#172A3A] dark:text-[#EFF2EF]">
              {formatBRL(metrics.receitaBruta)}
            </div>
            <div className="mt-1 text-xs text-[#687783] dark:text-[#8698A6] font-mono tabular-nums">
              Principal: {formatBRL(metrics.receitaPrincipalLiquidada)}
            </div>
          </div>

          <div className="p-5">
            <div className="text-xs font-medium text-[#687783] dark:text-[#8698A6]">
              Extras e Multas
            </div>
            <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-[#B78A4A] dark:text-[#CFA262]">
              {formatBRL(metrics.extrasEMultas)}
            </div>
            <div className="mt-1 text-xs text-[#687783] dark:text-[#8698A6]">
              Multas e acréscimos acumulados
            </div>
          </div>

          <div className="p-5">
            <div className="text-xs font-medium text-[#687783] dark:text-[#8698A6]">
              Despesas Liquidadas
            </div>
            <div className="mt-2 text-2xl font-bold font-mono tabular-nums text-[#C65C55] dark:text-[#E27D76]">
              {formatBRL(metrics.despesas)}
            </div>
            <div className="mt-1 text-xs text-[#687783] dark:text-[#8698A6] font-mono tabular-nums">
              A vencer: {formatBRL(metrics.totalDespesasPendentes)}
            </div>
          </div>
        </div>

        {/* Operational Strip separated by hairline */}
        <div className="border-t border-[#E2E5DF] dark:border-[#233748] bg-[#F9FAF7] dark:bg-[#172937]/50 grid grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-[#E2E5DF] dark:divide-[#233748]">
          <div className="px-5 py-3.5 flex items-baseline justify-between gap-2">
            <span className="text-xs text-[#687783] dark:text-[#8698A6]">Total de Unidades</span>
            <span className="text-base font-bold font-mono tabular-nums text-[#172A3A] dark:text-[#EFF2EF]">
              {metrics.totalUnidades}
            </span>
          </div>

          <div className="px-5 py-3.5 flex items-baseline justify-between gap-2">
            <span className="text-xs text-[#687783] dark:text-[#8698A6]">
              Ocupadas ({activeResidentsCount} moradores)
            </span>
            <span className="text-base font-bold font-mono tabular-nums text-[#27836B] dark:text-[#45B698]">
              {metrics.unidadesOcupadas}
            </span>
          </div>

          <div className="px-5 py-3.5 flex items-baseline justify-between gap-2">
            <span className="text-xs text-[#687783] dark:text-[#8698A6]">Disponíveis</span>
            <span className="text-base font-bold font-mono tabular-nums text-[#B78A4A] dark:text-[#CFA262]">
              {metrics.unidadesDisponiveis}
            </span>
          </div>

          <div className="px-5 py-3.5 flex items-baseline justify-between gap-2">
            <span className="text-xs text-[#687783] dark:text-[#8698A6]">
              Pagamentos Pendentes
            </span>
            <span className="text-base font-bold font-mono tabular-nums text-[#172A3A] dark:text-[#EFF2EF]">
              {metrics.lancamentosPendentes.length} ({metrics.taxaOcupacao.toFixed(0)}% ocup.)
            </span>
          </div>
        </div>
      </section>

      {/* Primary Section: Contas a Vencer + Fluxo Financeiro Mensal */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <SectionSurface
          title="Contas a Vencer e Pagamentos Pendentes"
          subtitle={`${metrics.lancamentosPendentes.length} em aberto · ${formatBRL(
            metrics.totalReceitasPendentes
          )} a receber · ${formatBRL(metrics.totalDespesasPendentes)} a pagar`}
          action={
            <button
              type="button"
              onClick={() => onNavigate('finance')}
              className="inline-flex items-center gap-1 text-xs font-semibold text-[#172A3A] dark:text-[#CFA262] hover:underline whitespace-nowrap cursor-pointer"
            >
              Abrir Financeiro <ArrowRight className="w-3.5 h-3.5" />
            </button>
          }
          noPadding
          className="lg:col-span-7"
        >
          {settleError && (
            <div className="mx-4 mt-3 text-xs text-[#C65C55] dark:text-[#E27D76] border border-[#C65C55]/35 rounded-lg p-2.5">
              {settleError}
            </div>
          )}
          {metrics.lancamentosPendentes.length === 0 ? (
            <div className="py-12 px-6 text-center text-sm text-[#687783] dark:text-[#8698A6]">
              Nenhum pagamento pendente no momento.
            </div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-[#687783] dark:text-[#8698A6] bg-[#F9FAF7] dark:bg-[#172937]/60 border-b border-[#E2E5DF] dark:border-[#233748]">
                    <th className="py-2.5 px-4 font-medium">Descrição</th>
                    <th className="py-2.5 px-3 font-medium">Contraparte</th>
                    <th className="py-2.5 px-3 font-medium hidden sm:table-cell">Unidade</th>
                    <th className="py-2.5 px-3 font-medium">Vencimento</th>
                    <th className="py-2.5 px-3 font-medium text-right">Valor</th>
                    <th className="py-2.5 px-3 font-medium hidden md:table-cell">Status</th>
                    <th className="py-2.5 px-4 font-medium text-right">Ação</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E2E5DF] dark:divide-[#233748]">
                  {metrics.lancamentosPendentes.map((tx) => {
                    const totalVal = (tx.valor ?? 0) + (tx.extraMulta ?? 0);
                    const unitLabel = tx.idUnidade ? unitLabelMap.get(tx.idUnidade) || tx.idUnidade : '—';
                    return (
                      <tr
                        key={tx.idLancamento}
                        className="hover:bg-[#F9FAF7] dark:hover:bg-[#172937]/40"
                      >
                        <td className="py-2.5 px-4">
                          <div className="font-medium text-[#172A3A] dark:text-[#EFF2EF]">
                            {tx.descricao}
                          </div>
                          <div className="text-xs text-[#687783] dark:text-[#8698A6]">
                            {tx.tipo || 'Sem tipo'} · {tx.idLancamento}
                          </div>
                        </td>
                        <td className="py-2.5 px-3 text-xs text-[#435666] dark:text-[#B7C4CE]">
                          {tx.contraparte || 'Não informado'}
                        </td>
                        <td className="py-2.5 px-3 text-xs text-[#687783] dark:text-[#8698A6] hidden sm:table-cell whitespace-nowrap">
                          {unitLabel}
                        </td>
                        <td className="py-2.5 px-3 font-mono tabular-nums text-xs text-[#435666] dark:text-[#B7C4CE] whitespace-nowrap">
                          {formatDateBR(tx.dataVencimento)}
                        </td>
                        <td
                          className={`py-2.5 px-3 text-right font-mono tabular-nums font-semibold whitespace-nowrap ${
                            tx.tipo === 'Despesa'
                              ? 'text-[#C65C55] dark:text-[#E27D76]'
                              : 'text-[#27836B] dark:text-[#45B698]'
                          }`}
                        >
                          {tx.tipo === 'Despesa' ? '-' : '+'}
                          {formatBRL(totalVal)}
                        </td>
                        <td className="py-2.5 px-3 text-xs text-[#B78A4A] dark:text-[#CFA262] hidden md:table-cell whitespace-nowrap">
                          {tx.status}
                        </td>
                        <td className="py-2.5 px-4 text-right whitespace-nowrap">
                          <button
                            type="button"
                            disabled={settlingId === tx.idLancamento}
                            onClick={() => void handleSettleClick(tx)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-[#27836B] dark:text-[#45B698] hover:bg-[#27836B]/10 border border-[#27836B]/30 rounded-md cursor-pointer whitespace-nowrap disabled:opacity-50"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            {settlingId === tx.idLancamento ? 'Salvando...' : 'Liquidar'}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </SectionSurface>

        {/* Fluxo Financeiro Mensal */}
        <SectionSurface
          title="Fluxo Financeiro Mensal"
          subtitle="Consolidado real pela competência selecionada"
          action={
            <select
              aria-label="Selecionar competência do fluxo mensal"
              value={selectedMonth}
              onChange={(e) => setSelectedMonth(e.target.value)}
              className={`${UI_SELECT} h-8 px-2.5 text-xs font-mono`}
            >
              {availableMonths.map((m) => (
                <option key={m} value={m}>
                  {m.split('-').reverse().join('/')}
                </option>
              ))}
            </select>
          }
          className="lg:col-span-5 flex flex-col justify-between"
        >
          <div className="space-y-4">
            <div className="grid grid-cols-3 divide-x divide-[#E2E5DF] dark:divide-[#233748] py-2 border-b border-[#E2E5DF] dark:border-[#233748]">
              <div className="pr-3">
                <div className="text-[11px] text-[#687783] dark:text-[#8698A6]">Receitas</div>
                <div className="mt-0.5 text-sm font-bold font-mono tabular-nums text-[#27836B] dark:text-[#45B698]">
                  {formatBRL(monthlyFlow.receitas)}
                </div>
              </div>
              <div className="px-3">
                <div className="text-[11px] text-[#687783] dark:text-[#8698A6]">Despesas</div>
                <div className="mt-0.5 text-sm font-bold font-mono tabular-nums text-[#C65C55] dark:text-[#E27D76]">
                  {formatBRL(monthlyFlow.despesas)}
                </div>
              </div>
              <div className="pl-3">
                <div className="text-[11px] text-[#687783] dark:text-[#8698A6]">Resultado</div>
                <div className="mt-0.5 text-sm font-bold font-mono tabular-nums text-[#172A3A] dark:text-[#EFF2EF]">
                  {formatBRL(monthlyFlow.resultado)}
                </div>
              </div>
            </div>

            {monthlyFlow.items.length === 0 ? (
              <div className="py-10 text-center text-xs text-[#687783] dark:text-[#8698A6]">
                Nenhum lançamento registrado para {selectedMonth.split('-').reverse().join('/')}.
              </div>
            ) : (
              <div className="divide-y divide-[#E2E5DF] dark:divide-[#233748] max-h-64 overflow-y-auto">
                {monthlyFlow.items.map((item) => (
                  <div
                    key={item.idLancamento}
                    className="py-2.5 flex items-center justify-between gap-3 text-xs"
                  >
                    <div className="min-w-0">
                      <div className="font-medium text-[#172A3A] dark:text-[#EFF2EF] truncate">
                        {item.descricao}
                      </div>
                      <div className="text-[#687783] dark:text-[#8698A6]">
                        {formatDateBR(item.dataVencimento)} · {item.status}
                      </div>
                    </div>
                    <span
                      className={`font-mono tabular-nums font-semibold shrink-0 ${
                        item.tipo === 'Despesa'
                          ? 'text-[#C65C55] dark:text-[#E27D76]'
                          : 'text-[#27836B] dark:text-[#45B698]'
                      }`}
                    >
                      {item.tipo === 'Despesa' ? '-' : '+'}
                      {formatBRL((item.valor ?? 0) + (item.extraMulta ?? 0))}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </SectionSurface>
      </div>

      {/* Contracts & Recent History */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <SectionSurface
          title="Contratos e Renovações"
          subtitle="Aviso automático com 40 dias de antecedência sobre o término vigente"
          action={
            <button
              type="button"
              onClick={() => onNavigate('units')}
              className="text-xs font-semibold text-[#172A3A] dark:text-[#CFA262] hover:underline whitespace-nowrap cursor-pointer"
            >
              Gerenciar unidades
            </button>
          }
          className="lg:col-span-6"
        >
          <div className="divide-y divide-[#E2E5DF] dark:divide-[#233748]">
            {contractAlerts.map((alert) => {
              const resident = dataset.residents.find(
                (r) => r.idUnidade === alert.unit.idUnidade && r.status === 'Ativo'
              );
              return (
                <div
                  key={alert.unit.idUnidade}
                  className="py-3 first:pt-0 last:pb-0 flex items-start justify-between gap-4"
                >
                  <div>
                    <div className="flex items-center gap-2 text-sm font-semibold text-[#172A3A] dark:text-[#EFF2EF]">
                      <CalendarClock className="w-4 h-4 text-[#B78A4A] shrink-0" />
                      <span>{alert.unit.codigoExibicao}</span>
                      <span className="text-xs font-normal text-[#687783] dark:text-[#8698A6]">
                        · {resident ? resident.nome : 'Sem morador vinculado'}
                      </span>
                    </div>
                    <div className="mt-1 text-xs text-[#435666] dark:text-[#B7C4CE]">
                      {alert.message}
                    </div>
                    <div className="mt-1 text-xs font-mono tabular-nums text-[#687783] dark:text-[#8698A6]">
                      Término: {formatDateBR(alert.unit.fimContrato)} · Aviso 40d:{' '}
                      {formatDateBR(alert.unit.dataAvisoRenovacao)}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <span
                      className={`text-xs font-semibold ${
                        alert.level === 'vencido'
                          ? 'text-[#C65C55] dark:text-[#E27D76]'
                          : alert.level === 'aviso_40_dias' ||
                            alert.level === 'proximo_vencimento' ||
                            alert.level === 'disponivel'
                          ? 'text-[#B78A4A] dark:text-[#CFA262]'
                          : 'text-[#27836B] dark:text-[#45B698]'
                      }`}
                    >
                      {alert.level === 'vencido'
                        ? 'Vencido'
                        : alert.level === 'aviso_40_dias'
                        ? 'Aviso 40d ativo'
                        : alert.level === 'proximo_vencimento'
                        ? 'Próx. vencimento'
                        : alert.level === 'disponivel'
                        ? 'Disponível'
                        : 'Vigente'}
                    </span>
                    <div className="text-xs font-mono tabular-nums text-[#687783] dark:text-[#8698A6] mt-0.5">
                      {formatBRL(alert.unit.valorAluguel)}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </SectionSurface>

        <SectionSurface
          title="Histórico Recente"
          subtitle="Últimos 8 lançamentos ordenados por vencimento"
          action={<Clock className="w-4 h-4 text-[#687783] dark:text-[#8698A6]" />}
          className="lg:col-span-6"
        >
          <div className="divide-y divide-[#E2E5DF] dark:divide-[#233748]">
            {recentTransactions.map((tx) => {
              const val = (tx.valor ?? 0) + (tx.extraMulta ?? 0);
              return (
                <div
                  key={tx.idLancamento}
                  className="py-2.5 first:pt-0 last:pb-0 flex items-center justify-between gap-3 text-xs"
                >
                  <div className="min-w-0">
                    <div className="font-medium text-[#172A3A] dark:text-[#EFF2EF] truncate">
                      {tx.descricao}
                    </div>
                    <div className="text-[#687783] dark:text-[#8698A6] truncate">
                      {formatDateBR(tx.dataVencimento)} · {tx.contraparte || 'Não informado'} ·{' '}
                      {tx.status}
                    </div>
                  </div>
                  <span
                    className={`font-mono tabular-nums font-semibold shrink-0 ${
                      tx.tipo === 'Despesa'
                        ? 'text-[#C65C55] dark:text-[#E27D76]'
                        : tx.tipo === 'Receita'
                        ? 'text-[#27836B] dark:text-[#45B698]'
                        : 'text-[#B78A4A] dark:text-[#CFA262]'
                    }`}
                  >
                    {tx.tipo === 'Despesa' ? '-' : '+'}
                    {formatBRL(val)}
                  </span>
                </div>
              );
            })}
          </div>
        </SectionSurface>
      </div>

      {/* 6 Real-Data Charts Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <SectionSurface
          title="Receitas versus Despesas"
          subtitle="Últimos 12 meses liquidados"
        >
          <RevenueVsExpensesChart series={monthlySeries} />
        </SectionSurface>

        <SectionSurface
          title="Resultado Mensal"
          subtitle="Saldo líquido por competência"
        >
          <MonthlyResultChart series={monthlySeries} />
        </SectionSurface>

        <SectionSurface
          title="Evolução Acumulada da Receita"
          subtitle="Progressão da receita recebida na janela recente"
        >
          <RevenueEvolutionChart series={monthlySeries} />
        </SectionSurface>

        <SectionSurface
          title="Despesas por Categoria"
          subtitle="Distribuição histórica das saídas"
        >
          <ExpenseCategoryChart categories={expenseCategories} />
        </SectionSurface>

        <SectionSurface
          title="Ocupação das Unidades"
          subtitle="Distribuição atual entre ocupadas, disponíveis e manutenção"
        >
          <OccupancyDonutChart
            occupied={metrics.unidadesOcupadas}
            available={metrics.unidadesDisponiveis}
            maintenance={maintenanceCount}
          />
        </SectionSurface>

        <SectionSurface
          title="Valores Pendentes a Vencer"
          subtitle="Projeção líquida das contas em aberto"
        >
          <PendingBreakdownChart
            receitasPendentes={metrics.totalReceitasPendentes}
            despesasPendentes={metrics.totalDespesasPendentes}
          />
        </SectionSurface>
      </div>
    </div>
  );
};
