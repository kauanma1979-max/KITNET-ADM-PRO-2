import type { OutboxOperation } from '../../shared/types.ts';
import { maskCpf } from '../../shared/utils.ts';

export const MAX_OUTBOX_RETRIES = 5;

export type OutboxErrorKind = 'transient' | 'conflict' | 'validation' | 'auth' | 'unknown';

export class OutboxHttpError extends Error {
  readonly status: number;
  readonly kind: OutboxErrorKind;

  constructor(message: string, status: number, kind: OutboxErrorKind) {
    super(sanitizeOutboxText(message));
    this.name = 'OutboxHttpError';
    this.status = status;
    this.kind = kind;
  }
}

export function sanitizeOutboxText(raw: string): string {
  if (!raw) return '';
  return raw
    // Redact Bearer tokens and key/password query or JSON fragments
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(
      /(password|passcode|token|secret|authorization)\s*[:=]\s*(?!Bearer\b)["']?[^\s"',}]+["']?/gi,
      '$1=[REDACTED]'
    )
    // Mask 11-digit CPF patterns (formatted or unformatted)
    .replace(/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, (match) => maskCpf(match));
}

export function classifyHttpStatusToErrorKind(status: number): OutboxErrorKind {
  if (status === 409) return 'conflict';
  if (status === 400 || status === 404 || status === 422) return 'validation';
  if (status === 401 || status === 403) return 'auth';
  if (status === 408 || status === 425 || status === 429 || status >= 500) return 'transient';
  return 'unknown';
}

export function classifyOutboxError(err: unknown): {
  kind: OutboxErrorKind;
  isTransient: boolean;
  status?: number;
  safeMessage: string;
} {
  if (err instanceof OutboxHttpError) {
    return {
      kind: err.kind,
      isTransient: err.kind === 'transient',
      status: err.status,
      safeMessage: sanitizeOutboxText(err.message),
    };
  }

  const rawMsg = err instanceof Error ? err.message : String(err || 'Erro de sincronização');
  const safeMessage = sanitizeOutboxText(rawMsg);

  if (
    rawMsg === 'OFFLINE_NETWORK_UNAVAILABLE' ||
    rawMsg === 'REQUEST_TIMEOUT' ||
    (err instanceof Error && (err.name === 'AbortError' || err.name === 'TypeError')) ||
    /failed to fetch|networkerror|network request failed|load failed|timeout|timed out|etimedout|econnreset|econnrefused/i.test(
      rawMsg
    )
  ) {
    return {
      kind: 'transient',
      isTransient: true,
      safeMessage:
        rawMsg === 'OFFLINE_NETWORK_UNAVAILABLE'
          ? 'Conexão indisponível no momento.'
          : rawMsg === 'REQUEST_TIMEOUT' || (err instanceof Error && err.name === 'AbortError')
          ? 'Tempo limite excedido (timeout) ao aguardar resposta do servidor.'
          : safeMessage,
    };
  }

  const httpMatch = /\bHTTP\s+(\d{3})\b/i.exec(rawMsg);
  if (httpMatch) {
    const code = Number(httpMatch[1]);
    const kind = classifyHttpStatusToErrorKind(code);
    return {
      kind,
      isTransient: kind === 'transient',
      status: code,
      safeMessage,
    };
  }

  if (/conflito de revisão/i.test(rawMsg)) {
    return {
      kind: 'conflict',
      isTransient: false,
      status: 409,
      safeMessage,
    };
  }

  return {
    kind: 'unknown',
    isTransient: false,
    safeMessage,
  };
}

export function computeOutboxBackoffMs(retryCount: number, jitterRatio = Math.random()): number {
  const safeRetry = Math.max(1, retryCount);
  const baseMs = Math.min(30_000, 1000 * Math.pow(2, safeRetry));
  const jitterMs = Math.round(Math.max(0, Math.min(1, jitterRatio)) * 500);
  return baseMs + jitterMs;
}

const SENSITIVE_KEYS = new Set(['cpf', 'password', 'passcode', 'token', 'secret', 'authorization']);

export function sanitizePayloadForInspection(
  payload: Record<string, unknown>
): Record<string, unknown> {
  const safe: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(payload)) {
    if (SENSITIVE_KEYS.has(key.toLowerCase())) {
      if (key.toLowerCase() === 'cpf' && typeof val === 'string' && val.trim()) {
        safe[key] = maskCpf(val);
      } else {
        safe[key] = '[PROTEGIDO]';
      }
    } else if (typeof val === 'string') {
      safe[key] = sanitizeOutboxText(val);
    } else {
      safe[key] = val;
    }
  }
  return safe;
}

export function scrubSensitiveFieldsAfterSync(
  op: OutboxOperation
): OutboxOperation {
  return {
    ...op,
    payload: sanitizePayloadForInspection(op.payload),
  };
}

export interface OutboxInspectionSummary {
  operationId: string;
  changeId: string;
  entityAction: string;
  entityId: string;
  idempotencyKeyPreview: string;
  status: OutboxOperation['status'];
  serverSynced: boolean;
  driveSyncStatus: NonNullable<OutboxOperation['driveSyncStatus']>;
  driveFileId: string | null;
  retryCount: number;
  maxRetries: number;
  nextRetryAtISO: string | null;
  baseHash: string;
  resultHash: string;
  safeError: string | null;
  safePayload: Record<string, unknown>;
}

