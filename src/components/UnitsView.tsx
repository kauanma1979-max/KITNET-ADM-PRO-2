import React, { useMemo, useState } from 'react';
import { AlertCircle, CalendarClock, Edit3, Plus } from 'lucide-react';
import type { CanonicalDatasetPublic, Unit, UnitAvailability } from '../../shared/types.ts';
import { computeContractAlerts } from '../lib/metrics.ts';
import { addDaysISO, formatBRL, formatDateBR } from '../../shared/utils.ts';
import {
  ModalShell,
  PageHeader,
  SectionSurface,
  UI_BTN_GHOST,
  UI_BTN_PRIMARY,
  UI_BTN_SECONDARY,
  UI_INPUT,
  UI_LABEL,
  UI_SELECT,
  UI_TEXTAREA,
} from './ui.tsx';

interface UnitsViewProps {
  dataset: CanonicalDatasetPublic;
  onSaveUnit: (
    mode: 'create' | 'update',
    payload: {
      idUnidade?: string;
      numeroKitnet: number;
      codigoExibicao: string;
      metragem: string;
      valorAluguel: number;
      inicioContrato: string;
      fimContrato: string;
      diaVencimento: number;
      disponibilidade: UnitAvailability;
      observacoes: string;
    }
  ) => Promise<void>;
}

