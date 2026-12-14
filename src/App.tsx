import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  BarChart3,
  Building2,
  CheckCircle2,
  CreditCard,
  DatabaseBackup,
  Home,
  Lock,
  Menu,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Plus,
  RefreshCw,
  Settings,
  ShieldCheck,
  Sun,
  Users,
  WifiOff,
  X,
} from 'lucide-react';
import type {
  AppSettings,
  CanonicalDatasetPublic,
  FinancialTransaction,
  OutboxOperation,
  ResidentStatus,
  TransactionStatus,
  TransactionType,
  UnitAvailability,
} from '../shared/types.ts';
import {
  dispatchOutboxOperation,
  downloadPrivateJsonBackup,
  fetchAuthStatus,
  fetchDataset,
  getAuthToken,
  isNetworkAvailable,
  isSimulatedOffline,
  loginAdmin,
  requestManualSnapshot,
  restorePrivateJsonBackup,
  setAuthToken,
  setSimulatedOffline,
  setupAdminPassword,
} from './lib/api.ts';
import {
  clearSyncedOutbox,
  enqueueOutboxOperation,
  listOutboxOperations,
  loadCachedDataset,
  loadServerBaselineDataset,
  removeOutboxOperation,
  saveCachedDataset,
  saveServerBaselineDataset,
  updateOutboxOperation,
} from './lib/offlineDb.ts';
import {
  analyzeOutboxRecoveryState,
  OutboxHttpError,
  scrubSensitiveFieldsAfterSync,
} from './lib/outbox.ts';
import {
  applyOutboxOperationsToDataset,
  applySingleOutboxOperationToDataset,
  createTempEntityId,
} from './lib/outboxProjection.ts';
import {
  googleDriveAuth,
  type GoogleDrivePublicAuthState,
} from './lib/googleDriveAuth.ts';
import {
  googleDriveBackupLocator,
  type DriveBackupLocateState,
} from './lib/googleDriveBackupLocator.ts';
import {
  googleDriveBackupCreator,
  type DriveInitialCreateResult,
} from './lib/googleDriveBackupCreator.ts';
import {
  googleDriveBackupSync,
  type DriveBackupSyncResult,
  type DriveComparisonSnapshot,
  type DriveSyncCheckpoint,
  type DriveSyncConflictSummary,
} from './lib/googleDriveBackupSync.ts';
import { processOutboxFifoQueue } from './lib/outboxDriveOrchestrator.ts';
import {
  reconcileStartupDatasets,
  validateCanonicalDatasetIntegrity,
  type StartupReconciliationAlert,
} from './lib/startupReconciliation.ts';
import {
  BrandMark,
  ModalShell,
  UI_BTN_PRIMARY,
  UI_BTN_SECONDARY,
  UI_INPUT,
  UI_LABEL,
} from './components/ui.tsx';
import { DashboardView } from './components/DashboardView.tsx';
import { UnitsView } from './components/UnitsView.tsx';
import { ResidentsView } from './components/ResidentsView.tsx';
import { FinanceView } from './components/FinanceView.tsx';
import { ReportsView } from './components/ReportsView.tsx';
import { SettingsView } from './components/SettingsView.tsx';
import { SyncAndBackupView } from './components/SyncAndBackupView.tsx';

type NavTab =
  | 'dashboard'
  | 'units'
  | 'residents'
  | 'finance'
  | 'reports'
  | 'settings'
  | 'sync';

const NAV_ITEMS: Array<{
  id: NavTab;
  label: string;
  shortLabel: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'dashboard', label: 'Dashboard', shortLabel: 'Dashboard', icon: Home },
  { id: 'units', label: 'Unidades', shortLabel: 'Unidades', icon: Building2 },
  { id: 'residents', label: 'Moradores', shortLabel: 'Moradores', icon: Users },
  { id: 'finance', label: 'Financeiro', shortLabel: 'Financeiro', icon: CreditCard },
  { id: 'reports', label: 'Relatórios', shortLabel: 'Relatórios', icon: BarChart3 },
  { id: 'settings', label: 'Configurações', shortLabel: 'Ajustes', icon: Settings },
  {
    id: 'sync',
    label: 'Sincronização e Backup',
    shortLabel: 'Backup',
    icon: DatabaseBackup,
  },
];

