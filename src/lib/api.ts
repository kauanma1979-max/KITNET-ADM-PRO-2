import type { AppSettings, CanonicalDatasetPublic, OutboxOperation } from '../../shared/types.ts';
import {
  OutboxHttpError,
  classifyHttpStatusToErrorKind,
  sanitizeOutboxText,
} from './outbox.ts';

// Strictly in-memory token (never stored in localStorage or sessionStorage)
let inMemoryToken: string | null = null;
let simulatedOffline = false;
const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;

export function setAuthToken(token: string | null): void {
  inMemoryToken = token;
}

export function getAuthToken(): string | null {
  return inMemoryToken;
}

export function setSimulatedOffline(offline: boolean): void {
  simulatedOffline = offline;
}

export function isSimulatedOffline(): boolean {
  return simulatedOffline;
}

export function isNetworkAvailable(): boolean {
  return !simulatedOffline && (typeof navigator === 'undefined' ? true : navigator.onLine);
}

async function apiFetch<T>(url: string, options: RequestInit = {}): Promise<T> {
  if (!isNetworkAvailable()) {
    throw new OutboxHttpError('Conexão indisponível no momento.', 0, 'transient');
  }

  const headers = new Headers(options.headers || {});
  if (!headers.has('Content-Type') && options.body) {
    headers.set('Content-Type', 'application/json');
  }
  if (inMemoryToken) {
    headers.set('Authorization', `Bearer ${inMemoryToken}`);
  }

  const controller = new AbortController();
  const externalSignal = options.signal;
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', () => controller.abort(), { once: true });
    }
  }
  const timeoutId = globalThis.setTimeout(() => controller.abort(), DEFAULT_REQUEST_TIMEOUT_MS);

  let res: Response;
  try {
    res = await fetch(url, { ...options, headers, signal: controller.signal });
  } catch (err) {
    if (err instanceof Error && err.name === 'AbortError') {
      throw new OutboxHttpError(
        'Tempo limite excedido (timeout) na comunicação com o servidor.',
        408,
        'transient'
      );
    }
    throw new OutboxHttpError(
      err instanceof Error ? sanitizeOutboxText(err.message) : 'Falha de rede.',
      0,
      'transient'
    );
  } finally {
    globalThis.clearTimeout(timeoutId);
  }

  const contentType = res.headers.get('content-type') || '';

  if (!res.ok) {
    let message = `Erro HTTP ${res.status}`;
    if (contentType.includes('application/json')) {
      try {
        const body = (await res.json()) as { error?: string };
        if (body.error) message = body.error;
      } catch {
        // Keep HTTP status message when response body is invalid JSON
      }
    }
    const safeMsg = sanitizeOutboxText(message);
    if (res.status === 401) {
      if (url.startsWith('/api/auth/')) {
        throw new OutboxHttpError(safeMsg, 401, 'auth');
      }
      inMemoryToken = null;
      throw new OutboxHttpError(`AUTH_EXPIRED:${safeMsg}`, 401, 'auth');
    }
    throw new OutboxHttpError(safeMsg, res.status, classifyHttpStatusToErrorKind(res.status));
  }

  return (await res.json()) as T;
}

export async function fetchAuthStatus(): Promise<{
  configured: boolean;
  source: 'env' | 'claimed' | 'unconfigured';
}> {
  return apiFetch('/api/auth/status');
}

export async function setupAdminPassword(password: string): Promise<{ token: string }> {
  const data = await apiFetch<{ token: string }>('/api/auth/setup', {
    method: 'POST',
    body: JSON.stringify({ password }),
  });
  setAuthToken(data.token);
  return data;
}

export async function loginAdmin(password: string): Promise<{ token: string }> {
  const data = await apiFetch<{ token: string }>('/api/auth/login', {
    method: 'POST',
    body: JSON.stringify({ password }),
  });
  setAuthToken(data.token);
  return data;
}

export async function fetchDataset(): Promise<CanonicalDatasetPublic> {
  return apiFetch<CanonicalDatasetPublic>('/api/data');
}

export async function revealResidentCpf(
  idMorador: string,
  password: string
): Promise<{ idMorador: string; cpf: string }> {
  return apiFetch(`/api/residents/${encodeURIComponent(idMorador)}/reveal-cpf`, {
    method: 'POST',
    body: JSON.stringify({ password }),
  });
}

