import React, { useEffect, useMemo, useState } from 'react';
import { FileSpreadsheet, Printer } from 'lucide-react';
import type { CanonicalDatasetPublic, FinancialTransaction } from '../../shared/types.ts';
import { computeExpensesByCategory, computeMonthlySeries } from '../lib/metrics.ts';
import { formatBRL, formatDateBR } from '../../shared/utils.ts';
import { ExpenseCategoryChart, RevenueVsExpensesChart } from './Charts.tsx';
import {
  PageHeader,
  SectionSurface,
  UI_BTN_PRIMARY,
  UI_BTN_SECONDARY,
  UI_SELECT,
} from './ui.tsx';

interface ReportsViewProps {
  dataset: CanonicalDatasetPublic;
}

type ReportScope =
  | 'geral'
  | 'mes'
  | 'ano'
  | 'unidade'
  | 'morador'
  | 'receitas'
  | 'despesas'
  | 'multas'
  | 'pendentes';

const SCOPE_LABELS: Record<ReportScope, string> = {
  geral: 'Consolidado Geral',
  mes: 'Por Mês',
  ano: 'Por Ano',
  unidade: 'Por Unidade',
  morador: 'Por Morador',
  receitas: 'Receitas',
  despesas: 'Despesas',
  multas: 'Multas / Extras',
  pendentes: 'Pagamentos Pendentes',
};

