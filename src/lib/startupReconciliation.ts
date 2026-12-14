import type { CanonicalDatasetPublic, OutboxOperation } from '../../shared/types.ts';

const SHA256_HEX_REGEX = /^[a-f0-9]{64}$/i;
const VALID_RECORD_ORIGINS = new Set(['xlsx_seed', 'app_web', 'json_restore']);

export interface DatasetIntegrityValidResult {
  ok: true;
  dataset: CanonicalDatasetPublic;
  revision: number;
  hash: string;
  counts: {
    unidades: number;
    moradores: number;
    lancamentos: number;
  };
  originLabel: string;
}

export interface DatasetIntegrityInvalidResult {
  ok: false;
  reason: string;
}

export type DatasetIntegrityCheckResult =
  | DatasetIntegrityValidResult
  | DatasetIntegrityInvalidResult;

export type StartupReconciliationAlertKind =
  | 'regression_blocked'
  | 'hash_divergence'
  | 'pending_outbox_preserved'
  | 'corrupt_source_rejected'
  | 'indexeddb_unavailable';

export interface StartupReconciliationAlert {
  kind: StartupReconciliationAlertKind;
  severity: 'warning' | 'error';
  title: string;
  message: string;
  serverRevision: number | null;
  serverHash: string | null;
  serverCounts: { unidades: number; moradores: number; lancamentos: number } | null;
  cacheRevision: number | null;
  cacheHash: string | null;
  cacheCounts: { unidades: number; moradores: number; lancamentos: number } | null;
  pendingOutboxCount: number;
  blocksAutoOverwrite: boolean;
  detectedAt: string;
}

export interface StartupReconciliationDecision {
  status: 'ok' | 'reconciliation_required' | 'no_valid_dataset';
  activeDataset: CanonicalDatasetPublic | null;
  selectedSource: 'server' | 'indexeddb_cache' | 'none';
  shouldPersistToCache: boolean;
  alert: StartupReconciliationAlert | null;
  errorMessage?: string;
}

