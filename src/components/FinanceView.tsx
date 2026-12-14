import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Edit3,
  Plus,
  RotateCcw,
  Search,
  Trash2,
} from 'lucide-react';
import type {
  CanonicalDatasetPublic,
  FinancialTransaction,
  TransactionStatus,
  TransactionType,
} from '../../shared/types.ts';
import { formatBRL, formatDateBR } from '../../shared/utils.ts';
import {
  ModalShell,
  PageHeader,
  SectionSurface,
  UI_BTN_DANGER,
  UI_BTN_GHOST,
  UI_BTN_PRIMARY,
  UI_BTN_SECONDARY,
  UI_INPUT,
  UI_LABEL,
  UI_SELECT,
  UI_TEXTAREA,
} from './ui.tsx';

interface FinanceViewProps {
  dataset: CanonicalDatasetPublic;
  externalCreateTrigger: number;
  onSaveTransaction: (
    mode: 'create' | 'update',
    payload: {
      idLancamento?: string;
      descricao: string;
      tipo: TransactionType | null;
      valor: number | null;
      extraMulta: number | null;
      dataVencimento: string;
      status: TransactionStatus;
      contraparte: string;
      idMorador: string | null;
      idUnidade: string | null;
      observacao: string;
      classificationNeedsReview?: boolean;
    }
  ) => Promise<void>;
  onDeleteTransaction: (tx: FinancialTransaction) => Promise<void>;
}