export function buildSafeOperationInspection(op: OutboxOperation): OutboxInspectionSummary {
  return {
    operationId: op.operationId,
    changeId: op.changeId || op.operationId.slice(0, 8),
    entityAction: `${op.entityType}.${op.action}`,
    entityId: op.serverEntityId || op.entityId || op.tempEntityId || 'Novo registro',
    idempotencyKeyPreview: op.idempotencyKey ? `${op.idempotencyKey.slice(0, 8)}…` : '—',
    status: op.status,
    serverSynced: Boolean(op.serverSynced),
    driveSyncStatus: op.driveSyncStatus || 'not_applicable',
    driveFileId: op.driveFileId ?? null,
    retryCount: op.retryCount,
    maxRetries: MAX_OUTBOX_RETRIES,
    nextRetryAtISO: op.nextRetryAt > 0 ? new Date(op.nextRetryAt).toISOString() : null,
    baseHash: op.baseHash || '—',
    resultHash: op.resultHash || '—',
    safeError: op.lastError ? sanitizeOutboxText(op.lastError) : null,
    safePayload: sanitizePayloadForInspection(op.payload),
  };
}

export interface OutboxRecoverySummary {
  totalAwaiting: number;
  unconfirmedServerCount: number;
  pendingDriveCount: number;
  reconciliationRequiredCount: number;
  conflictOrFailedCount: number;
  needsAdminAuth: boolean;
  needsDriveOAuth: boolean;
  needsDriveFileReconciliation: boolean;
  summaryMessage: string | null;
}

export function analyzeOutboxRecoveryState(params: {
  outbox: OutboxOperation[];
  isOnline: boolean;
  adminAuthenticated: boolean;
  driveStatus: string;
  hasValidDriveToken: boolean;
  hasRegisteredFileRef: boolean;
  driveLocateStatus?: string;
}): OutboxRecoverySummary {
  const awaiting = params.outbox.filter((op) => op.status !== 'synced');
  const unconfirmedServer = awaiting.filter((op) => !op.serverSynced);
  const pendingDrive = awaiting.filter((op) => Boolean(op.serverSynced));
  const reconciliationRequired = awaiting.filter(
    (op) => op.driveSyncStatus === 'reconciliation_required'
  );
  const conflictOrFailed = awaiting.filter(
    (op) => op.status === 'conflict' || op.status === 'failed'
  );

  const driveIsConnected = params.driveStatus === 'connected' && params.hasValidDriveToken;
  const hasPausedDriveOps = awaiting.some(
    (op) => op.driveSyncStatus === 'paused_auth' || op.driveSyncStatus === 'reconciliation_required'
  );
  const driveSyncExpected =
    params.hasRegisteredFileRef || driveIsConnected || pendingDrive.length > 0 || hasPausedDriveOps;

  const needsAdminAuth =
    params.isOnline &&
    !params.adminAuthenticated &&
    awaiting.length > 0 &&
    (unconfirmedServer.length > 0 || (driveSyncExpected && awaiting.length > 0));

  const needsDriveOAuth =
    params.isOnline &&
    !driveIsConnected &&
    (pendingDrive.length > 0 ||
      hasPausedDriveOps ||
      (params.hasRegisteredFileRef && awaiting.length > 0));

  const needsDriveFileReconciliation =
    driveIsConnected &&
    (reconciliationRequired.length > 0 ||
      (!params.hasRegisteredFileRef &&
        (pendingDrive.length > 0 || params.driveLocateStatus === 'not_found')));

  let summaryMessage: string | null = null;
  if (awaiting.length > 0 && (needsAdminAuth || needsDriveOAuth || needsDriveFileReconciliation)) {
    const parts: string[] = [];
    if (unconfirmedServer.length > 0) {
      parts.push(`${unconfirmedServer.length} aguardando envio ao servidor`);
    }
    if (pendingDrive.length > 0) {
      parts.push(`${pendingDrive.length} já gravada(s) no servidor aguardando Google Drive`);
    }
    const missingAuth: string[] = [];
    if (needsAdminAuth) missingAuth.push('Autorização Administrativa');
    if (needsDriveOAuth) missingAuth.push('Reconexão OAuth Google Drive');
    if (needsDriveFileReconciliation) missingAuth.push('Reconciliação do fileId no Drive');
    summaryMessage = `${awaiting.length} operação(ões) na Outbox (${parts.join(' · ')}). Pendente: ${missingAuth.join(' e ')}.`;
  }

  return {
    totalAwaiting: awaiting.length,
    unconfirmedServerCount: unconfirmedServer.length,
    pendingDriveCount: pendingDrive.length,
    reconciliationRequiredCount: reconciliationRequired.length,
    conflictOrFailedCount: conflictOrFailed.length,
    needsAdminAuth,
    needsDriveOAuth,
    needsDriveFileReconciliation,
    summaryMessage,
  };
}
