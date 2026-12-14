import type { FinancialTransaction, Unit } from '../../shared/types.ts';
import { diffDaysISO, getTodayISO } from '../../shared/utils.ts';

export interface DashboardMetrics {
  totalUnidades: number;
  unidadesOcupadas: number;
  unidadesDisponiveis: number;
  taxaOcupacao: number;
  receitaPrincipalLiquidada: number;
  extrasEMultas: number;
  receitaBruta: number;
  despesas: number;
  resultadoLiquido: number;
  totalReceitasPendentes: number;
  totalDespesasPendentes: number;
  lancamentosPendentes: FinancialTransaction[];
  unclassifiedCount: number;
}

export interface MonthlySeriesPoint {
  monthKey: string;
  label: string;
  receitas: number;
  extras: number;
  despesas: number;
  resultado: number;
}

export interface CategoryBreakdownItem {
  category: string;
  amount: number;
  percent: number;
  count: number;
}

export interface ContractAlert {
  unit: Unit;
  daysToContractEnd: number;
  daysToRenewalNotice: number;
  level: 'vencido' | 'aviso_40_dias' | 'proximo_vencimento' | 'disponivel' | 'regular';
  message: string;
}

export function computeDashboardMetrics(
  units: Unit[],
  transactions: FinancialTransaction[]
): DashboardMetrics {
  const totalUnidades = units.length;
  const unidadesOcupadas = units.filter((u) => u.disponibilidade === 'Ocupada').length;
  const unidadesDisponiveis = units.filter((u) => u.disponibilidade === 'Disponível').length;
  const taxaOcupacao = totalUnidades > 0 ? (unidadesOcupadas / totalUnidades) * 100 : 0;

  let receitaPrincipalLiquidada = 0;
  let extrasEMultas = 0;
  let despesas = 0;
  let totalReceitasPendentes = 0;
  let totalDespesasPendentes = 0;
  let unclassifiedCount = 0;

  const lancamentosPendentes: FinancialTransaction[] = [];

  for (const tx of transactions) {
    const val = tx.valor ?? 0;
    const extra = tx.extraMulta ?? 0;

    // Formula E7: =SUM(FINANCEIRO!D:D)
    extrasEMultas += extra;

    if (tx.tipo === null) {
      unclassifiedCount += 1;
    }

    if (tx.status === 'Liquidado/Recebido') {
      if (tx.tipo === 'Receita') {
        receitaPrincipalLiquidada += val;
      } else if (tx.tipo === 'Despesa') {
        despesas += val;
      }
    } else if (tx.status === 'Aguardando pgto') {
      lancamentosPendentes.push(tx);
      if (tx.tipo === 'Receita') {
        totalReceitasPendentes += val + extra;
      } else if (tx.tipo === 'Despesa') {
        totalDespesasPendentes += val;
      }
    }
  }

  // Formula D7: =SUMIFS(..., "Receita", ..., "Liquidado/Recebido") + E7
  const receitaBruta = Number((receitaPrincipalLiquidada + extrasEMultas).toFixed(2));
  const despesasRounded = Number(despesas.toFixed(2));
  // Formula G7: =D7-F7
  const resultadoLiquido = Number((receitaBruta - despesasRounded).toFixed(2));

  lancamentosPendentes.sort((a, b) => a.dataVencimento.localeCompare(b.dataVencimento));

  return {
    totalUnidades,
    unidadesOcupadas,
    unidadesDisponiveis,
    taxaOcupacao,
    receitaPrincipalLiquidada: Number(receitaPrincipalLiquidada.toFixed(2)),
    extrasEMultas: Number(extrasEMultas.toFixed(2)),
    receitaBruta,
    despesas: despesasRounded,
    resultadoLiquido,
    totalReceitasPendentes: Number(totalReceitasPendentes.toFixed(2)),
    totalDespesasPendentes: Number(totalDespesasPendentes.toFixed(2)),
    lancamentosPendentes,
    unclassifiedCount,
  };
}

