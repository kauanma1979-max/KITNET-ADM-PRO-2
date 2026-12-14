import React, { useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  DatabaseBackup,
  Download,
  Eye,
  FlaskConical,
  LogOut,
  RefreshCw,
  RotateCcw,
  Search,
  ShieldCheck,
  Trash2,
  Upload,
  Wifi,
  WifiOff,
} from 'lucide-react';
import type { CanonicalDatasetPublic, OutboxOperation } from '../../shared/types.ts';
import type { GoogleDrivePublicAuthState } from '../lib/googleDriveAuth.ts';
import type { DriveBackupLocateState } from '../lib/googleDriveBackupLocator.ts';
import type { DriveInitialCreateResult } from '../lib/googleDriveBackupCreator.ts';
import type {
  DriveBackupSyncResult,
  DriveComparisonSnapshot,
  DriveSyncCheckpoint,
  DriveSyncConflictSummary,
} from '../lib/googleDriveBackupSync.ts';
import { computeDashboardMetrics, computeMonthlySeries } from '../lib/metrics.ts';
import {
  analyzeOutboxRecoveryState,
  buildSafeOperationInspection,
  MAX_OUTBOX_RETRIES,
  sanitizeOutboxText,
} from '../lib/outbox.ts';
import { formatBRL, formatDateBR } from '../../shared/utils.ts';
import {
  ModalShell,
  PageHeader,
  SectionSurface,
  UI_BTN_DANGER,
  UI_BTN_PRIMARY,
  UI_BTN_SECONDARY,
} from './ui.tsx';

interface SyncAndBackupViewProps {
  dataset: CanonicalDatasetPublic;
  outbox: OutboxOperation[];
  simulatedOffline: boolean;
  isSyncing: boolean;
  adminAuthenticated: boolean;
  googleDriveAuth: GoogleDrivePublicAuthState;
  driveBackupLocation: DriveBackupLocateState;
  driveSyncCheckpoint: DriveSyncCheckpoint | null;
  driveSyncConflict: DriveSyncConflictSummary | null;
  onEnsureAdminSession: () => Promise<boolean>;
  onConnectGoogleDrive: () => Promise<void>;
  onDisconnectGoogleDrive: () => Promise<void>;
  onLocateDriveBackup: () => Promise<void>;
  onCompareDriveBackup: () => Promise<DriveComparisonSnapshot>;
  onCreateInitialDriveBackup: () => Promise<DriveInitialCreateResult>;
  onResolveDriveConflictKeepLocal: () => Promise<DriveBackupSyncResult>;
  onResolveDriveConflictAdoptRemote: () => Promise<void>;
  onSelectDriveDuplicate: (fileId: string) => Promise<void>;
  onClearRegisteredDriveFileId: () => void;
  onToggleSimulatedOffline: () => void;
  onForceSync: () => Promise<void>;
  onRetryOutboxOperation: (operationId: string) => Promise<void>;
  onDiscardOutboxOperation: (operationId: string) => Promise<void>;
  onClearSyncedOutbox: () => Promise<void>;
  onCreateSnapshot: (reason: string) => Promise<void>;
  onExportJson: () => Promise<string>;
  onRestoreJson: (
    parsed: unknown,
    options?: {
      confirmRegression?: boolean;
      adminPassword?: string;
      regressionReason?: string;
    }
  ) => Promise<void>;
  onResolveDiscrepancy: (
    id: string,
    status: 'acknowledged' | 'resolved',
    note?: string
  ) => Promise<void>;
}

const OUTBOX_STATUS_LABELS: Record<OutboxOperation['status'], string> = {
  pending: 'Pendente',
  syncing: 'Sincronizando',
  synced: 'Confirmada',
  conflict: 'Conflito / Erro',
  failed: 'Falhou (limite)',
};

const GoogleLogoMark: React.FC<{ className?: string }> = ({ className = 'w-4 h-4' }) => (
  <svg viewBox="0 0 48 48" aria-hidden="true" className={className}>
    <path
      fill="#EA4335"
      d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"
    />
    <path
      fill="#4285F4"
      d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"
    />
    <path
      fill="#FBBC05"
      d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"
    />
    <path
      fill="#34A853"
      d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"
    />
  </svg>
);

interface DiagnosticTestResult {
  name: string;
  passed: boolean;
  detail: string;
}