export function validateCanonicalDatasetIntegrity(
  input: unknown,
  sourceLabel: 'servidor' | 'cache IndexedDB'
): DatasetIntegrityCheckResult {
  if (!input || typeof input !== 'object') {
    return {
      ok: false,
      reason: `Base do ${sourceLabel} inválida: objeto ausente ou malformado.`,
    };
  }

  const candidate = input as Partial<CanonicalDatasetPublic> & {
    residents?: Array<Record<string, unknown>>;
  };
  const meta = candidate.metadata;

  if (!meta || typeof meta !== 'object') {
    return {
      ok: false,
      reason: `Metadados obrigatórios ausentes na base do ${sourceLabel}.`,
    };
  }

  if (
    typeof meta.revision !== 'number' ||
    !Number.isInteger(meta.revision) ||
    meta.revision < 1
  ) {
    return {
      ok: false,
      reason: `Revisão canônica inválida na base do ${sourceLabel}.`,
    };
  }

  if (
    typeof meta.jsonVersion !== 'number' ||
    !Number.isInteger(meta.jsonVersion) ||
    meta.jsonVersion < 1
  ) {
    return {
      ok: false,
      reason: `Versão de snapshot inválida na base do ${sourceLabel}.`,
    };
  }

  if (typeof meta.hash !== 'string' || !SHA256_HEX_REGEX.test(meta.hash.trim())) {
    return {
      ok: false,
      reason: `Hash SHA-256 ausente ou com formato inválido na base do ${sourceLabel}.`,
    };
  }

  if (
    typeof meta.lastUpdatedAt !== 'string' ||
    !Number.isFinite(Date.parse(meta.lastUpdatedAt))
  ) {
    return {
      ok: false,
      reason: `Timestamp lastUpdatedAt inválido na base do ${sourceLabel}.`,
    };
  }

  if (
    typeof meta.officialBackupFileName !== 'string' ||
    !meta.officialBackupFileName.trim() ||
    typeof meta.sourceWorkbookName !== 'string' ||
    !meta.sourceWorkbookName.trim()
  ) {
    return {
      ok: false,
      reason: `Origem ou nome oficial de backup ausente nos metadados do ${sourceLabel}.`,
    };
  }

  if (
    !Array.isArray(candidate.units) ||
    !Array.isArray(candidate.residents) ||
    !Array.isArray(candidate.financialTransactions) ||
    !Array.isArray(candidate.discrepancies) ||
    !Array.isArray(candidate.snapshots)
  ) {
    return {
      ok: false,
      reason: `Coleções estruturais obrigatórias ausentes na base do ${sourceLabel}.`,
    };
  }

  if (
    candidate.units.length === 0 ||
    candidate.residents.length === 0 ||
    candidate.financialTransactions.length === 0 ||
    candidate.snapshots.length === 0
  ) {
    return {
      ok: false,
      reason: `Base do ${sourceLabel} apresenta coleção vazia inconsistente.`,
    };
  }

  const unitIds = new Set<string>();
  for (const unit of candidate.units) {
    if (
      !unit ||
      typeof unit.idUnidade !== 'string' ||
      !unit.idUnidade.trim() ||
      typeof unit.numeroKitnet !== 'number' ||
      !Number.isFinite(unit.numeroKitnet) ||
      typeof unit.valorAluguel !== 'number' ||
      !Number.isFinite(unit.valorAluguel) ||
      !VALID_RECORD_ORIGINS.has(String(unit.origemRegistro || ''))
    ) {
      return {
        ok: false,
        reason: `Registro de unidade inválido ou origem não reconhecida na base do ${sourceLabel}.`,
      };
    }
    if (unitIds.has(unit.idUnidade)) {
      return {
        ok: false,
        reason: `ID de unidade duplicado (${unit.idUnidade}) na base do ${sourceLabel}.`,
      };
    }
    unitIds.add(unit.idUnidade);
  }

  const residentIds = new Set<string>();
  for (const resident of candidate.residents) {
    if (!resident || typeof resident.idMorador !== 'string' || !resident.idMorador.trim()) {
      return {
        ok: false,
        reason: `Registro de morador sem idMorador válido na base do ${sourceLabel}.`,
      };
    }
    if ('cpf' in resident && typeof resident.cpf === 'string' && resident.cpf.trim() !== '') {
      return {
        ok: false,
        reason: `Violação de camada pública: CPF não mascarado detectado na base do ${sourceLabel}.`,
      };
    }
    if (
      typeof resident.nome !== 'string' ||
      !resident.nome.trim() ||
      typeof resident.cpfMasked !== 'string' ||
      !resident.cpfMasked.includes('*') ||
      !VALID_RECORD_ORIGINS.has(String(resident.origemRegistro || ''))
    ) {
      return {
        ok: false,
        reason: `Dados cadastrais ou origem de morador inválidos na base do ${sourceLabel}.`,
      };
    }
    if (resident.idUnidade !== null && !unitIds.has(String(resident.idUnidade))) {
      return {
        ok: false,
        reason: `Vínculo morador-unidade inconsistente (${resident.idMorador}) na base do ${sourceLabel}.`,
      };
    }
    if (residentIds.has(resident.idMorador)) {
      return {
        ok: false,
        reason: `ID de morador duplicado (${resident.idMorador}) na base do ${sourceLabel}.`,
      };
    }
    residentIds.add(resident.idMorador);
  }

  const txIds = new Set<string>();
  for (const tx of candidate.financialTransactions) {
    if (
      !tx ||
      typeof tx.idLancamento !== 'string' ||
      !tx.idLancamento.trim() ||
      !VALID_RECORD_ORIGINS.has(String(tx.origemRegistro || ''))
    ) {
      return {
        ok: false,
        reason: `Lançamento financeiro inválido ou sem origem reconhecida na base do ${sourceLabel}.`,
      };
    }
    if (txIds.has(tx.idLancamento)) {
      return {
        ok: false,
        reason: `ID de lançamento duplicado (${tx.idLancamento}) na base do ${sourceLabel}.`,
      };
    }
    txIds.add(tx.idLancamento);
  }

  return {
    ok: true,
    dataset: candidate as CanonicalDatasetPublic,
    revision: meta.revision,
    hash: meta.hash.trim().toLowerCase(),
    counts: {
      unidades: candidate.units.length,
      moradores: candidate.residents.length,
      lancamentos: candidate.financialTransactions.length,
    },
    originLabel: `${meta.storageMode || 'server_private_json'} · ${meta.sourceWorkbookName}`,
  };
}