export const FinanceView: React.FC<FinanceViewProps> = ({
  dataset,
  externalCreateTrigger,
  onSaveTransaction,
  onDeleteTransaction,
}) => {
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | 'Receita' | 'Despesa' | 'unclassified'>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | TransactionStatus>('all');
  const [unitFilter, setUnitFilter] = useState<string>('all');
  const [residentFilter, setResidentFilter] = useState<string>('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  const [modalOpen, setModalOpen] = useState(false);
  const [editingTx, setEditingTx] = useState<FinancialTransaction | null>(null);
  const [saving, setSaving] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<FinancialTransaction | null>(null);

  const [descricao, setDescricao] = useState('');
  const [tipo, setTipo] = useState<TransactionType | ''>('Receita');
  const [valor, setValor] = useState('');
  const [extraMulta, setExtraMulta] = useState('');
  const [dataVencimento, setDataVencimento] = useState(new Date().toISOString().slice(0, 10));
  const [status, setStatus] = useState<TransactionStatus>('Aguardando pgto');
  const [contraparte, setContraparte] = useState('');
  const [idMorador, setIdMorador] = useState('');
  const [idUnidade, setIdUnidade] = useState('');
  const [observacao, setObservacao] = useState('');

  const openCreateModal = React.useCallback(() => {
    setEditingTx(null);
    setDescricao('');
    setTipo('Receita');
    setValor('');
    setExtraMulta('');
    setDataVencimento(new Date().toISOString().slice(0, 10));
    setStatus('Aguardando pgto');
    setContraparte('');
    setIdMorador('');
    setIdUnidade('');
    setObservacao('');
    setFormError(null);
    setModalOpen(true);
  }, []);

  React.useEffect(() => {
    if (externalCreateTrigger > 0) {
      openCreateModal();
    }
  }, [externalCreateTrigger, openCreateModal]);

  const openEditModal = (tx: FinancialTransaction) => {
    setEditingTx(tx);
    setDescricao(tx.descricao);
    setTipo(tx.tipo || '');
    setValor(tx.valor !== null ? String(tx.valor) : '');
    setExtraMulta(tx.extraMulta !== null ? String(tx.extraMulta) : '');
    setDataVencimento(tx.dataVencimento);
    setStatus(tx.status);
    setContraparte(tx.contraparte);
    setIdMorador(tx.idMorador || '');
    setIdUnidade(tx.idUnidade || '');
    setObservacao(tx.observacao || '');
    setFormError(null);
    setModalOpen(true);
  };

  const hasActiveFilters =
    Boolean(search.trim()) ||
    typeFilter !== 'all' ||
    statusFilter !== 'all' ||
    unitFilter !== 'all' ||
    residentFilter !== 'all' ||
    Boolean(dateFrom) ||
    Boolean(dateTo);

  const clearFilters = () => {
    setSearch('');
    setTypeFilter('all');
    setStatusFilter('all');
    setUnitFilter('all');
    setResidentFilter('all');
    setDateFrom('');
    setDateTo('');
  };

  const filteredTransactions = useMemo(() => {
    const q = search.trim().toLowerCase();
    return [...dataset.financialTransactions]
      .filter((tx) => {
        if (typeFilter === 'unclassified' && tx.tipo !== null) return false;
        if ((typeFilter === 'Receita' || typeFilter === 'Despesa') && tx.tipo !== typeFilter) return false;
        if (statusFilter !== 'all' && tx.status !== statusFilter) return false;
        if (unitFilter !== 'all' && tx.idUnidade !== unitFilter) return false;
        if (residentFilter !== 'all' && tx.idMorador !== residentFilter) return false;
        if (dateFrom && tx.dataVencimento < dateFrom) return false;
        if (dateTo && tx.dataVencimento > dateTo) return false;
        if (q) {
          const hay = `${tx.idLancamento} ${tx.descricao} ${tx.contraparte} ${tx.categoriaNormalizada}`.toLowerCase();
          if (!hay.includes(q)) return false;
        }
        return true;
      })
      .sort((a, b) => b.dataVencimento.localeCompare(a.dataVencimento));
  }, [
    dataset.financialTransactions,
    search,
    typeFilter,
    statusFilter,
    unitFilter,
    residentFilter,
    dateFrom,
    dateTo,
  ]);

  const filteredSummary = useMemo(() => {
    let rec = 0;
    let desp = 0;
    let extra = 0;
    let pendingCount = 0;
    for (const tx of filteredTransactions) {
      extra += tx.extraMulta ?? 0;
      if (tx.tipo === 'Receita') rec += tx.valor ?? 0;
      if (tx.tipo === 'Despesa') desp += tx.valor ?? 0;
      if (tx.status === 'Aguardando pgto') pendingCount += 1;
    }
    return {
      receitas: rec + extra,
      despesas: desp,
      extras: extra,
      saldo: rec + extra - desp,
      pendingCount,
    };
  }, [filteredTransactions]);

  const handleResidentSelect = (resId: string) => {
    setIdMorador(resId);
    const res = dataset.residents.find((r) => r.idMorador === resId);
    if (res) {
      if (!contraparte.trim()) setContraparte(res.nome);
      if (res.idUnidade) setIdUnidade(res.idUnidade);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);

    if (!descricao.trim()) {
      setFormError('Informe a descrição do lançamento.');
      return;
    }

    // For new records, strictly require nature (Receita or Despesa)
    if (!editingTx && tipo !== 'Receita' && tipo !== 'Despesa') {
      setFormError('Novos lançamentos exigem natureza financeira definida (Receita ou Despesa).');
      return;
    }

    const valNum = valor.trim() ? Number(valor) : null;
    const extraNum = extraMulta.trim() ? Number(extraMulta) : null;
    if ((!valNum || valNum <= 0) && (!extraNum || extraNum <= 0)) {
      setFormError('Informe um valor principal ou valor de extra/multa maior que zero.');
      return;
    }

    setSaving(true);
    try {
      await onSaveTransaction(editingTx ? 'update' : 'create', {
        idLancamento: editingTx?.idLancamento,
        descricao: descricao.trim(),
        tipo: tipo === '' ? null : tipo,
        valor: valNum,
        extraMulta: extraNum,
        dataVencimento,
        status,
        contraparte: contraparte.trim(),
        idMorador: idMorador || null,
        idUnidade: idUnidade || null,
        observacao: observacao.trim(),
        classificationNeedsReview: tipo === '',
      });
      setModalOpen(false);
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Erro ao salvar lançamento.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title={`Lançamentos Financeiros (${filteredTransactions.length} de ${dataset.financialTransactions.length})`}
        description="Livro-razão completo com preservação de grafias históricas, filtros combinados e liquidação direta de pendências."
        meta={
          <>
            <span className="font-mono tabular-nums">
              Saldo filtrado: {formatBRL(filteredSummary.saldo)}
            </span>
            <span aria-hidden="true">·</span>
            <span>{filteredSummary.pendingCount} pendentes na seleção</span>
          </>
        }
        actions={
          <button type="button" onClick={openCreateModal} className={UI_BTN_PRIMARY}>
            <Plus className="w-4 h-4" />
            <span>Novo Lançamento</span>
          </button>
        }
      />

      {/* Filters Toolbar + Unified Filtered Summary */}
      <section
        aria-label="Filtros e resumo da seleção"
        className="bg-white dark:bg-[#12202B] border border-[#E2E5DF] dark:border-[#233748] rounded-xl overflow-hidden"
      >
        <div className="p-4 space-y-3">
          <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
            <div className="md:col-span-4 relative">
              <Search className="w-4 h-4 text-[#687783] dark:text-[#8698A6] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Pesquisar descrição, contraparte ou ID..."
                className={`${UI_INPUT} pl-9`}
              />
            </div>

            <select
              aria-label="Filtrar por tipo"
              value={typeFilter}
              onChange={(e) => setTypeFilter(e.target.value as typeof typeFilter)}
              className={`md:col-span-2 ${UI_SELECT}`}
            >
              <option value="all">Todos os tipos</option>
              <option value="Receita">Receita</option>
              <option value="Despesa">Despesa</option>
              <option value="unclassified">Sem tipo (Histórico)</option>
            </select>

            <select
              aria-label="Filtrar por status"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as typeof statusFilter)}
              className={`md:col-span-2 ${UI_SELECT}`}
            >
              <option value="all">Todos os status</option>
              <option value="Aguardando pgto">Aguardando pgto</option>
              <option value="Liquidado/Recebido">Liquidado/Recebido</option>
            </select>

            <select
              aria-label="Filtrar por unidade"
              value={unitFilter}
              onChange={(e) => setUnitFilter(e.target.value)}
              className={`md:col-span-2 ${UI_SELECT}`}
            >
              <option value="all">Todas unidades</option>
              {dataset.units.map((u) => (
                <option key={u.idUnidade} value={u.idUnidade}>
                  {u.codigoExibicao}
                </option>
              ))}
            </select>

            <select
              aria-label="Filtrar por morador"
              value={residentFilter}
              onChange={(e) => setResidentFilter(e.target.value)}
              className={`md:col-span-2 ${UI_SELECT}`}
            >
              <option value="all">Todos moradores</option>
              {dataset.residents.map((r) => (
                <option key={r.idMorador} value={r.idMorador}>
                  {r.nome}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#E2E5DF] dark:border-[#233748] text-xs">
            <div className="flex flex-wrap items-center gap-3">
              <label className="inline-flex items-center gap-1.5 text-[#435666] dark:text-[#B7C4CE]">
                <span>De</span>
                <input
                  type="date"
                  value={dateFrom}
                  onChange={(e) => setDateFrom(e.target.value)}
                  className="h-8 px-2.5 font-mono text-xs bg-white dark:bg-[#0E1A24] border border-[#CBD1C9] dark:border-[#324C61] rounded-md"
                />
              </label>
              <label className="inline-flex items-center gap-1.5 text-[#435666] dark:text-[#B7C4CE]">
                <span>Até</span>
                <input
                  type="date"
                  value={dateTo}
                  onChange={(e) => setDateTo(e.target.value)}
                  className="h-8 px-2.5 font-mono text-xs bg-white dark:bg-[#0E1A24] border border-[#CBD1C9] dark:border-[#324C61] rounded-md"
                />
              </label>
              <button
                type="button"
                onClick={() =>
                  setStatusFilter(statusFilter === 'Aguardando pgto' ? 'all' : 'Aguardando pgto')
                }
                className={`h-8 px-3 rounded-md border font-medium transition-colors cursor-pointer ${
                  statusFilter === 'Aguardando pgto'
                    ? 'bg-[#B78A4A]/15 text-[#8A622B] dark:text-[#CFA262] border-[#B78A4A]/50'
                    : 'border-[#CBD1C9] dark:border-[#324C61] text-[#435666] dark:text-[#B7C4CE] hover:bg-[#F3F4F1] dark:hover:bg-[#172937]'
                }`}
              >
                Apenas pendentes
              </button>

              {hasActiveFilters && (
                <button
                  type="button"
                  onClick={clearFilters}
                  className={UI_BTN_GHOST}
                >
                  <RotateCcw className="w-3.5 h-3.5" />
                  <span>Limpar filtros</span>
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Summary Strip */}
        <div className="border-t border-[#E2E5DF] dark:border-[#233748] bg-[#F9FAF7] dark:bg-[#172937]/50 grid grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-[#E2E5DF] dark:divide-[#233748]">
          <div className="px-4 py-3 flex items-baseline justify-between gap-2 text-xs">
            <span className="text-[#687783] dark:text-[#8698A6]">Receitas + Extras</span>
            <span className="font-mono tabular-nums font-semibold text-[#27836B] dark:text-[#45B698]">
              {formatBRL(filteredSummary.receitas)}
            </span>
          </div>
          <div className="px-4 py-3 flex items-baseline justify-between gap-2 text-xs">
            <span className="text-[#687783] dark:text-[#8698A6]">Extras / Multas</span>
            <span className="font-mono tabular-nums font-semibold text-[#B78A4A] dark:text-[#CFA262]">
              {formatBRL(filteredSummary.extras)}
            </span>
          </div>
          <div className="px-4 py-3 flex items-baseline justify-between gap-2 text-xs">
            <span className="text-[#687783] dark:text-[#8698A6]">Despesas</span>
            <span className="font-mono tabular-nums font-semibold text-[#C65C55] dark:text-[#E27D76]">
              {formatBRL(filteredSummary.despesas)}
            </span>
          </div>
          <div className="px-4 py-3 flex items-baseline justify-between gap-2 text-xs">
            <span className="text-[#687783] dark:text-[#8698A6]">Saldo do Recorte</span>
            <span className="font-mono tabular-nums font-bold text-[#172A3A] dark:text-[#EFF2EF]">
              {formatBRL(filteredSummary.saldo)}
            </span>
          </div>
        </div>
      </section>

      {/* Financial Ledger Table */}
      <SectionSurface noPadding>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-[#687783] dark:text-[#8698A6] bg-[#F9FAF7] dark:bg-[#172937]/60 border-b border-[#E2E5DF] dark:border-[#233748]">
                <th className="py-3 px-4 font-medium">ID</th>
                <th className="py-3 px-4 font-medium">Descrição</th>
                <th className="py-3 px-3 font-medium">Tipo</th>
                <th className="py-3 px-3 font-medium text-right">Valor</th>
                <th className="py-3 px-3 font-medium text-right">Extra/Multa</th>
                <th className="py-3 px-3 font-medium">Vencimento</th>
                <th className="py-3 px-3 font-medium">Status</th>
                <th className="py-3 px-3 font-medium">Contraparte</th>
                <th className="py-3 px-4 font-medium text-right">Ações</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E5DF] dark:divide-[#233748]">
              {filteredTransactions.map((tx) => (
                <tr
                  key={tx.idLancamento}
                  className="hover:bg-[#F9FAF7] dark:hover:bg-[#172937]/40"
                >
                  <td className="py-2.5 px-4 font-mono tabular-nums text-xs text-[#687783] dark:text-[#8698A6] whitespace-nowrap">
                    {tx.idLancamento}
                  </td>
                  <td className="py-2.5 px-4">
                    <div className="font-medium text-[#172A3A] dark:text-[#EFF2EF]">
                      {tx.descricao}
                    </div>
                    <div className="text-xs text-[#687783] dark:text-[#8698A6]">
                      {tx.categoriaNormalizada}
                      {tx.idUnidade ? ` · ${tx.idUnidade}` : ''}
                    </div>
                  </td>
                  <td className="py-2.5 px-3 text-xs whitespace-nowrap">
                    {tx.tipo ? (
                      <span
                        className={`font-semibold ${
                          tx.tipo === 'Receita'
                            ? 'text-[#27836B] dark:text-[#45B698]'
                            : 'text-[#C65C55] dark:text-[#E27D76]'
                        }`}
                      >
                        {tx.tipo}
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-[#B78A4A] dark:text-[#CFA262] font-medium">
                        <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                        <span>Não classificado</span>
                      </span>
                    )}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#172A3A] dark:text-[#EFF2EF] whitespace-nowrap">
                    {tx.valor !== null ? formatBRL(tx.valor) : '—'}
                  </td>
                  <td className="py-2.5 px-3 text-right font-mono tabular-nums whitespace-nowrap text-[#B78A4A] dark:text-[#CFA262]">
                    {tx.extraMulta !== null ? formatBRL(tx.extraMulta) : '—'}
                  </td>
                  <td className="py-2.5 px-3 font-mono tabular-nums text-xs whitespace-nowrap text-[#435666] dark:text-[#B7C4CE]">
                    {formatDateBR(tx.dataVencimento)}
                  </td>
                  <td className="py-2.5 px-3 text-xs whitespace-nowrap">
                    <span
                      className={
                        tx.status === 'Liquidado/Recebido'
                          ? 'text-[#435666] dark:text-[#B7C4CE]'
                          : 'text-[#B78A4A] dark:text-[#CFA262] font-semibold'
                      }
                    >
                      {tx.status}
                    </span>
                  </td>
                  <td className="py-2.5 px-3 text-xs text-[#263F50] dark:text-[#B7C4CE]">
                    <div>{tx.contraparte || 'Não informado'}</div>
                    <div className="text-[11px] text-[#687783] dark:text-[#8698A6]">
                      {tx.contraparteTipo}
                    </div>
                  </td>
                  <td className="py-2.5 px-4 text-right whitespace-nowrap">
                    <div className="inline-flex items-center gap-1">
                      {tx.status === 'Aguardando pgto' && (
                        <button
                          type="button"
                          onClick={() =>
                            onSaveTransaction('update', {
                              idLancamento: tx.idLancamento,
                              descricao: tx.descricao,
                              tipo: tx.tipo,
                              valor: tx.valor,
                              extraMulta: tx.extraMulta,
                              dataVencimento: tx.dataVencimento,
                              status: 'Liquidado/Recebido',
                              contraparte: tx.contraparte,
                              idMorador: tx.idMorador,
                              idUnidade: tx.idUnidade,
                              observacao: tx.observacao,
                            })
                          }
                          title="Marcar como Liquidado/Recebido"
                          aria-label={`Liquidar ${tx.idLancamento}`}
                          className="p-1.5 text-[#27836B] dark:text-[#45B698] hover:bg-[#27836B]/10 rounded-md cursor-pointer"
                        >
                          <CheckCircle2 className="w-4 h-4" />
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => openEditModal(tx)}
                        title="Editar lançamento"
                        aria-label={`Editar ${tx.idLancamento}`}
                        className="p-1.5 text-[#687783] hover:text-[#172A3A] dark:hover:text-white hover:bg-[#F3F4F1] dark:hover:bg-[#172937] rounded-md cursor-pointer"
                      >
                        <Edit3 className="w-4 h-4" />
                      </button>
                      <button
                        type="button"
                        onClick={() => setDeleteTarget(tx)}
                        title="Excluir lançamento"
                        aria-label={`Excluir ${tx.idLancamento}`}
                        className="p-1.5 text-[#687783] hover:text-[#C65C55] dark:hover:text-[#E27D76] hover:bg-[#C65C55]/10 rounded-md cursor-pointer"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
              {filteredTransactions.length === 0 && (
                <tr>
                  <td
                    colSpan={9}
                    className="py-12 text-center text-sm text-[#687783] dark:text-[#8698A6]"
                  >
                    Nenhum lançamento encontrado com os filtros aplicados.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </SectionSurface>

      {/* Create / Edit Transaction Modal */}
      <ModalShell
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editingTx ? `Editar ${editingTx.idLancamento}` : 'Novo Lançamento Financeiro'}
        subtitle="Classifique natureza, valores, vencimento e vínculo com morador ou fornecedor"
        maxWidthClass="max-w-xl"
      >
        <form onSubmit={handleSubmit} className="space-y-5">
          <div className="space-y-3">
            <div className="text-xs font-semibold uppercase tracking-wider text-[#687783] dark:text-[#8698A6]">
              Classificação e Descrição
            </div>
            <div>
              <label className={UI_LABEL}>Descrição</label>
              <input
                type="text"
                value={descricao}
                onChange={(e) => setDescricao(e.target.value)}
                placeholder="Ex.: ALUGUEL DE LOCAÇÃO, ENERGIA KITNET 01, MULTA..."
                className={UI_INPUT}
                required
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className={UI_LABEL}>
                  Tipo {editingTx ? '(opcional p/ multa histórica)' : '(obrigatório)'}
                </label>
                <select
                  value={tipo}
                  onChange={(e) => setTipo(e.target.value as TransactionType | '')}
                  className={`w-full ${UI_SELECT}`}
                  required={!editingTx}
                >
                  {editingTx && editingTx.tipo === null && (
                    <option value="">Sem classificação (Histórico)</option>
                  )}
                  <option value="Receita">Receita</option>
                  <option value="Despesa">Despesa</option>
                </select>
              </div>

              <div>
                <label className={UI_LABEL}>Status</label>
                <select
                  value={status}
                  onChange={(e) => setStatus(e.target.value as TransactionStatus)}
                  className={`w-full ${UI_SELECT}`}
                >
                  <option value="Aguardando pgto">Aguardando pgto</option>
                  <option value="Liquidado/Recebido">Liquidado/Recebido</option>
                </select>
              </div>
            </div>
          </div>

          <div className="pt-4 border-t border-[#E2E5DF] dark:border-[#233748] space-y-3">
            <div className="text-xs font-semibold uppercase tracking-wider text-[#687783] dark:text-[#8698A6]">
              Valores e Vencimento
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div>
                <label className={UI_LABEL}>Valor Principal (R$)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={valor}
                  onChange={(e) => setValor(e.target.value)}
                  placeholder="0,00"
                  className={`${UI_INPUT} font-mono`}
                />
              </div>
              <div>
                <label className={UI_LABEL}>Extra / Multa (R$)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={extraMulta}
                  onChange={(e) => setExtraMulta(e.target.value)}
                  placeholder="0,00"
                  className={`${UI_INPUT} font-mono`}
                />
              </div>
              <div>
                <label className={UI_LABEL}>Data de Vencimento</label>
                <input
                  type="date"
                  value={dataVencimento}
                  onChange={(e) => setDataVencimento(e.target.value)}
                  className={`${UI_INPUT} font-mono`}
                  required
                />
              </div>
            </div>
          </div>

          <div className="pt-4 border-t border-[#E2E5DF] dark:border-[#233748] space-y-3">
            <div className="text-xs font-semibold uppercase tracking-wider text-[#687783] dark:text-[#8698A6]">
              Vínculo e Contraparte
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className={UI_LABEL}>Morador relacionado (opcional)</label>
                <select
                  value={idMorador}
                  onChange={(e) => handleResidentSelect(e.target.value)}
                  className={`w-full ${UI_SELECT}`}
                >
                  <option value="">Nenhum / Fornecedor externo</option>
                  {dataset.residents.map((r) => (
                    <option key={r.idMorador} value={r.idMorador}>
                      {r.nome} ({r.unidadeLabel})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className={UI_LABEL}>Unidade relacionada (opcional)</label>
                <select
                  value={idUnidade}
                  onChange={(e) => setIdUnidade(e.target.value)}
                  className={`w-full ${UI_SELECT}`}
                >
                  <option value="">Sem unidade específica</option>
                  {dataset.units.map((u) => (
                    <option key={u.idUnidade} value={u.idUnidade}>
                      {u.codigoExibicao}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className={UI_LABEL}>Contraparte (Inquilino Pagador ou Fornecedor)</label>
              <input
                type="text"
                value={contraparte}
                onChange={(e) => setContraparte(e.target.value)}
                placeholder="Nome do morador, CPFL, Porto Seguro, TOO Seguros..."
                className={UI_INPUT}
                required
              />
            </div>

            <div>
              <label className={UI_LABEL}>Observação</label>
              <textarea
                rows={2}
                value={observacao}
                onChange={(e) => setObservacao(e.target.value)}
                className={UI_TEXTAREA}
              />
            </div>
          </div>

          {formError && (
            <div className="text-xs text-[#C65C55] dark:text-[#E27D76] border border-[#C65C55]/40 rounded-lg p-3">
              {formError}
            </div>
          )}

          <div className="flex items-center justify-end gap-3 pt-2 border-t border-[#E2E5DF] dark:border-[#233748]">
            <button
              type="button"
              onClick={() => setModalOpen(false)}
              className={UI_BTN_SECONDARY}
            >
              Cancelar
            </button>
            <button type="submit" disabled={saving} className={UI_BTN_PRIMARY}>
              {saving ? 'Salvando...' : 'Salvar Lançamento'}
            </button>
          </div>
        </form>
      </ModalShell>

      {/* Explicit Delete Confirmation Modal */}
      <ModalShell
        open={Boolean(deleteTarget)}
        onClose={() => setDeleteTarget(null)}
        title="Confirmar Exclusão"
        maxWidthClass="max-w-md"
      >
        {deleteTarget && (
          <div className="space-y-5">
            <p className="text-sm text-[#435666] dark:text-[#B7C4CE] leading-relaxed">
              Tem certeza que deseja excluir o lançamento{' '}
              <strong className="font-mono text-[#172A3A] dark:text-[#EFF2EF]">
                {deleteTarget.idLancamento}
              </strong>{' '}
              ({deleteTarget.descricao} ·{' '}
              <span className="font-mono">
                {formatBRL((deleteTarget.valor ?? 0) + (deleteTarget.extraMulta ?? 0))}
              </span>
              )? Um snapshot de segurança será mantido no histórico.
            </p>
            <div className="flex justify-end gap-3 pt-2 border-t border-[#E2E5DF] dark:border-[#233748]">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className={UI_BTN_SECONDARY}
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={async () => {
                  await onDeleteTransaction(deleteTarget);
                  setDeleteTarget(null);
                }}
                className={UI_BTN_DANGER}
              >
                Excluir Definitivamente
              </button>
            </div>
          </div>
        )}
      </ModalShell>
    </div>
  );
};
