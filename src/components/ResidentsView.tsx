import React, { useState } from 'react';
import {
  Edit3,
  ExternalLink,
  Eye,
  EyeOff,
  FolderOpen,
  History,
  Plus,
  ShieldAlert,
} from 'lucide-react';
import type { CanonicalDatasetPublic, Resident, ResidentStatus } from '../../shared/types.ts';
import { revealResidentCpf } from '../lib/api.ts';
import { formatCpf, formatDateBR, validateCpf } from '../../shared/utils.ts';
import {
  ModalShell,
  PageHeader,
  SectionSurface,
  UI_BTN_PRIMARY,
  UI_BTN_SECONDARY,
  UI_INPUT,
  UI_LABEL,
  UI_SELECT,
  UI_TEXTAREA,
} from './ui.tsx';

interface ResidentsViewProps {
  dataset: CanonicalDatasetPublic;
  onSaveResident: (
    mode: 'create' | 'update',
    payload: {
      idMorador?: string;
      nome: string;
      cpf?: string;
      idUnidade: string | null;
      pastaGoogleDrive: string;
      dataInicio: string | null;
      status: ResidentStatus;
      observacoes: string;
    }
  ) => Promise<void>;
}

function isSafeHttpsUrl(url: string): boolean {
  if (!url) return false;
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export const ResidentsView: React.FC<ResidentsViewProps> = ({ dataset, onSaveResident }) => {
  const [modalOpen, setModalOpen] = useState(false);
  const [editing, setEditing] = useState<Resident | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [nome, setNome] = useState('');
  const [cpf, setCpf] = useState('');
  const [idUnidade, setIdUnidade] = useState<string>('');
  const [pastaGoogleDrive, setPastaGoogleDrive] = useState('');
  const [dataInicio, setDataInicio] = useState('');
  const [status, setStatus] = useState<ResidentStatus>('Ativo');
  const [observacoes, setObservacoes] = useState('');

  // Temporary authorized CPF reveals (held only in component state)
  const [revealedCpfs, setRevealedCpfs] = useState<Record<string, string>>({});
  const [cpfPromptTarget, setCpfPromptTarget] = useState<Resident | null>(null);
  const [authPassInput, setAuthPassInput] = useState('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [verifyingCpf, setVerifyingCpf] = useState(false);

  const activeCount = dataset.residents.filter((r) => r.status === 'Ativo').length;

  const openCreate = () => {
    setEditing(null);
    setNome('');
    setCpf('');
    setIdUnidade(dataset.units[0]?.idUnidade || '');
    setPastaGoogleDrive('');
    setDataInicio(new Date().toISOString().slice(0, 10));
    setStatus('Ativo');
    setObservacoes('');
    setError(null);
    setModalOpen(true);
  };

  const openEdit = (res: Resident) => {
    setEditing(res);
    setNome(res.nome);
    setCpf('');
    setIdUnidade(res.idUnidade || '');
    setPastaGoogleDrive(res.pastaGoogleDrive || '');
    setDataInicio(res.dataInicio || '');
    setStatus(res.status);
    setObservacoes(res.observacoes || '');
    setError(null);
    setModalOpen(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (!nome.trim()) {
      setError('Informe o nome completo do morador.');
      return;
    }

    if (!editing && !validateCpf(cpf)) {
      setError('CPF inválido. Confira os 11 dígitos.');
      return;
    }

    if (editing && cpf.trim() && !validateCpf(cpf)) {
      setError('CPF informado para atualização é inválido.');
      return;
    }

    if (pastaGoogleDrive.trim() && !isSafeHttpsUrl(pastaGoogleDrive.trim())) {
      setError('O link do Google Drive deve iniciar com https://');
      return;
    }

    setSaving(true);
    try {
      await onSaveResident(editing ? 'update' : 'create', {
        idMorador: editing?.idMorador,
        nome: nome.trim(),
        cpf: cpf.trim() ? formatCpf(cpf) : undefined,
        idUnidade: idUnidade || null,
        pastaGoogleDrive: pastaGoogleDrive.trim(),
        dataInicio: dataInicio || null,
        status,
        observacoes: observacoes.trim(),
      });
      setModalOpen(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao salvar morador.');
    } finally {
      setSaving(false);
    }
  };

  const handleRevealCpfSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cpfPromptTarget) return;
    setAuthError(null);
    setVerifyingCpf(true);
    try {
      const res = await revealResidentCpf(cpfPromptTarget.idMorador, authPassInput);
      setRevealedCpfs((prev) => ({ ...prev, [res.idMorador]: res.cpf }));
      setCpfPromptTarget(null);
      setAuthPassInput('');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Falha ao autorizar visualização.');
    } finally {
      setVerifyingCpf(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title={`Moradores (${dataset.residents.length})`}
        description="Cadastro de locatários, vínculo com unidades, histórico de ocupação e documentação. CPFs permanecem mascarados até autorização administrativa."
        meta={
          <>
            <span>{activeCount} ativos</span>
            <span aria-hidden="true">·</span>
            <span>Proteção de dados pessoais ativa</span>
          </>
        }
        actions={
          <button type="button" onClick={openCreate} className={UI_BTN_PRIMARY}>
            <Plus className="w-4 h-4" />
            <span>Novo Morador</span>
          </button>
        }
      />

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {dataset.residents.map((res) => {
          const revealed = revealedCpfs[res.idMorador];
          const safeDrive = isSafeHttpsUrl(res.pastaGoogleDrive);

          return (
            <SectionSurface key={res.idMorador} className="space-y-4">
              {/* Identificação */}
              <div className="flex items-start justify-between gap-3 pb-3 border-b border-[#E2E5DF] dark:border-[#233748]">
                <div>
                  <h3 className="text-base font-semibold text-[#172A3A] dark:text-[#EFF2EF]">
                    {res.nome}
                  </h3>
                  <div className="mt-0.5 text-xs text-[#687783] dark:text-[#8698A6]">
                    <span>{res.unidadeLabel}</span>
                    <span aria-hidden="true"> · </span>
                    <span className="font-mono">{res.idMorador}</span>
                    <span aria-hidden="true"> · </span>
                    <span
                      className={`font-semibold ${
                        res.status === 'Ativo'
                          ? 'text-[#27836B] dark:text-[#45B698]'
                          : 'text-[#687783] dark:text-[#8698A6]'
                      }`}
                    >
                      {res.status}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => openEdit(res)}
                  aria-label={`Editar ${res.nome}`}
                  className="p-1.5 text-[#687783] hover:text-[#172A3A] dark:hover:text-white rounded-md hover:bg-[#F3F4F1] dark:hover:bg-[#172937] cursor-pointer"
                >
                  <Edit3 className="w-4 h-4" />
                </button>
              </div>

              {/* Dados Cadastrais & Vínculo */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-sm">
                <div>
                  <div className="text-xs text-[#687783] dark:text-[#8698A6]">CPF (Protegido)</div>
                  <div className="mt-1 flex items-center gap-2.5">
                    <span className="font-mono tabular-nums font-medium text-[#172A3A] dark:text-[#EFF2EF]">
                      {revealed ? revealed : res.cpfMasked}
                    </span>
                    {revealed ? (
                      <button
                        type="button"
                        onClick={() =>
                          setRevealedCpfs((prev) => {
                            const next = { ...prev };
                            delete next[res.idMorador];
                            return next;
                          })
                        }
                        className="inline-flex items-center gap-1 text-xs text-[#687783] hover:text-[#172A3A] dark:hover:text-white cursor-pointer"
                      >
                        <EyeOff className="w-3.5 h-3.5" />
                        <span>Ocultar</span>
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => {
                          setCpfPromptTarget(res);
                          setAuthPassInput('');
                          setAuthError(null);
                        }}
                        className="inline-flex items-center gap-1 text-xs font-medium text-[#172A3A] dark:text-[#CFA262] underline underline-offset-4 hover:opacity-80 cursor-pointer"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>Exibir CPF</span>
                      </button>
                    )}
                  </div>
                  {!res.cpfValid && (
                    <div className="mt-1.5 inline-flex items-center gap-1 text-[11px] text-[#B78A4A] dark:text-[#CFA262]">
                      <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                      <span>Dígito verificador pendente de revisão</span>
                    </div>
                  )}
                </div>

                <div>
                  <div className="text-xs text-[#687783] dark:text-[#8698A6]">Data de Entrada</div>
                  <div className="mt-1 font-mono tabular-nums text-[#263F50] dark:text-[#EFF2EF]">
                    {res.dataInicio ? formatDateBR(res.dataInicio) : 'Não preenchida no XLSX'}
                  </div>
                </div>
              </div>

              {/* Documentos */}
              <div className="pt-3 border-t border-[#E2E5DF] dark:border-[#233748]">
                <div className="text-xs text-[#687783] dark:text-[#8698A6] mb-1">
                  Pasta Individual de Documentos
                </div>
                {safeDrive ? (
                  <a
                    href={res.pastaGoogleDrive}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-[#172A3A] dark:text-[#CFA262] underline underline-offset-4 hover:opacity-80 break-all"
                  >
                    <FolderOpen className="w-3.5 h-3.5 shrink-0" />
                    <span>Abrir pasta no Google Drive</span>
                    <ExternalLink className="w-3 h-3 shrink-0" />
                  </a>
                ) : (
                  <span className="text-xs text-[#687783] dark:text-[#8698A6]">
                    Nenhuma pasta vinculada
                  </span>
                )}
              </div>

              {res.observacoes && (
                <div className="pt-3 border-t border-[#E2E5DF] dark:border-[#233748] text-xs text-[#435666] dark:text-[#B7C4CE]">
                  <span className="text-[#687783] dark:text-[#8698A6]">Observações: </span>
                  {res.observacoes}
                </div>
              )}

              {/* Histórico de Ocupação */}
              {res.historicoOcupacao.length > 0 && (
                <div className="pt-3 border-t border-[#E2E5DF] dark:border-[#233748]">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-[#263F50] dark:text-[#B7C4CE] mb-2">
                    <History className="w-3.5 h-3.5 text-[#687783]" />
                    <span>Histórico de Ocupação</span>
                  </div>
                  <div className="space-y-1.5 text-xs text-[#435666] dark:text-[#B7C4CE]">
                    {res.historicoOcupacao.map((h, i) => (
                      <div key={i} className="flex items-center justify-between gap-2">
                        <span>
                          {h.unidadeLabel} {h.observacao ? `· ${h.observacao}` : ''}
                        </span>
                        <span className="font-mono tabular-nums text-[#687783] dark:text-[#8698A6] shrink-0">
                          {h.dataInicio ? formatDateBR(h.dataInicio) : '—'} →{' '}
                          {h.dataFim ? formatDateBR(h.dataFim) : 'Atual'}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </SectionSurface>
          );
        })}
      </div>

      {/* Create / Edit Resident Modal */}
      <ModalShell
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        title={editing ? `Editar Morador — ${editing.nome}` : 'Cadastrar Novo Morador'}
        subtitle="Mantenha vínculo de unidade, validação de CPF e pasta de documentos"
        maxWidthClass="max-w-lg"
      >
        <form onSubmit={handleSubmit} className="space-y-5">
          <div className="space-y-3">
            <div className="text-xs font-semibold uppercase tracking-wider text-[#687783] dark:text-[#8698A6]">
              Dados Pessoais e Identificação
            </div>
            <div>
              <label className={UI_LABEL}>Nome Completo</label>
              <input
                type="text"
                value={nome}
                onChange={(e) => setNome(e.target.value)}
                className={UI_INPUT}
                required
              />
            </div>

            <div>
              <label className={UI_LABEL}>
                {editing ? 'CPF (deixe vazio para manter atual)' : 'CPF (validado)'}
              </label>
              <input
                type="text"
                value={cpf}
                onChange={(e) => setCpf(e.target.value)}
                placeholder="000.000.000-00"
                className={`${UI_INPUT} font-mono`}
                required={!editing}
              />
              {cpf.trim() && (
                <span
                  className={`text-[11px] mt-1 block font-medium ${
                    validateCpf(cpf)
                      ? 'text-[#27836B] dark:text-[#45B698]'
                      : 'text-[#C65C55] dark:text-[#E27D76]'
                  }`}
                >
                  {validateCpf(cpf) ? 'CPF válido' : 'Dígitos de CPF inválidos'}
                </span>
              )}
            </div>
          </div>

          <div className="pt-4 border-t border-[#E2E5DF] dark:border-[#233748] space-y-3">
            <div className="text-xs font-semibold uppercase tracking-wider text-[#687783] dark:text-[#8698A6]">
              Unidade e Vínculo
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
              <div className="sm:col-span-1">
                <label className={UI_LABEL}>Status</label>
                <select
                  value={status}
                  onChange={(e) => setStatus(e.target.value as ResidentStatus)}
                  className={`w-full ${UI_SELECT}`}
                >
                  <option value="Ativo">Ativo</option>
                  <option value="Inativo">Inativo</option>
                  <option value="Histórico">Histórico</option>
                </select>
              </div>
              <div className="sm:col-span-2">
                <label className={UI_LABEL}>Unidade Vinculada</label>
                <select
                  value={idUnidade}
                  onChange={(e) => setIdUnidade(e.target.value)}
                  className={`w-full ${UI_SELECT}`}
                >
                  <option value="">Sem unidade vinculada</option>
                  {dataset.units.map((u) => (
                    <option key={u.idUnidade} value={u.idUnidade}>
                      {u.codigoExibicao} ({u.disponibilidade})
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div>
              <label className={UI_LABEL}>Data de Entrada</label>
              <input
                type="date"
                value={dataInicio}
                onChange={(e) => setDataInicio(e.target.value)}
                className={`${UI_INPUT} font-mono`}
              />
            </div>
          </div>

          <div className="pt-4 border-t border-[#E2E5DF] dark:border-[#233748] space-y-3">
            <div className="text-xs font-semibold uppercase tracking-wider text-[#687783] dark:text-[#8698A6]">
              Documentos e Observações
            </div>
            <div>
              <label className={UI_LABEL}>Link Pasta Google Drive (https://)</label>
              <input
                type="url"
                value={pastaGoogleDrive}
                onChange={(e) => setPastaGoogleDrive(e.target.value)}
                placeholder="https://drive.google.com/drive/folders/..."
                className={UI_INPUT}
              />
            </div>

            <div>
              <label className={UI_LABEL}>Observações</label>
              <textarea
                rows={2}
                value={observacoes}
                onChange={(e) => setObservacoes(e.target.value)}
                className={UI_TEXTAREA}
              />
            </div>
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
              {saving ? 'Salvando...' : 'Salvar Morador'}
            </button>
          </div>
        </form>
      </ModalShell>

      {/* Password confirmation modal to reveal full CPF */}
      <ModalShell
        open={Boolean(cpfPromptTarget)}
        onClose={() => setCpfPromptTarget(null)}
        title="Autorizar Exibição de CPF"
        subtitle={
          cpfPromptTarget
            ? `Confirme a senha administrativa para visualizar o CPF integral de ${cpfPromptTarget.nome}.`
            : undefined
        }
        maxWidthClass="max-w-sm"
      >
        <form onSubmit={handleRevealCpfSubmit} className="space-y-4">
          <div>
            <label className={UI_LABEL}>Senha Administrativa</label>
            <input
              type="password"
              value={authPassInput}
              onChange={(e) => setAuthPassInput(e.target.value)}
              placeholder="Digite a senha administrativa"
              className={UI_INPUT}
              autoFocus
              required
            />
          </div>
          {authError && (
            <div className="text-xs text-[#C65C55] dark:text-[#E27D76]">{authError}</div>
          )}
          <div className="flex justify-end gap-2.5 pt-2 border-t border-[#E2E5DF] dark:border-[#233748]">
            <button
              type="button"
              onClick={() => setCpfPromptTarget(null)}
              className={UI_BTN_SECONDARY}
            >
              Cancelar
            </button>
            <button type="submit" disabled={verifyingCpf} className={UI_BTN_PRIMARY}>
              {verifyingCpf ? 'Verificando...' : 'Autorizar'}
            </button>
          </div>
        </form>
      </ModalShell>
    </div>
  );
};
