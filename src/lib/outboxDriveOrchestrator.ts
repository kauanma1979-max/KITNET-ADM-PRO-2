import type { CanonicalDatasetPublic, OutboxOperation } from '../../shared/types.ts';
import {
  MAX_OUTBOX_RETRIES,
  OutboxHttpError,
  classifyOutboxError,
  computeOutboxBackoffMs,
  sanitizeOutboxText,
  scrubSensitiveFieldsAfterSync,
} from './outbox.ts';
import type { GoogleDrivePublicAuthState } from './googleDriveAuth.ts';
import type { RegisteredDriveFileRef } from './googleDriveBackupLocator.ts';
import type { DriveBackupSyncResult } from './googleDriveBackupSync.ts';

export interface OutboxFifoOrchestratorDeps {
  isNetworkAvailable: () => boolean;
  getAuthToken: () => string | null;
  listOutboxOperations: () => Promise<OutboxOperation[]>;
  updateOutboxOperation: (op: OutboxOperation) => Promise<void>;
  dispatchOutboxOperation: (op: OutboxOperation) => Promise<unknown>;
  fetchDataset: () => Promise<CanonicalDatasetPublic>;
  saveCachedDataset: (dataset: CanonicalDatasetPublic) => Promise<void>;
  onDatasetUpdated: (dataset: CanonicalDatasetPublic) => void;
  onOutboxUpdated: () => Promise<void>;
  onNotify: (type: 'info' | 'error', text: string) => void;
  getDriveAuthState: () => GoogleDrivePublicAuthState;
  hasValidDriveToken: () => boolean;
  getRegisteredDriveFileRef: () => RegisteredDriveFileRef | null;
  syncDriveBackup: (params: {
    publicDataset: CanonicalDatasetPublic;
    expectedBaseHash?: string;
  }) => Promise<DriveBackupSyncResult>;
}

function extractCreatedServerId(
  entityType: OutboxOperation['entityType'],
  response: unknown
): string | null {
  if (!response || typeof response !== 'object') return null;
  const obj = response as Record<string, unknown>;
  if (entityType === 'unit' && obj.unit && typeof obj.unit === 'object') {
    const id = (obj.unit as { idUnidade?: unknown }).idUnidade;
    return typeof id === 'string' && id.trim() ? id : null;
  }
  if (entityType === 'resident' && obj.resident && typeof obj.resident === 'object') {
    const id = (obj.resident as { idMorador?: unknown }).idMorador;
    return typeof id === 'string' && id.trim() ? id : null;
  }
  if (entityType === 'transaction' && obj.transaction && typeof obj.transaction === 'object') {
    const id = (obj.transaction as { idLancamento?: unknown }).idLancamento;
    return typeof id === 'string' && id.trim() ? id : null;
  }
  return null;
}

function rewriteTempReferenceInOperation(
  op: OutboxOperation,
  tempId: string,
  realId: string
): { op: OutboxOperation; changed: boolean } {
  let changed = false;
  let nextEntityId = op.entityId;
  let nextPayload = op.payload;

  if (op.entityId === tempId) {
    nextEntityId = realId;
    changed = true;
  }
  if (op.payload && typeof op.payload === 'object') {
    const updatedPayload: Record<string, unknown> = { ...op.payload };
    if (updatedPayload.idUnidade === tempId) {
      updatedPayload.idUnidade = realId;
      changed = true;
    }
    if (updatedPayload.idMorador === tempId) {
      updatedPayload.idMorador = realId;
      changed = true;
    }
    if (updatedPayload.idLancamento === tempId) {
      updatedPayload.idLancamento = realId;
      changed = true;
    }
    if (changed) {
      nextPayload = updatedPayload;
    }
  }

  if (!changed) return { op, changed: false };
  return {
    op: {
      ...op,
      entityId: nextEntityId,
      payload: nextPayload,
    },
    changed: true,
  };
}

