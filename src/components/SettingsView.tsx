import React, { useEffect, useState } from 'react';
import { Moon, Save, Sun } from 'lucide-react';
import type { AppSettings, CanonicalDatasetPublic } from '../../shared/types.ts';
import {
  PageHeader,
  SectionSurface,
  UI_BTN_PRIMARY,
  UI_BTN_SECONDARY,
  UI_INPUT,
  UI_LABEL,
} from './ui.tsx';

interface SettingsViewProps {
  dataset: CanonicalDatasetPublic;
  pendingOutboxCount: number;
  darkMode: boolean;
  onToggleDarkMode: () => void;
  onSaveSettings: (patch: Partial<AppSettings>) => Promise<void>;
}

export const SettingsView: React.FC<SettingsViewProps> = ({
  dataset,
  pendingOutboxCount,
  darkMode,
  onToggleDarkMode,
  onSaveSettings,
}) => {
  const [diasAvisoRenovacao, setDiasAvisoRenovacao] = useState(
    String(dataset.settings.diasAvisoRenovacao || 40)
  );
  const [diaVencimentoPadrao, setDiaVencimentoPadrao] = useState(
    String(dataset.settings.diaVencimentoPadrao || 10)
  );
  const [alertaContratoVencendoDias, setAlertaContratoVencendoDias] = useState(
    String(dataset.settings.alertaContratoVencendoDias || 60)
  );
  const [autoBackupOnMutation, setAutoBackupOnMutation] = useState(
    Boolean(dataset.settings.autoBackupOnMutation)
  );
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  useEffect(() => {
    setDiasAvisoRenovacao(String(dataset.settings.diasAvisoRenovacao || 40));
    setDiaVencimentoPadrao(String(dataset.settings.diaVencimentoPadrao || 10));
    setAlertaContratoVencendoDias(String(dataset.settings.alertaContratoVencendoDias || 60));
    setAutoBackupOnMutation(Boolean(dataset.settings.autoBackupOnMutation));
  }, [
    dataset.settings.diasAvisoRenovacao,
    dataset.settings.diaVencimentoPadrao,
    dataset.settings.alertaContratoVencendoDias,
    dataset.settings.autoBackupOnMutation,
  ]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSavedNotice(null);
    setSaveError(null);
    try {
      await onSaveSettings({
        diasAvisoRenovacao: Number(diasAvisoRenovacao) || 40,
        diaVencimentoPadrao: Number(diaVencimentoPadrao) || 10,
        alertaContratoVencendoDias: Number(alertaContratoVencendoDias) || 60,
        autoBackupOnMutation,
      });
      setSavedNotice('Configurações salvas e aplicadas.');
    } catch (err) {
      setSaveError(err instanceof Error ? err.message : 'Erro ao salvar configurações.');
    } finally {
      setSaving(false);
    }
  };

  const totalRecords =
    dataset.units.length + dataset.residents.length + dataset.financialTransactions.length;

  return (
    <div className="space-y-6 max-w-4xl">
      <PageHeader
        title="Configurações do Sistema"
        description="Parâmetros operacionais de contratos, vencimentos, status da base oficial em JSON e preferências visuais."
      />

      {/* Theme Section */}
      <SectionSurface>
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h3 className="text-sm font-semibold text-[#172A3A] dark:text-[#EFF2EF]">
              Tema da Interface
            </h3>
            <p className="text-xs text-[#687783] dark:text-[#8698A6] mt-0.5">
              Alterne entre o modo claro de alto contraste e o modo escuro de baixo brilho.
            </p>
          </div>
          <button
            type="button"
            onClick={onToggleDarkMode}
            className={UI_BTN_SECONDARY}
          >
            {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            <span>{darkMode ? 'Ativar Modo Claro' : 'Ativar Modo Escuro'}</span>
          </button>
        </div>
      </SectionSurface>

      {/* Official JSON Storage Status (flat key-value ledger, no nested boxes) */}
      <SectionSurface
        title="Base Oficial JSON e Sincronização"
        subtitle={dataset.metadata.googleDriveStatus}
        noPadding
      >
        <dl className="divide-y divide-[#E2E5DF] dark:divide-[#233748] text-xs">
          <div className="px-5 py-3.5 grid grid-cols-1 sm:grid-cols-3 gap-1 sm:gap-4">
            <dt className="text-[#687783] dark:text-[#8698A6]">Arquivo Oficial JSON</dt>
            <dd className="sm:col-span-2 font-mono font-semibold text-[#172A3A] dark:text-[#EFF2EF]">
              {dataset.metadata.officialBackupFileName || 'KITNET_ADM_PRO_BACKUP.json'}
            </dd>
          </div>

          <div className="px-5 py-3.5 grid grid-cols-1 sm:grid-cols-3 gap-1 sm:gap-4">
            <dt className="text-[#687783] dark:text-[#8698A6]">Revisão e Última Alteração</dt>
            <dd className="sm:col-span-2 font-mono font-semibold text-[#172A3A] dark:text-[#EFF2EF]">
              Rev. #{dataset.metadata.revision || dataset.metadata.jsonVersion} ·{' '}
              {dataset.metadata.lastChangeId || 'INIT'}
            </dd>
          </div>

          <div className="px-5 py-3.5 grid grid-cols-1 sm:grid-cols-3 gap-1 sm:gap-4">
            <dt className="text-[#687783] dark:text-[#8698A6]">Última Sincronização Confirmada</dt>
            <dd className="sm:col-span-2 font-mono tabular-nums text-[#263F50] dark:text-[#EFF2EF]">
              {(dataset.metadata.lastSyncAt || dataset.metadata.lastUpdatedAt)
                .slice(0, 19)
                .replace('T', ' ')}
            </dd>
          </div>

          <div className="px-5 py-3.5 grid grid-cols-1 sm:grid-cols-3 gap-1 sm:gap-4">
            <dt className="text-[#687783] dark:text-[#8698A6]">Registros e Fila Offline</dt>
            <dd className="sm:col-span-2 font-mono tabular-nums text-[#263F50] dark:text-[#EFF2EF]">
              {totalRecords} registros ({dataset.units.length}U · {dataset.residents.length}M ·{' '}
              {dataset.financialTransactions.length}F) · {pendingOutboxCount} pendentes na fila
            </dd>
          </div>

          <div className="px-5 py-3.5 grid grid-cols-1 sm:grid-cols-3 gap-1 sm:gap-4">
            <dt className="text-[#687783] dark:text-[#8698A6]">Hash de Integridade SHA-256</dt>
            <dd className="sm:col-span-2 font-mono text-[11px] break-all text-[#435666] dark:text-[#B7C4CE]">
              {dataset.metadata.hash || 'Não calculado'}
            </dd>
          </div>
        </dl>
      </SectionSurface>

      {/* Operational Rules Form */}
      <SectionSurface
        title="Regras de Negócio e Contratos"
        subtitle="Defina prazos padrão para avisos de renovação, vencimentos e geração de snapshots"
      >
        <form onSubmit={handleSubmit} className="space-y-5">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className={UI_LABEL}>Aviso de Renovação (dias antes)</label>
              <input
                type="number"
                min={1}
                max={180}
                value={diasAvisoRenovacao}
                onChange={(e) => {
                  setDiasAvisoRenovacao(e.target.value);
                  setSavedNotice(null);
                  setSaveError(null);
                }}
                className={`${UI_INPUT} font-mono`}
              />
            </div>

            <div>
              <label className={UI_LABEL}>Dia Vencimento Padrão</label>
              <input
                type="number"
                min={1}
                max={31}
                value={diaVencimentoPadrao}
                onChange={(e) => {
                  setDiaVencimentoPadrao(e.target.value);
                  setSavedNotice(null);
                  setSaveError(null);
                }}
                className={`${UI_INPUT} font-mono`}
              />
            </div>

            <div>
              <label className={UI_LABEL}>Janela Alerta Vencimento (dias)</label>
              <input
                type="number"
                min={7}
                max={180}
                value={alertaContratoVencendoDias}
                onChange={(e) => {
                  setAlertaContratoVencendoDias(e.target.value);
                  setSavedNotice(null);
                  setSaveError(null);
                }}
                className={`${UI_INPUT} font-mono`}
              />
            </div>
          </div>

          <label className="flex items-center gap-2.5 text-sm text-[#263F50] dark:text-[#B7C4CE] cursor-pointer">
            <input
              type="checkbox"
              checked={autoBackupOnMutation}
              onChange={(e) => {
                setAutoBackupOnMutation(e.target.checked);
                setSavedNotice(null);
                setSaveError(null);
              }}
              className="w-4 h-4 accent-[#172A3A] dark:accent-[#B78A4A] rounded cursor-pointer"
            />
            <span>Gerar snapshot JSON versionado automaticamente a cada alteração confirmada</span>
          </label>

          <div className="pt-4 border-t border-[#E2E5DF] dark:border-[#233748] text-xs text-[#687783] dark:text-[#8698A6] space-y-1">
            <div>
              Planilha Google Sheets de Referência Histórica:{' '}
              <span className="font-mono text-[#263F50] dark:text-[#B7C4CE]">
                {dataset.metadata.googleSpreadsheetId}
              </span>{' '}
              (GID <span className="font-mono">{dataset.metadata.googleSheetGid}</span>)
            </div>
            <div>Política da planilha: {dataset.metadata.liveGoogleSheetStatus}</div>
          </div>

          {saveError && (
            <div className="text-xs text-[#C65C55] dark:text-[#E27D76] border border-[#C65C55]/35 rounded-lg p-3">
              {saveError}
            </div>
          )}

          {savedNotice && (
            <div className="text-xs text-[#27836B] dark:text-[#45B698] border border-[#27836B]/35 rounded-lg p-3">
              {savedNotice}
            </div>
          )}

          <div className="flex justify-end pt-2 border-t border-[#E2E5DF] dark:border-[#233748]">
            <button type="submit" disabled={saving} className={UI_BTN_PRIMARY}>
              <Save className="w-4 h-4" />
              <span>{saving ? 'Salvando...' : 'Salvar Configurações'}</span>
            </button>
          </div>
        </form>
      </SectionSurface>
    </div>
  );
};