function escapeXml(val: string): string {
  return val
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function downloadExcelXml(
  filename: string,
  rows: FinancialTransaction[],
  summary: { receitas: number; extras: number; despesas: number; liquido: number }
) {
  const headerCells = [
    'ID',
    'Descrição',
    'Categoria',
    'Tipo',
    'Valor',
    'Extra/Multa',
    'Vencimento',
    'Status',
    'Contraparte',
    'Unidade',
  ]
    .map((h) => `<Cell><Data ss:Type="String">${escapeXml(h)}</Data></Cell>`)
    .join('');

  const dataRows = rows
    .map((t) => {
      const cells = [
        `<Cell><Data ss:Type="String">${escapeXml(t.idLancamento)}</Data></Cell>`,
        `<Cell><Data ss:Type="String">${escapeXml(t.descricao)}</Data></Cell>`,
        `<Cell><Data ss:Type="String">${escapeXml(t.categoriaNormalizada)}</Data></Cell>`,
        `<Cell><Data ss:Type="String">${escapeXml(t.tipo || 'Não classificado')}</Data></Cell>`,
        `<Cell><Data ss:Type="Number">${t.valor ?? 0}</Data></Cell>`,
        `<Cell><Data ss:Type="Number">${t.extraMulta ?? 0}</Data></Cell>`,
        `<Cell><Data ss:Type="String">${escapeXml(formatDateBR(t.dataVencimento))}</Data></Cell>`,
        `<Cell><Data ss:Type="String">${escapeXml(t.status)}</Data></Cell>`,
        `<Cell><Data ss:Type="String">${escapeXml(t.contraparte || 'Não informado')}</Data></Cell>`,
        `<Cell><Data ss:Type="String">${escapeXml(t.idUnidade || '—')}</Data></Cell>`,
      ].join('');
      return `<Row>${cells}</Row>`;
    })
    .join('');

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet"
 xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
 <Worksheet ss:Name="Relatorio_KITNET_ADM_PRO">
  <Table>
   <Row><Cell><Data ss:Type="String">KITNET ADM PRÓ — Relatório Financeiro</Data></Cell></Row>
   <Row><Cell><Data ss:Type="String">Receitas+Extras: ${escapeXml(formatBRL(summary.receitas + summary.extras))} | Despesas: ${escapeXml(formatBRL(summary.despesas))} | Resultado Líquido: ${escapeXml(formatBRL(summary.liquido))}</Data></Cell></Row>
   <Row/>
   <Row>${headerCells}</Row>
   ${dataRows}
  </Table>
 </Worksheet>
</Workbook>`;

  const blob = new Blob([xml], { type: 'application/vnd.ms-excel;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export const ReportsView: React.FC<ReportsViewProps> = ({ dataset }) => {
  const years = useMemo(() => {
    const s = new Set<string>();
    dataset.financialTransactions.forEach((t) => {
      if (t.dataVencimento.length >= 4) s.add(t.dataVencimento.slice(0, 4));
    });
    return Array.from(s).sort().reverse();
  }, [dataset.financialTransactions]);

  const months = useMemo(() => {
    const s = new Set<string>();
    dataset.financialTransactions.forEach((t) => {
      if (t.dataVencimento.length >= 7) s.add(t.dataVencimento.slice(0, 7));
    });
    return Array.from(s).sort().reverse();
  }, [dataset.financialTransactions]);

  const [scope, setScope] = useState<ReportScope>('geral');
  const [selectedMonth, setSelectedMonth] = useState(() => months[0] || '');
  const [selectedYear, setSelectedYear] = useState(() => years[0] || '');
  const [selectedUnit, setSelectedUnit] = useState(() => dataset.units[0]?.idUnidade || '');
  const [selectedResident, setSelectedResident] = useState(
    () => dataset.residents[0]?.idMorador || ''
  );

  useEffect(() => {
    if (months.length > 0 && !months.includes(selectedMonth)) {
      setSelectedMonth(months[0]);
    }
  }, [months, selectedMonth]);

  useEffect(() => {
    if (years.length > 0 && !years.includes(selectedYear)) {
      setSelectedYear(years[0]);
    }
  }, [years, selectedYear]);

  useEffect(() => {
    if (
      dataset.units.length > 0 &&
      !dataset.units.some((u) => u.idUnidade === selectedUnit)
    ) {
      setSelectedUnit(dataset.units[0].idUnidade);
    }
  }, [dataset.units, selectedUnit]);

  useEffect(() => {
    if (
      dataset.residents.length > 0 &&
      !dataset.residents.some((r) => r.idMorador === selectedResident)
    ) {
      setSelectedResident(dataset.residents[0].idMorador);
    }
  }, [dataset.residents, selectedResident]);

  const rows = useMemo(() => {
    return dataset.financialTransactions
      .filter((tx) => {
        if (scope === 'mes') return tx.dataVencimento.startsWith(selectedMonth);
        if (scope === 'ano') return tx.dataVencimento.startsWith(selectedYear);
        if (scope === 'unidade') return tx.idUnidade === selectedUnit;
        if (scope === 'morador') return tx.idMorador === selectedResident;
        if (scope === 'receitas') return tx.tipo === 'Receita';
        if (scope === 'despesas') return tx.tipo === 'Despesa';
        if (scope === 'multas')
          return (tx.extraMulta ?? 0) > 0 || tx.categoriaNormalizada === 'Multa Contratual';
        if (scope === 'pendentes') return tx.status === 'Aguardando pgto';
        return true;
      })
      .sort((a, b) => a.dataVencimento.localeCompare(b.dataVencimento));
  }, [dataset.financialTransactions, scope, selectedMonth, selectedYear, selectedUnit, selectedResident]);

  const summary = useMemo(() => {
    let receitas = 0;
    let extras = 0;
    let despesas = 0;
    let pendentes = 0;
    for (const tx of rows) {
      extras += tx.extraMulta ?? 0;
      if (tx.tipo === 'Receita') receitas += tx.valor ?? 0;
      if (tx.tipo === 'Despesa') despesas += tx.valor ?? 0;
      if (tx.status === 'Aguardando pgto') {
        pendentes += (tx.valor ?? 0) + (tx.extraMulta ?? 0);
      }
    }
    const liquido = receitas + extras - despesas;
    return { receitas, extras, despesas, pendentes, liquido };
  }, [rows]);

  const monthlySeries = useMemo(() => computeMonthlySeries(rows, true), [rows]);
  const expenseCategories = useMemo(() => computeExpensesByCategory(rows), [rows]);

  return (
    <div className="space-y-6">
      <div className="no-print">
        <PageHeader
          title="Relatórios Gerenciais e Exportação"
          description="Visões consolidadas por período, unidade, morador, multas e pendências com exportação direta para Excel e impressão em PDF."
          meta={
            <>
              <span>Recorte ativo: {SCOPE_LABELS[scope]}</span>
              <span aria-hidden="true">·</span>
              <span>{rows.length} registros selecionados</span>
            </>
          }
          actions={
            <>
              <button
                type="button"
                onClick={() =>
                  downloadExcelXml(
                    `KITNET_ADM_PRO_relatorio_${scope}_${new Date().toISOString().slice(0, 10)}.xls`,
                    rows,
                    summary
                  )
                }
                className={UI_BTN_SECONDARY}
              >
                <FileSpreadsheet className="w-4 h-4 text-[#27836B] dark:text-[#45B698]" />
                <span>Exportar Excel (.xls)</span>
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className={UI_BTN_PRIMARY}
              >
                <Printer className="w-4 h-4" />
                <span>Exportar / Imprimir PDF</span>
              </button>
            </>
          }
        />
      </div>

      {/* Scope Selector */}
      <SectionSurface className="no-print space-y-4">
        <div className="flex flex-wrap gap-1.5">
          {(Object.entries(SCOPE_LABELS) as Array<[ReportScope, string]>).map(([key, label]) => (
            <button
              key={key}
              type="button"
              onClick={() => setScope(key)}
              className={`px-3 py-1.5 text-xs font-medium rounded-lg transition-colors whitespace-nowrap cursor-pointer ${
                scope === key
                  ? 'bg-[#172A3A] text-white dark:bg-[#B78A4A] dark:text-[#0C151D]'
                  : 'bg-[#F3F4F1] dark:bg-[#172937] text-[#435666] dark:text-[#B7C4CE] hover:bg-[#E7EAE4] dark:hover:bg-[#1E3446]'
              }`}
            >
              {label}
            </button>
          ))}
        </div>

        {(scope === 'mes' || scope === 'ano' || scope === 'unidade' || scope === 'morador') && (
          <div className="pt-3 border-t border-[#E2E5DF] dark:border-[#233748] flex flex-wrap items-center gap-3 text-sm">
            {scope === 'mes' && (
              <>
                <span className="text-xs font-medium text-[#687783] dark:text-[#8698A6]">
                  Competência:
                </span>
                <select
                  aria-label="Selecionar competência mensal"
                  value={selectedMonth}
                  onChange={(e) => setSelectedMonth(e.target.value)}
                  className={`${UI_SELECT} font-mono`}
                >
                  {months.map((m) => (
                    <option key={m} value={m}>
                      {m.split('-').reverse().join('/')}
                    </option>
                  ))}
                </select>
              </>
            )}

            {scope === 'ano' && (
              <>
                <span className="text-xs font-medium text-[#687783] dark:text-[#8698A6]">
                  Ano:
                </span>
                <select
                  aria-label="Selecionar ano"
                  value={selectedYear}
                  onChange={(e) => setSelectedYear(e.target.value)}
                  className={`${UI_SELECT} font-mono`}
                >
                  {years.map((y) => (
                    <option key={y} value={y}>
                      {y}
                    </option>
                  ))}
                </select>
              </>
            )}

            {scope === 'unidade' && (
              <>
                <span className="text-xs font-medium text-[#687783] dark:text-[#8698A6]">
                  Unidade:
                </span>
                <select
                  aria-label="Selecionar unidade"
                  value={selectedUnit}
                  onChange={(e) => setSelectedUnit(e.target.value)}
                  className={UI_SELECT}
                >
                  {dataset.units.map((u) => (
                    <option key={u.idUnidade} value={u.idUnidade}>
                      {u.codigoExibicao}
                    </option>
                  ))}
                </select>
              </>
            )}

            {scope === 'morador' && (
              <>
                <span className="text-xs font-medium text-[#687783] dark:text-[#8698A6]">
                  Morador:
                </span>
                <select
                  aria-label="Selecionar morador"
                  value={selectedResident}
                  onChange={(e) => setSelectedResident(e.target.value)}
                  className={UI_SELECT}
                >
                  {dataset.residents.map((r) => (
                    <option key={r.idMorador} value={r.idMorador}>
                      {r.nome} ({r.unidadeLabel})
                    </option>
                  ))}
                </select>
              </>
            )}
          </div>
        )}
      </SectionSurface>

      {/* Unified KPI Summary Strip */}
      <section
        aria-label="Resumo do relatório selecionado"
        className="bg-white dark:bg-[#12202B] border border-[#E2E5DF] dark:border-[#233748] rounded-xl overflow-hidden"
      >
        <div className="grid grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-[#E2E5DF] dark:divide-[#233748]">
          <div className="p-5">
            <div className="text-xs font-medium text-[#687783] dark:text-[#8698A6]">
              Receitas Principais
            </div>
            <div className="mt-1.5 text-xl font-bold font-mono tabular-nums text-[#27836B] dark:text-[#45B698]">
              {formatBRL(summary.receitas)}
            </div>
          </div>

          <div className="p-5">
            <div className="text-xs font-medium text-[#687783] dark:text-[#8698A6]">
              Extras e Multas
            </div>
            <div className="mt-1.5 text-xl font-bold font-mono tabular-nums text-[#B78A4A] dark:text-[#CFA262]">
              {formatBRL(summary.extras)}
            </div>
          </div>

          <div className="p-5">
            <div className="text-xs font-medium text-[#687783] dark:text-[#8698A6]">Despesas</div>
            <div className="mt-1.5 text-xl font-bold font-mono tabular-nums text-[#C65C55] dark:text-[#E27D76]">
              {formatBRL(summary.despesas)}
            </div>
          </div>

          <div className="p-5">
            <div className="text-xs font-medium text-[#687783] dark:text-[#8698A6]">
              Resultado Líquido do Recorte
            </div>
            <div className="mt-1.5 text-xl font-bold font-mono tabular-nums text-[#172A3A] dark:text-[#EFF2EF]">
              {formatBRL(summary.liquido)}
            </div>
          </div>
        </div>
      </section>

      {/* Visual Breakdown for Selected Scope */}
      {rows.length > 0 && (monthlySeries.length > 1 || expenseCategories.length > 0) && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 no-print">
          {monthlySeries.length > 1 && (
            <SectionSurface
              title="Receitas versus Despesas do Recorte"
              subtitle="Comparativo mensal incluindo lançamentos em aberto do filtro"
            >
              <RevenueVsExpensesChart series={monthlySeries} />
            </SectionSurface>
          )}
          {expenseCategories.length > 0 && (
            <SectionSurface
              title="Composição das Despesas no Recorte"
              subtitle="Participação por categoria normalizada"
            >
              <ExpenseCategoryChart categories={expenseCategories} />
            </SectionSurface>
          )}
        </div>
      )}

      {/* Report Ledger Table */}
      <SectionSurface noPadding>
        <div className="px-4 py-3 border-b border-[#E2E5DF] dark:border-[#233748] bg-[#F9FAF7] dark:bg-[#172937]/60 flex items-center justify-between text-xs text-[#687783] dark:text-[#8698A6]">
          <span>
            Relatório:{' '}
            <strong className="text-[#172A3A] dark:text-[#EFF2EF]">
              {SCOPE_LABELS[scope]}
            </strong>{' '}
            · {rows.length} registros
          </span>
          <span className="font-mono">
            Emitido em {formatDateBR(new Date().toISOString().slice(0, 10))}
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="text-left text-[#687783] dark:text-[#8698A6] bg-[#F9FAF7] dark:bg-[#172937]/40 border-b border-[#E2E5DF] dark:border-[#233748]">
                <th className="py-2.5 px-4 font-medium">Data</th>
                <th className="py-2.5 px-4 font-medium">Descrição</th>
                <th className="py-2.5 px-4 font-medium">Tipo</th>
                <th className="py-2.5 px-4 font-medium">Status</th>
                <th className="py-2.5 px-4 font-medium">Contraparte</th>
                <th className="py-2.5 px-4 font-medium text-right">Valor</th>
                <th className="py-2.5 px-4 font-medium text-right">Extra/Multa</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E5DF] dark:divide-[#233748]">
              {rows.map((tx) => (
                <tr
                  key={tx.idLancamento}
                  className="hover:bg-[#F9FAF7] dark:hover:bg-[#172937]/40"
                >
                  <td className="py-2 px-4 font-mono tabular-nums text-[#435666] dark:text-[#B7C4CE] whitespace-nowrap">
                    {formatDateBR(tx.dataVencimento)}
                  </td>
                  <td className="py-2 px-4 font-medium text-[#172A3A] dark:text-[#EFF2EF]">
                    {tx.descricao}
                  </td>
                  <td className="py-2 px-4 whitespace-nowrap text-[#435666] dark:text-[#B7C4CE]">
                    {tx.tipo || 'Não classificado'}
                  </td>
                  <td className="py-2 px-4 whitespace-nowrap text-[#435666] dark:text-[#B7C4CE]">
                    {tx.status}
                  </td>
                  <td className="py-2 px-4 text-[#435666] dark:text-[#B7C4CE]">
                    {tx.contraparte || 'Não informado'}
                  </td>
                  <td className="py-2 px-4 text-right font-mono tabular-nums text-[#172A3A] dark:text-[#EFF2EF] whitespace-nowrap">
                    {tx.valor !== null ? formatBRL(tx.valor) : '—'}
                  </td>
                  <td className="py-2 px-4 text-right font-mono tabular-nums text-[#B78A4A] dark:text-[#CFA262] whitespace-nowrap">
                    {tx.extraMulta !== null ? formatBRL(tx.extraMulta) : '—'}
                  </td>
                </tr>
              ))}
              {rows.length === 0 && (
                <tr>
                  <td
                    colSpan={7}
                    className="py-10 text-center text-[#687783] dark:text-[#8698A6]"
                  >
                    Nenhum lançamento encontrado para este recorte.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </SectionSurface>
    </div>
  );
};
