import type { CanonicalDatasetPublic, OutboxOperation } from '../../shared/types.ts';

const DB_NAME = 'kitnet_adm_pro_db';
const DB_VERSION = 1;
const STORE_STATE = 'state';
const STORE_OUTBOX = 'outbox';

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB indisponível neste navegador/contexto.'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE_STATE)) {
        db.createObjectStore(STORE_STATE, { keyPath: 'key' });
      }
      if (!db.objectStoreNames.contains(STORE_OUTBOX)) {
        const outbox = db.createObjectStore(STORE_OUTBOX, { keyPath: 'operationId' });
        outbox.createIndex('sequence', 'sequence', { unique: false });
        outbox.createIndex('status', 'status', { unique: false });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error || new Error('Falha ao abrir IndexedDB local.'));
  });
}

export async function saveCachedDataset(dataset: CanonicalDatasetPublic): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_STATE, 'readwrite');
    tx.objectStore(STORE_STATE).put({
      key: 'canonical_dataset',
      dataset,
      savedAt: new Date().toISOString(),
    });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function loadCachedDataset(): Promise<{
  dataset: CanonicalDatasetPublic;
  savedAt: string;
} | null> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_STATE, 'readonly');
    const req = tx.objectStore(STORE_STATE).get('canonical_dataset');
    req.onsuccess = () => {
      const result = req.result as { dataset: CanonicalDatasetPublic; savedAt: string } | undefined;
      resolve(result ? { dataset: result.dataset, savedAt: result.savedAt } : null);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function clearCachedDataset(): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_STATE, 'readwrite');
    tx.objectStore(STORE_STATE).delete('canonical_dataset');
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function saveServerBaselineDataset(dataset: CanonicalDatasetPublic): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_STATE, 'readwrite');
    tx.objectStore(STORE_STATE).put({
      key: 'server_baseline_dataset',
      dataset,
      savedAt: new Date().toISOString(),
    });
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function loadServerBaselineDataset(): Promise<{
  dataset: CanonicalDatasetPublic;
  savedAt: string;
} | null> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_STATE, 'readonly');
    const req = tx.objectStore(STORE_STATE).get('server_baseline_dataset');
    req.onsuccess = () => {
      const result = req.result as { dataset: CanonicalDatasetPublic; savedAt: string } | undefined;
      resolve(result ? { dataset: result.dataset, savedAt: result.savedAt } : null);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function enqueueOutboxOperation(op: OutboxOperation): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_OUTBOX, 'readwrite');
    tx.objectStore(STORE_OUTBOX).put(op);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function listOutboxOperations(): Promise<OutboxOperation[]> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_OUTBOX, 'readonly');
    const req = tx.objectStore(STORE_OUTBOX).getAll();
    req.onsuccess = () => {
      const items = (req.result as OutboxOperation[]) || [];
      items.sort((a, b) => a.sequence - b.sequence);
      resolve(items);
    };
    req.onerror = () => reject(req.error);
  });
}

export async function updateOutboxOperation(op: OutboxOperation): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_OUTBOX, 'readwrite');
    tx.objectStore(STORE_OUTBOX).put(op);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function removeOutboxOperation(operationId: string): Promise<void> {
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_OUTBOX, 'readwrite');
    tx.objectStore(STORE_OUTBOX).delete(operationId);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

export async function clearSyncedOutbox(): Promise<void> {
  const items = await listOutboxOperations();
  const db = await openDb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction(STORE_OUTBOX, 'readwrite');
    const store = tx.objectStore(STORE_OUTBOX);
    for (const item of items) {
      if (item.status === 'synced') {
        store.delete(item.operationId);
      }
    }
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}