export async function dispatchOutboxOperation(op: OutboxOperation): Promise<unknown> {
  const headers: Record<string, string> = {
    'X-Idempotency-Key': op.idempotencyKey,
    'X-Change-Id': op.changeId || op.operationId,
  };
  if (op.baseHash) {
    headers['X-Base-Hash'] = op.baseHash;
  }

  if (op.entityType === 'unit') {
    if (op.action === 'create') {
      return apiFetch('/api/units', {
        method: 'POST',
        headers,
        body: JSON.stringify({ ...op.payload, idempotencyKey: op.idempotencyKey }),
      });
    }
    if (op.action === 'update' && op.entityId) {
      return apiFetch(`/api/units/${encodeURIComponent(op.entityId)}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify(op.payload),
      });
    }
  }

  if (op.entityType === 'resident') {
    if (op.action === 'create') {
      return apiFetch('/api/residents', {
        method: 'POST',
        headers,
        body: JSON.stringify({ ...op.payload, idempotencyKey: op.idempotencyKey }),
      });
    }
    if (op.action === 'update' && op.entityId) {
      return apiFetch(`/api/residents/${encodeURIComponent(op.entityId)}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify(op.payload),
      });
    }
  }

  if (op.entityType === 'transaction') {
    if (op.action === 'create') {
      return apiFetch('/api/transactions', {
        method: 'POST',
        headers,
        body: JSON.stringify({ ...op.payload, idempotencyKey: op.idempotencyKey }),
      });
    }
    if (op.action === 'update' && op.entityId) {
      return apiFetch(`/api/transactions/${encodeURIComponent(op.entityId)}`, {
        method: 'PATCH',
        headers,
        body: JSON.stringify(op.payload),
      });
    }
    if (op.action === 'delete' && op.entityId) {
      return apiFetch(`/api/transactions/${encodeURIComponent(op.entityId)}`, {
        method: 'DELETE',
        headers,
      });
    }
  }

  if (op.entityType === 'discrepancy' && op.action === 'resolve' && op.entityId) {
    return apiFetch(`/api/discrepancies/${encodeURIComponent(op.entityId)}/resolve`, {
      method: 'POST',
      headers,
      body: JSON.stringify(op.payload),
    });
  }

  if (op.entityType === 'settings' && op.action === 'update') {
    return apiFetch('/api/settings', {
      method: 'PATCH',
      headers,
      body: JSON.stringify(op.payload),
    });
  }

  throw new Error(`Operação desconhecida na outbox: ${op.entityType}/${op.action}`);
}

export async function requestManualSnapshot(reason: string): Promise<CanonicalDatasetPublic> {
  return apiFetch('/api/backup/snapshot', {
    method: 'POST',
    body: JSON.stringify({ reason }),
  });
}

export async function downloadPrivateJsonBackup(): Promise<{ fileName: string; content: string }> {
  if (!isNetworkAvailable()) {
    throw new Error('Conecte-se ao servidor para exportar o backup completo com CPFs.');
  }
  const headers: Record<string, string> = {};
  if (inMemoryToken) {
    headers.Authorization = `Bearer ${inMemoryToken}`;
  }
  const res = await fetch('/api/backup/export', { headers });
  if (!res.ok) {
    let message = `Falha ao exportar backup JSON (HTTP ${res.status}).`;
    const contentType = res.headers.get('content-type') || '';
    if (contentType.includes('application/json')) {
      try {
        const body = (await res.json()) as { error?: string };
        if (body.error) message = body.error;
      } catch {
        // Keep status message
      }
    }
    const safeMsg = sanitizeOutboxText(message);
    if (res.status === 401) {
      inMemoryToken = null;
      throw new OutboxHttpError(`AUTH_EXPIRED:${safeMsg}`, 401, 'auth');
    }
    throw new OutboxHttpError(safeMsg, res.status, classifyHttpStatusToErrorKind(res.status));
  }
  const disposition = res.headers.get('Content-Disposition') || '';
  const match = /filename="([^"]+)"/.exec(disposition);
  const fileName = match ? match[1] : 'KITNET_ADM_PRO_BACKUP.json';
  const content = await res.text();
  return { fileName, content };
}

export async function restorePrivateJsonBackup(
  parsedJson: unknown,
  options?: {
    confirmRegression?: boolean;
    adminPassword?: string;
    regressionReason?: string;
  }
): Promise<CanonicalDatasetPublic> {
  const bodyPayload = options?.confirmRegression
    ? {
        backup: parsedJson,
        confirmRegression: true,
        adminPassword: options.adminPassword || '',
        regressionReason: options.regressionReason || '',
      }
    : parsedJson;
  return apiFetch('/api/backup/restore', {
    method: 'POST',
    body: JSON.stringify(bodyPayload),
  });
}

export async function saveSettingsDirect(patch: Partial<AppSettings>): Promise<{ settings: AppSettings }> {
  return apiFetch('/api/settings', {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}