export default function App() {
  const [activeTab, setActiveTab] = useState<NavTab>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [darkMode, setDarkMode] = useState(false);

  const [dataset, setDataset] = useState<CanonicalDatasetPublic | null>(null);
  const [outbox, setOutbox] = useState<OutboxOperation[]>([]);
  const [loadingData, setLoadingData] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [simOffline, setSimOffline] = useState(false);
  const [online, setOnline] = useState(
    typeof navigator === 'undefined' ? true : navigator.onLine
  );
  const [toast, setToast] = useState<{ type: 'info' | 'error'; text: string } | null>(null);
  const [financeCreateTrigger, setFinanceCreateTrigger] = useState(0);

  const [authStatus, setAuthStatus] = useState<{
    configured: boolean;
    source: 'env' | 'claimed' | 'unconfigured';
  } | null>(null);
  const [adminAuthenticated, setAdminAuthenticated] = useState<boolean>(() => Boolean(getAuthToken()));
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authPassInput, setAuthPassInput] = useState('');
  const [authConfirmPassInput, setAuthConfirmPassInput] = useState('');
  const [authModalError, setAuthModalError] = useState<string | null>(null);
  const [authSubmitting, setAuthSubmitting] = useState(false);
  const [googleDriveAuthState, setGoogleDriveAuthState] = useState<GoogleDrivePublicAuthState>(
    () => googleDriveAuth.getState()
  );
  const [driveLocateState, setDriveLocateState] = useState<DriveBackupLocateState>(
    () => googleDriveBackupLocator.getState()
  );
  const [driveSyncCheckpoint, setDriveSyncCheckpoint] = useState<DriveSyncCheckpoint | null>(
    () => googleDriveBackupSync.getCheckpoint()
  );
  const [driveSyncConflict, setDriveSyncConflict] = useState<DriveSyncConflictSummary | null>(
    () => googleDriveBackupSync.getConflict()
  );
  const [startupAlert, setStartupAlert] = useState<StartupReconciliationAlert | null>(null);

  const syncingRef = useRef(false);
  const sequenceRef = useRef(Date.now());
  const authWaitersRef = useRef<Array<(ok: boolean) => void>>([]);
  const lastDriveRevalidateRef = useRef(0);

  useEffect(() => {
    const unsubState = googleDriveAuth.subscribe((next) => {
      setGoogleDriveAuthState(next);
      if (next.status === 'disconnected') {
        googleDriveBackupLocator.resetOnDisconnect();
      }
    });
    const unsubLocate = googleDriveBackupLocator.subscribe(setDriveLocateState);
    const unsubConflict = googleDriveBackupSync.subscribeConflict(setDriveSyncConflict);
    const unsubInit = googleDriveAuth.init();
    const expiryTimer = window.setInterval(() => {
      setGoogleDriveAuthState(googleDriveAuth.revalidate());
    }, 30_000);
    return () => {
      unsubState();
      unsubLocate();
      unsubConflict();
      unsubInit();
      window.clearInterval(expiryTimer);
    };
  }, []);

  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) root.classList.add('dark');
    else root.classList.remove('dark');
  }, [darkMode]);

  const showToast = useCallback((type: 'info' | 'error', text: string) => {
    setToast({ type, text });
    window.setTimeout(() => {
      setToast((prev) => (prev?.text === text ? null : prev));
    }, 4500);
  }, []);

  const refreshOutboxState = useCallback(async () => {
    const list = await listOutboxOperations();
    setOutbox(list);
    return list;
  }, []);

  const resolveAuthWaiters = useCallback((ok: boolean) => {
    const waiters = authWaitersRef.current.splice(0, authWaitersRef.current.length);
    for (const resolve of waiters) {
      resolve(ok);
    }
  }, []);

  const ensureAdminSession = useCallback(async (): Promise<boolean> => {
    if (getAuthToken()) {
      setAdminAuthenticated(true);
      return true;
    }
    if (isNetworkAvailable()) {
      try {
        const status = await fetchAuthStatus();
        setAuthStatus(status);
      } catch {
        // Keep last known auth status
      }
    }
    return new Promise<boolean>((resolve) => {
      authWaitersRef.current.push(resolve);
      setAuthModalError(null);
      setAuthPassInput('');
      setAuthConfirmPassInput('');
      setAuthModalOpen(true);
    });
  }, []);

  const withAdminRetry = useCallback(
    async <T,>(action: () => Promise<T>): Promise<T> => {
      const ok = await ensureAdminSession();
      if (!ok) {
        throw new Error('Autorização administrativa cancelada.');
      }
      try {
        return await action();
      } catch (err) {
        if (err instanceof OutboxHttpError && err.status === 401) {
          setAuthToken(null);
          setAdminAuthenticated(false);
          const reauthed = await ensureAdminSession();
          if (!reauthed) {
            throw new Error('Autorização administrativa necessária para continuar.');
          }
          return await action();
        }
        throw err;
      }
    },
    [ensureAdminSession]
  );

  const handleLogoutAdmin = useCallback(() => {
    setAuthToken(null);
    setAdminAuthenticated(false);
    showToast('info', 'Sessão administrativa bloqueada.');
  }, [showToast]);

  const syncOutboxQueue = useCallback(
    async (options?: { ignoreBackoff?: boolean }) => {
      if (syncingRef.current || !isNetworkAvailable()) return;
      syncingRef.current = true;
      setIsSyncing(true);

      let lastProjectedDataset: CanonicalDatasetPublic | null = null;
      let lastHasUnconfirmed = false;

      try {
        await processOutboxFifoQueue(
          {
            isNetworkAvailable,
            getAuthToken,
            listOutboxOperations,
            updateOutboxOperation,
            dispatchOutboxOperation,
            fetchDataset,
            saveCachedDataset: async (serverDataset) => {
              await saveServerBaselineDataset(serverDataset);
              const currentQueue = await listOutboxOperations();
              const hasUnconfirmed = currentQueue.some(
                (item) => item.status !== 'synced' && !item.serverSynced
              );
              const toCache = hasUnconfirmed
                ? applyOutboxOperationsToDataset(serverDataset, currentQueue)
                : serverDataset;
              lastProjectedDataset = toCache;
              lastHasUnconfirmed = hasUnconfirmed;
              await saveCachedDataset(toCache);
            },
            onDatasetUpdated: (serverDataset) => {
              setDataset(lastProjectedDataset ?? serverDataset);
              if (!lastHasUnconfirmed) {
                setStartupAlert((prev) =>
                  prev?.kind === 'pending_outbox_preserved' ? null : prev
                );
              }
            },
            onOutboxUpdated: async () => {
              await refreshOutboxState();
            },
            onNotify: showToast,
            getDriveAuthState: () => googleDriveAuth.revalidate(),
            hasValidDriveToken: () => Boolean(googleDriveAuth.getValidAccessToken()),
            getRegisteredDriveFileRef: () => googleDriveBackupLocator.getRegisteredFileRef(),
            syncDriveBackup: ({ publicDataset, expectedBaseHash }) =>
              googleDriveBackupSync.syncCanonicalBackup({
                publicDataset,
                expectedBaseHash,
                getCanonicalBackupJson: () => downloadPrivateJsonBackup(),
              }),
          },
          options
        );
      } finally {
        setDriveSyncCheckpoint(googleDriveBackupSync.getCheckpoint());
        setAdminAuthenticated(Boolean(getAuthToken()));
        syncingRef.current = false;
        setIsSyncing(false);
      }
    },
    [refreshOutboxState, showToast]
  );

  const revalidateDriveAndResume = useCallback(
    async (reason: 'online' | 'visibility') => {
      const prevStatus = googleDriveAuth.getState().status;
      const nextAuth = googleDriveAuth.revalidate();
      setGoogleDriveAuthState(nextAuth);

      if (nextAuth.status === 'expired' && prevStatus === 'connected') {
        showToast(
          'info',
          'Sessão Google Drive expirada; reconecte sua conta para retomar envios remotos.'
        );
      }

      if (nextAuth.status === 'connected' && isNetworkAvailable()) {
        const now = Date.now();
        const throttleMs = reason === 'online' ? 2_000 : 15_000;
        if (
          now - lastDriveRevalidateRef.current >= throttleMs &&
          googleDriveBackupLocator.getState().status !== 'searching'
        ) {
          lastDriveRevalidateRef.current = now;
          try {
            const locate = await googleDriveBackupLocator.locateOfficialBackup();
            if (locate.status === 'auth_expired') {
              showToast(
                'info',
                'Autorização Google Drive expirada ou revogada; reconecte para continuar.'
              );
            }
          } catch {
            // Transient error while revalidating
          }
        }
      }

      if (isNetworkAvailable() && getAuthToken()) {
        void syncOutboxQueue(reason === 'online' ? { ignoreBackoff: true } : undefined);
      }
    },
    [showToast, syncOutboxQueue]
  );

  useEffect(() => {
    const handleOnline = () => {
      setOnline(true);
      void revalidateDriveAndResume('online');
    };
    const handleOffline = () => setOnline(false);
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void revalidateDriveAndResume('visibility');
      }
    };
    const handleWindowFocus = () => {
      void revalidateDriveAndResume('visibility');
    };

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    document.addEventListener('visibilitychange', handleVisibilityChange);
    window.addEventListener('focus', handleWindowFocus);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      window.removeEventListener('focus', handleWindowFocus);
    };
  }, [revalidateDriveAndResume]);

  const handleConnectGoogleDrive = useCallback(async () => {
    const next = await googleDriveAuth.connect({ forceConsent: true });
    setGoogleDriveAuthState(next);
    showToast(
      'info',
      `Google Drive conectado em memória${next.accountEmail ? ` (${next.accountEmail})` : ''}.`
    );

    if (isNetworkAvailable()) {
      const locateRes = await googleDriveBackupLocator.locateOfficialBackup();
      const registeredRef = googleDriveBackupLocator.getRegisteredFileRef();
      const currentOutbox = await listOutboxOperations();
      let touched = false;

      for (const item of currentOutbox) {
        if (item.status === 'synced') continue;
        const missingFileRef = !registeredRef || !item.driveFileId;
        if (item.serverSynced && missingFileRef) {
          if (
            !registeredRef &&
            (item.driveSyncStatus !== 'reconciliation_required' || item.status !== 'pending')
          ) {
            await updateOutboxOperation({
              ...item,
              status: 'pending',
              driveSyncStatus: 'reconciliation_required',
              nextRetryAt: 0,
              lastError:
                locateRes.status === 'duplicates_found'
                  ? 'Múltiplos backups encontrados no Drive: selecione o fileId oficial para concluir a reconciliação.'
                  : 'Operação gravada no servidor sem fileId oficial do Google Drive vinculado. Reconciliação pendente.',
            });
            touched = true;
          } else if (registeredRef && (item.nextRetryAt > Date.now() || item.driveSyncStatus === 'paused_auth' || item.driveSyncStatus === 'reconciliation_required')) {
            await updateOutboxOperation({
              ...item,
              status: item.status === 'conflict' ? item.status : 'pending',
              nextRetryAt: 0,
            });
            touched = true;
          }
        } else if (
          item.driveSyncStatus === 'paused_auth' ||
          item.driveSyncStatus === 'reconciliation_required'
        ) {
          await updateOutboxOperation({
            ...item,
            status: 'pending',
            nextRetryAt: 0,
          });
          touched = true;
        }
      }

      if (touched) {
        await refreshOutboxState();
      }

      const refreshedOutbox = touched ? await listOutboxOperations() : currentOutbox;
      if (refreshedOutbox.some((item) => item.status !== 'synced')) {
        if (getAuthToken()) {
          await syncOutboxQueue({ ignoreBackoff: true });
        } else {
          await ensureAdminSession();
        }
      }
    }
  }, [ensureAdminSession, refreshOutboxState, showToast, syncOutboxQueue]);

  const loadInitialData = useCallback(async () => {
    setLoadingData(true);
    try {
      // 1. Single guarded IndexedDB read (never loop or retry indefinitely if IndexedDB fails)
      let currentQueue: OutboxOperation[] = [];
      let cached: { dataset: CanonicalDatasetPublic; savedAt: string } | null = null;
      let serverBaseline: { dataset: CanonicalDatasetPublic; savedAt: string } | null = null;
      let indexedDbFailed = false;
      let indexedDbErrorDetail: string | undefined;

      try {
        currentQueue = await listOutboxOperations();
        const interrupted = currentQueue.filter((op) => op.status === 'syncing');
        if (interrupted.length > 0) {
          for (const op of interrupted) {
            const recoveredOp: OutboxOperation = {
              ...op,
              status: 'pending',
              nextRetryAt: 0,
            };
            await updateOutboxOperation(recoveredOp);
            currentQueue = currentQueue.map((item) =>
              item.operationId === recoveredOp.operationId ? recoveredOp : item
            );
          }
        }
        const maxExistingSeq = currentQueue.reduce(
          (max, op) => Math.max(max, Number(op.sequence) || 0),
          0
        );
        if (maxExistingSeq > sequenceRef.current) {
          sequenceRef.current = maxExistingSeq;
        }
        setOutbox(currentQueue);
        [cached, serverBaseline] = await Promise.all([
          loadCachedDataset(),
          loadServerBaselineDataset().catch(() => null),
        ]);
      } catch (idbErr) {
        indexedDbFailed = true;
        indexedDbErrorDetail =
          idbErr instanceof Error
            ? idbErr.message
            : 'Falha ao acessar armazenamento offline IndexedDB.';
        currentQueue = [];
        cached = null;
        serverBaseline = null;
        setOutbox([]);
      }

      // 2. Fetch server base and auth status independently when network is available
      let remote: CanonicalDatasetPublic | null = null;
      if (isNetworkAvailable()) {
        try {
          const [remoteRes, statusRes] = await Promise.all([
            fetchDataset(),
            fetchAuthStatus().catch(() => null),
          ]);
          remote = remoteRes;
          if (statusRes) setAuthStatus(statusRes);
        } catch {
          remote = null;
        }
      }

      // 3. Reconcile integrity, origin, SHA-256, and revision before accepting or caching
      const decision = reconcileStartupDatasets({
        remote,
        cached: cached?.dataset ?? null,
        outbox: currentQueue,
        isOnline: isNetworkAvailable(),
        indexedDbFailed,
        indexedDbErrorDetail,
      });

      setStartupAlert(decision.alert);

      if (decision.activeDataset) {
        if (decision.selectedSource === 'server' && !indexedDbFailed) {
          try {
            await saveServerBaselineDataset(decision.activeDataset);
          } catch {
            // Non-fatal if baseline write fails
          }
        }

        let finalActiveDataset = decision.activeDataset;
        const hasUnconfirmed = currentQueue.some(
          (op) => op.status !== 'synced' && !op.serverSynced
        );
        let projectedUpdated = false;

        if (hasUnconfirmed) {
          const baselineCheck = serverBaseline?.dataset
            ? validateCanonicalDatasetIntegrity(serverBaseline.dataset, 'cache IndexedDB')
            : null;
          const baseForProjection =
            baselineCheck &&
            baselineCheck.ok &&
            baselineCheck.revision >= (remote?.metadata.revision ?? 0)
              ? baselineCheck.dataset
              : decision.activeDataset;
          const projected = applyOutboxOperationsToDataset(baseForProjection, currentQueue);
          const projectedCheck = validateCanonicalDatasetIntegrity(projected, 'cache IndexedDB');
          if (projectedCheck.ok) {
            finalActiveDataset = projected;
            projectedUpdated = true;
          }
        }

        setDataset(finalActiveDataset);

        if ((decision.shouldPersistToCache || projectedUpdated) && !indexedDbFailed) {
          try {
            await saveCachedDataset(finalActiveDataset);
          } catch {
            // Non-fatal if cache write fails; activeDataset remains loaded safely in memory
          }
        }

        const driveAuthSnapshot = googleDriveAuth.revalidate();
        setGoogleDriveAuthState(driveAuthSnapshot);
        const recovery = analyzeOutboxRecoveryState({
          outbox: currentQueue,
          isOnline: isNetworkAvailable(),
          adminAuthenticated: Boolean(getAuthToken()),
          driveStatus: driveAuthSnapshot.status,
          hasValidDriveToken: Boolean(googleDriveAuth.getValidAccessToken()),
          hasRegisteredFileRef: Boolean(googleDriveBackupLocator.getRegisteredFileRef()),
          driveLocateStatus: googleDriveBackupLocator.getState().status,
        });

        if (decision.alert?.blocksAutoOverwrite) {
          showToast('error', decision.alert.title);
        } else if (decision.alert) {
          showToast('info', decision.alert.title);
        } else if (recovery.summaryMessage) {
          showToast('info', recovery.summaryMessage);
        } else if (!isNetworkAvailable() && decision.selectedSource === 'indexeddb_cache') {
          showToast('info', 'Modo offline: exibindo cópia local validada do IndexedDB.');
        }

        if (
          !decision.alert?.blocksAutoOverwrite &&
          isNetworkAvailable() &&
          getAuthToken()
        ) {
          await syncOutboxQueue();
        }
      } else {
        showToast(
          'error',
          decision.errorMessage || 'Nenhuma base canônica válida encontrada.'
        );
      }
    } finally {
      setLoadingData(false);
    }
  }, [syncOutboxQueue, showToast]);

  useEffect(() => {
    loadInitialData();
  }, [loadInitialData]);

  useEffect(() => {
    if (online && !simOffline && getAuthToken()) {
      syncOutboxQueue();
    }
    const timer = window.setInterval(() => {
      if (isNetworkAvailable() && getAuthToken()) {
        syncOutboxQueue();
      }
    }, 5000);
    return () => window.clearInterval(timer);
  }, [online, simOffline, syncOutboxQueue]);

  const handleAuthModalClose = useCallback(() => {
    if (authSubmitting) return;
    setAuthModalOpen(false);
    setAuthModalError(null);
    resolveAuthWaiters(false);
  }, [authSubmitting, resolveAuthWaiters]);

  const handleAuthModalSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthModalError(null);
    const isSetup = authStatus?.configured === false;
    if (isSetup && authPassInput.trim().length < 6) {
      setAuthModalError('A senha administrativa inicial deve ter pelo menos 6 caracteres.');
      return;
    }
    if (isSetup && authPassInput !== authConfirmPassInput) {
      setAuthModalError('As senhas informadas não coincidem.');
      return;
    }
    setAuthSubmitting(true);
    try {
      if (isSetup) {
        await setupAdminPassword(authPassInput);
        setAuthStatus({ configured: true, source: 'claimed' });
      } else {
        await loginAdmin(authPassInput);
      }
      setAdminAuthenticated(true);
      setAuthModalOpen(false);
      setAuthPassInput('');
      setAuthConfirmPassInput('');
      resolveAuthWaiters(true);
      if (isNetworkAvailable()) {
        void syncOutboxQueue({ ignoreBackoff: true });
      }
    } catch (err) {
      setAuthModalError(
        err instanceof Error ? err.message : 'Não foi possível validar a senha administrativa.'
      );
    } finally {
      setAuthSubmitting(false);
    }
  };

  const enqueueAndSync = useCallback(
    async (
      entityType: OutboxOperation['entityType'],
      action: OutboxOperation['action'],
      payload: Record<string, unknown>,
      entityId?: string
    ) => {
      if (isNetworkAvailable()) {
        const authorized = await ensureAdminSession();
        if (!authorized) {
          throw new Error('Autorização administrativa necessária para salvar alterações.');
        }
      }

      const existingQueue = await listOutboxOperations();
      const maxExistingSeq = existingQueue.reduce(
        (max, item) => Math.max(max, Number(item.sequence) || 0),
        0
      );
      sequenceRef.current = Math.max(sequenceRef.current, maxExistingSeq) + 1;

      const activePendingCount = existingQueue.filter((item) => item.status !== 'synced').length;
      const opId = crypto.randomUUID();
      const tempEntityId =
        action === 'create' &&
        (entityType === 'unit' || entityType === 'resident' || entityType === 'transaction')
          ? entityId || createTempEntityId(entityType, opId)
          : undefined;
      const resolvedEntityId = entityId || tempEntityId;

      const op: OutboxOperation = {
        operationId: opId,
        changeId: `CHG-${opId.slice(0, 8).toUpperCase()}`,
        localVersion: (dataset?.metadata.revision || 1) + activePendingCount + 1,
        sequence: sequenceRef.current,
        idempotencyKey: crypto.randomUUID(),
        operationType: action,
        entityType,
        action,
        entityId: resolvedEntityId,
        tempEntityId,
        payload,
        createdAt: new Date().toISOString(),
        baseHash: dataset?.metadata.hash,
        status: 'pending',
        retryCount: 0,
        nextRetryAt: 0,
      };

      await enqueueOutboxOperation(op);
      await refreshOutboxState();

      if (dataset) {
        const updated = applySingleOutboxOperationToDataset(dataset, op);
        setDataset(updated);
        try {
          await saveCachedDataset(updated);
        } catch {
          // Non-fatal if cache write fails
        }
      }

      if (isNetworkAvailable()) {
        await syncOutboxQueue();
        const queueAfter = await listOutboxOperations();
        const processed = queueAfter.find((item) => item.operationId === op.operationId);
        if (processed?.status === 'conflict' || processed?.status === 'failed') {
          throw new Error(processed.lastError || 'Conflito ao confirmar gravação.');
        }
        if (processed?.status === 'pending' && processed?.driveSyncStatus === 'paused_auth') {
          showToast(
            'info',
            'Registro salvo no servidor local; envio remoto ao Google Drive pausado (reconecte o Drive para concluir).'
          );
          return;
        }
        if (
          processed?.status === 'pending' &&
          processed?.driveSyncStatus === 'reconciliation_required'
        ) {
          showToast(
            'info',
            'Registro salvo no servidor local; reconciliação pendente com o arquivo oficial no Google Drive.'
          );
          return;
        }
        if (processed?.status === 'pending') {
          showToast(
            'info',
            'Falha temporária ao sincronizar: operação mantida na Outbox para retentativa automática.'
          );
          return;
        }
        showToast(
          'info',
          processed?.driveSyncStatus === 'verified'
            ? 'Registro salvo e confirmado no Google Drive (SHA-256 verificado).'
            : 'Registro salvo e confirmado via leitura posterior.'
        );
      } else {
        showToast('info', 'Sem conexão: operação salva na Outbox (IndexedDB) para envio automático.');
      }
    },
    [dataset, ensureAdminSession, refreshOutboxState, syncOutboxQueue, showToast]
  );

  const handleRetryOutboxOperation = useCallback(
    async (operationId: string) => {
      const queue = await listOutboxOperations();
      const target = queue.find((item) => item.operationId === operationId);
      if (!target) return;

      let nextBaseHash = target.baseHash;
      if (target.status === 'conflict' && !target.serverSynced && isNetworkAvailable()) {
        try {
          const latest = await fetchDataset();
          await saveServerBaselineDataset(latest);
          await saveCachedDataset(latest);
          setDataset(latest);
          nextBaseHash = latest.metadata.hash;
        } catch {
          // Keep existing baseHash if refresh fails; transient handler will schedule retry
        }
      }

      await updateOutboxOperation({
        ...target,
        baseHash: nextBaseHash,
        status: 'pending',
        retryCount: 0,
        nextRetryAt: 0,
        lastError: undefined,
      });
      await refreshOutboxState();

      if (isNetworkAvailable()) {
        const authorized = await ensureAdminSession();
        if (!authorized) {
          throw new Error('Autorização administrativa necessária para reenviar operação.');
        }
        await syncOutboxQueue({ ignoreBackoff: true });
      } else {
        showToast('info', 'Operação reativada na Outbox para envio assim que houver conexão.');
      }
    },
    [ensureAdminSession, refreshOutboxState, showToast, syncOutboxQueue]
  );

  const handleDiscardOutboxOperation = useCallback(
    async (operationId: string) => {
      const existingQueue = await listOutboxOperations();
      const target = existingQueue.find((item) => item.operationId === operationId);
      await removeOutboxOperation(operationId);
      const remainingQueue = await refreshOutboxState();

      if (!target || !target.serverSynced) {
        let base: CanonicalDatasetPublic | null = null;
        if (isNetworkAvailable()) {
          try {
            base = await fetchDataset();
            await saveServerBaselineDataset(base);
          } catch {
            base = null;
          }
        }
        if (!base) {
          const baseline = await loadServerBaselineDataset().catch(() => null);
          base = baseline?.dataset ?? null;
        }
        if (base) {
          const hasUnconfirmed = remainingQueue.some(
            (item) => item.status !== 'synced' && !item.serverSynced
          );
          const nextDataset = hasUnconfirmed
            ? applyOutboxOperationsToDataset(base, remainingQueue)
            : base;
          try {
            await saveCachedDataset(nextDataset);
          } catch {
            // Non-fatal if cache write fails
          }
          setDataset(nextDataset);
          if (!hasUnconfirmed) {
            setStartupAlert((prev) =>
              prev?.kind === 'pending_outbox_preserved' ? null : prev
            );
          }
        }
        showToast('info', 'Operação local não enviada descartada da Outbox.');
        return;
      }

      const hasUnconfirmed = remainingQueue.some(
        (item) => item.status !== 'synced' && !item.serverSynced
      );
      if (!hasUnconfirmed) {
        setStartupAlert((prev) =>
          prev?.kind === 'pending_outbox_preserved' ? null : prev
        );
      }
      showToast(
        'info',
        'Acompanhamento removido da Outbox local. A alteração já confirmada no servidor permanece ativa.'
      );
    },
    [refreshOutboxState, showToast]
  );

  const handleSaveUnit = async (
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
  ) => {
    await enqueueAndSync('unit', mode, payload, payload.idUnidade);
  };

  const handleSaveResident = async (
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
  ) => {
    await enqueueAndSync('resident', mode, payload, payload.idMorador);
  };

  const handleSaveTransaction = async (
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
  ) => {
    await enqueueAndSync('transaction', mode, payload, payload.idLancamento);
  };

  const handleQuickSettle = async (tx: FinancialTransaction) => {
    await handleSaveTransaction('update', {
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
    });
  };

  const handleDeleteTransaction = async (tx: FinancialTransaction) => {
    await enqueueAndSync('transaction', 'delete', {}, tx.idLancamento);
  };

  const handleResolveDiscrepancy = async (
    id: string,
    status: 'acknowledged' | 'resolved',
    resolutionNote?: string
  ) => {
    await enqueueAndSync('discrepancy', 'resolve', { status, resolutionNote }, id);
  };

  const handleSaveSettings = async (patch: Partial<AppSettings>) => {
    await enqueueAndSync('settings', 'update', patch as Record<string, unknown>);
  };

  const currentNavLabel = NAV_ITEMS.find((n) => n.id === activeTab)?.label || 'Dashboard';
  const pendingOutboxCount = outbox.filter((o) => o.status !== 'synced').length;
  const outboxErrorCount = outbox.filter(
    (o) => o.status === 'failed' || o.status === 'conflict'
  ).length;
  const isCurrentlyOffline = !online || simOffline;
  const canonicalRevision = dataset?.metadata.revision || 1;
  const driveMatchesCurrentDataset = Boolean(
    dataset &&
      driveSyncCheckpoint &&
      driveSyncCheckpoint.lastSyncedRevision === canonicalRevision &&
      driveSyncCheckpoint.lastSyncedHash.toLowerCase() ===
        (dataset.metadata.hash || '').toLowerCase()
  );
  const outboxRecovery = useMemo(
    () =>
      analyzeOutboxRecoveryState({
        outbox,
        isOnline: online && !simOffline,
        adminAuthenticated,
        driveStatus: googleDriveAuthState.status,
        hasValidDriveToken: Boolean(googleDriveAuth.getValidAccessToken()),
        hasRegisteredFileRef: Boolean(
          driveLocateState.registeredFileRef || googleDriveBackupLocator.getRegisteredFileRef()
        ),
        driveLocateStatus: driveLocateState.status,
      }),
    [outbox, online, simOffline, adminAuthenticated, googleDriveAuthState, driveLocateState]
  );

  return (
    <div className="min-h-screen bg-[#F3F4F1] dark:bg-[#0C151D] text-[#172A3A] dark:text-[#EFF2EF] flex">
      {/* Desktop Architectural Petrol Sidebar */}
      <aside
        aria-label="Navegação principal"
        className={`hidden lg:flex lg:flex-col shrink-0 bg-[#172A3A] text-white border-r border-[#263F50] sticky top-0 h-screen transition-[width] duration-150 ${
          sidebarCollapsed ? 'w-[74px]' : 'w-64'
        }`}
      >
        <div className="h-16 px-4 flex items-center justify-between gap-2 border-b border-white/10">
          <div className="flex items-center gap-3 min-w-0">
            <BrandMark className="w-8 h-8 shrink-0" />
            {!sidebarCollapsed && (
              <span className="font-display font-bold text-[15px] tracking-tight text-white whitespace-nowrap truncate">
                KITNET ADM PRÓ
              </span>
            )}
          </div>
          <button
            type="button"
            onClick={() => setSidebarCollapsed((c) => !c)}
            aria-label={sidebarCollapsed ? 'Expandir menu lateral' : 'Recolher menu lateral'}
            title={sidebarCollapsed ? 'Expandir menu' : 'Recolher menu'}
            className="p-1.5 text-white/65 hover:text-white hover:bg-white/10 rounded-md shrink-0 cursor-pointer"
          >
            {sidebarCollapsed ? (
              <PanelLeftOpen className="w-4 h-4" />
            ) : (
              <PanelLeftClose className="w-4 h-4" />
            )}
          </button>
        </div>

        <nav className="flex-1 px-2.5 py-4 space-y-1 overflow-y-auto">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                title={sidebarCollapsed ? item.label : undefined}
                aria-current={active ? 'page' : undefined}
                className={`w-full flex items-center justify-between gap-2.5 px-3 py-2.5 text-sm font-medium rounded-lg whitespace-nowrap cursor-pointer ${
                  active
                    ? 'bg-[#263F50] text-white'
                    : 'text-white/75 hover:bg-white/8 hover:text-white'
                }`}
              >
                <span className="inline-flex items-center gap-3 min-w-0">
                  <Icon
                    className={`w-4 h-4 shrink-0 ${
                      active ? 'text-[#B78A4A]' : 'text-white/70'
                    }`}
                  />
                  {!sidebarCollapsed && <span className="truncate">{item.label}</span>}
                </span>
                {!sidebarCollapsed && item.id === 'sync' && pendingOutboxCount > 0 && (
                  <span className="font-mono tabular-nums text-xs text-[#CFA262]">
                    {pendingOutboxCount}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-3 border-t border-white/10 space-y-2">
          <button
            type="button"
            onClick={() => {
              if (adminAuthenticated) handleLogoutAdmin();
              else void ensureAdminSession();
            }}
            title={adminAuthenticated ? 'Bloquear sessão administrativa' : 'Autorizar sessão administrativa'}
            className="w-full flex items-center gap-3 px-3 py-2 text-xs font-medium text-white/80 hover:text-white hover:bg-white/10 rounded-lg cursor-pointer whitespace-nowrap"
          >
            {adminAuthenticated ? (
              <ShieldCheck className="w-4 h-4 shrink-0 text-[#45B698]" />
            ) : (
              <Lock className="w-4 h-4 shrink-0 text-[#CFA262]" />
            )}
            {!sidebarCollapsed && (
              <span>{adminAuthenticated ? 'Admin Ativo · Bloquear' : 'Autorizar Admin'}</span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setDarkMode((d) => !d)}
            title={darkMode ? 'Alternar para tema claro' : 'Alternar para tema escuro'}
            className="w-full flex items-center gap-3 px-3 py-2 text-xs font-medium text-white/75 hover:text-white hover:bg-white/10 rounded-lg cursor-pointer whitespace-nowrap"
          >
            {darkMode ? <Sun className="w-4 h-4 shrink-0 text-[#CFA262]" /> : <Moon className="w-4 h-4 shrink-0" />}
            {!sidebarCollapsed && <span>{darkMode ? 'Modo Claro' : 'Modo Escuro'}</span>}
          </button>

          {!sidebarCollapsed && (
            <div className="px-3 py-1.5 text-[11px] text-white/60 leading-snug">
              <div className="font-medium text-white/85">Administração Geral</div>
              <div className="truncate">Base JSON Privada</div>
            </div>
          )}
        </div>
      </aside>

      {/* Mobile Drawer */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden bg-[#0C151D]/65 flex">
          <div className="w-72 max-w-[82vw] bg-[#172A3A] text-white h-full flex flex-col border-r border-[#263F50]">
            <div className="h-16 px-4 flex items-center justify-between border-b border-white/10">
              <div className="flex items-center gap-2.5">
                <BrandMark className="w-7 h-7" />
                <span className="font-display font-bold text-sm">KITNET ADM PRÓ</span>
              </div>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                aria-label="Fechar menu"
                className="p-1.5 text-white/70 hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
              {NAV_ITEMS.map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveTab(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full flex items-center justify-between gap-2.5 px-3 py-3 text-sm font-medium rounded-lg cursor-pointer ${
                      active ? 'bg-[#263F50] text-white' : 'text-white/75 hover:bg-white/10'
                    }`}
                  >
                    <span className="inline-flex items-center gap-3">
                      <Icon className={`w-4 h-4 ${active ? 'text-[#B78A4A]' : 'text-white/70'}`} />
                      <span>{item.label}</span>
                    </span>
                    {item.id === 'sync' && pendingOutboxCount > 0 && (
                      <span className="font-mono text-xs text-[#CFA262]">{pendingOutboxCount}</span>
                    )}
                  </button>
                );
              })}
            </nav>
            <div className="p-3 border-t border-white/10 flex items-center justify-between text-xs text-white/75">
              <button
                type="button"
                onClick={() => {
                  if (adminAuthenticated) handleLogoutAdmin();
                  else {
                    setMobileMenuOpen(false);
                    void ensureAdminSession();
                  }
                }}
                className="inline-flex items-center gap-2 hover:text-white cursor-pointer"
              >
                {adminAuthenticated ? (
                  <ShieldCheck className="w-4 h-4 text-[#45B698]" />
                ) : (
                  <Lock className="w-4 h-4 text-[#CFA262]" />
                )}
                <span>{adminAuthenticated ? 'Admin Ativo' : 'Autorizar Admin'}</span>
              </button>
              <button
                type="button"
                onClick={() => setDarkMode((d) => !d)}
                className="p-2 rounded-md hover:bg-white/10"
                aria-label="Alternar tema"
              >
                {darkMode ? <Sun className="w-4 h-4 text-[#CFA262]" /> : <Moon className="w-4 h-4" />}
              </button>
            </div>
          </div>
          <div className="flex-1" onClick={() => setMobileMenuOpen(false)} />
        </div>
      )}

      {/* Main Workspace */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar: 3 clean zones separated by gap-8 */}
        <header className="h-16 bg-white dark:bg-[#12202B] border-b border-[#E2E5DF] dark:border-[#233748] px-4 sm:px-6 lg:px-8 flex items-center justify-between gap-8 sticky top-0 z-30">
          {/* Zone 1: Mobile trigger + Breadcrumb / Page Title */}
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Abrir menu"
              className="lg:hidden p-2 -ml-2 text-[#172A3A] dark:text-[#EFF2EF] cursor-pointer"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 min-w-0 text-sm">
              <span className="hidden sm:inline text-[#687783] dark:text-[#8698A6] whitespace-nowrap">
                KITNET ADM PRÓ
              </span>
              <span className="hidden sm:inline text-[#CBD1C9] dark:text-[#324C61]" aria-hidden="true">
                /
              </span>
              <h1 className="font-display font-semibold text-base text-[#172A3A] dark:text-[#EFF2EF] truncate">
                {currentNavLabel}
              </h1>
            </div>
          </div>

          {/* Zone 2: Quiet sync indicator (unboxed text + semantic icon) */}
          <button
            type="button"
            onClick={() => setActiveTab('sync')}
            className="hidden md:inline-flex items-center gap-2 text-xs text-[#687783] dark:text-[#8698A6] hover:text-[#172A3A] dark:hover:text-[#EFF2EF] whitespace-nowrap cursor-pointer"
          >
            {isCurrentlyOffline ? (
              <>
                <WifiOff className="w-3.5 h-3.5 text-[#B78A4A]" />
                <span className="font-medium text-[#B78A4A]">
                  Modo Offline · {pendingOutboxCount} na fila
                </span>
              </>
            ) : driveSyncConflict || outboxErrorCount > 0 ? (
              <>
                <ShieldCheck className="w-3.5 h-3.5 text-[#C65C55]" />
                <span className="font-medium text-[#C65C55] dark:text-[#E27D76]">
                  {driveSyncConflict
                    ? `Conflito no Drive · Rev. #${canonicalRevision}`
                    : `${outboxErrorCount} falha(s)/conflito(s) Outbox · Rev. #${canonicalRevision}`}
                </span>
              </>
            ) : isSyncing ? (
              <>
                <RefreshCw className="w-3.5 h-3.5 text-[#27836B] animate-spin" />
                <span>Sincronizando fila...</span>
              </>
            ) : pendingOutboxCount > 0 ? (
              <>
                <RefreshCw className="w-3.5 h-3.5 text-[#B78A4A]" />
                <span className="font-medium text-[#B78A4A] dark:text-[#CFA262]">
                  {pendingOutboxCount}{' '}
                  {pendingOutboxCount === 1 ? 'pendente' : 'pendentes'} · Rev. #{canonicalRevision}
                </span>
              </>
            ) : (
              <>
                <CheckCircle2 className="w-3.5 h-3.5 text-[#27836B]" />
                <span>
                  {dataset
                    ? driveMatchesCurrentDataset
                      ? googleDriveAuthState.status === 'connected'
                        ? `Sincronizado (Servidor + Drive) · Rev. #${canonicalRevision}`
                        : `Servidor + Drive confirmados · Rev. #${canonicalRevision}`
                      : `Servidor local sincronizado · Rev. #${canonicalRevision}`
                    : 'Carregando base...'}
                </span>
              </>
            )}
          </button>

          {/* Zone 3: Single Primary Action CTA */}
          <div className="shrink-0">
            <button
              type="button"
              onClick={() => {
                setActiveTab('finance');
                setFinanceCreateTrigger((n) => n + 1);
              }}
              className={`${UI_BTN_PRIMARY} h-9 px-3.5 text-xs sm:text-sm`}
            >
              <Plus className="w-4 h-4" />
              <span>Novo Lançamento</span>
            </button>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-[1360px] w-full mx-auto">
          {toast && (
            <div
              role="status"
              className={`mb-5 px-4 py-3 rounded-xl border text-sm flex items-center justify-between gap-3 no-print ${
                toast.type === 'error'
                  ? 'bg-[#C65C55]/10 border-[#C65C55]/30 text-[#9B3B35] dark:text-[#F09A94]'
                  : 'bg-[#27836B]/10 border-[#27836B]/30 text-[#1D6350] dark:text-[#7CD6BE]'
              }`}
            >
              <span>{toast.text}</span>
              <button
                type="button"
                onClick={() => setToast(null)}
                aria-label="Fechar aviso"
                className="p-1 opacity-70 hover:opacity-100 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          )}

          {startupAlert && (
            <div
              role="alert"
              className={`mb-5 px-4 py-3.5 rounded-xl border text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3 no-print ${
                startupAlert.severity === 'error'
                  ? 'bg-[#C65C55]/10 border-[#C65C55]/40 text-[#9B3B35] dark:text-[#F09A94]'
                  : 'bg-[#B78A4A]/10 border-[#B78A4A]/40 text-[#8A622B] dark:text-[#CFA262]'
              }`}
            >
              <div className="space-y-1 min-w-0">
                <div className="font-semibold text-sm">{startupAlert.title}</div>
                <div className="leading-relaxed">{startupAlert.message}</div>
                {(startupAlert.serverRevision !== null || startupAlert.cacheRevision !== null) && (
                  <div className="font-mono text-[11px] opacity-90">
                    {startupAlert.serverRevision !== null
                      ? `Servidor: Rev. #${startupAlert.serverRevision} (${startupAlert.serverCounts?.lancamentos ?? '-'}F · ${startupAlert.serverHash?.slice(0, 12) ?? '-'})`
                      : 'Servidor: indisponível/rejeitado'}{' '}
                    |{' '}
                    {startupAlert.cacheRevision !== null
                      ? `Cache Local: Rev. #${startupAlert.cacheRevision} (${startupAlert.cacheCounts?.lancamentos ?? '-'}F · ${startupAlert.cacheHash?.slice(0, 12) ?? '-'})`
                      : 'Cache Local: ausente/rejeitado'}
                  </div>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setActiveTab('sync')}
                  className={`${UI_BTN_SECONDARY} h-8 px-3 text-xs`}
                >
                  Reconciliar
                </button>
                {!startupAlert.blocksAutoOverwrite && (
                  <button
                    type="button"
                    onClick={() => setStartupAlert(null)}
                    aria-label="Dispensar aviso"
                    className="p-1.5 opacity-75 hover:opacity-100 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>
          )}

          {outboxRecovery.summaryMessage && (
            <div
              role="status"
              className="mb-5 px-4 py-3.5 rounded-xl border border-[#B78A4A]/40 bg-[#B78A4A]/10 text-[#8A622B] dark:text-[#CFA262] text-xs flex flex-col sm:flex-row sm:items-center justify-between gap-3 no-print"
            >
              <div className="space-y-1 min-w-0">
                <div className="font-semibold text-sm flex items-center gap-2">
                  <Lock className="w-4 h-4 shrink-0" />
                  <span>Retomada automática da Outbox aguardando autorização</span>
                </div>
                <div className="leading-relaxed">{outboxRecovery.summaryMessage}</div>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                {outboxRecovery.needsAdminAuth && (
                  <button
                    type="button"
                    onClick={() => void ensureAdminSession()}
                    className={`${UI_BTN_PRIMARY} h-8 px-3 text-xs`}
                  >
                    Desbloquear Admin
                  </button>
                )}
                {outboxRecovery.needsDriveOAuth && (
                  <button
                    type="button"
                    onClick={() => {
                      void handleConnectGoogleDrive().catch((err) => {
                        showToast(
                          'error',
                          err instanceof Error
                            ? err.message
                            : 'Não foi possível conectar ao Google Drive.'
                        );
                      });
                    }}
                    className={`${UI_BTN_SECONDARY} h-8 px-3 text-xs`}
                  >
                    Reconectar Google Drive
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => setActiveTab('sync')}
                  className={`${UI_BTN_SECONDARY} h-8 px-3 text-xs`}
                >
                  Abrir Backup / Outbox
                </button>
              </div>
            </div>
          )}

          {loadingData && !dataset ? (
            <div className="space-y-6">
              <div className="h-16 bg-white dark:bg-[#12202B] border border-[#E2E5DF] dark:border-[#233748] rounded-xl animate-pulse" />
              <div className="h-28 bg-white dark:bg-[#12202B] border border-[#E2E5DF] dark:border-[#233748] rounded-xl animate-pulse" />
              <div className="h-72 bg-white dark:bg-[#12202B] border border-[#E2E5DF] dark:border-[#233748] rounded-xl animate-pulse" />
            </div>
          ) : dataset ? (
            <>
              {activeTab === 'dashboard' && (
                <DashboardView
                  dataset={dataset}
                  onSettleTransaction={handleQuickSettle}
                  onNavigate={(t) => setActiveTab(t)}
                  onRefresh={loadInitialData}
                />
              )}
              {activeTab === 'units' && (
                <UnitsView dataset={dataset} onSaveUnit={handleSaveUnit} />
              )}
              {activeTab === 'residents' && (
                <ResidentsView dataset={dataset} onSaveResident={handleSaveResident} />
              )}
              {activeTab === 'finance' && (
                <FinanceView
                  dataset={dataset}
                  externalCreateTrigger={financeCreateTrigger}
                  onSaveTransaction={handleSaveTransaction}
                  onDeleteTransaction={handleDeleteTransaction}
                />
              )}
              {activeTab === 'reports' && <ReportsView dataset={dataset} />}
              {activeTab === 'settings' && (
                <SettingsView
                  dataset={dataset}
                  pendingOutboxCount={pendingOutboxCount}
                  darkMode={darkMode}
                  onToggleDarkMode={() => setDarkMode((d) => !d)}
                  onSaveSettings={handleSaveSettings}
                />
              )}
              {activeTab === 'sync' && (
                <SyncAndBackupView
                  dataset={dataset}
                  outbox={outbox}
                  simulatedOffline={simOffline}
                  isSyncing={isSyncing}
                  adminAuthenticated={adminAuthenticated}
                  googleDriveAuth={googleDriveAuthState}
                  driveBackupLocation={driveLocateState}
                  driveSyncCheckpoint={driveSyncCheckpoint}
                  driveSyncConflict={driveSyncConflict}
                  onEnsureAdminSession={ensureAdminSession}
                  onConnectGoogleDrive={handleConnectGoogleDrive}
                  onDisconnectGoogleDrive={async () => {
                    await googleDriveAuth.disconnect();
                    googleDriveBackupLocator.resetOnDisconnect();
                    setGoogleDriveAuthState(googleDriveAuth.getState());
                    showToast('info', 'Google Drive desconectado e token removido da memória.');
                  }}
                  onLocateDriveBackup={async () => {
                    await googleDriveBackupLocator.locateOfficialBackup();
                  }}
                  onCompareDriveBackup={async (): Promise<DriveComparisonSnapshot> => {
                    let current = dataset;
                    if (isNetworkAvailable()) {
                      try {
                        const fresh = await fetchDataset();
                        await saveCachedDataset(fresh);
                        setDataset(fresh);
                        current = fresh;
                      } catch {
                        // Fall back to current in-memory/cached dataset for read-only comparison
                      }
                    }
                    if (!current) {
                      throw new Error('Base local ainda não carregada.');
                    }
                    return googleDriveBackupSync.compareLocalVsDrive({
                      publicDataset: current,
                    });
                  }}
                  onCreateInitialDriveBackup={async (): Promise<DriveInitialCreateResult> => {
                    if (!dataset) {
                      throw new Error('Base local ainda não carregada.');
                    }
                    const res = await googleDriveBackupCreator.createInitialBackup({
                      publicDataset: dataset,
                      outbox,
                      getCanonicalBackupJson: () =>
                        withAdminRetry(() => downloadPrivateJsonBackup()),
                    });
                    if (
                      res.outcome === 'created_and_verified' ||
                      res.outcome === 'reused_existing'
                    ) {
                      showToast('info', res.message);
                      const currentOutbox = await listOutboxOperations();
                      if (
                        currentOutbox.some((item) => item.status !== 'synced') &&
                        getAuthToken()
                      ) {
                        await syncOutboxQueue({ ignoreBackoff: true });
                      }
                    } else {
                      showToast('error', res.message);
                    }
                    return res;
                  }}
                  onResolveDriveConflictKeepLocal={async (): Promise<DriveBackupSyncResult> => {
                    if (!dataset) {
                      throw new Error('Base local ainda não carregada.');
                    }
                    const res = await withAdminRetry(async () => {
                      const latest = await fetchDataset();
                      return googleDriveBackupSync.resolveConflictKeepLocal({
                        publicDataset: latest,
                        getCanonicalBackupJson: () => downloadPrivateJsonBackup(),
                      });
                    });
                    if (res.outcome === 'updated_and_verified') {
                      const latest = await fetchDataset();
                      await saveCachedDataset(latest);
                      setDataset(latest);
                      const queue = await listOutboxOperations();
                      for (const item of queue) {
                        if (
                          item.status === 'conflict' &&
                          item.serverSynced &&
                          item.driveSyncStatus === 'conflict'
                        ) {
                          await updateOutboxOperation(
                            scrubSensitiveFieldsAfterSync({
                              ...item,
                              driveSyncStatus: 'verified',
                              driveFileId: res.fileId ?? undefined,
                              driveRevision: res.revision ?? latest.metadata.revision,
                              driveHash: res.verifiedHash ?? latest.metadata.hash,
                              status: 'synced',
                              nextRetryAt: 0,
                              lastError: undefined,
                            })
                          );
                        }
                      }
                      await refreshOutboxState();
                      setDriveSyncCheckpoint(googleDriveBackupSync.getCheckpoint());
                      showToast('info', res.message);
                      await syncOutboxQueue({ ignoreBackoff: true });
                    } else {
                      showToast('error', res.message);
                    }
                    return res;
                  }}
                  onResolveDriveConflictAdoptRemote={async () => {
                    const resolved = await withAdminRetry(() =>
                      googleDriveBackupSync.resolveConflictAdoptRemote({
                        applyRemoteBackup: (parsedRemote) =>
                          restorePrivateJsonBackup(parsedRemote),
                      })
                    );
                    await saveCachedDataset(resolved.dataset);
                    setDataset(resolved.dataset);
                    const queue = await listOutboxOperations();
                    for (const item of queue) {
                      if (
                        item.status === 'conflict' &&
                        item.serverSynced &&
                        item.driveSyncStatus === 'conflict'
                      ) {
                        await updateOutboxOperation(
                          scrubSensitiveFieldsAfterSync({
                            ...item,
                            driveSyncStatus: 'verified',
                            driveFileId: resolved.result.fileId ?? undefined,
                            driveRevision:
                              resolved.result.revision ?? resolved.dataset.metadata.revision,
                            driveHash:
                              resolved.result.verifiedHash ?? resolved.dataset.metadata.hash,
                            status: 'synced',
                            nextRetryAt: 0,
                            lastError: undefined,
                          })
                        );
                      }
                    }
                    await refreshOutboxState();
                    setDriveSyncCheckpoint(googleDriveBackupSync.getCheckpoint());
                    showToast('info', resolved.result.message);
                  }}
                  onSelectDriveDuplicate={async (fileId) => {
                    await googleDriveBackupLocator.selectOfficialDuplicate(fileId);
                  }}
                  onClearRegisteredDriveFileId={() => {
                    googleDriveBackupLocator.clearRegisteredFileRef();
                    googleDriveBackupSync.clearCheckpoint();
                    setDriveSyncCheckpoint(null);
                  }}
                  onToggleSimulatedOffline={() => {
                    const next = !isSimulatedOffline();
                    setSimulatedOffline(next);
                    setSimOffline(next);
                    if (!next) {
                      void revalidateDriveAndResume('online');
                    }
                  }}
                  onForceSync={async () => {
                    const ok = await ensureAdminSession();
                    if (!ok) {
                      throw new Error('Autorização administrativa cancelada.');
                    }
                    await syncOutboxQueue({ ignoreBackoff: true });
                  }}
                  onRetryOutboxOperation={handleRetryOutboxOperation}
                  onDiscardOutboxOperation={handleDiscardOutboxOperation}
                  onClearSyncedOutbox={async () => {
                    await clearSyncedOutbox();
                    await refreshOutboxState();
                  }}
                  onCreateSnapshot={async (reason) => {
                    const updated = await withAdminRetry(() => requestManualSnapshot(reason));
                    await saveCachedDataset(updated);
                    setDataset(updated);
                  }}
                  onExportJson={async (): Promise<string> => {
                    const { fileName, content } = await withAdminRetry(() =>
                      downloadPrivateJsonBackup()
                    );
                    const blob = new Blob([content], { type: 'application/json;charset=utf-8' });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement('a');
                    a.href = url;
                    a.download = fileName;
                    a.click();
                    URL.revokeObjectURL(url);
                    return fileName;
                  }}
                  onRestoreJson={async (parsed, options) => {
                    const updated = await withAdminRetry(() =>
                      restorePrivateJsonBackup(parsed, options)
                    );
                    try {
                      await saveCachedDataset(updated);
                    } catch {
                      // Non-fatal if IndexedDB is unavailable
                    }
                    setDataset(updated);
                    setStartupAlert(null);
                  }}
                  onResolveDiscrepancy={handleResolveDiscrepancy}
                />
              )}
            </>
          ) : (
            <div className="bg-white dark:bg-[#12202B] border border-[#E2E5DF] dark:border-[#233748] rounded-xl py-16 px-6 text-center space-y-3">
              <p className="text-sm text-[#435666] dark:text-[#B7C4CE]">
                Não foi possível carregar os dados financeiros e cadastrais.
              </p>
              <button
                type="button"
                onClick={loadInitialData}
                className={UI_BTN_PRIMARY}
              >
                <RefreshCw className="w-4 h-4" />
                Tentar novamente
              </button>
            </div>
          )}
        </main>
      </div>

      {/* On-demand Administrative Authorization Modal (ADMIN_PASSCODE, separate from Google OAuth) */}
      <ModalShell
        open={authModalOpen}
        onClose={handleAuthModalClose}
        title={
          authStatus?.configured === false
            ? 'Configurar Senha Administrativa'
            : 'Autorização Administrativa'
        }
        subtitle={
          authStatus?.configured === false
            ? 'Defina a senha administrativa inicial (mínimo de 6 caracteres) para proteger exportações, restaurações e alterações.'
            : 'Informe a senha administrativa (ADMIN_PASSCODE) para liberar exportações, restaurações e alterações nesta sessão.'
        }
        maxWidthClass="max-w-sm"
      >
        <form onSubmit={handleAuthModalSubmit} className="space-y-4">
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

          {authStatus?.configured === false && (
            <div>
              <label className={UI_LABEL}>Confirmar Senha Administrativa</label>
              <input
                type="password"
                value={authConfirmPassInput}
                onChange={(e) => setAuthConfirmPassInput(e.target.value)}
                placeholder="Repita a senha inicial"
                className={UI_INPUT}
                required
              />
            </div>
          )}

          {authModalError && (
            <div className="text-xs text-[#C65C55] dark:text-[#E27D76]">{authModalError}</div>
          )}

          <div className="flex justify-end gap-2.5 pt-2 border-t border-[#E2E5DF] dark:border-[#233748]">
            <button
              type="button"
              onClick={handleAuthModalClose}
              disabled={authSubmitting}
              className={UI_BTN_SECONDARY}
            >
              Cancelar
            </button>
            <button type="submit" disabled={authSubmitting} className={UI_BTN_PRIMARY}>
              {authSubmitting
                ? 'Validando...'
                : authStatus?.configured === false
                ? 'Definir e Autorizar'
                : 'Autorizar Sessão'}
            </button>
          </div>
        </form>
      </ModalShell>
    </div>
  );
}