export const UnitsView: React.FC<UnitsViewProps> = ({ dataset, onSaveUnit }) => {
  const [modalOpen, setModalOpen] = useState(false);
  const [editingUnit, setEditingUnit] = useState<Unit | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [numeroKitnet, setNumeroKitnet] = useState(3);
  const [codigoExibicao, setCodigoExibicao] = useState('Kitnet 03');
  const [metragem, setMetragem] = useState('28 m²');
  const [valorAluguel, setValorAluguel] = useState('1250');
  const [inicioContrato, setInicioContrato] = useState(new Date().toISOString().slice(0, 10));
  const [fimContrato, setFimContrato] = useState(addDaysISO(new Date().toISOString().slice(0, 10), 365));
  const [diaVencimento, setDiaVencimento] = useState('10');
  const [disponibilidade, setDisponibilidade] = useState<UnitAvailability>('Disponível');
  const [observacoes, setObservacoes] = useState('');

  const alerts = useMemo(
    () =>
      computeContractAlerts(
        dataset.units,
        dataset.settings.alertaContratoVencendoDias || 60
      ),
    [dataset.units, dataset.settings.alertaContratoVencendoDias]
  );

  const occupiedCount = dataset.units.filter((u) => u.disponibilidade === 'Ocupada').length;
  const availableCount = dataset.units.filter((u) => u.disponibilidade === 'Disponível').length;

  const openCreate = () => {
    const nextNum = dataset.units.length + 1;
    const today = new Date().toISOString().slice(0, 10);
    setEditingUnit(null);
    setNumeroKitnet(nextNum);
    setCodigoExibicao(`Kitnet ${String(nextNum).padStart(2, '0')}`);
    setMetragem('28 m²');
    setValorAluguel('1250');
    setInicioContrato(today);
    setFimContrato(addDaysISO(today, 365));
    setDiaVencimento(String(dataset.settings.diaVencimentoPadrao || 10));
    setDisponibilidade('Disponível');
    setObservacoes('');
    setError(null);
    setModalOpen(true);
  };

  const openEdit = (unit: Unit) => {
    setEditingUnit(unit);
    setNumeroKitnet(unit.numeroKitnet);
    setCodigoExibicao(unit.codigoExibicao);
    setMetragem(unit.metragem);
    setValorAluguel(String(unit.valorAluguel));
    setInicioContrato(unit.inicioContrato);
    setFimContrato(unit.fimContrato);
    setDiaVencimento(String(unit.diaVencimento));
    setDisponibilidade(unit.disponibilidade);
    setObservacoes(unit.observacoes);
    setError(null);
    setModalOpen(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const rent = Number(valorAluguel);
    const due = Number(diaVencimento);
    if (!codigoExibicao.trim()) {
      setError('Informe a identificação da kitnet.');
      return;
    }
    if (Number.isNaN(rent) || rent <= 0) {
      setError('Informe um valor de aluguel válido.');
      return;
    }
    if (fimContrato < inicioContrato) {
      setError('A data de término do contrato deve ser posterior ao início.');
      return;
    }
    if (Number.isNaN(due) || due < 1 || due > 31) {
      setError('Dia de vencimento deve estar entre 1 e 31.');
      return;
    }

    setSaving(true);
    try {
      await onSaveUnit(editingUnit ? 'update' : 'create', {
        idUnidade: editingUnit?.idUnidade,
        numeroKitnet: Number(numeroKitnet),
        codigoExibicao: codigoExibicao.trim(),
        metragem: metragem.trim(),
        valorAluguel: rent,
        inicioContrato,
        fimContrato,
        diaVencimento: due,
        disponibilidade,
        observacoes: observacoes.trim(),
      });
      setModalOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar unidade.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title={`Unidades e Contratos (${dataset.units.length})`}
        description={`Acompanhamento de metragem, valor do aluguel, vigência contratual e aviso automático de renovação com ${
          dataset.settings.diasAvisoRenovacao || 40
        } dias de antecedência.`}
        meta={
          <>
            <span>{occupiedCount} ocupadas</span>
            <span aria-hidden="true">·</span>
            <span>{availableCount} disponíveis</span>
            <span aria-hidden="true">·</span>
            <span>Aviso padrão de {dataset.settings.diasAvisoRenovacao || 40} dias</span>
          </>
        }
        actions={
          <button type="button" onClick={openCreate} className={UI_BTN_PRIMARY}>
            <Plus className="w-4 h-4" />
            <span>Nova Unidade</span>
          </button>
        }
      />

      {/* Consolidated Summary Table */}
      <SectionSurface
        title="Resumo Contratual das Unidades"
        subtitle="Visão comparativa de ocupação, vencimentos e status vigente"
        noPadding
      >
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-[#687783] dark:text-[#8698A6] bg-[#F9FAF7] dark:bg-[#172937]/60 border-b border-[#E2E5DF] dark:border-[#233748]">
                <th className="py-2.5 px-4 font-medium">Unidade</th>
                <th className="py-2.5 px-4 font-medium">Situação</th>
                <th className="py-2.5 px-4 font-medium">Morador Ativo</th>
                <th className="py-2.5 px-4 font-medium text-right">Aluguel</th>
                <th className="py-2.5 px-4 font-medium">Vencimento</th>
                <th className="py-2.5 px-4 font-medium">Vigência</th>
                <th className="py-2.5 px-4 font-medium text-right">Ação</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E2E5DF] dark:divide-[#233748]">
              {alerts.map(({ unit, daysToContractEnd }) => {
                const linkedResidents = dataset.residents.filter(
                  (r) => r.idUnidade === unit.idUnidade && r.status === 'Ativo'
                );
                return (
                  <tr
                    key={unit.idUnidade}
                    className="hover:bg-[#F9FAF7] dark:hover:bg-[#172937]/40"
                  >
                    <td className="py-2.5 px-4">
                      <div className="font-semibold text-[#172A3A] dark:text-[#EFF2EF]">
                        {unit.codigoExibicao}
                      </div>
                      <div className="text-xs font-mono text-[#687783] dark:text-[#8698A6]">
                        {unit.idUnidade} · {unit.metragem}
                      </div>
                    </td>
                    <td className="py-2.5 px-4 text-xs font-semibold whitespace-nowrap">
                      <span
                        className={
                          unit.disponibilidade === 'Ocupada'
                            ? 'text-[#27836B] dark:text-[#45B698]'
                            : unit.disponibilidade === 'Disponível'
                            ? 'text-[#B78A4A] dark:text-[#CFA262]'
                            : 'text-[#687783] dark:text-[#8698A6]'
                        }
                      >
                        {unit.disponibilidade}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 text-xs text-[#435666] dark:text-[#B7C4CE]">
                      {linkedResidents.length > 0 ? (
                        linkedResidents.map((r) => r.nome).join(', ')
                      ) : (
                        <span className="italic text-[#687783] dark:text-[#8698A6]">
                          Sem morador ativo
                        </span>
                      )}
                    </td>
                    <td className="py-2.5 px-4 text-right font-mono tabular-nums font-semibold text-[#172A3A] dark:text-[#EFF2EF] whitespace-nowrap">
                      {formatBRL(unit.valorAluguel)}
                    </td>
                    <td className="py-2.5 px-4 font-mono tabular-nums text-xs text-[#435666] dark:text-[#B7C4CE] whitespace-nowrap">
                      Dia {unit.diaVencimento}
                    </td>
                    <td className="py-2.5 px-4 font-mono tabular-nums text-xs text-[#435666] dark:text-[#B7C4CE] whitespace-nowrap">
                      {formatDateBR(unit.inicioContrato)} → {formatDateBR(unit.fimContrato)} (
                      {Math.max(daysToContractEnd, 0)}d)
                    </td>
                    <td className="py-2.5 px-4 text-right whitespace-nowrap">
                      <button
                        type="button"
                        onClick={() => openEdit(unit)}
                        className={UI_BTN_GHOST}
                        aria-label={`Editar ${unit.codigoExibicao}`}
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        <span>Editar</span>
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </SectionSurface>

      {/* Detailed Unit Cards Grid */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {alerts.map((alert) => {
          const { unit } = alert;
          const linkedResidents = dataset.residents.filter(
            (r) => r.idUnidade === unit.idUnidade && r.status === 'Ativo'
          );

          return (
            <SectionSurface key={unit.idUnidade} className="flex flex-col justify-between gap-4">
              <div>
                <div className="flex items-start justify-between gap-3 pb-3 border-b border-[#E2E5DF] dark:border-[#233748]">
                  <div>
                    <div className="flex items-center gap-2">
                      <h3 className="text-base font-semibold text-[#172A3A] dark:text-[#EFF2EF]">
                        {unit.codigoExibicao}
                      </h3>
                      <span className="text-xs font-mono text-[#687783] dark:text-[#8698A6]">
                        · {unit.idUnidade}
                      </span>
                    </div>
                    <div className="mt-0.5 text-xs text-[#687783] dark:text-[#8698A6]">
                      {unit.metragem} · Vencimento dia {unit.diaVencimento} · Origem:{' '}
                      {unit.origemRegistro}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span
                      className={`text-xs font-semibold ${
                        unit.disponibilidade === 'Ocupada'
                          ? 'text-[#27836B] dark:text-[#45B698]'
                          : unit.disponibilidade === 'Disponível'
                          ? 'text-[#B78A4A] dark:text-[#CFA262]'
                          : 'text-[#687783] dark:text-[#8698A6]'
                      }`}
                    >
                      {unit.disponibilidade}
                    </span>
                    <button
                      type="button"
                      onClick={() => openEdit(unit)}
                      aria-label={`Editar detalhes de ${unit.codigoExibicao}`}
                      className="p-1.5 text-[#687783] hover:text-[#172A3A] dark:hover:text-white rounded-md hover:bg-[#F3F4F1] dark:hover:bg-[#172937] cursor-pointer"
                    >
                      <Edit3 className="w-4 h-4" />
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-2 sm:grid-cols-3 gap-4 py-4 text-sm">
                  <div>
                    <div className="text-xs text-[#687783] dark:text-[#8698A6]">
                      Valor do Aluguel
                    </div>
                    <div className="mt-0.5 font-mono tabular-nums font-bold text-[#172A3A] dark:text-[#EFF2EF]">
                      {formatBRL(unit.valorAluguel)}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-[#687783] dark:text-[#8698A6]">Início / Fim</div>
                    <div className="mt-0.5 font-mono tabular-nums text-xs text-[#263F50] dark:text-[#B7C4CE]">
                      {formatDateBR(unit.inicioContrato)} → {formatDateBR(unit.fimContrato)}
                    </div>
                  </div>
                  <div>
                    <div className="text-xs text-[#687783] dark:text-[#8698A6]">
                      Aviso 40 dias antes
                    </div>
                    <div className="mt-0.5 font-mono tabular-nums text-xs font-medium text-[#263F50] dark:text-[#B7C4CE]">
                      {formatDateBR(unit.dataAvisoRenovacao)}
                    </div>
                    {unit.dataAvisoRenovacaoRaw && (
                      <div className="text-[11px] text-[#687783] dark:text-[#8698A6]">
                        Planilha: {unit.dataAvisoRenovacaoRaw}
                      </div>
                    )}
                  </div>
                </div>

                <div className="text-xs text-[#435666] dark:text-[#B7C4CE] py-3 border-t border-[#E2E5DF] dark:border-[#233748]">
                  <span className="text-[#687783] dark:text-[#8698A6]">Morador vinculado: </span>
                  {linkedResidents.length > 0 ? (
                    <span className="font-semibold text-[#172A3A] dark:text-[#EFF2EF]">
                      {linkedResidents.map((r) => r.nome).join(', ')}
                    </span>
                  ) : (
                    <span className="italic text-[#687783] dark:text-[#8698A6]">
                      Nenhum morador ativo
                    </span>
                  )}
                </div>

                {/* Calculated Alert separated cleanly by hairline */}
                <div className="pt-3 border-t border-[#E2E5DF] dark:border-[#233748] flex items-start gap-2.5 text-xs">
                  <CalendarClock
                    className={`w-4 h-4 shrink-0 mt-0.5 ${
                      alert.level === 'vencido'
                        ? 'text-[#C65C55] dark:text-[#E27D76]'
                        : alert.level === 'aviso_40_dias' ||
                          alert.level === 'proximo_vencimento' ||
                          alert.level === 'disponivel'
                        ? 'text-[#B78A4A] dark:text-[#CFA262]'
                        : 'text-[#27836B] dark:text-[#45B698]'
                    }`}
                  />
                  <div>
                    <div
                      className={`font-medium ${
                        alert.level === 'vencido'
                          ? 'text-[#C65C55] dark:text-[#E27D76]'
                          : alert.level === 'aviso_40_dias' ||
                            alert.level === 'proximo_vencimento' ||
                            alert.level === 'disponivel'
                          ? 'text-[#B78A4A] dark:text-[#CFA262]'
                          : 'text-[#172A3A] dark:text-[#EFF2EF]'
                      }`}
                    >
                      {alert.message}
                    </div>
                    <div className="font-mono tabular-nums text-[11px] text-[#687783] dark:text-[#8698A6] mt-0.5">
                      Restam {Math.max(alert.daysToContractEnd, 0)} dias (~
                      {(Math.max(alert.daysToContractEnd, 0) / 30).toFixed(1)} meses)
                    </div>
                  </div>
                </div>

                {unit.observacoes && (
                  <div className="mt-3 pt-3 border-t border-[#E2E5DF] dark:border-[#233748] text-xs text-[#435666] dark:text-[#B7C4CE]">
                    <span className="text-[#687783] dark:text-[#8698A6]">Observações: </span>
                    {unit.observacoes}
                  </div>
                )}

                {unit.observacoesQualidade.length > 0 && (
                  <div className="mt-3 pt-3 border-t border-[#E2E5DF] dark:border-[#233748] flex items-start gap-2 text-xs text-[#687783] dark:text-[#8698A6]">
                    <AlertCircle className="w-3.5 h-3.5 text-[#B78A4A] shrink-0 mt-0.5" />
                    <div className="space-y-0.5">
                      {unit.observacoesQualidade.map((q, i) => (
                        <div key={i}>{q}</div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            </SectionSurface>
          );
        })}
      </div>

      {/* Create / Edit Unit Modal */}
      <ModalShell
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editingUnit ? `Editar ${editingUnit.codigoExibicao}` : 'Cadastrar Nova Unidade'}
        subtitle="Preencha identificação, vigência contratual e parâmetros de vencimento"
        maxWidthClass="max-w-lg"
      >
        <form onSubmit={handleSubmit} className="space-y-5">
          <div className="space-y-3">
            <div className="text-xs font-semibold uppercase tracking-wider text-[#687783] dark:text-[#8698A6]">
              Identificação e Características
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className={UI_LABEL}>Nº da Kitnet</label>
                <input
                  type="number"
                  min={1}
                  value={numeroKitnet}
                  onChange={(e) => setNumeroKitnet(Number(e.target.value))}
                  className={UI_INPUT}
                  required
                />
              </div>
              <div>
                <label className={UI_LABEL}>Nome / Identificação</label>
                <input
                  type="text"
                  value={codigoExibicao}
                  onChange={(e) => setCodigoExibicao(e.target.value)}
                  placeholder="Kitnet 03"
                  className={UI_INPUT}
                  required
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className={UI_LABEL}>Metragem</label>
                <input
                  type="text"
                  value={metragem}
                  onChange={(e) => setMetragem(e.target.value)}
                  placeholder="28 m²"
                  className={UI_INPUT}
                  required
                />
              </div>
              <div>
                <label className={UI_LABEL}>Disponibilidade</label>
                <select
                  value={disponibilidade}
                  onChange={(e) => setDisponibilidade(e.target.value as UnitAvailability)}
                  className={`w-full ${UI_SELECT}`}
                >
                  <option value="Ocupada">Ocupada</option>
                  <option value="Disponível">Disponível</option>
                  <option value="Manutenção">Manutenção</option>
                </select>
              </div>
            </div>
          </div>

          <div className="pt-4 border-t border-[#E2E5DF] dark:border-[#233748] space-y-3">
            <div className="text-xs font-semibold uppercase tracking-wider text-[#687783] dark:text-[#8698A6]">
              Financeiro e Vigência
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className={UI_LABEL}>Valor Aluguel (R$)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  value={valorAluguel}
                  onChange={(e) => setValorAluguel(e.target.value)}
                  className={`${UI_INPUT} font-mono`}
                  required
                />
              </div>
              <div>
                <label className={UI_LABEL}>Dia Vencimento</label>
                <input
                  type="number"
                  min={1}
                  max={31}
                  value={diaVencimento}
                  onChange={(e) => setDiaVencimento(e.target.value)}
                  className={`${UI_INPUT} font-mono`}
                  required
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className={UI_LABEL}>Início do Contrato</label>
                <input
                  type="date"
                  value={inicioContrato}
                  onChange={(e) => setInicioContrato(e.target.value)}
                  className={`${UI_INPUT} font-mono`}
                  required
                />
              </div>
              <div>
                <label className={UI_LABEL}>Fim do Contrato</label>
                <input
                  type="date"
                  value={fimContrato}
                  onChange={(e) => setFimContrato(e.target.value)}
                  className={`${UI_INPUT} font-mono`}
                  required
                />
              </div>
            </div>

            <div className="text-xs text-[#687783] dark:text-[#8698A6]">
              Aviso de renovação ({dataset.settings.diasAvisoRenovacao || 40} dias antes) calculado automaticamente:{' '}
              <strong className="font-mono text-[#172A3A] dark:text-[#EFF2EF]">
                {formatDateBR(addDaysISO(fimContrato, -(dataset.settings.diasAvisoRenovacao || 40)))}
              </strong>
            </div>
          </div>

          <div className="pt-4 border-t border-[#E2E5DF] dark:border-[#233748]">
            <label className={UI_LABEL}>Observações</label>
            <textarea
              rows={2}
              value={observacoes}
              onChange={(e) => setObservacoes(e.target.value)}
              className={UI_TEXTAREA}
            />
          </div>

          {error && (
            <div className="text-xs text-[#C65C55] dark:text-[#E27D76] border border-[#C65C55]/40 rounded-lg p-3">
              {error}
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
              {saving ? 'Salvando...' : 'Salvar Unidade'}
            </button>
          </div>
        </form>
      </ModalShell>
    </div>
  );
};