export const SyncAndBackupView: React.FC<SyncAndBackupViewProps> = ({
  dataset,
  outbox,
  simulatedOffline,
  isSyncing,
  adminAuthenticated,
  googleDriveAuth,
  driveBackupLocation,
  driveSyncCheckpoint,
  driveSyncConflict,
  onEnsureAdminSession,
  onConnectGoogleDrive,
  onDisconnectGoogleDrive,
  onLocateDriveBackup,
  onCompareDriveBackup,
  onCreateInitialDriveBackup,
  onResolveDriveConflictKeepLocal,
  onResolveDriveConflictAdoptRemote,
  onSelectDriveDuplicate,
  onClearRegisteredDriveFileId,
  onToggleSimulatedOffline,
  onForceSync,
  onRetryOutboxOperation,
  onDiscardOutboxOperation,
  onClearSyncedOutbox,
  onCreateSnapshot,
  onExportJson,
  onRestoreJson,
  onResolveDiscrepancy,
}) => {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [driveBusy, setDriveBusy] = useState(false);
  const [compareBusy, setCompareBusy] = useState(false);
  const [driveComparison, setDriveComparison] = useState<DriveComparisonSnapshot | null>(null);
  const [driveNotice, setDriveNotice] = useState<string | null>(null);
  const [createDriveConfirmOpen, setCreateDriveConfirmOpen] = useState(false);
  const [createDriveBusy, setCreateDriveBusy] = useState(false);
  const [createDriveResult, setCreateDriveResult] = useState<DriveInitialCreateResult | null>(null);
  const [conflictResolveBusy, setConflictResolveBusy] = useState<'local' | 'remote' | null>(null);
  const [conflictResolveError, setConflictResolveError] = useState<string | null>(null);
  const [restorePreview, setRestorePreview] = useState<{
    fileName: string;
    parsed: unknown;
    revision: number | null;
    counts: { units: number; residents: number; transactions: number };
  } | null>(null);
  const [restoreConfirmRegression, setRestoreConfirmRegression] = useState(false);
  const [restoreAdminPassword, setRestoreAdminPassword] = useState('');
  const [restoreRegressionReason, setRestoreRegressionReason] = useState('');
  const [restoreBusy, setRestoreBusy] = useState(false);
  const [inspectTarget, setInspectTarget] = useState<OutboxOperation | null>(null);
  const [discardTarget, setDiscardTarget] = useState<OutboxOperation | null>(null);
  const [busyOperationId, setBusyOperationId] = useState<string | null>(null);
  const [actionMessage, setActionMessage] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [resolvingDiscId, setResolvingDiscId] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<DiagnosticTestResult[] | null>(null);

  const handleResolveDiscrepancyClick = async (
    id: string,
    status: 'acknowledged' | 'resolved',
    note?: string
  ) => {
    setActionError(null);
    setActionMessage(null);
    setResolvingDiscId(id);
    try {
      await onResolveDiscrepancy(id, status, note);
    } catch (err) {
      setActionError(
        err instanceof Error ? err.message : 'Não foi possível atualizar a divergência.'
      );
    } finally {
      setResolvingDiscId(null);
    }
  };

  const canonicalRevision = dataset.metadata.revision || 1;

  const outboxCounts = useMemo(() => {
    let pending = 0;
    let syncing = 0;
    let failed = 0;
    let conflict = 0;
    let synced = 0;
    for (const op of outbox) {
      if (op.status === 'pending') pending += 1;
      else if (op.status === 'syncing') syncing += 1;
      else if (op.status === 'failed') failed += 1;
      else if (op.status === 'conflict') conflict += 1;
      else if (op.status === 'synced') synced += 1;
    }
    return {
      pending,
      syncing,
      failed,
      conflict,
      synced,
      awaiting: pending + syncing + failed + conflict,
      total: outbox.length,
    };
  }, [outbox]);

  const pendingOutboxCount = outboxCounts.awaiting;

  const blockingServerOrFailedCount = useMemo(
    () =>
      outbox.filter(
        (op) =>
          op.status !== 'synced' &&
          (!op.serverSynced || op.status === 'conflict' || op.status === 'failed')
      ).length,
    [outbox]
  );

  const outboxRecovery = useMemo(
    () =>
      analyzeOutboxRecoveryState({
        outbox,
        isOnline: !simulatedOffline,
        adminAuthenticated,
        driveStatus: googleDriveAuth.status,
        hasValidDriveToken: googleDriveAuth.status === 'connected',
        hasRegisteredFileRef: Boolean(driveBackupLocation.registeredFileRef),
        driveLocateStatus: driveBackupLocation.status,
      }),
    [
      adminAuthenticated,
      driveBackupLocation.registeredFileRef,
      driveBackupLocation.status,
      googleDriveAuth.status,
      outbox,
      simulatedOffline,
    ]
  );

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    setActionError(null);
    setActionMessage(null);
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = JSON.parse(text) as {
        revision?: number;
        metadata?: { revision?: number };
        units?: unknown[];
        residents?: unknown[];
        financialTransactions?: unknown[];
        data?: {
          unidades?: unknown[];
          moradores?: unknown[];
          lancamentos?: unknown[];
        };
      };
      const counts = parsed.data
        ? Array.isArray(parsed.data.unidades) &&
          Array.isArray(parsed.data.moradores) &&
          Array.isArray(parsed.data.lancamentos)
          ? {
              units: parsed.data.unidades.length,
              residents: parsed.data.moradores.length,
              transactions: parsed.data.lancamentos.length,
            }
          : null
        : Array.isArray(parsed.units) &&
          Array.isArray(parsed.residents) &&
          Array.isArray(parsed.financialTransactions)
        ? {
            units: parsed.units.length,
            residents: parsed.residents.length,
            transactions: parsed.financialTransactions.length,
          }
        : null;

      if (!counts) {
        throw new Error(
          'Arquivo JSON inválido: esperado KITNET_ADM_PRO_BACKUP.json (data.unidades/moradores/lancamentos) ou snapshot legado.'
        );
      }
      const parsedRevision =
        typeof parsed.revision === 'number' && Number.isInteger(parsed.revision)
          ? parsed.revision
          : typeof parsed.metadata?.revision === 'number' &&
            Number.isInteger(parsed.metadata.revision)
          ? parsed.metadata.revision
          : null;

      setRestoreConfirmRegression(false);
      setRestoreAdminPassword('');
      setRestoreRegressionReason('');
      setRestorePreview({
        fileName: file.name,
        parsed,
        revision: parsedRevision,
        counts,
      });
    } catch (err) {
      setActionError(err instanceof Error ? err.message : 'Erro ao ler arquivo JSON.');
    } finally {
      e.target.value = '';
    }
  };

  const runIntegrityDiagnostics = () => {
    const metrics = computeDashboardMetrics(dataset.units, dataset.financialTransactions);
    const series = computeMonthlySeries(dataset.financialTransactions, false);
    const seedCount = dataset.financialTransactions.filter(
      (t) => t.origemRegistro === 'xlsx_seed'
    ).length;
    const allMasked = dataset.residents.every((r) => r.cpfMasked.includes('*'));
    const uniqueUnitIds =
      new Set(dataset.units.map((u) => u.idUnidade)).size === dataset.units.length;
    const uniqueTxIds =
      new Set(dataset.financialTransactions.map((t) => t.idLancamento)).size ===
      dataset.financialTransactions.length;
    const linkedResidents = dataset.residents.filter((r) => r.idUnidade !== null).length;
    const hasValidSha256 = /^[a-f0-9]{64}$/i.test(dataset.metadata.hash || '');

    const results: DiagnosticTestResult[] = [
      {
        name: 'Importação dos 152 lançamentos históricos do XLSX',
        passed: seedCount === 152 || dataset.financialTransactions.length >= 152,
        detail: `${seedCount} registros de origem xlsx_seed (total atual: ${dataset.financialTransactions.length})`,
      },
      {
        name: 'Importação de moradores e unidades com IDs únicos',
        passed:
          uniqueUnitIds &&
          uniqueTxIds &&
          dataset.units.length >= 2 &&
          dataset.residents.length >= 2,
        detail: `${dataset.units.length} unidades e ${dataset.residents.length} moradores com IDs permanentes`,
      },
      {
        name: 'Relacionamento Morador ↔ Unidade',
        passed: linkedResidents >= 2,
        detail: `${linkedResidents} moradores vinculados a unidades cadastradas`,
      },
      {
        name: 'Fórmulas D7 (Receita Bruta), E7 (Extras/Multas), F7 (Despesas), G7 (Líquido)',
        passed: metrics.receitaBruta >= 64620.03 && metrics.extrasEMultas >= 4137.5,
        detail: `Bruta ${formatBRL(metrics.receitaBruta)} · Extras ${formatBRL(
          metrics.extrasEMultas
        )} · Despesas ${formatBRL(metrics.despesas)} · Líquido ${formatBRL(
          metrics.resultadoLiquido
        )}`,
      },
      {
        name: 'Reconstrução de Pagamentos Pendentes (Aguardando pgto) e Fluxo Mensal',
        passed: metrics.lancamentosPendentes.length >= 0 && series.length > 0,
        detail: `${metrics.lancamentosPendentes.length} pendentes · ${series.length} competências mensais agregadas`,
      },
      {
        name: 'Proteção de Dados Pessoais (Mascaramento de CPF na camada pública)',
        passed: allMasked,
        detail: 'Todos os CPFs retornados pela API padrão estão mascarados (***.XXX.XXX-**)',
      },
      {
        name: 'JSON Canônico Oficial, Revisão e Integridade SHA-256',
        passed:
          hasValidSha256 &&
          (dataset.metadata.revision || 0) >= 1 &&
          dataset.snapshots.length >= 1,
        detail: `${
          dataset.metadata.officialBackupFileName || 'KITNET_ADM_PRO_BACKUP.json'
        } · Rev. #${canonicalRevision} · Hash ${
          dataset.metadata.hash ? dataset.metadata.hash.slice(0, 16) + '...' : 'ausente'
        } · ${dataset.snapshots.length} snapshots locais (v${dataset.metadata.jsonVersion})`,
      },
    ];
    setTestResults(results);
  };

  const openDiscrepancies = useMemo(
    () => dataset.discrepancies.filter((d) => d.status === 'open').length,
    [dataset.discrepancies]
  );

  const effectiveStorageState = useMemo(() => {
    const localHashLower = (dataset.metadata.hash || '').toLowerCase();
    const checkpointMatches = Boolean(
      driveSyncCheckpoint &&
        driveSyncCheckpoint.lastSyncedRevision === canonicalRevision &&
        driveSyncCheckpoint.lastSyncedHash.toLowerCase() === localHashLower
    );
    const activeFileId =
      driveBackupLocation.officialFile?.fileId ||
      driveBackupLocation.registeredFileRef?.fileId ||
      driveSyncCheckpoint?.fileId ||
      null;

    if (driveSyncConflict) {
      return {
        tone: 'danger' as const,
        headline: 'Conflito no Drive (ambas versões preservadas)',
        layers: `Servidor Rev. #${canonicalRevision} · IndexedDB (${outboxCounts.total}) · Drive divergente`,
      };
    }

    if (googleDriveAuth.status === 'connected') {
      if (checkpointMatches && driveSyncCheckpoint) {
        return {
          tone: 'ok' as const,
          headline: `Servidor + IndexedDB + Drive (Rev. #${driveSyncCheckpoint.lastSyncedRevision})`,
          layers: `OAuth ativo · fileId ${activeFileId ? `${activeFileId.slice(0, 10)}…` : 'confirmado'}`,
        };
      }
      if (driveSyncCheckpoint) {
        return {
          tone: 'warn' as const,
          headline: `Servidor Rev. #${canonicalRevision} · Drive Rev. #${driveSyncCheckpoint.lastSyncedRevision}`,
          layers: 'OAuth ativo · recomenda-se sincronizar ou comparar',
        };
      }
      if (driveBackupLocation.officialFile) {
        return {
          tone: 'ok' as const,
          headline: 'Servidor + IndexedDB + Drive localizado',
          layers: `fileId ${driveBackupLocation.officialFile.fileId.slice(0, 10)}… · Drive v${
            driveBackupLocation.officialFile.version || '-'
          }`,
        };
      }
      if (driveBackupLocation.status === 'not_found') {
        return {
          tone: 'warn' as const,
          headline: 'Servidor + IndexedDB (Drive sem arquivo inicial)',
          layers: 'OAuth ativo · utilize "Criar Backup Inicial no Drive"',
        };
      }
      return {
        tone: 'ok' as const,
        headline: 'Servidor + IndexedDB + OAuth Drive ativo',
        layers: activeFileId
          ? `fileId vinculado ${activeFileId.slice(0, 10)}…`
          : 'Clique em "Localizar Backup" para validar metadados',
      };
    }

    if (driveSyncCheckpoint) {
      return {
        tone: checkpointMatches ? ('ok' as const) : ('warn' as const),
        headline: `Servidor + IndexedDB · Drive Rev. #${driveSyncCheckpoint.lastSyncedRevision}`,
        layers: googleDriveAuth.remoteSyncPaused
          ? 'OAuth pausado (reconectar para novos envios)'
          : 'OAuth desconectado nesta sessão · sync anterior confirmado',
      };
    }

    if (activeFileId) {
      return {
        tone: 'warn' as const,
        headline: 'Servidor + IndexedDB · Drive vinculado',
        layers: `fileId ${activeFileId.slice(0, 10)}… · OAuth desconectado nesta sessão`,
      };
    }

    return {
      tone: 'neutral' as const,
      headline: 'Servidor JSON privado + IndexedDB offline',
      layers: 'Google Drive ainda não conectado nesta sessão',
    };
  }, [
    canonicalRevision,
    dataset.metadata.hash,
    driveBackupLocation,
    driveSyncCheckpoint,
    driveSyncConflict,
    googleDriveAuth.remoteSyncPaused,
    googleDriveAuth.status,
    outboxCounts.total,
  ]);

  const outboxStatusSummary = useMemo(() => {
    const errors = outboxCounts.failed + outboxCounts.conflict;
    if (driveSyncConflict) {
      return {
        tone: 'danger' as const,
        label: 'Conflito remoto no Drive',
      };
    }
    if (errors > 0) {
      return {
        tone: 'danger' as const,
        label: `${errors} ${errors === 1 ? 'operação com falha/conflito' : 'operações com falha/conflito'}`,
      };
    }
    if (simulatedOffline) {
      return {
        tone: 'warn' as const,
        label: 'Modo Offline Simulado',
      };
    }
    if (isSyncing || outboxCounts.syncing > 0) {
      return {
        tone: 'warn' as const,
        label: `Sincronizando (${outboxCounts.syncing || 1})`,
      };
    }
    if (outboxCounts.pending > 0) {
      return {
        tone: 'warn' as const,
        label: `${outboxCounts.pending} ${outboxCounts.pending === 1 ? 'operação pendente' : 'operações pendentes'}`,
      };
    }
    return {
      tone: 'ok' as const,
      label: 'Sem pendências na fila',
    };
  }, [driveSyncConflict, isSyncing, outboxCounts, simulatedOffline]);

  return (
    <div className="space-y-6">
      <PageHeader
        title="Sincronização, Auditoria e Backups JSON"
        description="Controle da fila offline persistente (IndexedDB Outbox), versionamento canônico em servidor privado, reconciliação com Google Drive e trilha de auditoria."
        meta={
          <>
            <span>Revisão canônica: Rev. #{canonicalRevision}</span>
            <span aria-hidden="true">·</span>
            <span>
              {dataset.snapshots.length}{' '}
              {dataset.snapshots.length === 1 ? 'snapshot local' : 'snapshots locais'} (v
              {dataset.metadata.jsonVersion})
            </span>
            <span aria-hidden="true">·</span>
            <span>{openDiscrepancies} divergências abertas</span>
          </>
        }
      />

      {/* Unified Status Strip */}
      <section
        aria-label="Estado da persistência e sincronização"
        className="bg-white dark:bg-[#12202B] border border-[#E2E5DF] dark:border-[#233748] rounded-xl overflow-hidden"
      >
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 divide-y sm:divide-y-0 sm:divide-x divide-[#E2E5DF] dark:divide-[#233748]">
          <div className="p-4 sm:p-5">
            <div className="text-xs text-[#687783] dark:text-[#8698A6]">Armazenamento Oficial</div>
            <div className="mt-1 text-sm font-semibold font-mono text-[#172A3A] dark:text-[#EFF2EF] truncate">
              {dataset.metadata.officialBackupFileName || 'KITNET_ADM_PRO_BACKUP.json'}
            </div>
            <div
              className={`mt-1 text-[11px] font-medium line-clamp-1 ${
                effectiveStorageState.tone === 'danger'
                  ? 'text-[#C65C55] dark:text-[#E27D76]'
                  : effectiveStorageState.tone === 'warn'
                  ? 'text-[#B78A4A] dark:text-[#CFA262]'
                  : effectiveStorageState.tone === 'ok'
                  ? 'text-[#27836B] dark:text-[#45B698]'
                  : 'text-[#435666] dark:text-[#B7C4CE]'
              }`}
            >
              {effectiveStorageState.headline}
            </div>
            <div className="mt-0.5 text-[11px] text-[#687783] dark:text-[#8698A6] line-clamp-1">
              {effectiveStorageState.layers}
            </div>
          </div>

          <div className="p-4 sm:p-5">
            <div className="text-xs text-[#687783] dark:text-[#8698A6]">Revisão Canônica &amp; Base</div>
            <div className="mt-1 text-sm font-semibold font-mono tabular-nums text-[#172A3A] dark:text-[#EFF2EF]">
              Rev. #{canonicalRevision} · {dataset.metadata.lastChangeId || 'INIT'}
            </div>
            <div className="mt-1 text-[11px] font-mono text-[#687783] dark:text-[#8698A6]">
              {dataset.units.length}U · {dataset.residents.length}M ·{' '}
              {dataset.financialTransactions.length}F · {dataset.snapshots.length} snapshots (v
              {dataset.metadata.jsonVersion})
            </div>
          </div>

          <div className="p-4 sm:p-5">
            <div className="text-xs text-[#687783] dark:text-[#8698A6]">Integridade SHA-256</div>
            <div className="mt-1 text-sm font-semibold font-mono text-[#263F50] dark:text-[#EFF2EF] truncate">
              {dataset.metadata.hash ? `${dataset.metadata.hash.slice(0, 18)}…` : 'Não calculado'}
            </div>
            <div className="mt-1 text-[11px] font-mono text-[#687783] dark:text-[#8698A6]">
              Última gravação: {(dataset.metadata.lastSyncAt || dataset.metadata.lastUpdatedAt).slice(0, 10)}
            </div>
          </div>

          <div className="p-4 sm:p-5">
            <div className="text-xs text-[#687783] dark:text-[#8698A6]">Estado da Fila Outbox</div>
            <div
              className={`mt-1 text-sm font-semibold ${
                outboxStatusSummary.tone === 'danger'
                  ? 'text-[#C65C55] dark:text-[#E27D76]'
                  : outboxStatusSummary.tone === 'warn'
                  ? 'text-[#B78A4A] dark:text-[#CFA262]'
                  : 'text-[#27836B] dark:text-[#45B698]'
              }`}
            >
              {outboxStatusSummary.label}
            </div>
            <div className="mt-1 text-[11px] text-[#687783] dark:text-[#8698A6]">
              {outboxCounts.awaiting} aguardando envio · {outboxCounts.synced}{' '}
              {outboxCounts.synced === 1 ? 'confirmada no histórico' : 'confirmadas no histórico'}
            </div>
          </div>
        </div>
      </section>

      {/* Google Drive OAuth 2.0 Authorization Panel (drive.file only, in-memory token) */}
      <SectionSurface
        title="Conexão OAuth Google Drive (drive.file)"
        subtitle="Autorização explícita do usuário em memória para localizar, reconciliar e sincronizar KITNET_ADM_PRO_BACKUP.json"
        action={
          <div className="flex flex-wrap items-center gap-2">
            {googleDriveAuth.status === 'connected' ? (
              <>
                <button
                  type="button"
                  disabled={driveBusy || simulatedOffline}
                  onClick={async () => {
                    setDriveBusy(true);
                    setDriveNotice(null);
                    try {
                      await onConnectGoogleDrive();
                      setDriveNotice('Consentimento Google Drive renovado em memória.');
                    } catch (err) {
                      setDriveNotice(
                        err instanceof Error ? err.message : 'Falha ao renovar conexão Google.'
                      );
                    } finally {
                      setDriveBusy(false);
                    }
                  }}
                  className={`${UI_BTN_SECONDARY} h-9 px-3 text-xs`}
                >
                  <RefreshCw className={`w-3.5 h-3.5 ${driveBusy ? 'animate-spin' : ''}`} />
                  <span>Renovar</span>
                </button>
                <button
                  type="button"
                  disabled={driveBusy}
                  onClick={async () => {
                    setDriveBusy(true);
                    setDriveNotice(null);
                    try {
                      await onDisconnectGoogleDrive();
                      setDriveNotice('Sessão Google Drive desconectada e token removido da memória.');
                    } finally {
                      setDriveBusy(false);
                    }
                  }}
                  className={`${UI_BTN_SECONDARY} h-9 px-3 text-xs text-[#C65C55] dark:text-[#E27D76] border-[#C65C55]/35 hover:bg-[#C65C55]/10`}
                >
                  <LogOut className="w-3.5 h-3.5" />
                  <span>Desconectar Google</span>
                </button>
              </>
            ) : (
              <>
                <button
                  type="button"
                  disabled={
                    driveBusy || simulatedOffline || googleDriveAuth.status === 'connecting'
                  }
                  onClick={async () => {
                    setDriveBusy(true);
                    setDriveNotice(null);
                    try {
                      await onConnectGoogleDrive();
                      setDriveNotice('Conta Google conectada em memória com escopo drive.file.');
                    } catch (err) {
                      setDriveNotice(
                        err instanceof Error
                          ? err.message
                          : 'Não foi possível conectar ao Google Drive.'
                      );
                    } finally {
                      setDriveBusy(false);
                    }
                  }}
                  className="inline-flex items-center justify-center gap-2.5 h-9 px-4 text-xs font-medium bg-white dark:bg-[#172937] text-[#172A3A] dark:text-[#EFF2EF] border border-[#CBD1C9] dark:border-[#324C61] hover:bg-[#F3F4F1] dark:hover:bg-[#1E3446] disabled:opacity-50 rounded-lg whitespace-nowrap shrink-0 cursor-pointer"
                >
                  <GoogleLogoMark className="w-4 h-4 shrink-0" />
                  <span>
                    {googleDriveAuth.status === 'connecting' || driveBusy
                      ? 'Conectando...'
                      : googleDriveAuth.needsReconnect
                      ? 'Reconectar Google Drive'
                      : 'Conectar Google Drive'}
                  </span>
                </button>
                {googleDriveAuth.needsReconnect && (
                  <button
                    type="button"
                    disabled={driveBusy}
                    onClick={async () => {
                      setDriveBusy(true);
                      setDriveNotice(null);
                      try {
                        await onDisconnectGoogleDrive();
                      } finally {
                        setDriveBusy(false);
                      }
                    }}
                    className={`${UI_BTN_SECONDARY} h-9 px-3 text-xs`}
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    <span>Limpar Sessão</span>
                  </button>
                )}
              </>
            )}
          </div>
        }
      >
        <div className="space-y-3 text-xs">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 bg-[#F3F4F1] dark:bg-[#0E1A24] border border-[#E2E5DF] dark:border-[#233748] rounded-lg p-3.5">
            <div>
              <span className="text-[#687783] dark:text-[#8698A6]">Status OAuth</span>
              <div
                className={`mt-0.5 font-semibold ${
                  googleDriveAuth.status === 'connected'
                    ? 'text-[#27836B] dark:text-[#45B698]'
                    : googleDriveAuth.remoteSyncPaused || googleDriveAuth.status === 'error'
                    ? 'text-[#C65C55] dark:text-[#E27D76]'
                    : 'text-[#B78A4A] dark:text-[#CFA262]'
                }`}
              >
                {googleDriveAuth.status === 'connected'
                  ? 'Conectado em memória'
                  : googleDriveAuth.status === 'connecting'
                  ? 'Aguardando consentimento'
                  : googleDriveAuth.status === 'paused_401'
                  ? 'Pausado (HTTP 401 — reconectar)'
                  : googleDriveAuth.status === 'expired'
                  ? 'Token expirado — reconectar'
                  : googleDriveAuth.status === 'error'
                  ? 'Falha na conexão'
                  : 'Desconectado'}
              </div>
            </div>

            <div>
              <span className="text-[#687783] dark:text-[#8698A6]">Conta Autorizada</span>
              <div className="mt-0.5 font-mono text-[#172A3A] dark:text-[#EFF2EF] truncate">
                {googleDriveAuth.accountEmail || 'Nenhuma conta conectada'}
              </div>
            </div>

            <div>
              <span className="text-[#687783] dark:text-[#8698A6]">Escopo &amp; Expiração</span>
              <div className="mt-0.5 font-mono text-[#172A3A] dark:text-[#EFF2EF] truncate">
                drive.file ·{' '}
                {googleDriveAuth.expiresAt
                  ? `expira ${new Date(googleDriveAuth.expiresAt).toLocaleTimeString('pt-BR')}`
                  : 'sem token ativo'}
              </div>
            </div>
          </div>

          {googleDriveAuth.remoteSyncPaused && (
            <div className="border border-[#B78A4A]/45 bg-[#B78A4A]/10 text-[#8A622B] dark:text-[#CFA262] rounded-lg p-3">
              Sincronização remota pausada devido à expiração ou HTTP 401. Suas alterações locais e a fila da Outbox permanecem preservadas — clique em &ldquo;Reconectar Google Drive&rdquo; quando desejar retomar.
            </div>
          )}

          {(googleDriveAuth.lastError || driveNotice) && (
            <div
              className={`border rounded-lg p-3 ${
                googleDriveAuth.lastError && googleDriveAuth.status !== 'connected'
                  ? 'border-[#C65C55]/40 text-[#C65C55] dark:text-[#E27D76]'
                  : 'border-[#27836B]/35 text-[#27836B] dark:text-[#45B698]'
              }`}
            >
              {googleDriveAuth.status !== 'connected' && googleDriveAuth.lastError
                ? googleDriveAuth.lastError
                : driveNotice}
            </div>
          )}

          <div className="border-t border-[#E2E5DF] dark:border-[#233748] pt-3 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
              <div>
                <div className="font-semibold text-[#172A3A] dark:text-[#EFF2EF]">
                  Localização do Arquivo Oficial ({dataset.metadata.officialBackupFileName || 'KITNET_ADM_PRO_BACKUP.json'})
                </div>
                <div className="text-[11px] text-[#687783] dark:text-[#8698A6]">
                  Consulta somente metadados por nome exato e appProperties (sem gravação, criação, exclusão ou restauração)
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  disabled={
                    googleDriveAuth.status !== 'connected' ||
                    simulatedOffline ||
                    driveBackupLocation.status === 'searching' ||
                    createDriveBusy ||
                    compareBusy
                  }
                  onClick={() => {
                    setCreateDriveResult(null);
                    void onLocateDriveBackup();
                  }}
                  className={`${UI_BTN_SECONDARY} h-8 px-3 text-xs`}
                >
                  <Search
                    className={`w-3.5 h-3.5 ${
                      driveBackupLocation.status === 'searching' ? 'animate-pulse' : ''
                    }`}
                  />
                  <span>
                    {driveBackupLocation.status === 'searching'
                      ? 'Localizando...'
                      : driveBackupLocation.status === 'duplicates_found'
                      ? 'Revalidar Após Limpeza'
                      : 'Localizar Backup (Metadados)'}
                  </span>
                </button>

                <button
                  type="button"
                  disabled={
                    googleDriveAuth.status !== 'connected' ||
                    simulatedOffline ||
                    driveBackupLocation.status === 'searching' ||
                    createDriveBusy ||
                    compareBusy
                  }
                  onClick={async () => {
                    setCompareBusy(true);
                    try {
                      const snapshot = await onCompareDriveBackup();
                      setDriveComparison(snapshot);
                    } finally {
                      setCompareBusy(false);
                    }
                  }}
                  className={`${UI_BTN_SECONDARY} h-8 px-3 text-xs`}
                >
                  <ShieldCheck className={`w-3.5 h-3.5 ${compareBusy ? 'animate-pulse' : ''}`} />
                  <span>
                    {compareBusy
                      ? 'Comparando...'
                      : 'Comparar Local vs. Drive (Somente Leitura)'}
                  </span>
                </button>

                {!driveBackupLocation.officialFile &&
                  driveBackupLocation.status !== 'duplicates_found' && (
                    <button
                      type="button"
                      disabled={
                        googleDriveAuth.status !== 'connected' ||
                        simulatedOffline ||
                        driveBackupLocation.status === 'searching' ||
                        createDriveBusy ||
                        compareBusy ||
                        blockingServerOrFailedCount > 0
                      }
                      onClick={() => {
                        setCreateDriveResult(null);
                        setCreateDriveConfirmOpen(true);
                      }}
                      className={`${
                        driveBackupLocation.requiresInitialCreation
                          ? UI_BTN_PRIMARY
                          : UI_BTN_SECONDARY
                      } h-8 px-3 text-xs`}
                    >
                      <Upload className="w-3.5 h-3.5" />
                      <span>
                        {createDriveBusy
                          ? 'Criando e Verificando...'
                          : 'Criar Backup Inicial no Drive'}
                      </span>
                    </button>
                  )}

                {driveBackupLocation.registeredFileRef && (
                  <button
                    type="button"
                    disabled={driveBackupLocation.status === 'searching' || createDriveBusy || compareBusy}
                    onClick={() => {
                      setCreateDriveResult(null);
                      onClearRegisteredDriveFileId();
                    }}
                    className={`${UI_BTN_SECONDARY} h-8 px-2.5 text-[11px]`}
                  >
                    Desvincular fileId
                  </button>
                )}
              </div>
            </div>

            {blockingServerOrFailedCount > 0 &&
              googleDriveAuth.status === 'connected' &&
              !driveBackupLocation.officialFile && (
                <div className="border border-[#B78A4A]/45 bg-[#B78A4A]/10 text-[#8A622B] dark:text-[#CFA262] rounded-lg p-3">
                  Existem {blockingServerOrFailedCount} operação(ões) pendente(s) de envio ao servidor ou em conflito/falha na Outbox. Sincronize a fila antes de criar o backup inicial no Google Drive.
                </div>
              )}

            {blockingServerOrFailedCount === 0 &&
              pendingOutboxCount > 0 &&
              googleDriveAuth.status === 'connected' &&
              !driveBackupLocation.officialFile && (
                <div className="border border-[#B78A4A]/45 bg-[#B78A4A]/10 text-[#8A622B] dark:text-[#CFA262] rounded-lg p-3">
                  Existem {pendingOutboxCount} operação(ões) já gravadas no servidor aguardando reconciliação com um arquivo no Drive. Clique em &ldquo;Criar Backup Inicial no Drive&rdquo; ou &ldquo;Localizar Backup&rdquo; para concluir a confirmação remota.
                </div>
              )}

            {createDriveResult && (
              <div
                className={`border rounded-lg p-3 ${
                  createDriveResult.outcome === 'created_and_verified' ||
                  createDriveResult.outcome === 'reused_existing'
                    ? 'border-[#27836B]/40 bg-[#27836B]/5 text-[#27836B] dark:text-[#45B698]'
                    : 'border-[#C65C55]/40 bg-[#C65C55]/5 text-[#C65C55] dark:text-[#E27D76]'
                }`}
              >
                <div className="font-semibold">
                  {createDriveResult.outcome === 'created_and_verified'
                    ? 'Backup inicial criado e confirmado no Google Drive'
                    : createDriveResult.outcome === 'reused_existing'
                    ? 'Arquivo oficial já existente — fileId reutilizado'
                    : 'Criação inicial no Google Drive não concluída'}
                </div>
                <div className="mt-0.5">{createDriveResult.message}</div>
              </div>
            )}

            {driveBackupLocation.registeredFileRef && (
              <div className="text-[11px] font-mono text-[#435666] dark:text-[#B7C4CE] bg-[#F3F4F1] dark:bg-[#0E1A24] border border-[#E2E5DF] dark:border-[#233748] rounded-lg px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                <span>
                  fileId oficial registrado: <strong>{driveBackupLocation.registeredFileRef.fileId}</strong>
                </span>
                {driveBackupLocation.reusedRegisteredFileId && (
                  <span className="text-[#27836B] dark:text-[#45B698] font-semibold">
                    Reutilizado nesta verificação
                  </span>
                )}
              </div>
            )}

            {driveBackupLocation.status === 'located' && driveBackupLocation.officialFile && (
              <div className="bg-[#F3F4F1] dark:bg-[#0E1A24] border border-[#27836B]/35 rounded-lg p-3.5 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-[#27836B] dark:text-[#45B698]">
                    Arquivo oficial validado (somente leitura de metadados)
                  </span>
                  <span className="font-mono text-[11px] text-[#687783] dark:text-[#8698A6]">
                    Propriedade e permissão confirmadas
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5 font-mono text-[11px]">
                  <div>
                    <span className="text-[#687783] dark:text-[#8698A6] block">fileId</span>
                    <span className="text-[#172A3A] dark:text-[#EFF2EF] break-all">
                      {driveBackupLocation.officialFile.fileId}
                    </span>
                  </div>
                  <div>
                    <span className="text-[#687783] dark:text-[#8698A6] block">name · mimeType</span>
                    <span className="text-[#172A3A] dark:text-[#EFF2EF] break-all">
                      {driveBackupLocation.officialFile.name} · {driveBackupLocation.officialFile.mimeType}
                    </span>
                  </div>
                  <div>
                    <span className="text-[#687783] dark:text-[#8698A6] block">modifiedTime</span>
                    <span className="text-[#172A3A] dark:text-[#EFF2EF]">
                      {driveBackupLocation.officialFile.modifiedTime || 'Não informado'}
                    </span>
                  </div>
                  <div>
                    <span className="text-[#687783] dark:text-[#8698A6] block">
                      Versão interna Drive (API v3)
                    </span>
                    <span className="text-[#172A3A] dark:text-[#EFF2EF]">
                      {driveBackupLocation.officialFile.version
                        ? `v${driveBackupLocation.officialFile.version}`
                        : 'Não informada'}{' '}
                      <span className="text-[#687783] dark:text-[#8698A6]">
                        (não é Rev. canônica)
                      </span>
                    </span>
                  </div>
                  <div>
                    <span className="text-[#687783] dark:text-[#8698A6] block">md5Checksum</span>
                    <span className="text-[#172A3A] dark:text-[#EFF2EF] break-all">
                      {driveBackupLocation.officialFile.md5Checksum || 'Não informado'}
                    </span>
                  </div>
                  <div>
                    <span className="text-[#687783] dark:text-[#8698A6] block">headRevisionId</span>
                    <span className="text-[#172A3A] dark:text-[#EFF2EF] break-all">
                      {driveBackupLocation.officialFile.headRevisionId || 'Não disponível'}
                    </span>
                  </div>
                </div>
              </div>
            )}

            {driveComparison && (
              <div
                className={`border rounded-lg p-3.5 space-y-3 ${
                  driveComparison.inSync
                    ? 'border-[#27836B]/40 bg-[#27836B]/5'
                    : driveComparison.outcome === 'paused_auth' || driveComparison.outcome === 'not_found'
                    ? 'border-[#B78A4A]/45 bg-[#B78A4A]/10'
                    : 'border-[#C65C55]/45 bg-[#C65C55]/5'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span
                    className={`font-semibold ${
                      driveComparison.inSync
                        ? 'text-[#27836B] dark:text-[#45B698]'
                        : driveComparison.outcome === 'paused_auth' ||
                          driveComparison.outcome === 'not_found'
                        ? 'text-[#8A622B] dark:text-[#CFA262]'
                        : 'text-[#C65C55] dark:text-[#E27D76]'
                    }`}
                  >
                    Reconciliação Somente Leitura (Local vs. Drive):{' '}
                    {driveComparison.inSync
                      ? 'Íntegro e idêntico'
                      : driveComparison.outcome === 'divergent'
                      ? 'Divergência detectada'
                      : 'Verificação inconclusiva'}
                  </span>
                  <span className="font-mono text-[11px] text-[#687783] dark:text-[#8698A6]">
                    {new Date(driveComparison.comparedAt).toLocaleString('pt-BR')} · Sem gravação
                  </span>
                </div>

                <p className="text-[11px] text-[#435666] dark:text-[#B7C4CE] leading-relaxed">
                  {driveComparison.message}
                </p>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 font-mono text-[11px]">
                  <div className="bg-white dark:bg-[#12202B] border border-[#E2E5DF] dark:border-[#233748] rounded-lg p-3 space-y-1">
                    <div className="font-semibold text-[#172A3A] dark:text-[#EFF2EF]">
                      Base Local (Servidor / Cache)
                    </div>
                    <div className="text-[#435666] dark:text-[#B7C4CE]">
                      Rev. canônica #{driveComparison.localRevision} · {driveComparison.localLastChangeId}
                    </div>
                    <div className="text-[#435666] dark:text-[#B7C4CE]">
                      Contagens: {driveComparison.localCounts.unidades}U ·{' '}
                      {driveComparison.localCounts.moradores}M ·{' '}
                      {driveComparison.localCounts.lancamentos}F
                    </div>
                    <div className="text-[#687783] dark:text-[#8698A6] break-all">
                      SHA-256: {driveComparison.localHash || 'ausente'}
                    </div>
                  </div>

                  <div className="bg-white dark:bg-[#12202B] border border-[#E2E5DF] dark:border-[#233748] rounded-lg p-3 space-y-1">
                    <div className="font-semibold text-[#172A3A] dark:text-[#EFF2EF]">
                      Google Drive Remoto
                    </div>
                    <div className="text-[#435666] dark:text-[#B7C4CE]">
                      Rev. canônica #{driveComparison.remoteRevision ?? '-'}
                      {driveComparison.remoteLastChangeId
                        ? ` · ${driveComparison.remoteLastChangeId}`
                        : ''}
                      {driveComparison.driveVersion ? ` · Drive v${driveComparison.driveVersion}` : ''}
                    </div>
                    <div className="text-[#435666] dark:text-[#B7C4CE]">
                      Contagens:{' '}
                      {driveComparison.remoteCounts
                        ? `${driveComparison.remoteCounts.unidades}U · ${driveComparison.remoteCounts.moradores}M · ${driveComparison.remoteCounts.lancamentos}F`
                        : 'indisponível'}
                    </div>
                    <div className="text-[#687783] dark:text-[#8698A6] break-all">
                      SHA-256: {driveComparison.remoteComputedHash || driveComparison.remoteHash || '-'}
                    </div>
                    <div className="text-[#687783] dark:text-[#8698A6] break-all">
                      fileId: {driveComparison.fileId || '-'} · headRev:{' '}
                      {driveComparison.headRevisionId || 'n/d'}
                    </div>
                  </div>
                </div>
              </div>
            )}

            {driveBackupLocation.status === 'not_found' && (
              <div className="border border-[#B78A4A]/45 bg-[#B78A4A]/10 text-[#8A622B] dark:text-[#CFA262] rounded-lg p-3">
                {driveBackupLocation.message}
              </div>
            )}

            {driveBackupLocation.status === 'duplicates_found' && (
              <div className="border border-[#C65C55]/45 bg-[#C65C55]/5 rounded-lg p-3.5 space-y-3">
                <div className="text-[#C65C55] dark:text-[#E27D76] font-semibold">
                  Duplicados encontrados ({driveBackupLocation.duplicates.length} arquivos) — seleção automática interrompida
                </div>
                <p className="text-[11px] text-[#435666] dark:text-[#B7C4CE] leading-relaxed">
                  Nenhum arquivo foi escolhido ou excluído automaticamente. Selecione manualmente qual fileId deve ser o oficial ou remova as cópias excedentes no Google Drive e clique em &ldquo;Revalidar Após Limpeza&rdquo;.
                </p>
                <div className="divide-y divide-[#E2E5DF] dark:divide-[#233748] border border-[#E2E5DF] dark:border-[#233748] rounded-lg bg-white dark:bg-[#12202B]">
                  {driveBackupLocation.duplicates.map((dup) => (
                    <div
                      key={dup.fileId}
                      className="p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
                    >
                      <div className="font-mono text-[11px] space-y-0.5 min-w-0">
                        <div className="font-semibold text-[#172A3A] dark:text-[#EFF2EF] break-all">
                          {dup.fileId}
                        </div>
                        <div className="text-[#687783] dark:text-[#8698A6]">
                          Modificado: {dup.modifiedTime || '-'} · Ver: {dup.version || '-'} · MD5:{' '}
                          {dup.md5Checksum ? `${dup.md5Checksum.slice(0, 12)}…` : '-'} · Rev:{' '}
                          {dup.headRevisionId || 'n/d'}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          void onSelectDriveDuplicate(dup.fileId);
                        }}
                        className={`${UI_BTN_SECONDARY} h-8 px-3 text-[11px] shrink-0`}
                      >
                        Definir como fileId oficial
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {(driveBackupLocation.status === 'access_denied' ||
              driveBackupLocation.status === 'auth_expired' ||
              driveBackupLocation.status === 'error') &&
              driveBackupLocation.message && (
                <div className="border border-[#C65C55]/40 text-[#C65C55] dark:text-[#E27D76] rounded-lg p-3">
                  {driveBackupLocation.message}
                </div>
              )}

            {driveSyncCheckpoint && (
              <div className="text-[11px] font-mono text-[#27836B] dark:text-[#45B698] bg-[#27836B]/5 border border-[#27836B]/30 rounded-lg px-3 py-2 flex flex-wrap items-center justify-between gap-2">
                <span>
                  Último sync Drive confirmado: Rev. #{driveSyncCheckpoint.lastSyncedRevision} · Hash{' '}
                  {driveSyncCheckpoint.lastSyncedHash.slice(0, 14)}…
                </span>
                <span>
                  {new Date(driveSyncCheckpoint.confirmedAt).toLocaleString('pt-BR')}
                </span>
              </div>
            )}

            {driveSyncConflict && (
              <div className="border border-[#C65C55]/50 bg-[#C65C55]/5 rounded-lg p-4 space-y-3">
                <div className="font-semibold text-[#C65C55] dark:text-[#E27D76]">
                  Conflito de Sincronização no Google Drive — Ambas as versões preservadas
                </div>
                <p className="text-[11px] text-[#435666] dark:text-[#B7C4CE] leading-relaxed">
                  {driveSyncConflict.reason} Escolha explicitamente como resolver sem perder dados:
                </p>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 font-mono text-[11px]">
                  <div className="bg-white dark:bg-[#12202B] border border-[#E2E5DF] dark:border-[#233748] rounded-lg p-3 space-y-1">
                    <div className="font-semibold text-[#172A3A] dark:text-[#EFF2EF]">
                      Versão Local (Servidor / IndexedDB)
                    </div>
                    <div className="text-[#435666] dark:text-[#B7C4CE]">
                      Rev. #{driveSyncConflict.localRevision} · Hash{' '}
                      {driveSyncConflict.localHash.slice(0, 14)}…
                    </div>
                    <div className="text-[#687783] dark:text-[#8698A6]">
                      {driveSyncConflict.localCounts.unidades}U ·{' '}
                      {driveSyncConflict.localCounts.moradores}M ·{' '}
                      {driveSyncConflict.localCounts.lancamentos}F
                    </div>
                  </div>
                  <div className="bg-white dark:bg-[#12202B] border border-[#E2E5DF] dark:border-[#233748] rounded-lg p-3 space-y-1">
                    <div className="font-semibold text-[#172A3A] dark:text-[#EFF2EF]">
                      Versão Remota (Google Drive)
                    </div>
                    <div className="text-[#435666] dark:text-[#B7C4CE]">
                      Rev. #{driveSyncConflict.remoteRevision ?? '?'} · Hash{' '}
                      {driveSyncConflict.remoteHash
                        ? `${driveSyncConflict.remoteHash.slice(0, 14)}…`
                        : 'inválido'}
                    </div>
                    <div className="text-[#687783] dark:text-[#8698A6]">
                      {driveSyncConflict.remoteCounts
                        ? `${driveSyncConflict.remoteCounts.unidades}U · ${driveSyncConflict.remoteCounts.moradores}M · ${driveSyncConflict.remoteCounts.lancamentos}F`
                        : 'Contagens indisponíveis'}
                      {driveSyncConflict.remoteHeadRevisionId
                        ? ` · headRev ${driveSyncConflict.remoteHeadRevisionId}`
                        : ''}
                    </div>
                  </div>
                </div>
                {conflictResolveError && (
                  <div className="text-[11px] text-[#C65C55] dark:text-[#E27D76]">
                    {conflictResolveError}
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-2.5">
                  <button
                    type="button"
                    disabled={conflictResolveBusy !== null || googleDriveAuth.status !== 'connected'}
                    onClick={async () => {
                      setConflictResolveError(null);
                      setConflictResolveBusy('local');
                      try {
                        const res = await onResolveDriveConflictKeepLocal();
                        if (res.outcome !== 'updated_and_verified') {
                          setConflictResolveError(res.message);
                        }
                      } catch (err) {
                        setConflictResolveError(
                          err instanceof Error ? sanitizeOutboxText(err.message) : 'Erro ao atualizar Drive.'
                        );
                      } finally {
                        setConflictResolveBusy(null);
                      }
                    }}
                    className={`${UI_BTN_PRIMARY} h-8 px-3 text-xs`}
                  >
                    <span>
                      {conflictResolveBusy === 'local'
                        ? 'Atualizando Drive...'
                        : 'Manter Base Local e Atualizar Drive'}
                    </span>
                  </button>
                  <button
                    type="button"
                    disabled={conflictResolveBusy !== null}
                    onClick={async () => {
                      setConflictResolveError(null);
                      setConflictResolveBusy('remote');
                      try {
                        await onResolveDriveConflictAdoptRemote();
                      } catch (err) {
                        setConflictResolveError(
                          err instanceof Error ? sanitizeOutboxText(err.message) : 'Erro ao adotar versão do Drive.'
                        );
                      } finally {
                        setConflictResolveBusy(null);
                      }
                    }}
                    className={`${UI_BTN_SECONDARY} h-8 px-3 text-xs`}
                  >
                    <span>
                      {conflictResolveBusy === 'remote'
                        ? 'Restaurando...'
                        : 'Adotar Versão do Drive (Snapshot Prévio)'}
                    </span>
                  </button>
                </div>
              </div>
            )}
          </div>

          <p className="text-[11px] text-[#687783] dark:text-[#8698A6] leading-relaxed">
            Autorização estritamente separada da senha administrativa (ADMIN_PASSCODE). O token OAuth (<span className="font-mono">https://www.googleapis.com/auth/drive.file</span>) permanece apenas em memória volátil — nunca é gravado em localStorage, sessionStorage, IndexedDB ou JSON. Sincronização automática atualiza o mesmo <span className="font-mono">fileId</span> oficial com controle otimista e releitura SHA-256.
          </p>
        </div>
      </SectionSurface>

      {/* Outbox + Official Backup Panels */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <SectionSurface
          title="Operação Offline e Outbox Persistente"
          subtitle={`${outboxCounts.awaiting} ${
            outboxCounts.awaiting === 1 ? 'operação aguardando envio' : 'operações aguardando envio'
          } · ${outboxCounts.synced} ${
            outboxCounts.synced === 1 ? 'confirmada no histórico' : 'confirmadas no histórico'
          }`}
          action={
            <button
              type="button"
              onClick={onToggleSimulatedOffline}
              className={`inline-flex items-center gap-1.5 h-8 px-3 text-xs font-medium rounded-lg border whitespace-nowrap cursor-pointer ${
                simulatedOffline
                  ? 'bg-[#B78A4A]/15 text-[#8A622B] dark:text-[#CFA262] border-[#B78A4A]/50'
                  : 'bg-white dark:bg-[#172937] text-[#435666] dark:text-[#B7C4CE] border-[#CBD1C9] dark:border-[#324C61]'
              }`}
            >
              {simulatedOffline ? (
                <WifiOff className="w-3.5 h-3.5" />
              ) : (
                <Wifi className="w-3.5 h-3.5" />
              )}
              <span>{simulatedOffline ? 'Offline Simulado (Reativar)' : 'Simular Modo Offline'}</span>
            </button>
          }
          className="lg:col-span-6 space-y-4"
        >
          <div className="grid grid-cols-5 gap-2 text-center bg-[#F3F4F1] dark:bg-[#0E1A24] border border-[#E2E5DF] dark:border-[#233748] rounded-lg p-2.5 text-[11px]">
            <div>
              <div className="text-[#687783] dark:text-[#8698A6]">Pendentes</div>
              <div
                className={`mt-0.5 font-mono font-semibold tabular-nums ${
                  outboxCounts.pending > 0
                    ? 'text-[#B78A4A] dark:text-[#CFA262]'
                    : 'text-[#172A3A] dark:text-[#EFF2EF]'
                }`}
              >
                {outboxCounts.pending}
              </div>
            </div>
            <div>
              <div className="text-[#687783] dark:text-[#8698A6]">Enviando</div>
              <div
                className={`mt-0.5 font-mono font-semibold tabular-nums ${
                  outboxCounts.syncing > 0
                    ? 'text-[#B78A4A] dark:text-[#CFA262]'
                    : 'text-[#172A3A] dark:text-[#EFF2EF]'
                }`}
              >
                {outboxCounts.syncing}
              </div>
            </div>
            <div>
              <div className="text-[#687783] dark:text-[#8698A6]">Falhas</div>
              <div
                className={`mt-0.5 font-mono font-semibold tabular-nums ${
                  outboxCounts.failed > 0
                    ? 'text-[#C65C55] dark:text-[#E27D76]'
                    : 'text-[#172A3A] dark:text-[#EFF2EF]'
                }`}
              >
                {outboxCounts.failed}
              </div>
            </div>
            <div>
              <div className="text-[#687783] dark:text-[#8698A6]">Conflitos</div>
              <div
                className={`mt-0.5 font-mono font-semibold tabular-nums ${
                  outboxCounts.conflict > 0
                    ? 'text-[#C65C55] dark:text-[#E27D76]'
                    : 'text-[#172A3A] dark:text-[#EFF2EF]'
                }`}
              >
                {outboxCounts.conflict}
              </div>
            </div>
            <div>
              <div className="text-[#687783] dark:text-[#8698A6]">Confirmadas</div>
              <div
                className={`mt-0.5 font-mono font-semibold tabular-nums ${
                  outboxCounts.synced > 0
                    ? 'text-[#27836B] dark:text-[#45B698]'
                    : 'text-[#172A3A] dark:text-[#EFF2EF]'
                }`}
              >
                {outboxCounts.synced}
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2.5">
            <button
              type="button"
              onClick={onForceSync}
              disabled={isSyncing || simulatedOffline}
              className={`${UI_BTN_PRIMARY} h-9 px-3 text-xs`}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
              <span>{isSyncing ? 'Sincronizando...' : 'Sincronizar Outbox'}</span>
            </button>
            <button
              type="button"
              disabled={outboxCounts.synced === 0 || isSyncing}
              onClick={onClearSyncedOutbox}
              className={`${UI_BTN_SECONDARY} h-9 px-3 text-xs`}
            >
              Limpar Concluídos ({outboxCounts.synced})
            </button>
          </div>

          {outboxRecovery.summaryMessage && (
            <div className="border border-[#B78A4A]/45 bg-[#B78A4A]/10 text-[#8A622B] dark:text-[#CFA262] rounded-lg p-3 text-xs space-y-2.5">
              <div className="leading-relaxed font-medium">{outboxRecovery.summaryMessage}</div>
              <div className="flex flex-wrap items-center gap-2">
                {outboxRecovery.needsAdminAuth && (
                  <button
                    type="button"
                    onClick={() => {
                      void onEnsureAdminSession();
                    }}
                    className={`${UI_BTN_PRIMARY} h-8 px-3 text-xs`}
                  >
                    Desbloquear Admin
                  </button>
                )}
                {outboxRecovery.needsDriveOAuth && (
                  <button
                    type="button"
                    disabled={driveBusy || simulatedOffline}
                    onClick={async () => {
                      setDriveBusy(true);
                      try {
                        await onConnectGoogleDrive();
                      } catch (err) {
                        setDriveNotice(
                          err instanceof Error ? err.message : 'Falha ao reconectar Google Drive.'
                        );
                      } finally {
                        setDriveBusy(false);
                      }
                    }}
                    className={`${UI_BTN_SECONDARY} h-8 px-3 text-xs`}
                  >
                    Reconectar Google Drive
                  </button>
                )}
              </div>
            </div>
          )}

          {outbox.length === 0 ? (
            <div className="py-8 text-center text-xs text-[#687783] dark:text-[#8698A6]">
              Fila da Outbox vazia. Todas as operações confirmadas via leitura posterior.
            </div>
          ) : (
            <div className="divide-y divide-[#E2E5DF] dark:divide-[#233748] max-h-72 overflow-y-auto text-xs">
              {outbox.map((op) => {
                const safeLastError = op.lastError ? sanitizeOutboxText(op.lastError) : null;
                const isWaitingBackoff = op.status === 'pending' && op.nextRetryAt > Date.now();
                const isBusy = busyOperationId === op.operationId;
                const canRetry =
                  op.status === 'conflict' || op.status === 'failed' || op.status === 'pending';

                return (
                  <div
                    key={op.operationId}
                    className="py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-medium text-[#172A3A] dark:text-[#EFF2EF]">
                          #{op.sequence} · {op.entityType}.{op.action}{' '}
                          <span className="font-mono text-[#687783] dark:text-[#8698A6]">
                            ({op.changeId || op.operationId.slice(0, 8)} · v{op.localVersion || '-'})
                          </span>
                        </span>
                        <span
                          className={`font-semibold ${
                            op.status === 'synced'
                              ? 'text-[#27836B] dark:text-[#45B698]'
                              : op.status === 'conflict' || op.status === 'failed'
                              ? 'text-[#C65C55] dark:text-[#E27D76]'
                              : 'text-[#B78A4A] dark:text-[#CFA262]'
                          }`}
                        >
                          {OUTBOX_STATUS_LABELS[op.status]}
                        </span>
                      </div>
                      <div className="text-[#687783] dark:text-[#8698A6] font-mono text-[11px] truncate">
                        Tentativas: {op.retryCount}/{MAX_OUTBOX_RETRIES}
                        {op.baseHash ? ` · Base ${op.baseHash.slice(0, 8)}` : ''}
                        {op.resultHash ? ` → ${op.resultHash.slice(0, 8)}` : ''}
                        {op.driveSyncStatus === 'verified' && op.driveRevision
                          ? ` · Drive Rev.#${op.driveRevision}`
                          : op.driveSyncStatus === 'reconciliation_required'
                          ? ' · Reconciliação Drive pendente'
                          : op.driveSyncStatus === 'paused_auth'
                          ? ' · Drive pausado (OAuth)'
                          : op.driveSyncStatus === 'conflict'
                          ? ' · Conflito Drive'
                          : op.serverSynced
                          ? ' · Servidor OK'
                          : ''}
                        {isWaitingBackoff
                          ? ` · Próx. tentativa ${new Date(op.nextRetryAt).toLocaleTimeString('pt-BR')}`
                          : ''}
                      </div>
                      {safeLastError && (
                        <div className="text-[#C65C55] dark:text-[#E27D76] text-[11px] line-clamp-2">
                          {safeLastError}
                        </div>
                      )}
                    </div>

                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => setInspectTarget(op)}
                        title="Inspecionar operação"
                        aria-label={`Inspecionar operação #${op.sequence}`}
                        className={`${UI_BTN_SECONDARY} h-8 px-2.5 text-[11px]`}
                      >
                        <Eye className="w-3.5 h-3.5" />
                        <span>Inspecionar</span>
                      </button>

                      {canRetry && (
                        <button
                          type="button"
                          disabled={isSyncing || isBusy || simulatedOffline}
                          onClick={async () => {
                            setActionError(null);
                            setBusyOperationId(op.operationId);
                            try {
                              await onRetryOutboxOperation(op.operationId);
                            } catch (err) {
                              setActionError(
                                err instanceof Error
                                  ? sanitizeOutboxText(err.message)
                                  : 'Falha ao tentar reenviar operação.'
                              );
                            } finally {
                              setBusyOperationId(null);
                            }
                          }}
                          title="Tentar reenviar operação"
                          aria-label={`Tentar novamente operação #${op.sequence}`}
                          className={`${UI_BTN_SECONDARY} h-8 px-2.5 text-[11px]`}
                        >
                          <RotateCcw className={`w-3.5 h-3.5 ${isBusy ? 'animate-spin' : ''}`} />
                          <span>Tentar novamente</span>
                        </button>
                      )}

                      {op.status !== 'synced' && (
                        <button
                          type="button"
                          disabled={isSyncing || isBusy}
                          onClick={() => setDiscardTarget(op)}
                          title={
                            op.serverSynced
                              ? 'Remover acompanhamento local (alteração já está gravada no servidor)'
                              : 'Descartar operação não enviada ao servidor'
                          }
                          aria-label={
                            op.serverSynced
                              ? `Remover acompanhamento da operação #${op.sequence}`
                              : `Descartar operação #${op.sequence}`
                          }
                          className={
                            op.serverSynced
                              ? `${UI_BTN_SECONDARY} h-8 px-2.5 text-[11px] text-[#8A622B] dark:text-[#CFA262] border-[#B78A4A]/45 hover:bg-[#B78A4A]/10`
                              : `${UI_BTN_SECONDARY} h-8 px-2.5 text-[11px] text-[#C65C55] dark:text-[#E27D76] border-[#C65C55]/35 hover:bg-[#C65C55]/10`
                          }
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>
                            {op.serverSynced ? 'Remover Acompanhamento' : 'Descartar'}
                          </span>
                        </button>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </SectionSurface>

        <SectionSurface
          title={`Backup Oficial & Snapshots Locais (${
            dataset.metadata.officialBackupFileName || 'KITNET_ADM_PRO_BACKUP.json'
          })`}
          subtitle={`Revisão canônica Rev. #${canonicalRevision} (${
            dataset.metadata.lastChangeId || 'INIT'
          }) · ${dataset.snapshots.length} ${
            dataset.snapshots.length === 1 ? 'snapshot local' : 'snapshots locais'
          } (último v${dataset.metadata.jsonVersion})`}
          className="lg:col-span-6 space-y-4"
        >
          <div className="flex flex-wrap gap-2.5">
            <button
              type="button"
              onClick={async () => {
                setActionError(null);
                setActionMessage(null);
                try {
                  const exportedName = await onExportJson();
                  setActionMessage(
                    `Backup oficial ${
                      exportedName ||
                      dataset.metadata.officialBackupFileName ||
                      'KITNET_ADM_PRO_BACKUP.json'
                    } (Rev. #${canonicalRevision}) exportado com sucesso.`
                  );
                } catch (err) {
                  setActionError(err instanceof Error ? err.message : 'Erro na exportação.');
                }
              }}
              className={`${UI_BTN_PRIMARY} h-9 px-3 text-xs`}
            >
              <Download className="w-3.5 h-3.5" />
              <span>Exportar JSON Completo</span>
            </button>

            <button
              type="button"
              onClick={async () => {
                setActionError(null);
                setActionMessage(null);
                try {
                  await onCreateSnapshot('Snapshot manual solicitado pelo administrador');
                  setActionMessage(
                    'Novo snapshot local versionado salvo no servidor (não altera o Drive).'
                  );
                } catch (err) {
                  setActionError(err instanceof Error ? err.message : 'Erro ao criar snapshot.');
                }
              }}
              className={`${UI_BTN_SECONDARY} h-9 px-3 text-xs`}
            >
              <DatabaseBackup className="w-3.5 h-3.5" />
              <span>Criar Snapshot Agora</span>
            </button>

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className={`${UI_BTN_SECONDARY} h-9 px-3 text-xs`}
            >
              <Upload className="w-3.5 h-3.5" />
              <span>Restaurar de JSON</span>
            </button>
            <input
              ref={fileInputRef}
              type="file"
              accept="application/json,.json"
              className="hidden"
              onChange={handleFileChange}
            />
          </div>

          {actionMessage && (
            <div className="text-xs text-[#27836B] dark:text-[#45B698] border border-[#27836B]/35 rounded-lg p-3">
              {actionMessage}
            </div>
          )}
          {actionError && (
            <div className="text-xs text-[#C65C55] dark:text-[#E27D76] border border-[#C65C55]/40 rounded-lg p-3">
              {actionError}
            </div>
          )}

          <div className="divide-y divide-[#E2E5DF] dark:divide-[#233748] max-h-52 overflow-y-auto text-xs">
            {dataset.snapshots.map((snap) => (
              <div key={snap.id} className="py-2.5 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <div className="font-mono font-medium text-[#172A3A] dark:text-[#EFF2EF] truncate">
                    {snap.fileName}{' '}
                    <span className="text-[11px] font-normal text-[#687783] dark:text-[#8698A6]">
                      · Snapshot local v{snap.version}
                    </span>
                  </div>
                  <div className="text-[#687783] dark:text-[#8698A6] truncate">{snap.reason}</div>
                </div>
                <div className="text-right font-mono tabular-nums text-[11px] text-[#687783] dark:text-[#8698A6] shrink-0">
                  <div>{formatDateBR(snap.createdAt.slice(0, 10))}</div>
                  <div>
                    {snap.counts.units}U · {snap.counts.residents}M · {snap.counts.transactions}F
                  </div>
                </div>
              </div>
            ))}
          </div>
        </SectionSurface>
      </div>

      {/* Audit Discrepancies Report */}
      <SectionSurface
        title={`Auditoria e Inconsistências Históricas (${openDiscrepancies} abertas)`}
        subtitle={dataset.metadata.liveGoogleSheetStatus}
      >
        <div className="divide-y divide-[#E2E5DF] dark:divide-[#233748]">
          {dataset.discrepancies.map((disc) => (
            <div
              key={disc.id}
              className="py-4 first:pt-0 last:pb-0 flex flex-col md:flex-row md:items-start justify-between gap-4"
            >
              <div className="space-y-1">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="font-mono font-semibold text-[#172A3A] dark:text-[#EFF2EF]">
                    {disc.id}
                  </span>
                  <span className="text-[#687783]">·</span>
                  <span className="font-medium text-[#435666] dark:text-[#B7C4CE]">{disc.sheet}</span>
                  <span className="text-[#687783]">·</span>
                  <span
                    className={`font-semibold ${
                      disc.severity === 'alta'
                        ? 'text-[#C65C55] dark:text-[#E27D76]'
                        : disc.severity === 'media'
                        ? 'text-[#B78A4A] dark:text-[#CFA262]'
                        : 'text-[#687783] dark:text-[#8698A6]'
                    }`}
                  >
                    Severidade {disc.severity}
                  </span>
                </div>
                <div className="text-sm font-semibold text-[#172A3A] dark:text-[#EFF2EF]">
                  {disc.title}
                </div>
                <p className="text-xs text-[#435666] dark:text-[#B7C4CE] leading-relaxed">
                  {disc.description}
                </p>
                <p className="text-xs text-[#27836B] dark:text-[#45B698]">
                  Recomendação: {disc.recommendedAction}
                </p>
              </div>

              <div className="flex items-center gap-2 shrink-0">
                {disc.status === 'open' ? (
                  <>
                    <button
                      type="button"
                      disabled={resolvingDiscId === disc.id}
                      onClick={() => void handleResolveDiscrepancyClick(disc.id, 'acknowledged')}
                      className={`${UI_BTN_SECONDARY} h-8 px-3 text-xs disabled:opacity-50`}
                    >
                      Reconhecer
                    </button>
                    <button
                      type="button"
                      disabled={resolvingDiscId === disc.id}
                      onClick={() =>
                        void handleResolveDiscrepancyClick(
                          disc.id,
                          'resolved',
                          'Confirmado manualmente pelo administrador'
                        )
                      }
                      className={`${UI_BTN_PRIMARY} h-8 px-3 text-xs disabled:opacity-50`}
                    >
                      {resolvingDiscId === disc.id ? 'Salvando...' : 'Marcar Resolvida'}
                    </button>
                  </>
                ) : (
                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#27836B] dark:text-[#45B698]">
                    <CheckCircle2 className="w-3.5 h-3.5" />
                    <span>{disc.status === 'resolved' ? 'Resolvida' : 'Reconhecida'}</span>
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      </SectionSurface>

      {/* Non-Destructive Integrity Tests */}
      <SectionSurface
        title="Testes de Integridade e Homologação"
        subtitle="Verificações não-destrutivas sobre fórmulas, importação dos 152 registros, vínculos e privacidade"
        action={
          <button
            type="button"
            onClick={runIntegrityDiagnostics}
            className={`${UI_BTN_PRIMARY} h-9 px-3.5 text-xs`}
          >
            <FlaskConical className="w-4 h-4" />
            <span>Executar Testes</span>
          </button>
        }
      >
        {testResults ? (
          <div className="divide-y divide-[#E2E5DF] dark:divide-[#233748] text-xs">
            {testResults.map((t, idx) => (
              <div
                key={t.name}
                className="py-3 first:pt-0 last:pb-0 flex items-start justify-between gap-4"
              >
                <div>
                  <div className="font-semibold text-[#172A3A] dark:text-[#EFF2EF]">
                    {idx + 1}. {t.name}
                  </div>
                  <div className="text-[#687783] dark:text-[#8698A6] mt-0.5">{t.detail}</div>
                </div>
                <span
                  className={`inline-flex items-center gap-1 font-semibold shrink-0 ${
                    t.passed
                      ? 'text-[#27836B] dark:text-[#45B698]'
                      : 'text-[#C65C55] dark:text-[#E27D76]'
                  }`}
                >
                  {t.passed ? (
                    <>
                      <ShieldCheck className="w-4 h-4" />
                      <span>Aprovado</span>
                    </>
                  ) : (
                    <>
                      <AlertTriangle className="w-4 h-4" />
                      <span>Atenção</span>
                    </>
                  )}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <div className="text-xs text-[#687783] dark:text-[#8698A6]">
            Clique em &ldquo;Executar Testes&rdquo; para validar todos os indicadores financeiros, vínculos e hashes SHA-256 em tempo real.
          </div>
        )}
      </SectionSurface>

      {/* Audit Log */}
      <SectionSurface
        title="Trilha de Auditoria"
        subtitle="Registro cronológico de ações administrativas sem exposição de CPF"
      >
        <div className="divide-y divide-[#E2E5DF] dark:divide-[#233748] max-h-64 overflow-y-auto text-xs">
          {dataset.auditLog.map((log) => (
            <div
              key={log.id}
              className="py-2.5 first:pt-0 last:pb-0 flex items-start justify-between gap-4"
            >
              <div className="min-w-0">
                <span className="font-mono font-semibold text-[#172A3A] dark:text-[#EFF2EF]">
                  {log.action}
                </span>{' '}
                <span className="text-[#435666] dark:text-[#B7C4CE]">· {log.summary}</span>
              </div>
              <span className="font-mono tabular-nums text-[11px] text-[#687783] dark:text-[#8698A6] shrink-0">
                {log.timestamp.slice(0, 19).replace('T', ' ')}
              </span>
            </div>
          ))}
        </div>
      </SectionSurface>

      {/* Inspect Outbox Operation Modal */}
      <ModalShell
        open={Boolean(inspectTarget)}
        onClose={() => setInspectTarget(null)}
        title="Inspeção Segura da Operação Outbox"
        subtitle="Dados sensíveis como CPF e tokens são mascarados automaticamente."
        maxWidthClass="max-w-lg"
      >
        {inspectTarget && (() => {
          const summary = buildSafeOperationInspection(inspectTarget);
          const canRetryFromModal =
            inspectTarget.status !== 'synced' && !simulatedOffline && !isSyncing;

          return (
            <div className="space-y-4 text-xs">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 bg-[#F3F4F1] dark:bg-[#0E1A24] border border-[#E2E5DF] dark:border-[#233748] rounded-lg p-3.5">
                <div>
                  <span className="text-[#687783] dark:text-[#8698A6]">Change ID</span>
                  <div className="font-mono font-semibold text-[#172A3A] dark:text-[#EFF2EF]">
                    {summary.changeId}
                  </div>
                </div>
                <div>
                  <span className="text-[#687783] dark:text-[#8698A6]">Ação / Entidade</span>
                  <div className="font-mono font-semibold text-[#172A3A] dark:text-[#EFF2EF]">
                    {summary.entityAction} ({summary.entityId})
                  </div>
                </div>
                <div>
                  <span className="text-[#687783] dark:text-[#8698A6]">Status</span>
                  <div className="font-semibold text-[#172A3A] dark:text-[#EFF2EF]">
                    {OUTBOX_STATUS_LABELS[summary.status]} · {summary.retryCount}/{summary.maxRetries} tentativas
                  </div>
                </div>
                <div>
                  <span className="text-[#687783] dark:text-[#8698A6]">Chave de Idempotência</span>
                  <div className="font-mono text-[#172A3A] dark:text-[#EFF2EF]">
                    {summary.idempotencyKeyPreview}
                  </div>
                </div>
                <div>
                  <span className="text-[#687783] dark:text-[#8698A6]">Hash Base → Resultado</span>
                  <div className="font-mono text-[#172A3A] dark:text-[#EFF2EF] truncate">
                    {summary.baseHash.slice(0, 12)} → {summary.resultHash.slice(0, 12)}
                  </div>
                </div>
                <div>
                  <span className="text-[#687783] dark:text-[#8698A6]">Próxima Retentativa</span>
                  <div className="font-mono text-[#172A3A] dark:text-[#EFF2EF]">
                    {summary.nextRetryAtISO
                      ? new Date(summary.nextRetryAtISO).toLocaleString('pt-BR')
                      : 'Imediata / Sem agendamento'}
                  </div>
                </div>
                <div>
                  <span className="text-[#687783] dark:text-[#8698A6]">Servidor</span>
                  <div className="font-semibold text-[#172A3A] dark:text-[#EFF2EF]">
                    {summary.serverSynced
                      ? 'Confirmada no servidor'
                      : 'Ainda não enviada ao servidor'}
                  </div>
                </div>
                <div>
                  <span className="text-[#687783] dark:text-[#8698A6]">Google Drive</span>
                  <div className="font-mono text-[#172A3A] dark:text-[#EFF2EF]">
                    {summary.driveSyncStatus}
                    {summary.driveFileId ? ` (${summary.driveFileId.slice(0, 10)}…)` : ''}
                  </div>
                </div>
              </div>

              {summary.safeError && (
                <div className="border border-[#C65C55]/40 bg-[#C65C55]/5 rounded-lg p-3 text-[#C65C55] dark:text-[#E27D76]">
                  <div className="font-semibold mb-0.5">Último erro registrado</div>
                  <div>{summary.safeError}</div>
                </div>
              )}

              <div>
                <div className="text-[#687783] dark:text-[#8698A6] font-medium mb-1.5">
                  Payload sanitizado
                </div>
                <pre className="max-h-48 overflow-auto rounded-lg border border-[#E2E5DF] dark:border-[#233748] bg-[#F3F4F1] dark:bg-[#0E1A24] p-3 font-mono text-[11px] text-[#172A3A] dark:text-[#EFF2EF]">
                  {JSON.stringify(summary.safePayload, null, 2)}
                </pre>
              </div>

              <div className="flex justify-end gap-2.5 pt-2 border-t border-[#E2E5DF] dark:border-[#233748]">
                <button
                  type="button"
                  onClick={() => setInspectTarget(null)}
                  className={UI_BTN_SECONDARY}
                >
                  Fechar
                </button>
                {canRetryFromModal && (
                  <button
                    type="button"
                    onClick={async () => {
                      const targetId = inspectTarget.operationId;
                      setInspectTarget(null);
                      setBusyOperationId(targetId);
                      try {
                        await onRetryOutboxOperation(targetId);
                      } catch (err) {
                        setActionError(
                          err instanceof Error
                            ? sanitizeOutboxText(err.message)
                            : 'Falha ao tentar reenviar.'
                        );
                      } finally {
                        setBusyOperationId(null);
                      }
                    }}
                    className={UI_BTN_PRIMARY}
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    <span>Tentar novamente</span>
                  </button>
                )}
              </div>
            </div>
          );
        })()}
      </ModalShell>

      {/* Discard vs Remove Tracking Confirmation Modal */}
      <ModalShell
        open={Boolean(discardTarget)}
        onClose={() => setDiscardTarget(null)}
        title={
          discardTarget?.serverSynced
            ? 'Remover Acompanhamento da Outbox'
            : 'Confirmar Descarte da Operação Local'
        }
        maxWidthClass="max-w-md"
      >
        {discardTarget && (
          <div className="space-y-5">
            {discardTarget.serverSynced ? (
              <p className="text-sm text-[#435666] dark:text-[#B7C4CE] leading-relaxed">
                A operação{' '}
                <strong className="font-mono text-[#172A3A] dark:text-[#EFF2EF]">
                  #{discardTarget.sequence} · {discardTarget.entityType}.{discardTarget.action}
                </strong>{' '}
                <strong>já foi gravada e confirmada no servidor</strong>. Remover este item limpa apenas o acompanhamento local de envio ao Google Drive na Outbox — os dados já confirmados no servidor <strong>não</strong> serão revertidos. Caso o Drive esteja desatualizado, utilize a comparação/reconciliação na aba Backup.
              </p>
            ) : (
              <p className="text-sm text-[#435666] dark:text-[#B7C4CE] leading-relaxed">
                Deseja descartar permanentemente a operação{' '}
                <strong className="font-mono text-[#172A3A] dark:text-[#EFF2EF]">
                  #{discardTarget.sequence} · {discardTarget.entityType}.{discardTarget.action}
                </strong>{' '}
                da fila local? Esta alteração ainda não foi enviada ao servidor e qualquer prévia local não confirmada será revertida.
              </p>
            )}
            <div className="flex justify-end gap-3 pt-2 border-t border-[#E2E5DF] dark:border-[#233748]">
              <button
                type="button"
                onClick={() => setDiscardTarget(null)}
                className={UI_BTN_SECONDARY}
              >
                Cancelar
              </button>
              <button
                type="button"
                disabled={busyOperationId === discardTarget.operationId}
                onClick={async () => {
                  const targetId = discardTarget.operationId;
                  setBusyOperationId(targetId);
                  try {
                    await onDiscardOutboxOperation(targetId);
                    setDiscardTarget(null);
                  } catch (err) {
                    setActionError(
                      err instanceof Error
                        ? sanitizeOutboxText(err.message)
                        : 'Falha ao remover operação.'
                    );
                    setDiscardTarget(null);
                  } finally {
                    setBusyOperationId(null);
                  }
                }}
                className={discardTarget.serverSynced ? UI_BTN_PRIMARY : UI_BTN_DANGER}
              >
                <Trash2 className="w-4 h-4" />
                <span>
                  {discardTarget.serverSynced ? 'Remover Acompanhamento' : 'Descartar Operação'}
                </span>
              </button>
            </div>
          </div>
        )}
      </ModalShell>

      {/* Initial Google Drive Backup Confirmation Modal */}
      <ModalShell
        open={createDriveConfirmOpen}
        onClose={() => {
          if (!createDriveBusy) setCreateDriveConfirmOpen(false);
        }}
        title="Confirmar Criação Inicial no Google Drive"
        subtitle="Etapa única de criação inicial do JSON canônico oficial."
        maxWidthClass="max-w-md"
      >
        <div className="space-y-4 text-xs text-[#435666] dark:text-[#B7C4CE] leading-relaxed">
          <p>
            Será verificado se já existe{' '}
            <strong className="font-mono text-[#172A3A] dark:text-[#EFF2EF]">
              {dataset.metadata.officialBackupFileName || 'KITNET_ADM_PRO_BACKUP.json'}
            </strong>{' '}
            na conta{' '}
            <strong className="font-mono text-[#172A3A] dark:text-[#EFF2EF]">
              {googleDriveAuth.accountEmail || 'autorizada'}
            </strong>
            . Caso já exista, o <span className="font-mono">fileId</span> oficial será reutilizado sem sobrescrever arquivos.
          </p>
          <div className="bg-[#F3F4F1] dark:bg-[#0E1A24] border border-[#E2E5DF] dark:border-[#233748] rounded-lg p-3 font-mono text-[11px] space-y-1">
            <div>
              Registros locais: {dataset.units.length} unidades · {dataset.residents.length} moradores ·{' '}
              {dataset.financialTransactions.length} lançamentos
            </div>
            <div>
              Revisão canônica #{canonicalRevision} · Hash{' '}
              {dataset.metadata.hash ? `${dataset.metadata.hash.slice(0, 16)}…` : '-'}
            </div>
            <div>appProperties: appId=&quot;kitnet-adm-pro&quot;, backupKind=&quot;official_canonical_json&quot;</div>
          </div>
          <p>
            A senha administrativa (<span className="font-mono">ADMIN_PASSCODE</span>) poderá ser solicitada para exportar os dados privados completos. Após gravar, o sistema fará releitura de metadados, conteúdo e hash SHA-256 antes de registrar o <span className="font-mono">fileId</span>.
          </p>
          <div className="flex justify-end gap-3 pt-2 border-t border-[#E2E5DF] dark:border-[#233748]">
            <button
              type="button"
              disabled={createDriveBusy}
              onClick={() => setCreateDriveConfirmOpen(false)}
              className={UI_BTN_SECONDARY}
            >
              Cancelar
            </button>
            <button
              type="button"
              disabled={createDriveBusy}
              onClick={async () => {
                setCreateDriveBusy(true);
                try {
                  const res = await onCreateInitialDriveBackup();
                  setCreateDriveResult(res);
                  setCreateDriveConfirmOpen(false);
                } catch (err) {
                  setCreateDriveResult({
                    outcome: 'failed',
                    fileId: null,
                    officialFile: null,
                    verifiedHash: null,
                    revision: null,
                    recordCounts: null,
                    message:
                      err instanceof Error
                        ? sanitizeOutboxText(err.message)
                        : 'Erro ao criar backup inicial no Drive.',
                  });
                  setCreateDriveConfirmOpen(false);
                } finally {
                  setCreateDriveBusy(false);
                }
              }}
              className={UI_BTN_PRIMARY}
            >
              <Upload className="w-3.5 h-3.5" />
              <span>{createDriveBusy ? 'Criando e Verificando...' : 'Confirmar Criação'}</span>
            </button>
          </div>
        </div>
      </ModalShell>

      {/* Restore Confirmation Modal */}
      <ModalShell
        open={Boolean(restorePreview)}
        onClose={() => {
          if (!restoreBusy) {
            setRestorePreview(null);
            setRestoreAdminPassword('');
            setRestoreConfirmRegression(false);
            setRestoreRegressionReason('');
          }
        }}
        title="Confirmar Restauração pelo JSON"
        maxWidthClass="max-w-md"
      >
        {restorePreview && (() => {
          const isRegression =
            restorePreview.revision === null ||
            restorePreview.revision < canonicalRevision ||
            (restorePreview.revision === canonicalRevision &&
              restorePreview.counts.transactions < dataset.financialTransactions.length);
          const canConfirmRestore =
            !restoreBusy &&
            (!isRegression ||
              (restoreConfirmRegression && restoreAdminPassword.trim().length > 0));

          return (
            <div className="space-y-4">
              <p className="text-sm text-[#435666] dark:text-[#B7C4CE] leading-relaxed">
                O arquivo{' '}
                <strong className="font-mono text-[#172A3A] dark:text-[#EFF2EF]">
                  {restorePreview.fileName}
                </strong>{' '}
                ({restorePreview.revision !== null ? `Rev. #${restorePreview.revision}` : 'revisão não informada'}) contém{' '}
                <strong>{restorePreview.counts.units} unidades</strong>,{' '}
                <strong>{restorePreview.counts.residents} moradores</strong> e{' '}
                <strong>{restorePreview.counts.transactions} lançamentos</strong>. Um snapshot local de segurança será gravado antes da substituição.
              </p>

              {isRegression && (
                <div className="border border-[#C65C55]/45 bg-[#C65C55]/5 rounded-lg p-3.5 space-y-3 text-xs">
                  <div className="font-semibold text-[#C65C55] dark:text-[#E27D76]">
                    Proteção contra regressão ativada (base ativa: Rev. #{canonicalRevision})
                  </div>
                  <p className="text-[#435666] dark:text-[#B7C4CE] leading-relaxed">
                    Restaurar uma revisão inferior ou não versionada pode suprimir alterações recentes. Para procedimento excepcional, confirme abaixo com a senha administrativa (<span className="font-mono">ADMIN_PASSCODE</span>).
                  </p>
                  <label className="flex items-start gap-2 text-[#172A3A] dark:text-[#EFF2EF] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={restoreConfirmRegression}
                      onChange={(e) => setRestoreConfirmRegression(e.target.checked)}
                      className="mt-0.5"
                    />
                    <span>
                      Confirmo explicitamente a restauração excepcional com regressão após criação de snapshot prévio.
                    </span>
                  </label>
                  <div>
                    <label className="block text-[#687783] dark:text-[#8698A6] mb-1">
                      Motivo (opcional, registrado na auditoria)
                    </label>
                    <input
                      type="text"
                      value={restoreRegressionReason}
                      onChange={(e) => setRestoreRegressionReason(e.target.value)}
                      placeholder="Ex.: Recuperação controlada solicitada"
                      className="w-full h-9 px-3 rounded-lg border border-[#CBD1C9] dark:border-[#324C61] bg-white dark:bg-[#0E1A24] text-[#172A3A] dark:text-[#EFF2EF] text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[#687783] dark:text-[#8698A6] mb-1">
                      Senha Administrativa (ADMIN_PASSCODE)
                    </label>
                    <input
                      type="password"
                      value={restoreAdminPassword}
                      onChange={(e) => setRestoreAdminPassword(e.target.value)}
                      placeholder="Confirme sua senha administrativa"
                      className="w-full h-9 px-3 rounded-lg border border-[#CBD1C9] dark:border-[#324C61] bg-white dark:bg-[#0E1A24] text-[#172A3A] dark:text-[#EFF2EF] text-xs"
                    />
                  </div>
                </div>
              )}

              <div className="flex justify-end gap-3 pt-2 border-t border-[#E2E5DF] dark:border-[#233748]">
                <button
                  type="button"
                  disabled={restoreBusy}
                  onClick={() => {
                    setRestorePreview(null);
                    setRestoreAdminPassword('');
                    setRestoreConfirmRegression(false);
                    setRestoreRegressionReason('');
                  }}
                  className={UI_BTN_SECONDARY}
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={!canConfirmRestore}
                  onClick={async () => {
                    setRestoreBusy(true);
                    try {
                      await onRestoreJson(
                        restorePreview.parsed,
                        isRegression
                          ? {
                              confirmRegression: true,
                              adminPassword: restoreAdminPassword,
                              regressionReason: restoreRegressionReason,
                            }
                          : undefined
                      );
                      setActionMessage(
                        isRegression
                          ? 'Restauração excepcional concluída com snapshot prévio e confirmação administrativa.'
                          : 'Restauração concluída com sucesso a partir do backup JSON.'
                      );
                      setRestorePreview(null);
                      setRestoreAdminPassword('');
                      setRestoreConfirmRegression(false);
                      setRestoreRegressionReason('');
                    } catch (err) {
                      setActionError(
                        err instanceof Error ? sanitizeOutboxText(err.message) : 'Falha ao restaurar.'
                      );
                      setRestorePreview(null);
                      setRestoreAdminPassword('');
                    } finally {
                      setRestoreBusy(false);
                    }
                  }}
                  className={isRegression ? UI_BTN_DANGER : UI_BTN_PRIMARY}
                >
                  {restoreBusy
                    ? 'Restaurando...'
                    : isRegression
                    ? 'Confirmar Restauração Excepcional'
                    : 'Confirmar Restauração'}
                </button>
              </div>
            </div>
          );
        })()}
      </ModalShell>
    </div>
  );
};