export function reconcileStartupDatasets(params: {
  remote: unknown;
  cached: unknown;
  outbox: OutboxOperation[];
  isOnline: boolean;
  indexedDbFailed: boolean;
  indexedDbErrorDetail?: string;
}): StartupReconciliationDecision {
  const detectedAt = new Date().toISOString();
  const unsyncedOutbox = params.outbox.filter((op) => op.status !== 'synced');
  const unconfirmedServerOps = unsyncedOutbox.filter((op) => !op.serverSynced);

  const remoteCheck =
    params.remote !== null && params.remote !== undefined
      ? validateCanonicalDatasetIntegrity(params.remote, 'servidor')
      : null;

  const cachedCheck =
    params.cached !== null && params.cached !== undefined
      ? validateCanonicalDatasetIntegrity(params.cached, 'cache IndexedDB')
      : null;

  // Case 1: Remote payload missing (offline/network error) or failed integrity checks
  if (!remoteCheck || !remoteCheck.ok) {
    if (cachedCheck && cachedCheck.ok) {
      const alert: StartupReconciliationAlert | null =
        remoteCheck && !remoteCheck.ok
          ? {
              kind: 'corrupt_source_rejected',
              severity: 'error',
              title: 'Base retornada pelo servidor falhou na validação de integridade',
              message: `${remoteCheck.reason} A base íntegra do cache local (Rev. #${cachedCheck.revision}) foi preservada sem sobrescrita.`,
              serverRevision: null,
              serverHash: null,
              serverCounts: null,
              cacheRevision: cachedCheck.revision,
              cacheHash: cachedCheck.hash,
              cacheCounts: cachedCheck.counts,
              pendingOutboxCount: unsyncedOutbox.length,
              blocksAutoOverwrite: true,
              detectedAt,
            }
          : null;

      return {
        status: alert ? 'reconciliation_required' : 'ok',
        activeDataset: cachedCheck.dataset,
        selectedSource: 'indexeddb_cache',
        shouldPersistToCache: false,
        alert,
      };
    }

    return {
      status: 'no_valid_dataset',
      activeDataset: null,
      selectedSource: 'none',
      shouldPersistToCache: false,
      alert: null,
      errorMessage:
        (remoteCheck && !remoteCheck.ok ? remoteCheck.reason : null) ||
        (cachedCheck && !cachedCheck.ok ? cachedCheck.reason : null) ||
        'Nenhuma base canônica válida disponível no servidor ou no cache local.',
    };
  }

  // Case 2: Remote is valid, cached is missing or corrupted (even if tampered with higher revision)
  if (!cachedCheck || !cachedCheck.ok) {
    let alert: StartupReconciliationAlert | null = null;
    if (cachedCheck && !cachedCheck.ok) {
      alert = {
        kind: 'corrupt_source_rejected',
        severity: 'warning',
        title: 'Cache local rejeitado por falha de integridade/consistência',
        message: `${cachedCheck.reason} O carregamento utilizou a base validada do servidor (Rev. #${remoteCheck.revision}).`,
        serverRevision: remoteCheck.revision,
        serverHash: remoteCheck.hash,
        serverCounts: remoteCheck.counts,
        cacheRevision: null,
        cacheHash: null,
        cacheCounts: null,
        pendingOutboxCount: unsyncedOutbox.length,
        blocksAutoOverwrite: false,
        detectedAt,
      };
    } else if (params.indexedDbFailed) {
      alert = {
        kind: 'indexeddb_unavailable',
        severity: 'warning',
        title: 'Armazenamento offline IndexedDB indisponível nesta sessão',
        message: `${
          params.indexedDbErrorDetail ||
          'Não foi possível acessar o IndexedDB local.'
        } A aplicação carregou com segurança a base validada do servidor (Rev. #${remoteCheck.revision}) sem novas tentativas automáticas de leitura local.`,
        serverRevision: remoteCheck.revision,
        serverHash: remoteCheck.hash,
        serverCounts: remoteCheck.counts,
        cacheRevision: null,
        cacheHash: null,
        cacheCounts: null,
        pendingOutboxCount: unsyncedOutbox.length,
        blocksAutoOverwrite: false,
        detectedAt,
      };
    }

    return {
      status: alert && alert.severity === 'error' ? 'reconciliation_required' : 'ok',
      activeDataset: remoteCheck.dataset,
      selectedSource: 'server',
      shouldPersistToCache: !params.indexedDbFailed,
      alert,
    };
  }

  // Case 3: Both remote and cached passed full integrity & origin checks
  if (cachedCheck.revision > remoteCheck.revision) {
    return {
      status: 'reconciliation_required',
      activeDataset: cachedCheck.dataset,
      selectedSource: 'indexeddb_cache',
      shouldPersistToCache: false,
      alert: {
        kind: 'regression_blocked',
        severity: 'error',
        title: 'Regressão de revisão bloqueada na inicialização',
        message: `O servidor retornou Rev. #${remoteCheck.revision} (${remoteCheck.counts.lancamentos} lançamentos), enquanto o cache local validado está na Rev. #${cachedCheck.revision} (${cachedCheck.counts.lancamentos} lançamentos). A sobrescrita automática do cache foi bloqueada para reconciliação segura.`,
        serverRevision: remoteCheck.revision,
        serverHash: remoteCheck.hash,
        serverCounts: remoteCheck.counts,
        cacheRevision: cachedCheck.revision,
        cacheHash: cachedCheck.hash,
        cacheCounts: cachedCheck.counts,
        pendingOutboxCount: unsyncedOutbox.length,
        blocksAutoOverwrite: true,
        detectedAt,
      },
    };
  }

  if (unconfirmedServerOps.length > 0) {
    return {
      status: 'reconciliation_required',
      activeDataset: cachedCheck.dataset,
      selectedSource: 'indexeddb_cache',
      shouldPersistToCache: false,
      alert: {
        kind: 'pending_outbox_preserved',
        severity: 'warning',
        title: 'Base local preservada devido a alterações pendentes na Outbox',
        message: `Existem ${unconfirmedServerOps.length} operação(ões) pendente(s) de confirmação no servidor. O estado local (Rev. #${cachedCheck.revision}) foi preservado contra sobrescrita pelo servidor (Rev. #${remoteCheck.revision}).`,
        serverRevision: remoteCheck.revision,
        serverHash: remoteCheck.hash,
        serverCounts: remoteCheck.counts,
        cacheRevision: cachedCheck.revision,
        cacheHash: cachedCheck.hash,
        cacheCounts: cachedCheck.counts,
        pendingOutboxCount: unsyncedOutbox.length,
        blocksAutoOverwrite: true,
        detectedAt,
      },
    };
  }

  if (
    remoteCheck.revision === cachedCheck.revision &&
    remoteCheck.hash !== cachedCheck.hash
  ) {
    return {
      status: 'reconciliation_required',
      activeDataset: cachedCheck.dataset,
      selectedSource: 'indexeddb_cache',
      shouldPersistToCache: false,
      alert: {
        kind: 'hash_divergence',
        severity: 'error',
        title: 'Divergência de hash SHA-256 na mesma revisão',
        message: `Servidor (Rev. #${remoteCheck.revision}) e cache local (Rev. #${cachedCheck.revision}) possuem a mesma revisão, mas hashes SHA-256 diferentes. A sobrescrita automática foi bloqueada para reconciliação.`,
        serverRevision: remoteCheck.revision,
        serverHash: remoteCheck.hash,
        serverCounts: remoteCheck.counts,
        cacheRevision: cachedCheck.revision,
        cacheHash: cachedCheck.hash,
        cacheCounts: cachedCheck.counts,
        pendingOutboxCount: unsyncedOutbox.length,
        blocksAutoOverwrite: true,
        detectedAt,
      },
    };
  }

  return {
    status: 'ok',
    activeDataset: remoteCheck.dataset,
    selectedSource: 'server',
    shouldPersistToCache:
      !params.indexedDbFailed &&
      (remoteCheck.revision > cachedCheck.revision ||
        remoteCheck.hash !== cachedCheck.hash),
    alert: null,
  };
}