export async function processOutboxFifoQueue(
  deps: OutboxFifoOrchestratorDeps,
  options?: { ignoreBackoff?: boolean; nowMs?: number }
): Promise<{
  processedCount: number;
  syncedCount: number;
  pausedForDriveAuth: boolean;
  reconciliationRequired: boolean;
  conflictDetected: boolean;
}> {
  let processedCount = 0;
  let syncedCount = 0;
  let pausedForDriveAuth = false;
  let reconciliationRequired = false;
  let conflictDetected = false;

  const queue = await deps.listOutboxOperations();
  const activeOps = queue
    .filter((op) => op.status !== 'synced')
    .sort((a, b) => a.sequence - b.sequence);

  let previousChainedBaseHash: string | undefined;
  let latestVerifiedHash: string | undefined;

  for (let i = 0; i < activeOps.length; i += 1) {
    const op = activeOps[i];
    if (!deps.isNetworkAvailable()) break;

    // Strict FIFO barrier: never advance past an unresolved conflict, failed, or active op
    if (op.status === 'conflict' || op.status === 'failed' || op.status === 'syncing') {
      if (op.status === 'conflict') conflictDetected = true;
      break;
    }

    if (op.status !== 'pending') continue;

    const now = options?.nowMs ?? Date.now();
    if (!options?.ignoreBackoff && op.nextRetryAt > now) {
      break;
    }

    const originalBaseHash = op.baseHash;
    const effectiveBaseHash =
      previousChainedBaseHash &&
      latestVerifiedHash &&
      originalBaseHash === previousChainedBaseHash
        ? latestVerifiedHash
        : originalBaseHash;

    const hasRegisteredFile = Boolean(deps.getRegisteredDriveFileRef());
    const opRequiresDriveTracking = Boolean(
      op.serverSynced &&
        (op.driveSyncStatus === 'paused_auth' ||
          op.driveSyncStatus === 'pending' ||
          op.driveSyncStatus === 'reconciliation_required')
    );
    const driveConfiguredOrConnected =
      hasRegisteredFile ||
      deps.getDriveAuthState().status !== 'disconnected' ||
      opRequiresDriveTracking;

    // If Phase 1 (server) already completed and Drive OAuth is paused/disconnected,
    // keep the operation tracked in 'pending' until remote Drive confirmation.
    if (
      op.serverSynced &&
      driveConfiguredOrConnected &&
      (!deps.hasValidDriveToken() || deps.getDriveAuthState().status !== 'connected')
    ) {
      if (op.driveSyncStatus !== 'paused_auth') {
        await deps.updateOutboxOperation({
          ...op,
          driveSyncStatus: 'paused_auth',
          status: 'pending',
          nextRetryAt: 0,
          lastError:
            'Envio remoto ao Google Drive pausado (OAuth desconectado ou expirado). Operação preservada na Outbox.',
        });
        await deps.onOutboxUpdated();
      }
      pausedForDriveAuth = true;
      break;
    }

    // If Phase 1 is not yet confirmed on the server and admin session is absent, pause safely
    if (!op.serverSynced && !deps.getAuthToken()) {
      break;
    }

    let syncingOp: OutboxOperation = {
      ...op,
      baseHash: effectiveBaseHash,
      status: 'syncing',
      driveSyncStatus:
        op.driveSyncStatus || (driveConfiguredOrConnected ? 'pending' : 'not_applicable'),
    };
    await deps.updateOutboxOperation(syncingOp);
    await deps.onOutboxUpdated();
    processedCount += 1;

    try {
      // Phase 1: Idempotent server mutation + readback (skipped if already confirmed on server)
      let verifiedDataset: CanonicalDatasetPublic;
      if (syncingOp.serverSynced) {
        verifiedDataset = await deps.fetchDataset();
      } else {
        const dispatchResponse = await deps.dispatchOutboxOperation(syncingOp);
        const createdRealId =
          syncingOp.action === 'create'
            ? extractCreatedServerId(syncingOp.entityType, dispatchResponse)
            : null;
        const tempId = syncingOp.tempEntityId || syncingOp.entityId;

        if (createdRealId && tempId && createdRealId !== tempId) {
          syncingOp = {
            ...syncingOp,
            serverEntityId: createdRealId,
          };
          for (let j = i + 1; j < activeOps.length; j += 1) {
            const rewritten = rewriteTempReferenceInOperation(activeOps[j], tempId, createdRealId);
            if (rewritten.changed) {
              activeOps[j] = rewritten.op;
              await deps.updateOutboxOperation(rewritten.op);
            }
          }
        }

        verifiedDataset = await deps.fetchDataset();
        syncingOp = scrubSensitiveFieldsAfterSync({
          ...syncingOp,
          serverSynced: true,
          resultHash: verifiedDataset.metadata.hash,
          driveSyncStatus: driveConfiguredOrConnected
            ? hasRegisteredFile
              ? 'pending'
              : 'reconciliation_required'
            : 'not_applicable',
        });
        await deps.updateOutboxOperation(syncingOp);
        await deps.onOutboxUpdated();
      }

      await deps.saveCachedDataset(verifiedDataset);
      deps.onDatasetUpdated(verifiedDataset);
      previousChainedBaseHash = originalBaseHash;
      latestVerifiedHash = verifiedDataset.metadata.hash;

      // Phase 2: Remote Google Drive optimistic sync + post-write SHA-256 verification
      const shouldSyncDriveNow =
        Boolean(deps.getRegisteredDriveFileRef()) ||
        deps.getDriveAuthState().status !== 'disconnected' ||
        syncingOp.driveSyncStatus === 'paused_auth' ||
        syncingOp.driveSyncStatus === 'reconciliation_required';

      if (!shouldSyncDriveNow) {
        const localSyncedOp = scrubSensitiveFieldsAfterSync({
          ...syncingOp,
          serverSynced: true,
          driveSyncStatus: 'not_applicable',
          status: 'synced',
          nextRetryAt: 0,
          resultHash: verifiedDataset.metadata.hash,
          lastError: undefined,
        });
        await deps.updateOutboxOperation(localSyncedOp);
        await deps.onOutboxUpdated();
        syncedCount += 1;
        continue;
      }

      const driveState = deps.getDriveAuthState();
      if (!deps.hasValidDriveToken() || driveState.status !== 'connected') {
        const pausedMsg =
          'Envio remoto ao Google Drive pausado (OAuth desconectado ou expirado). Operação preservada na Outbox.';
        await deps.updateOutboxOperation({
          ...syncingOp,
          serverSynced: true,
          driveSyncStatus: 'paused_auth',
          status: 'pending',
          nextRetryAt: 0,
          lastError: pausedMsg,
        });
        await deps.onOutboxUpdated();
        pausedForDriveAuth = true;
        break;
      }

      if (!deps.getAuthToken()) {
        const adminPauseMsg =
          'Sessão administrativa necessária para exportar JSON canônico ao Google Drive. Operação preservada na Outbox.';
        await deps.updateOutboxOperation({
          ...syncingOp,
          serverSynced: true,
          driveSyncStatus: 'paused_auth',
          status: 'pending',
          nextRetryAt: 0,
          lastError: adminPauseMsg,
        });
        await deps.onOutboxUpdated();
        pausedForDriveAuth = true;
        break;
      }

      const driveRes = await deps.syncDriveBackup({
        publicDataset: verifiedDataset,
        expectedBaseHash: effectiveBaseHash,
      });

      if (
        driveRes.outcome === 'updated_and_verified' ||
        driveRes.outcome === 'already_up_to_date'
      ) {
        const confirmedDataset = await deps.fetchDataset();
        await deps.saveCachedDataset(confirmedDataset);
        deps.onDatasetUpdated(confirmedDataset);

        const syncedOp = scrubSensitiveFieldsAfterSync({
          ...syncingOp,
          serverSynced: true,
          driveSyncStatus: 'verified',
          driveFileId: driveRes.fileId ?? undefined,
          driveRevision: driveRes.revision ?? confirmedDataset.metadata.revision,
          driveHash: driveRes.verifiedHash ?? confirmedDataset.metadata.hash,
          status: 'synced',
          nextRetryAt: 0,
          resultHash: confirmedDataset.metadata.hash,
          lastError: undefined,
        });
        await deps.updateOutboxOperation(syncedOp);
        await deps.onOutboxUpdated();
        syncedCount += 1;
        continue;
      }

      if (driveRes.outcome === 'not_initialized') {
        await deps.updateOutboxOperation({
          ...syncingOp,
          serverSynced: true,
          driveSyncStatus: 'reconciliation_required',
          status: 'pending',
          nextRetryAt: 0,
          lastError: sanitizeOutboxText(driveRes.message),
        });
        await deps.onOutboxUpdated();
        reconciliationRequired = true;
        deps.onNotify('error', sanitizeOutboxText(driveRes.message));
        break;
      }

      if (driveRes.outcome === 'paused_auth') {
        await deps.updateOutboxOperation({
          ...syncingOp,
          serverSynced: true,
          driveSyncStatus: 'paused_auth',
          status: 'pending',
          nextRetryAt: 0,
          lastError: sanitizeOutboxText(driveRes.message),
        });
        await deps.onOutboxUpdated();
        pausedForDriveAuth = true;
        deps.onNotify('error', sanitizeOutboxText(driveRes.message));
        break;
      }

      if (driveRes.outcome === 'conflict') {
        await deps.updateOutboxOperation({
          ...syncingOp,
          serverSynced: true,
          driveSyncStatus: 'conflict',
          status: 'conflict',
          retryCount: op.retryCount + 1,
          nextRetryAt: 0,
          lastError: sanitizeOutboxText(driveRes.message),
        });
        await deps.onOutboxUpdated();
        conflictDetected = true;
        deps.onNotify('error', sanitizeOutboxText(driveRes.message));
        break;
      }

      if (driveRes.outcome === 'transient_error' || driveRes.isTransient) {
        throw new OutboxHttpError(driveRes.message, 503, 'transient');
      }

      // Non-transient Drive error -> conflict (never silent synced!)
      await deps.updateOutboxOperation({
        ...syncingOp,
        serverSynced: true,
        driveSyncStatus: 'conflict',
        status: 'conflict',
        retryCount: op.retryCount + 1,
        nextRetryAt: 0,
        lastError: sanitizeOutboxText(driveRes.message),
      });
      await deps.onOutboxUpdated();
      conflictDetected = true;
      deps.onNotify('error', sanitizeOutboxText(driveRes.message));
      break;
    } catch (err) {
      const classified = classifyOutboxError(err);

      if (classified.isTransient) {
        const nextRetry = op.retryCount + 1;
        if (nextRetry >= MAX_OUTBOX_RETRIES) {
          await deps.updateOutboxOperation({
            ...syncingOp,
            status: 'failed',
            retryCount: nextRetry,
            nextRetryAt: 0,
            lastError: `Limite de ${MAX_OUTBOX_RETRIES} tentativas atingido: ${classified.safeMessage}`,
          });
          await deps.onOutboxUpdated();
          deps.onNotify(
            'error',
            `Falha definitiva após ${MAX_OUTBOX_RETRIES} tentativas (${op.entityType}). Inspecione na aba Backup.`
          );
          break;
        }

        const backoffMs = computeOutboxBackoffMs(nextRetry);
        await deps.updateOutboxOperation({
          ...syncingOp,
          status: 'pending',
          retryCount: nextRetry,
          nextRetryAt: Date.now() + backoffMs,
          lastError: `Falha transitória (${nextRetry}/${MAX_OUTBOX_RETRIES}): ${classified.safeMessage}`,
        });
        await deps.onOutboxUpdated();
        break;
      }

      await deps.updateOutboxOperation({
        ...syncingOp,
        status: 'conflict',
        retryCount: op.retryCount + 1,
        nextRetryAt: 0,
        lastError: classified.safeMessage,
      });
      await deps.onOutboxUpdated();
      conflictDetected = true;
      deps.onNotify('error', `Conflito na outbox (${op.entityType}): ${classified.safeMessage}`);
      break;
    }
  }

  return {
    processedCount,
    syncedCount,
    pausedForDriveAuth,
    reconciliationRequired,
    conflictDetected,
  };
}
