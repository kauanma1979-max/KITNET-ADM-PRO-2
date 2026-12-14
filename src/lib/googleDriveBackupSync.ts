import type { CanonicalDatasetPublic } from '../../shared/types.ts';
import {
  GOOGLE_DRIVE_SCOPE,
  googleDriveAuth,
  type GoogleDriveAuthController,
} from './googleDriveAuth.ts';
import {
  DRIVE_METADATA_FIELDS_SINGLE,
  OFFICIAL_BACKUP_FILE_NAME,
  googleDriveBackupLocator,
  sanitizeLocatorText,
  validateFileOwnershipAndAppIdentity,
  type DriveBackupFileMetadata,
  type GoogleDriveBackupLocator,
  type RawDriveFile,
  type StorageLike,
} from './googleDriveBackupLocator.ts';
import {
  computeCanonicalHashBrowser,
  validateLocalCanonicalBackupIntegrity,
} from './googleDriveBackupCreator.ts';

const DRIVE_SYNC_CHECKPOINT_STORAGE_KEY = 'kitnet_adm_pro_drive_sync_checkpoint_v1';

export interface DriveSyncCheckpoint {
  fileId: string;
  accountEmail: string | null;
  lastSyncedRevision: number;
  lastSyncedHash: string;
  lastHeadRevisionId: string | null;
  lastModifiedTime: string | null;
  confirmedAt: string;
}

export interface DriveSyncConflictSummary {
  fileId: string;
  reason: string;
  detectedAt: string;
  localRevision: number;
  localHash: string;
  localCounts: { unidades: number; moradores: number; lancamentos: number };
  remoteRevision: number | null;
  remoteHash: string | null;
  remoteCounts: { unidades: number; moradores: number; lancamentos: number } | null;
  remoteModifiedTime: string | null;
  remoteHeadRevisionId: string | null;
}

export type DriveBackupSyncOutcome =
  | 'updated_and_verified'
  | 'already_up_to_date'
  | 'paused_auth'
  | 'not_initialized'
  | 'conflict'
  | 'transient_error'
  | 'failed';

export interface DriveBackupSyncResult {
  outcome: DriveBackupSyncOutcome;
  isTransient?: boolean;
  fileId: string | null;
  officialFile: DriveBackupFileMetadata | null;
  verifiedHash: string | null;
  revision: number | null;
  recordCounts: { unidades: number; moradores: number; lancamentos: number } | null;
  conflict?: DriveSyncConflictSummary | null;
  message: string;
}

export interface SyncDriveBackupParams {
  publicDataset: CanonicalDatasetPublic;
  expectedBaseHash?: string;
  getCanonicalBackupJson: () => Promise<{ fileName: string; content: string }>;
}

export interface ResolveConflictAdoptRemoteParams {
  applyRemoteBackup: (parsedRemoteJson: unknown) => Promise<CanonicalDatasetPublic>;
}

export interface GoogleDriveBackupSyncDeps {
  auth?: GoogleDriveAuthController;
  locator?: GoogleDriveBackupLocator;
  fetchImpl?: typeof fetch;
  storage?: StorageLike | null;
}

export type DriveComparisonOutcome =
  | 'in_sync'
  | 'divergent'
  | 'remote_corrupt_or_incomplete'
  | 'paused_auth'
  | 'not_found'
  | 'duplicates_found'
  | 'access_denied'
  | 'error';

export interface DriveComparisonSnapshot {
  comparedAt: string;
  outcome: DriveComparisonOutcome;
  inSync: boolean;
  fileId: string | null;
  driveVersion: string | null;
  headRevisionId: string | null;
  modifiedTime: string | null;
  md5Checksum: string | null;
  localRevision: number;
  localHash: string;
  localLastChangeId: string;
  localCounts: { unidades: number; moradores: number; lancamentos: number };
  remoteRevision: number | null;
  remoteHash: string | null;
  remoteComputedHash: string | null;
  remoteLastChangeId: string | null;
  remoteCounts: { unidades: number; moradores: number; lancamentos: number } | null;
  message: string;
}

export interface GoogleDriveBackupSyncController {
  getCheckpoint: () => DriveSyncCheckpoint | null;
  clearCheckpoint: () => void;
  getConflict: () => DriveSyncConflictSummary | null;
  subscribeConflict: (listener: (conflict: DriveSyncConflictSummary | null) => void) => () => void;
  compareLocalVsDrive: (params: {
    publicDataset: CanonicalDatasetPublic;
  }) => Promise<DriveComparisonSnapshot>;
  syncCanonicalBackup: (params: SyncDriveBackupParams) => Promise<DriveBackupSyncResult>;
  resolveConflictKeepLocal: (params: SyncDriveBackupParams) => Promise<DriveBackupSyncResult>;
  resolveConflictAdoptRemote: (
    params: ResolveConflictAdoptRemoteParams
  ) => Promise<{ dataset: CanonicalDatasetPublic; result: DriveBackupSyncResult }>;
}

interface ParsedRemoteCanonicalJson {
  app?: string;
  schemaVersion?: number;
  revision?: number;
  hash?: string;
  data?: {
    unidades?: Array<Record<string, unknown>>;
    moradores?: Array<Record<string, unknown>>;
    lancamentos?: Array<Record<string, unknown>>;
  };
  metadata?: {
    lastChangeId?: string;
  };
}

function getDefaultStorage(): StorageLike | null {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  return window.localStorage;
}

async function readSafeDriveErrorDetail(res: Response): Promise<string> {
  try {
    const json = (await res.json()) as { error?: { message?: string } };
    if (json?.error?.message) {
      return sanitizeLocatorText(json.error.message);
    }
  } catch {
    // Keep fallback status text
  }
  return sanitizeLocatorText(res.statusText || `HTTP ${res.status}`);
}

function isTransientHttpStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || status >= 500;
}

function isTransientNetworkError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err.name === 'AbortError' || err.name === 'TypeError') return true;
  return /failed to fetch|networkerror|network request failed|load failed|timeout|timed out|etimedout|econnreset|econnrefused/i.test(
    err.message
  );
}

export function createGoogleDriveBackupSyncController(
  deps: GoogleDriveBackupSyncDeps = {}
): GoogleDriveBackupSyncController {
  const auth = deps.auth ?? googleDriveAuth;
  const locator = deps.locator ?? googleDriveBackupLocator;
  const fetchFn = deps.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const storage = deps.storage === undefined ? getDefaultStorage() : deps.storage;

  let activeConflict: DriveSyncConflictSummary | null = null;
  // Remote conflict JSON held strictly in memory (never written to Outbox/localStorage)
  let activeConflictRemoteJson: unknown = null;
  let inFlightSync = false;
  const conflictListeners = new Set<(c: DriveSyncConflictSummary | null) => void>();

  const loadCheckpoint = (): DriveSyncCheckpoint | null => {
    if (!storage) return null;
    try {
      const raw = storage.getItem(DRIVE_SYNC_CHECKPOINT_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Partial<DriveSyncCheckpoint>;
      if (
        !parsed ||
        typeof parsed.fileId !== 'string' ||
        typeof parsed.lastSyncedHash !== 'string' ||
        typeof parsed.lastSyncedRevision !== 'number'
      ) {
        return null;
      }
      return {
        fileId: parsed.fileId,
        accountEmail: parsed.accountEmail ?? null,
        lastSyncedRevision: parsed.lastSyncedRevision,
        lastSyncedHash: parsed.lastSyncedHash,
        lastHeadRevisionId: parsed.lastHeadRevisionId ?? null,
        lastModifiedTime: parsed.lastModifiedTime ?? null,
        confirmedAt: parsed.confirmedAt || new Date().toISOString(),
      };
    } catch {
      return null;
    }
  };

  let checkpoint: DriveSyncCheckpoint | null = loadCheckpoint();

  const saveCheckpoint = (next: DriveSyncCheckpoint | null) => {
    checkpoint = next;
    if (!storage) return;
    try {
      if (!next) {
        storage.removeItem(DRIVE_SYNC_CHECKPOINT_STORAGE_KEY);
      } else {
        storage.setItem(DRIVE_SYNC_CHECKPOINT_STORAGE_KEY, JSON.stringify(next));
      }
    } catch {
      // Non-fatal storage error
    }
  };

  const setConflict = (summary: DriveSyncConflictSummary | null, remoteJson: unknown = null) => {
    activeConflict = summary ? { ...summary } : null;
    activeConflictRemoteJson = summary ? remoteJson : null;
    for (const listener of conflictListeners) {
      listener(activeConflict ? { ...activeConflict } : null);
    }
  };

  const verifyRemoteMetadataAndContent = async (
    fileId: string,
    accessToken: string,
    accountEmail: string | null,
    expectedRevision: number,
    expectedHash: string,
    expectedCounts: { unidades: number; moradores: number; lancamentos: number }
  ): Promise<
    | { ok: true; metadata: DriveBackupFileMetadata; hash: string }
    | { ok: false; outcome: DriveBackupSyncOutcome; isTransient?: boolean; message: string }
  > => {
    const metaUrl =
      `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}` +
      `?fields=${encodeURIComponent(DRIVE_METADATA_FIELDS_SINGLE)}&supportsAllDrives=false`;

    const metaRes = await fetchFn(metaUrl, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
    });

    if (!metaRes.ok) {
      const detail = await readSafeDriveErrorDetail(metaRes);
      if (metaRes.status === 401) {
        auth.handleDriveHttpResponseStatus(401, detail);
        return {
          ok: false,
          outcome: 'paused_auth',
          message: 'Autorização Google Drive expirada durante confirmação de metadados.',
        };
      }
      return {
        ok: false,
        outcome: isTransientHttpStatus(metaRes.status) ? 'transient_error' : 'failed',
        isTransient: isTransientHttpStatus(metaRes.status),
        message: `Falha ao reler metadados após gravação (${detail}).`,
      };
    }

    const rawMeta = (await metaRes.json()) as RawDriveFile;
    const metaCheck = validateFileOwnershipAndAppIdentity(rawMeta, accountEmail);
    if (!metaCheck.ok) {
      return {
        ok: false,
        outcome: 'failed',
        isTransient: false,
        message: metaCheck.reason,
      };
    }

    const mediaUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
      fileId
    )}?alt=media`;
    const mediaRes = await fetchFn(mediaUrl, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
    });

    if (!mediaRes.ok) {
      const detail = await readSafeDriveErrorDetail(mediaRes);
      if (mediaRes.status === 401) {
        auth.handleDriveHttpResponseStatus(401, detail);
        return {
          ok: false,
          outcome: 'paused_auth',
          message: 'Autorização Google Drive expirada durante confirmação de conteúdo.',
        };
      }
      return {
        ok: false,
        outcome: isTransientHttpStatus(mediaRes.status) ? 'transient_error' : 'failed',
        isTransient: isTransientHttpStatus(mediaRes.status),
        message: `Falha ao reler conteúdo do Drive para confirmação (${detail}).`,
      };
    }

    let remoteParsed: ParsedRemoteCanonicalJson;
    try {
      remoteParsed = JSON.parse(await mediaRes.text()) as ParsedRemoteCanonicalJson;
    } catch {
      return {
        ok: false,
        outcome: 'failed',
        isTransient: false,
        message: 'Conteúdo relido do Google Drive após gravação não é JSON válido.',
      };
    }

    if (
      !remoteParsed ||
      remoteParsed.app !== 'KITNET_ADM_PRO' ||
      remoteParsed.schemaVersion !== 1 ||
      !remoteParsed.data ||
      !Array.isArray(remoteParsed.data.unidades) ||
      !Array.isArray(remoteParsed.data.moradores) ||
      !Array.isArray(remoteParsed.data.lancamentos)
    ) {
      return {
        ok: false,
        outcome: 'failed',
        isTransient: false,
        message: 'Estrutura JSON relida do Drive está corrompida ou incompleta.',
      };
    }

    if (
      remoteParsed.revision !== expectedRevision ||
      remoteParsed.data.unidades.length !== expectedCounts.unidades ||
      remoteParsed.data.moradores.length !== expectedCounts.moradores ||
      remoteParsed.data.lancamentos.length !== expectedCounts.lancamentos
    ) {
      return {
        ok: false,
        outcome: 'failed',
        isTransient: false,
        message:
          'Revisão ou contagens confirmadas no Drive divergem da atualização esperada.',
      };
    }

    const remoteComputedHash = await computeCanonicalHashBrowser({
      unidades: remoteParsed.data.unidades,
      moradores: remoteParsed.data.moradores,
      lancamentos: remoteParsed.data.lancamentos,
    });
    if (
      remoteComputedHash.toLowerCase() !== expectedHash.toLowerCase() ||
      String(remoteParsed.hash || '').toLowerCase() !== expectedHash.toLowerCase()
    ) {
      return {
        ok: false,
        outcome: 'failed',
        isTransient: false,
        message: 'Divergência de hash SHA-256 na confirmação pós-gravação no Drive.',
      };
    }

    return { ok: true, metadata: metaCheck.metadata, hash: remoteComputedHash };
  };

  const performPatchAndConfirm = async (
    fileId: string,
    accessToken: string,
    accountEmail: string | null,
    canonicalContent: string,
    localRevision: number,
    localHash: string,
    localCounts: { unidades: number; moradores: number; lancamentos: number }
  ): Promise<DriveBackupSyncResult> => {
    const patchUrl =
      `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(fileId)}` +
      `?uploadType=media&supportsAllDrives=false&fields=${encodeURIComponent(DRIVE_METADATA_FIELDS_SINGLE)}`;

    const patchRes = await fetchFn(patchUrl, {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json; charset=UTF-8',
        Accept: 'application/json',
      },
      body: canonicalContent,
    });

    if (!patchRes.ok) {
      const detail = await readSafeDriveErrorDetail(patchRes);
      if (patchRes.status === 401) {
        auth.handleDriveHttpResponseStatus(401, detail);
        return {
          outcome: 'paused_auth',
          fileId,
          officialFile: null,
          verifiedHash: null,
          revision: null,
          recordCounts: null,
          message:
            'Autorização Google Drive expirou durante envio remoto. Envio pausado e Outbox preservada.',
        };
      }
      if (patchRes.status === 409 || patchRes.status === 412) {
        return {
          outcome: 'conflict',
          isTransient: false,
          fileId,
          officialFile: null,
          verifiedHash: null,
          revision: null,
          recordCounts: null,
          message: `Conflito de concorrência detectado pelo Drive (${detail}). Nenhuma sobrescrita realizada.`,
        };
      }
      const transient = isTransientHttpStatus(patchRes.status);
      return {
        outcome: transient ? 'transient_error' : 'failed',
        isTransient: transient,
        fileId,
        officialFile: null,
        verifiedHash: null,
        revision: null,
        recordCounts: null,
        message: `Falha ao atualizar ${OFFICIAL_BACKUP_FILE_NAME} no Google Drive (${detail}).`,
      };
    }

    // Never trust HTTP 200 alone: re-read metadata and content and validate SHA-256
    const confirmed = await verifyRemoteMetadataAndContent(
      fileId,
      accessToken,
      accountEmail,
      localRevision,
      localHash,
      localCounts
    );
    if (!confirmed.ok) {
      return {
        outcome: confirmed.outcome,
        isTransient: confirmed.isTransient,
        fileId,
        officialFile: null,
        verifiedHash: null,
        revision: null,
        recordCounts: null,
        message: confirmed.message,
      };
    }

    saveCheckpoint({
      fileId: confirmed.metadata.fileId,
      accountEmail,
      lastSyncedRevision: localRevision,
      lastSyncedHash: confirmed.hash,
      lastHeadRevisionId: confirmed.metadata.headRevisionId,
      lastModifiedTime: confirmed.metadata.modifiedTime,
      confirmedAt: new Date().toISOString(),
    });
    locator.registerConfirmedOfficialFile(confirmed.metadata, accountEmail);
    setConflict(null, null);

    return {
      outcome: 'updated_and_verified',
      fileId: confirmed.metadata.fileId,
      officialFile: confirmed.metadata,
      verifiedHash: confirmed.hash,
      revision: localRevision,
      recordCounts: localCounts,
      message: `Backup ${OFFICIAL_BACKUP_FILE_NAME} atualizado no Drive (Rev. #${localRevision}) e confirmado por releitura SHA-256.`,
    };
  };

  const syncCanonicalBackup = async (
    params: SyncDriveBackupParams
  ): Promise<DriveBackupSyncResult> => {
    if (inFlightSync) {
      return {
        outcome: 'transient_error',
        isTransient: true,
        fileId: null,
        officialFile: null,
        verifiedHash: null,
        revision: null,
        recordCounts: null,
        message: 'Sincronização remota em execução. Aguarde conclusão da operação atual.',
      };
    }

    inFlightSync = true;
    try {
      const authState = auth.getState();
      const accessToken = auth.getValidAccessToken();
      if (
        authState.scope !== GOOGLE_DRIVE_SCOPE ||
        authState.status !== 'connected' ||
        !accessToken ||
        !authState.accountEmail
      ) {
        return {
          outcome: 'paused_auth',
          fileId: locator.getRegisteredFileRef()?.fileId ?? null,
          officialFile: null,
          verifiedHash: null,
          revision: null,
          recordCounts: null,
          message:
            'Envio remoto ao Google Drive pausado: autorização OAuth desconectada ou expirada. Outbox preservada.',
        };
      }

      // 1. Validate official file location deterministically (blocks duplicates, reuses single fileId)
      const locateRes = await locator.locateOfficialBackup();
      if (locateRes.status === 'auth_expired') {
        return {
          outcome: 'paused_auth',
          fileId: locator.getRegisteredFileRef()?.fileId ?? null,
          officialFile: null,
          verifiedHash: null,
          revision: null,
          recordCounts: null,
          message:
            locateRes.message ||
            'Autorização Google Drive expirada. Envio remoto pausado e Outbox preservada.',
        };
      }

      if (locateRes.status === 'duplicates_found') {
        return {
          outcome: 'conflict',
          isTransient: false,
          fileId: null,
          officialFile: null,
          verifiedHash: null,
          revision: null,
          recordCounts: null,
          message:
            locateRes.message ||
            'Duplicados detectados no Google Drive. Atualização remota pausada para resolução.',
        };
      }

      if (locateRes.status === 'not_found') {
        return {
          outcome: 'not_initialized',
          isTransient: false,
          fileId: null,
          officialFile: null,
          verifiedHash: null,
          revision: null,
          recordCounts: null,
          message:
            'Arquivo oficial KITNET_ADM_PRO_BACKUP.json não encontrado no Google Drive. Execute a criação inicial na aba Backup antes de sincronizar atualizações.',
        };
      }

      if (locateRes.status === 'access_denied') {
        return {
          outcome: 'failed',
          isTransient: false,
          fileId: null,
          officialFile: null,
          verifiedHash: null,
          revision: null,
          recordCounts: null,
          message: locateRes.message || 'Acesso negado ao arquivo oficial no Google Drive.',
        };
      }

      if (locateRes.status !== 'located' || !locateRes.officialFile) {
        const transient = /rede|timeout|tempor/i.test(locateRes.message || '');
        return {
          outcome: transient ? 'transient_error' : 'failed',
          isTransient: transient,
          fileId: null,
          officialFile: null,
          verifiedHash: null,
          revision: null,
          recordCounts: null,
          message: locateRes.message || 'Falha ao validar metadados do arquivo oficial no Drive.',
        };
      }

      const officialFile = locateRes.officialFile;
      const fileId = officialFile.fileId;

      // 2. Export local canonical JSON (with private CPFs) and verify local SHA-256 integrity
      const exported = await params.getCanonicalBackupJson();
      const localCheck = await validateLocalCanonicalBackupIntegrity(
        exported.content,
        params.publicDataset,
        [] // Outbox queue sequencing is orchestrated by caller
      );
      if (!localCheck.ok) {
        return {
          outcome: 'failed',
          isTransient: false,
          fileId,
          officialFile,
          verifiedHash: null,
          revision: null,
          recordCounts: null,
          message: localCheck.reason,
        };
      }

      const localRevision = localCheck.parsed.revision;
      const localHash = localCheck.computedHash;
      const localCounts = localCheck.counts;

      // 3. Read current remote JSON content before writing for optimistic concurrency comparison
      const mediaUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
        fileId
      )}?alt=media`;
      const remoteRes = await fetchFn(mediaUrl, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json',
        },
      });

      if (!remoteRes.ok) {
        const detail = await readSafeDriveErrorDetail(remoteRes);
        if (remoteRes.status === 401) {
          auth.handleDriveHttpResponseStatus(401, detail);
          return {
            outcome: 'paused_auth',
            fileId,
            officialFile,
            verifiedHash: null,
            revision: null,
            recordCounts: null,
            message:
              'Google Drive retornou HTTP 401 antes da atualização. Envio remoto pausado e Outbox preservada.',
          };
        }
        const transient = isTransientHttpStatus(remoteRes.status);
        return {
          outcome: transient ? 'transient_error' : 'failed',
          isTransient: transient,
          fileId,
          officialFile,
          verifiedHash: null,
          revision: null,
          recordCounts: null,
          message: `Não foi possível ler a versão remota atual do Drive (${detail}).`,
        };
      }

      let remoteParsed: ParsedRemoteCanonicalJson | null = null;
      let remoteComputedHash: string | null = null;
      let remoteIntegrityError: string | null = null;

      try {
        remoteParsed = JSON.parse(await remoteRes.text()) as ParsedRemoteCanonicalJson;
        if (
          !remoteParsed ||
          remoteParsed.app !== 'KITNET_ADM_PRO' ||
          remoteParsed.schemaVersion !== 1 ||
          !remoteParsed.data ||
          !Array.isArray(remoteParsed.data.unidades) ||
          !Array.isArray(remoteParsed.data.moradores) ||
          !Array.isArray(remoteParsed.data.lancamentos)
        ) {
          remoteIntegrityError = 'Estrutura JSON remota inválida no Google Drive.';
        } else {
          remoteComputedHash = await computeCanonicalHashBrowser({
            unidades: remoteParsed.data.unidades,
            moradores: remoteParsed.data.moradores,
            lancamentos: remoteParsed.data.lancamentos,
          });
          if (
            typeof remoteParsed.hash !== 'string' ||
            remoteComputedHash.toLowerCase() !== remoteParsed.hash.toLowerCase()
          ) {
            remoteIntegrityError = 'Hash SHA-256 interno do arquivo remoto no Drive está divergente.';
          }
        }
      } catch {
        remoteIntegrityError = 'Arquivo remoto no Drive não contém JSON interpretável.';
      }

      const remoteRevision =
        typeof remoteParsed?.revision === 'number' ? remoteParsed.revision : null;
      const remoteCounts =
        remoteParsed?.data &&
        Array.isArray(remoteParsed.data.unidades) &&
        Array.isArray(remoteParsed.data.moradores) &&
        Array.isArray(remoteParsed.data.lancamentos)
          ? {
              unidades: remoteParsed.data.unidades.length,
              moradores: remoteParsed.data.moradores.length,
              lancamentos: remoteParsed.data.lancamentos.length,
            }
          : null;

      if (remoteIntegrityError || !remoteComputedHash || remoteRevision === null) {
        const conflictSummary: DriveSyncConflictSummary = {
          fileId,
          reason:
            remoteIntegrityError ||
            'Integridade remota não pôde ser verificada antes da gravação.',
          detectedAt: new Date().toISOString(),
          localRevision,
          localHash,
          localCounts,
          remoteRevision,
          remoteHash: remoteComputedHash || (remoteParsed?.hash ?? null),
          remoteCounts,
          remoteModifiedTime: officialFile.modifiedTime,
          remoteHeadRevisionId: officialFile.headRevisionId,
        };
        setConflict(conflictSummary, remoteParsed);
        return {
          outcome: 'conflict',
          isTransient: false,
          fileId,
          officialFile,
          verifiedHash: null,
          revision: null,
          recordCounts: null,
          conflict: conflictSummary,
          message: `${conflictSummary.reason} Gravação bloqueada para evitar sobrescrita silenciosa.`,
        };
      }

      // 4. Already up-to-date check (idempotent retry after completed PATCH)
      if (
        remoteComputedHash.toLowerCase() === localHash.toLowerCase() &&
        remoteRevision === localRevision
      ) {
        saveCheckpoint({
          fileId,
          accountEmail: authState.accountEmail,
          lastSyncedRevision: localRevision,
          lastSyncedHash: localHash,
          lastHeadRevisionId: officialFile.headRevisionId,
          lastModifiedTime: officialFile.modifiedTime,
          confirmedAt: new Date().toISOString(),
        });
        locator.registerConfirmedOfficialFile(officialFile, authState.accountEmail);
        setConflict(null, null);
        return {
          outcome: 'already_up_to_date',
          fileId,
          officialFile,
          verifiedHash: localHash,
          revision: localRevision,
          recordCounts: localCounts,
          message: `Google Drive já confirmado na Rev. #${localRevision} (hash ${localHash.slice(0, 12)}…).`,
        };
      }

      // 5. Optimistic concurrency control against last confirmed Drive checkpoint / expectedBaseHash
      const sameAccountCheckpoint =
        checkpoint &&
        checkpoint.fileId === fileId &&
        (!checkpoint.accountEmail ||
          checkpoint.accountEmail.toLowerCase() === authState.accountEmail.toLowerCase())
          ? checkpoint
          : null;

      let optimisticMatch = false;
      let mismatchReason = '';

      if (sameAccountCheckpoint) {
        const hashMatches =
          remoteComputedHash.toLowerCase() ===
          sameAccountCheckpoint.lastSyncedHash.toLowerCase();
        const revMatches = remoteRevision === sameAccountCheckpoint.lastSyncedRevision;
        const headRevMatches =
          !sameAccountCheckpoint.lastHeadRevisionId ||
          !officialFile.headRevisionId ||
          officialFile.headRevisionId === sameAccountCheckpoint.lastHeadRevisionId;

        if (hashMatches && revMatches && headRevMatches) {
          optimisticMatch = true;
        } else {
          mismatchReason = `Conflito de concorrência no Drive: esperado Rev. #${sameAccountCheckpoint.lastSyncedRevision} (${sameAccountCheckpoint.lastSyncedHash.slice(0, 10)}…), encontrado Rev. #${remoteRevision} (${remoteComputedHash.slice(0, 10)}…).`;
        }
      } else if (
        params.expectedBaseHash &&
        remoteComputedHash.toLowerCase() === params.expectedBaseHash.toLowerCase() &&
        remoteRevision <= localRevision
      ) {
        optimisticMatch = true;
      } else {
        mismatchReason = `Conflito de revisão/hash no Drive: versão remota Rev. #${remoteRevision} (${remoteComputedHash.slice(0, 10)}…) diverge da base esperada antes da alteração local.`;
      }

      if (!optimisticMatch) {
        const conflictSummary: DriveSyncConflictSummary = {
          fileId,
          reason: mismatchReason,
          detectedAt: new Date().toISOString(),
          localRevision,
          localHash,
          localCounts,
          remoteRevision,
          remoteHash: remoteComputedHash,
          remoteCounts,
          remoteModifiedTime: officialFile.modifiedTime,
          remoteHeadRevisionId: officialFile.headRevisionId,
        };
        setConflict(conflictSummary, remoteParsed);
        return {
          outcome: 'conflict',
          isTransient: false,
          fileId,
          officialFile,
          verifiedHash: null,
          revision: null,
          recordCounts: null,
          conflict: conflictSummary,
          message: `${mismatchReason} Ambas as versões foram preservadas para resolução segura.`,
        };
      }

      // 6. Execute PATCH update on the exact official fileId and confirm via post-read
      return await performPatchAndConfirm(
        fileId,
        accessToken,
        authState.accountEmail,
        exported.content,
        localRevision,
        localHash,
        localCounts
      );
    } catch (err) {
      const transient = isTransientNetworkError(err);
      return {
        outcome: transient ? 'transient_error' : 'failed',
        isTransient: transient,
        fileId: null,
        officialFile: null,
        verifiedHash: null,
        revision: null,
        recordCounts: null,
        message: sanitizeLocatorText(
          err instanceof Error ? err.message : 'Erro de comunicação ao sincronizar com o Drive.'
        ),
      };
    } finally {
      inFlightSync = false;
    }
  };

  const resolveConflictKeepLocal = async (
    params: SyncDriveBackupParams
  ): Promise<DriveBackupSyncResult> => {
    if (inFlightSync) {
      throw new Error('Sincronização remota em andamento. Aguarde.');
    }
    if (!activeConflict) {
      throw new Error('Nenhum conflito remoto ativo para resolver.');
    }

    inFlightSync = true;
    try {
      const authState = auth.getState();
      const accessToken = auth.getValidAccessToken();
      if (
        authState.scope !== GOOGLE_DRIVE_SCOPE ||
        authState.status !== 'connected' ||
        !accessToken ||
        !authState.accountEmail
      ) {
        return {
          outcome: 'paused_auth',
          fileId: activeConflict.fileId,
          officialFile: null,
          verifiedHash: null,
          revision: null,
          recordCounts: null,
          message: 'Reconecte o Google Drive antes de resolver o conflito.',
        };
      }

      const exported = await params.getCanonicalBackupJson();
      const localCheck = await validateLocalCanonicalBackupIntegrity(
        exported.content,
        params.publicDataset,
        []
      );
      if (!localCheck.ok) {
        return {
          outcome: 'failed',
          isTransient: false,
          fileId: activeConflict.fileId,
          officialFile: null,
          verifiedHash: null,
          revision: null,
          recordCounts: null,
          message: localCheck.reason,
        };
      }

      return await performPatchAndConfirm(
        activeConflict.fileId,
        accessToken,
        authState.accountEmail,
        exported.content,
        localCheck.parsed.revision,
        localCheck.computedHash,
        localCheck.counts
      );
    } finally {
      inFlightSync = false;
    }
  };

  const resolveConflictAdoptRemote = async (
    params: ResolveConflictAdoptRemoteParams
  ): Promise<{ dataset: CanonicalDatasetPublic; result: DriveBackupSyncResult }> => {
    if (inFlightSync) {
      throw new Error('Sincronização remota em andamento. Aguarde.');
    }
    if (!activeConflict || !activeConflictRemoteJson) {
      throw new Error('Nenhuma versão remota preservada em memória para restauração.');
    }

    inFlightSync = true;
    try {
      const remoteObj = activeConflictRemoteJson as ParsedRemoteCanonicalJson;
      if (
        !remoteObj ||
        remoteObj.app !== 'KITNET_ADM_PRO' ||
        remoteObj.schemaVersion !== 1 ||
        !remoteObj.data ||
        !Array.isArray(remoteObj.data.unidades) ||
        !Array.isArray(remoteObj.data.moradores) ||
        !Array.isArray(remoteObj.data.lancamentos)
      ) {
        throw new Error('Versão remota preservada não possui estrutura canônica restaurável.');
      }

      const verifiedRemoteHash = await computeCanonicalHashBrowser({
        unidades: remoteObj.data.unidades,
        moradores: remoteObj.data.moradores,
        lancamentos: remoteObj.data.lancamentos,
      });
      if (
        typeof remoteObj.hash !== 'string' ||
        verifiedRemoteHash.toLowerCase() !== remoteObj.hash.toLowerCase()
      ) {
        throw new Error('Hash SHA-256 da versão remota está inválido. Restauração bloqueada.');
      }

      // Server restore automatically creates a pre-restore safety snapshot before applying
      const updatedDataset = await params.applyRemoteBackup(activeConflictRemoteJson);

      const authState = auth.getState();
      const targetFileId = activeConflict.fileId;
      saveCheckpoint({
        fileId: targetFileId,
        accountEmail: authState.accountEmail,
        lastSyncedRevision:
          typeof remoteObj.revision === 'number'
            ? remoteObj.revision
            : updatedDataset.metadata.revision,
        lastSyncedHash: verifiedRemoteHash,
        lastHeadRevisionId: activeConflict.remoteHeadRevisionId,
        lastModifiedTime: activeConflict.remoteModifiedTime,
        confirmedAt: new Date().toISOString(),
      });
      setConflict(null, null);

      return {
        dataset: updatedDataset,
        result: {
          outcome: 'updated_and_verified',
          fileId: targetFileId,
          officialFile: locator.getState().officialFile,
          verifiedHash: verifiedRemoteHash,
          revision: updatedDataset.metadata.revision,
          recordCounts: {
            unidades: updatedDataset.units.length,
            moradores: updatedDataset.residents.length,
            lancamentos: updatedDataset.financialTransactions.length,
          },
          message: `Versão do Google Drive adotada com snapshot prévio de segurança (Rev. #${updatedDataset.metadata.revision}).`,
        },
      };
    } finally {
      inFlightSync = false;
    }
  };

  const compareLocalVsDrive = async (params: {
    publicDataset: CanonicalDatasetPublic;
  }): Promise<DriveComparisonSnapshot> => {
    const comparedAt = new Date().toISOString();
    const localRevision = params.publicDataset.metadata.revision || 1;
    const localHash = params.publicDataset.metadata.hash || '';
    const localLastChangeId = params.publicDataset.metadata.lastChangeId || `REV-${localRevision}`;
    const localCounts = {
      unidades: params.publicDataset.units.length,
      moradores: params.publicDataset.residents.length,
      lancamentos: params.publicDataset.financialTransactions.length,
    };

    const makeBaseSnapshot = (
      partial: Omit<
        DriveComparisonSnapshot,
        'comparedAt' | 'localRevision' | 'localHash' | 'localLastChangeId' | 'localCounts'
      >
    ): DriveComparisonSnapshot => ({
      comparedAt,
      localRevision,
      localHash,
      localLastChangeId,
      localCounts,
      ...partial,
    });

    const authState = auth.getState();
    const accessToken = auth.getValidAccessToken();
    if (
      authState.scope !== GOOGLE_DRIVE_SCOPE ||
      authState.status !== 'connected' ||
      !accessToken ||
      !authState.accountEmail
    ) {
      return makeBaseSnapshot({
        outcome: 'paused_auth',
        inSync: false,
        fileId: locator.getRegisteredFileRef()?.fileId ?? null,
        driveVersion: null,
        headRevisionId: null,
        modifiedTime: null,
        md5Checksum: null,
        remoteRevision: null,
        remoteHash: null,
        remoteComputedHash: null,
        remoteLastChangeId: null,
        remoteCounts: null,
        message:
          'Conecte ou reconecte o Google Drive para realizar a comparação somente leitura.',
      });
    }

    try {
      const locateRes = await locator.locateOfficialBackup();
      if (locateRes.status === 'auth_expired') {
        return makeBaseSnapshot({
          outcome: 'paused_auth',
          inSync: false,
          fileId: locator.getRegisteredFileRef()?.fileId ?? null,
          driveVersion: null,
          headRevisionId: null,
          modifiedTime: null,
          md5Checksum: null,
          remoteRevision: null,
          remoteHash: null,
          remoteComputedHash: null,
          remoteLastChangeId: null,
          remoteCounts: null,
          message:
            locateRes.message || 'Sessão Google Drive expirada antes da comparação.',
        });
      }

      if (locateRes.status === 'duplicates_found') {
        return makeBaseSnapshot({
          outcome: 'duplicates_found',
          inSync: false,
          fileId: null,
          driveVersion: null,
          headRevisionId: null,
          modifiedTime: null,
          md5Checksum: null,
          remoteRevision: null,
          remoteHash: null,
          remoteComputedHash: null,
          remoteLastChangeId: null,
          remoteCounts: null,
          message:
            locateRes.message ||
            'Foram encontrados múltiplos arquivos no Drive. Resolva a duplicidade antes de comparar.',
        });
      }

      if (locateRes.status === 'not_found') {
        return makeBaseSnapshot({
          outcome: 'not_found',
          inSync: false,
          fileId: null,
          driveVersion: null,
          headRevisionId: null,
          modifiedTime: null,
          md5Checksum: null,
          remoteRevision: null,
          remoteHash: null,
          remoteComputedHash: null,
          remoteLastChangeId: null,
          remoteCounts: null,
          message: 'Arquivo oficial ainda não existe no Google Drive.',
        });
      }

      if (locateRes.status === 'access_denied') {
        return makeBaseSnapshot({
          outcome: 'access_denied',
          inSync: false,
          fileId: null,
          driveVersion: null,
          headRevisionId: null,
          modifiedTime: null,
          md5Checksum: null,
          remoteRevision: null,
          remoteHash: null,
          remoteComputedHash: null,
          remoteLastChangeId: null,
          remoteCounts: null,
          message: locateRes.message || 'Acesso negado ao arquivo oficial no Drive.',
        });
      }

      if (locateRes.status !== 'located' || !locateRes.officialFile) {
        return makeBaseSnapshot({
          outcome: 'error',
          inSync: false,
          fileId: null,
          driveVersion: null,
          headRevisionId: null,
          modifiedTime: null,
          md5Checksum: null,
          remoteRevision: null,
          remoteHash: null,
          remoteComputedHash: null,
          remoteLastChangeId: null,
          remoteCounts: null,
          message:
            locateRes.message || 'Não foi possível localizar o arquivo oficial para comparação.',
        });
      }

      const officialFile = locateRes.officialFile;
      const mediaUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
        officialFile.fileId
      )}?alt=media`;
      const mediaRes = await fetchFn(mediaUrl, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${accessToken}`,
          Accept: 'application/json',
        },
      });

      if (!mediaRes.ok) {
        const detail = await readSafeDriveErrorDetail(mediaRes);
        if (mediaRes.status === 401) {
          auth.handleDriveHttpResponseStatus(401, detail);
          return makeBaseSnapshot({
            outcome: 'paused_auth',
            inSync: false,
            fileId: officialFile.fileId,
            driveVersion: officialFile.version,
            headRevisionId: officialFile.headRevisionId,
            modifiedTime: officialFile.modifiedTime,
            md5Checksum: officialFile.md5Checksum,
            remoteRevision: null,
            remoteHash: null,
            remoteComputedHash: null,
            remoteLastChangeId: null,
            remoteCounts: null,
            message: 'Autorização Google Drive expirou durante a leitura comparativa.',
          });
        }
        return makeBaseSnapshot({
          outcome: 'error',
          inSync: false,
          fileId: officialFile.fileId,
          driveVersion: officialFile.version,
          headRevisionId: officialFile.headRevisionId,
          modifiedTime: officialFile.modifiedTime,
          md5Checksum: officialFile.md5Checksum,
          remoteRevision: null,
          remoteHash: null,
          remoteComputedHash: null,
          remoteLastChangeId: null,
          remoteCounts: null,
          message: `Falha ao ler conteúdo remoto para comparação (${detail}).`,
        });
      }

      let parsed: ParsedRemoteCanonicalJson;
      try {
        parsed = JSON.parse(await mediaRes.text()) as ParsedRemoteCanonicalJson;
      } catch {
        return makeBaseSnapshot({
          outcome: 'remote_corrupt_or_incomplete',
          inSync: false,
          fileId: officialFile.fileId,
          driveVersion: officialFile.version,
          headRevisionId: officialFile.headRevisionId,
          modifiedTime: officialFile.modifiedTime,
          md5Checksum: officialFile.md5Checksum,
          remoteRevision: null,
          remoteHash: null,
          remoteComputedHash: null,
          remoteLastChangeId: null,
          remoteCounts: null,
          message: 'O arquivo remoto no Drive não contém JSON interpretável.',
        });
      }

      if (
        !parsed ||
        parsed.app !== 'KITNET_ADM_PRO' ||
        parsed.schemaVersion !== 1 ||
        !parsed.data ||
        !Array.isArray(parsed.data.unidades) ||
        !Array.isArray(parsed.data.moradores) ||
        !Array.isArray(parsed.data.lancamentos)
      ) {
        return makeBaseSnapshot({
          outcome: 'remote_corrupt_or_incomplete',
          inSync: false,
          fileId: officialFile.fileId,
          driveVersion: officialFile.version,
          headRevisionId: officialFile.headRevisionId,
          modifiedTime: officialFile.modifiedTime,
          md5Checksum: officialFile.md5Checksum,
          remoteRevision: typeof parsed?.revision === 'number' ? parsed.revision : null,
          remoteHash: typeof parsed?.hash === 'string' ? parsed.hash : null,
          remoteComputedHash: null,
          remoteLastChangeId:
            typeof parsed?.metadata?.lastChangeId === 'string'
              ? parsed.metadata.lastChangeId
              : null,
          remoteCounts: null,
          message: 'Estrutura canônica do JSON remoto no Drive está incompleta ou inválida.',
        });
      }

      const remoteComputedHash = await computeCanonicalHashBrowser({
        unidades: parsed.data.unidades,
        moradores: parsed.data.moradores,
        lancamentos: parsed.data.lancamentos,
      });
      const remoteRevision = typeof parsed.revision === 'number' ? parsed.revision : null;
      const remoteHash = typeof parsed.hash === 'string' ? parsed.hash : null;
      const remoteLastChangeId =
        typeof parsed.metadata?.lastChangeId === 'string' ? parsed.metadata.lastChangeId : null;
      const remoteCounts = {
        unidades: parsed.data.unidades.length,
        moradores: parsed.data.moradores.length,
        lancamentos: parsed.data.lancamentos.length,
      };

      const remoteSelfConsistent =
        Boolean(remoteHash) &&
        remoteComputedHash.toLowerCase() === String(remoteHash).toLowerCase();

      if (!remoteSelfConsistent || remoteRevision === null) {
        return makeBaseSnapshot({
          outcome: 'remote_corrupt_or_incomplete',
          inSync: false,
          fileId: officialFile.fileId,
          driveVersion: officialFile.version,
          headRevisionId: officialFile.headRevisionId,
          modifiedTime: officialFile.modifiedTime,
          md5Checksum: officialFile.md5Checksum,
          remoteRevision,
          remoteHash,
          remoteComputedHash,
          remoteLastChangeId,
          remoteCounts,
          message:
            'Hash SHA-256 interno ou revisão do arquivo no Google Drive está divergente/incompleto.',
        });
      }

      const countsMatch =
        remoteCounts.unidades === localCounts.unidades &&
        remoteCounts.moradores === localCounts.moradores &&
        remoteCounts.lancamentos === localCounts.lancamentos;
      const hashMatch =
        Boolean(localHash) &&
        remoteComputedHash.toLowerCase() === localHash.toLowerCase();
      const revisionMatch = remoteRevision === localRevision;
      const inSync = countsMatch && hashMatch && revisionMatch;

      return makeBaseSnapshot({
        outcome: inSync ? 'in_sync' : 'divergent',
        inSync,
        fileId: officialFile.fileId,
        driveVersion: officialFile.version,
        headRevisionId: officialFile.headRevisionId,
        modifiedTime: officialFile.modifiedTime,
        md5Checksum: officialFile.md5Checksum,
        remoteRevision,
        remoteHash,
        remoteComputedHash,
        remoteLastChangeId,
        remoteCounts,
        message: inSync
          ? `Base local (Rev. #${localRevision}) e Google Drive (Rev. #${remoteRevision}, Drive v${officialFile.version || '-'}) estão idênticos em conteúdo, contagens e SHA-256.`
          : `Divergência detectada: Local está em Rev. #${localRevision} (${localCounts.unidades}U · ${localCounts.moradores}M · ${localCounts.lancamentos}F) e o Drive está em Rev. #${remoteRevision} (${remoteCounts.unidades}U · ${remoteCounts.moradores}M · ${remoteCounts.lancamentos}F). Nenhuma gravação foi executada.`,
      });
    } catch (err) {
      return makeBaseSnapshot({
        outcome: 'error',
        inSync: false,
        fileId: locator.getRegisteredFileRef()?.fileId ?? null,
        driveVersion: null,
        headRevisionId: null,
        modifiedTime: null,
        md5Checksum: null,
        remoteRevision: null,
        remoteHash: null,
        remoteComputedHash: null,
        remoteLastChangeId: null,
        remoteCounts: null,
        message: sanitizeLocatorText(
          err instanceof Error
            ? err.message
            : 'Erro ao comparar base local com o Google Drive.'
        ),
      });
    }
  };

  return {
    getCheckpoint: () => (checkpoint ? { ...checkpoint } : null),
    clearCheckpoint: () => saveCheckpoint(null),
    getConflict: () => (activeConflict ? { ...activeConflict } : null),
    subscribeConflict: (listener) => {
      conflictListeners.add(listener);
      listener(activeConflict ? { ...activeConflict } : null);
      return () => conflictListeners.delete(listener);
    },
    compareLocalVsDrive,
    syncCanonicalBackup,
    resolveConflictKeepLocal,
    resolveConflictAdoptRemote,
  };
}

export const googleDriveBackupSync = createGoogleDriveBackupSyncController();