export function computeMonthlySeries(
  transactions: FinancialTransaction[],
  includePending = false
): MonthlySeriesPoint[] {
  const buckets = new Map<string, { receitas: number; extras: number; despesas: number }>();

  for (const tx of transactions) {
    if (!includePending && tx.status !== 'Liquidado/Recebido') continue;
    const monthKey = tx.dataVencimento.slice(0, 7);
    if (!/^\d{4}-\d{2}$/.test(monthKey)) continue;

    const current = buckets.get(monthKey) || { receitas: 0, extras: 0, despesas: 0 };
    const val = tx.valor ?? 0;
    const extra = tx.extraMulta ?? 0;

    current.extras += extra;
    if (tx.tipo === 'Receita') {
      current.receitas += val;
    } else if (tx.tipo === 'Despesa') {
      current.despesas += val;
    }
    buckets.set(monthKey, current);
  }

  const monthNames = ['Jan', 'Fev', 'Mar', 'Abr', 'Mai', 'Jun', 'Jul', 'Ago', 'Set', 'Out', 'Nov', 'Dez'];

  return Array.from(buckets.entries())
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([monthKey, data]) => {
      const [year, month] = monthKey.split('-');
      const label = `${monthNames[Number(month) - 1]}/${year.slice(2)}`;
      const totalRec = Number((data.receitas + data.extras).toFixed(2));
      const totalDesp = Number(data.despesas.toFixed(2));
      return {
        monthKey,
        label,
        receitas: totalRec,
        extras: Number(data.extras.toFixed(2)),
        despesas: totalDesp,
        resultado: Number((totalRec - totalDesp).toFixed(2)),
      };
    });
}

export function computeExpensesByCategory(
  transactions: FinancialTransaction[]
): CategoryBreakdownItem[] {
  const map = new Map<string, { amount: number; count: number }>();
  let total = 0;

  for (const tx of transactions) {
    if (tx.tipo !== 'Despesa') continue;
    const val = tx.valor ?? 0;
    total += val;
    const prev = map.get(tx.categoriaNormalizada) || { amount: 0, count: 0 };
    map.set(tx.categoriaNormalizada, { amount: prev.amount + val, count: prev.count + 1 });
  }

  return Array.from(map.entries())
    .map(([category, info]) => ({
      category,
      amount: Number(info.amount.toFixed(2)),
      count: info.count,
      percent: total > 0 ? (info.amount / total) * 100 : 0,
    }))
    .sort((a, b) => b.amount - a.amount);
}

export function computeContractAlerts(
  units: Unit[],
  warningWindowDays = 60,
  referenceDateISO = getTodayISO()
): ContractAlert[] {
  return units.map((unit) => {
    const daysToEnd = diffDaysISO(referenceDateISO, unit.fimContrato);
    const daysToNotice = diffDaysISO(referenceDateISO, unit.dataAvisoRenovacao);

    if (unit.disponibilidade === 'Disponível') {
      return {
        unit,
        daysToContractEnd: daysToEnd,
        daysToRenewalNotice: daysToNotice,
        level: 'disponivel',
        message: 'Unidade disponível para nova locação.',
      };
    }

    if (daysToEnd < 0) {
      return {
        unit,
        daysToContractEnd: daysToEnd,
        daysToRenewalNotice: daysToNotice,
        level: 'vencido',
        message: `Contrato vencido há ${Math.abs(daysToEnd)} dias.`,
      };
    }

    if (daysToNotice <= 0 && daysToEnd >= 0) {
      return {
        unit,
        daysToContractEnd: daysToEnd,
        daysToRenewalNotice: daysToNotice,
        level: 'aviso_40_dias',
        message: `Janela de aviso de renovação (40 dias antes) ativa — vence em ${daysToEnd} dias.`,
      };
    }

    if (daysToEnd <= warningWindowDays) {
      return {
        unit,
        daysToContractEnd: daysToEnd,
        daysToRenewalNotice: daysToNotice,
        level: 'proximo_vencimento',
        message: `Contrato vence em ${daysToEnd} dias.`,
      };
    }

    return {
      unit,
      daysToContractEnd: daysToEnd,
      daysToRenewalNotice: daysToNotice,
      level: 'regular',
      message: `Aviso de 40 dias programado para ${unit.dataAvisoRenovacao}.`,
    };
  });
}

export function computeMonthlyFilterMetrics(
  transactions: FinancialTransaction[],
  monthKey: string
): {
  receitas: number;
  despesas: number;
  resultado: number;
  items: FinancialTransaction[];
} {
  const items = transactions.filter((t) => t.dataVencimento.startsWith(monthKey));
  let receitas = 0;
  let despesas = 0;
  for (const tx of items) {
    const val = tx.valor ?? 0;
    const extra = tx.extraMulta ?? 0;
    receitas += extra;
    if (tx.tipo === 'Receita') receitas += val;
    if (tx.tipo === 'Despesa') despesas += val;
  }
  return {
    receitas: Number(receitas.toFixed(2)),
    despesas: Number(despesas.toFixed(2)),
    resultado: Number((receitas - despesas).toFixed(2)),
    items,
  };
}
