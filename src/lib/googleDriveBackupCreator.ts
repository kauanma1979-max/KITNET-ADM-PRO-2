import type { CanonicalDatasetPublic, OutboxOperation } from '../../shared/types.ts';
import {
  GOOGLE_DRIVE_SCOPE,
  googleDriveAuth,
  type GoogleDriveAuthController,
} from './googleDriveAuth.ts';
import {
  DRIVE_APP_PROPERTIES,
  DRIVE_METADATA_FIELDS_SINGLE,
  OFFICIAL_BACKUP_FILE_NAME,
  googleDriveBackupLocator,
  sanitizeLocatorText,
  validateFileOwnershipAndAppIdentity,
  type DriveBackupFileMetadata,
  type GoogleDriveBackupLocator,
  type RawDriveFile,
} from './googleDriveBackupLocator.ts';

export type DriveInitialCreateOutcome =
  | 'created_and_verified'
  | 'reused_existing'
  | 'blocked_duplicates'
  | 'blocked_inconsistent_state'
  | 'auth_required'
  | 'access_denied'
  | 'failed';

export interface DriveInitialCreateResult {
  outcome: DriveInitialCreateOutcome;
  fileId: string | null;
  officialFile: DriveBackupFileMetadata | null;
  verifiedHash: string | null;
  revision: number | null;
  recordCounts: {
    unidades: number;
    moradores: number;
    lancamentos: number;
  } | null;
  message: string;
  unregisteredCreatedFileId?: string | null;
}

interface CanonicalBackupDataPayload {
  unidades: Array<{ idUnidade?: string } & Record<string, unknown>>;
  moradores: Array<{ idMorador?: string } & Record<string, unknown>>;
  lancamentos: Array<{ idLancamento?: string } & Record<string, unknown>>;
}

interface ParsedCanonicalBackup {
  app: string;
  schemaVersion: number;
  revision: number;
  hash: string;
  data: CanonicalBackupDataPayload;
  metadata?: {
    officialBackupFileName?: string;
    recordCounts?: {
      unidades?: number;
      moradores?: number;
      lancamentos?: number;
    };
  };
}

function canonicalizeForHash(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(canonicalizeForHash);
  }
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(obj).sort()) {
      sorted[key] = canonicalizeForHash(obj[key]);
    }
    return sorted;
  }
  return value;
}

export async function computeCanonicalHashBrowser(
  data: CanonicalBackupDataPayload
): Promise<string> {
  if (!globalThis.crypto?.subtle) {
    throw new Error('Web Crypto API indisponível para verificação de hash SHA-256.');
  }
  const payload = canonicalizeForHash({
    app: 'KITNET_ADM_PRO',
    schemaVersion: 1,
    unidades: [...data.unidades].sort((a, b) =>
      String(a.idUnidade || '').localeCompare(String(b.idUnidade || ''))
    ),
    moradores: [...data.moradores].sort((a, b) =>
      String(a.idMorador || '').localeCompare(String(b.idMorador || ''))
    ),
    lancamentos: [...data.lancamentos].sort((a, b) =>
      String(a.idLancamento || '').localeCompare(String(b.idLancamento || ''))
    ),
  });
  const encoded = new TextEncoder().encode(JSON.stringify(payload));
  const digest = await globalThis.crypto.subtle.digest('SHA-256', encoded);
  const bytes = new Uint8Array(digest);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function hasUniqueIds<T extends Record<string, unknown>>(items: T[], field: keyof T): boolean {
  const seen = new Set<string>();
  for (const item of items) {
    const val = item?.[field];
    if (typeof val !== 'string' || !val.trim()) return false;
    if (seen.has(val)) return false;
    seen.add(val);
  }
  return true;
}

export async function validateLocalCanonicalBackupIntegrity(
  rawJsonContent: string,
  publicDataset: CanonicalDatasetPublic,
  outbox: OutboxOperation[]
): Promise<
  | {
      ok: true;
      parsed: ParsedCanonicalBackup;
      computedHash: string;
      counts: { unidades: number; moradores: number; lancamentos: number };
    }
  | { ok: false; reason: string }
> {
  const blockingOutbox = outbox.filter(
    (op) =>
      op.status !== 'synced' &&
      (!op.serverSynced || op.status === 'conflict' || op.status === 'failed')
  );
  if (blockingOutbox.length > 0) {
    return {
      ok: false,
      reason: `Existem ${blockingOutbox.length} operação(ões) ainda não confirmadas no servidor ou com conflito/falha na Outbox. Sincronize ou resolva a fila antes de criar o backup inicial no Google Drive.`,
    };
  }

  let parsed: ParsedCanonicalBackup;
  try {
    parsed = JSON.parse(rawJsonContent) as ParsedCanonicalBackup;
  } catch {
    return { ok: false, reason: 'O JSON canônico local não pôde ser interpretado.' };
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
    return {
      ok: false,
      reason: 'Estrutura do JSON canônico incompatível com KITNET_ADM_PRO (schemaVersion 1).',
    };
  }

  if (typeof parsed.hash !== 'string' || !/^[a-f0-9]{64}$/i.test(parsed.hash)) {
    return { ok: false, reason: 'Hash SHA-256 ausente ou inválido no JSON canônico local.' };
  }

  const counts = {
    unidades: parsed.data.unidades.length,
    moradores: parsed.data.moradores.length,
    lancamentos: parsed.data.lancamentos.length,
  };

  if (
    counts.unidades !== publicDataset.units.length ||
    counts.moradores !== publicDataset.residents.length ||
    counts.lancamentos !== publicDataset.financialTransactions.length
  ) {
    return {
      ok: false,
      reason: 'Inconsistência entre os dados em tela e a base privada do servidor. Atualize o painel antes de criar o backup.',
    };
  }

  if (
    !hasUniqueIds(parsed.data.unidades, 'idUnidade') ||
    !hasUniqueIds(parsed.data.moradores, 'idMorador') ||
    !hasUniqueIds(parsed.data.lancamentos, 'idLancamento')
  ) {
    return {
      ok: false,
      reason: 'IDs duplicados ou inválidos detectados na base local. Criação cancelada.',
    };
  }

  if (
    publicDataset.metadata.hash &&
    parsed.hash.toLowerCase() !== publicDataset.metadata.hash.toLowerCase()
  ) {
    return {
      ok: false,
      reason: 'Hash da base ativa diverge do JSON exportado pelo servidor. Atualize antes de prosseguir.',
    };
  }

  const computedHash = await computeCanonicalHashBrowser(parsed.data);
  if (computedHash.toLowerCase() !== parsed.hash.toLowerCase()) {
    return {
      ok: false,
      reason: 'Falha na verificação local do hash SHA-256 canônico. Criação abortada.',
    };
  }

  return { ok: true, parsed, computedHash, counts };
}

function buildDriveMultipartBody(canonicalJsonContent: string): {
  boundary: string;
  body: string;
} {
  const boundary = `kitnet_adm_pro_boundary_${Date.now()}_${Math.random()
    .toString(36)
    .slice(2, 10)}`;
  const metadataPart = JSON.stringify({
    name: OFFICIAL_BACKUP_FILE_NAME,
    mimeType: 'application/json',
    appProperties: {
      appId: DRIVE_APP_PROPERTIES.appId,
      backupKind: DRIVE_APP_PROPERTIES.backupKind,
    },
  });

  const body =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${metadataPart}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${canonicalJsonContent}\r\n` +
    `--${boundary}--`;

  return { boundary, body };
}

async function readSafeDriveErrorDetail(res: Response): Promise<string> {
  try {
    const json = (await res.json()) as { error?: { message?: string } };
    if (json?.error?.message) {
      return sanitizeLocatorText(json.error.message);
    }
  } catch {
    // Fallback to HTTP status text
  }
  return sanitizeLocatorText(res.statusText || `HTTP ${res.status}`);
}

export interface CreateInitialDriveBackupParams {
  publicDataset: CanonicalDatasetPublic;
  outbox: OutboxOperation[];
  getCanonicalBackupJson: () => Promise<{ fileName: string; content: string }>;
}

export interface GoogleDriveBackupCreatorDeps {
  auth?: GoogleDriveAuthController;
  locator?: GoogleDriveBackupLocator;
  fetchImpl?: typeof fetch;
}

export interface GoogleDriveBackupCreator {
  createInitialBackup: (params: CreateInitialDriveBackupParams) => Promise<DriveInitialCreateResult>;
}

export function createGoogleDriveBackupCreator(
  deps: GoogleDriveBackupCreatorDeps = {}
): GoogleDriveBackupCreator {
  const auth = deps.auth ?? googleDriveAuth;
  const locator = deps.locator ?? googleDriveBackupLocator;
  const fetchFn = deps.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));

  let isCreating = false;

  const createInitialBackup = async (
    params: CreateInitialDriveBackupParams
  ): Promise<DriveInitialCreateResult> => {
    if (isCreating) {
      return {
        outcome: 'failed',
        fileId: null,
        officialFile: null,
        verifiedHash: null,
        revision: null,
        recordCounts: null,
        message: 'Já existe uma criação inicial em andamento.',
      };
    }

    isCreating = true;
    try {
      // 1. Validate Google OAuth session & authorized account
      const initialAuthState = auth.getState();
      const initialToken = auth.getValidAccessToken();
      if (
        initialAuthState.scope !== GOOGLE_DRIVE_SCOPE ||
        initialAuthState.status !== 'connected' ||
        !initialToken ||
        !initialAuthState.accountEmail
      ) {
        return {
          outcome: 'auth_required',
          fileId: null,
          officialFile: null,
          verifiedHash: null,
          revision: null,
          recordCounts: null,
          message:
            'Conecte uma conta Google válida com escopo drive.file antes de criar o backup inicial.',
        };
      }

      // 2. Validate local public dataset & Outbox consistency before touching Drive
      if (
        !params.publicDataset ||
        !Array.isArray(params.publicDataset.units) ||
        !Array.isArray(params.publicDataset.residents) ||
        !Array.isArray(params.publicDataset.financialTransactions) ||
        params.publicDataset.units.length === 0 ||
        params.publicDataset.residents.length === 0 ||
        params.publicDataset.financialTransactions.length === 0 ||
        !/^[a-f0-9]{64}$/i.test(params.publicDataset.metadata?.hash || '')
      ) {
        return {
          outcome: 'blocked_inconsistent_state',
          fileId: null,
          officialFile: null,
          verifiedHash: null,
          revision: null,
          recordCounts: null,
          message:
            'Base local incompleta ou com hash SHA-256 ausente. Criação inicial no Drive bloqueada.',
        };
      }

      const blockingServerOrFailed = params.outbox.filter(
        (op) =>
          op.status !== 'synced' &&
          (!op.serverSynced || op.status === 'conflict' || op.status === 'failed')
      );
      if (blockingServerOrFailed.length > 0) {
        return {
          outcome: 'blocked_inconsistent_state',
          fileId: null,
          officialFile: null,
          verifiedHash: null,
          revision: null,
          recordCounts: null,
          message: `Existem ${blockingServerOrFailed.length} operação(ões) pendentes de envio ao servidor ou em conflito/falha na Outbox. Sincronize ou resolva a fila antes de criar o backup no Google Drive.`,
        };
      }

      // 3. Always run Etapa 3 deterministic locator first: reuse existing, block on duplicates
      const locateResult = await locator.locateOfficialBackup();
      if (locateResult.status === 'located' && locateResult.officialFile) {
        return {
          outcome: 'reused_existing',
          fileId: locateResult.officialFile.fileId,
          officialFile: locateResult.officialFile,
          verifiedHash: null,
          revision: null,
          recordCounts: null,
          message: `Arquivo oficial já existente no Google Drive — fileId oficial reutilizado (${locateResult.officialFile.fileId}). Nenhum arquivo foi criado ou sobrescrito.`,
        };
      }

      if (locateResult.status === 'duplicates_found') {
        return {
          outcome: 'blocked_duplicates',
          fileId: null,
          officialFile: null,
          verifiedHash: null,
          revision: null,
          recordCounts: null,
          message:
            locateResult.message ||
            'Criação bloqueada por duplicidade no Google Drive. Resolva os arquivos duplicados antes de continuar.',
        };
      }

      if (locateResult.status === 'auth_expired') {
        return {
          outcome: 'auth_required',
          fileId: null,
          officialFile: null,
          verifiedHash: null,
          revision: null,
          recordCounts: null,
          message:
            locateResult.message ||
            'Autorização Google Drive expirada. Reconecte antes de criar o backup.',
        };
      }

      if (locateResult.status === 'access_denied') {
        return {
          outcome: 'access_denied',
          fileId: null,
          officialFile: null,
          verifiedHash: null,
          revision: null,
          recordCounts: null,
          message:
            locateResult.message ||
            'Acesso negado ao validar existência do backup no Google Drive.',
        };
      }

      if (locateResult.status !== 'not_found' || !locateResult.requiresInitialCreation) {
        return {
          outcome: 'failed',
          fileId: null,
          officialFile: null,
          verifiedHash: null,
          revision: null,
          recordCounts: null,
          message:
            locateResult.message ||
            'Não foi possível confirmar a inexistência do backup no Google Drive.',
        };
      }

      // 4. Export full canonical private JSON (protected by ADMIN_PASSCODE) & verify local integrity
      const exported = await params.getCanonicalBackupJson();
      const localCheck = await validateLocalCanonicalBackupIntegrity(
        exported.content,
        params.publicDataset,
        params.outbox
      );
      if (!localCheck.ok) {
        return {
          outcome: 'blocked_inconsistent_state',
          fileId: null,
          officialFile: null,
          verifiedHash: null,
          revision: null,
          recordCounts: null,
          message: localCheck.reason,
        };
      }

      // 5. Re-validate active OAuth token right before multipart upload
      const activeAuthState = auth.getState();
      const activeToken = auth.getValidAccessToken();
      if (!activeToken || activeAuthState.status !== 'connected' || !activeAuthState.accountEmail) {
        return {
          outcome: 'auth_required',
          fileId: null,
          officialFile: null,
          verifiedHash: null,
          revision: null,
          recordCounts: null,
          message: 'Token Google Drive expirou durante a preparação. Reconecte para criar o arquivo.',
        };
      }

      // 6. Create single JSON file via POST multipart upload (never PUT/PATCH/DELETE)
      const { boundary, body } = buildDriveMultipartBody(exported.content);
      const createUrl =
        `https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart` +
        `&supportsAllDrives=false&fields=${encodeURIComponent(DRIVE_METADATA_FIELDS_SINGLE)}`;

      const createRes = await fetchFn(createUrl, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${activeToken}`,
          'Content-Type': `multipart/related; boundary=${boundary}`,
          Accept: 'application/json',
        },
        body,
      });

      if (!createRes.ok) {
        const detail = await readSafeDriveErrorDetail(createRes);
        if (createRes.status === 401) {
          auth.handleDriveHttpResponseStatus(401, detail);
          return {
            outcome: 'auth_required',
            fileId: null,
            officialFile: null,
            verifiedHash: null,
            revision: null,
            recordCounts: null,
            message:
              'Google Drive retornou HTTP 401 ao criar o arquivo. Reconecte sua conta e tente novamente.',
          };
        }
        if (createRes.status === 403) {
          return {
            outcome: 'access_denied',
            fileId: null,
            officialFile: null,
            verifiedHash: null,
            revision: null,
            recordCounts: null,
            message: `Permissão negada ao criar backup no Google Drive: ${detail}`,
          };
        }
        return {
          outcome: 'failed',
          fileId: null,
          officialFile: null,
          verifiedHash: null,
          revision: null,
          recordCounts: null,
          message: `Falha ao criar ${OFFICIAL_BACKUP_FILE_NAME} no Google Drive: ${detail}`,
        };
      }

      const createdRaw = (await createRes.json()) as RawDriveFile;
      if (!createdRaw?.id) {
        return {
          outcome: 'failed',
          fileId: null,
          officialFile: null,
          verifiedHash: null,
          revision: null,
          recordCounts: null,
          message: 'O Google Drive não retornou um fileId após a criação. fileId não registrado.',
        };
      }

      const createdFileId = createdRaw.id;

      // 7. Mandatory post-create verification BEFORE registering fileId:
      // 7a. Re-read metadata from Drive
      const metaUrl =
        `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(createdFileId)}` +
        `?fields=${encodeURIComponent(DRIVE_METADATA_FIELDS_SINGLE)}&supportsAllDrives=false`;

      const metaRes = await fetchFn(metaUrl, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${activeToken}`,
          Accept: 'application/json',
        },
      });

      if (!metaRes.ok) {
        const detail = await readSafeDriveErrorDetail(metaRes);
        if (metaRes.status === 401) {
          auth.handleDriveHttpResponseStatus(401, detail);
        }
        return {
          outcome: metaRes.status === 401 ? 'auth_required' : 'failed',
          fileId: null,
          officialFile: null,
          verifiedHash: null,
          revision: null,
          recordCounts: null,
          unregisteredCreatedFileId: createdFileId,
          message: `Arquivo criado (${createdFileId}), mas falhou na releitura de metadados (${detail}). O fileId NÃO foi registrado.`,
        };
      }

      const verifiedRawMeta = (await metaRes.json()) as RawDriveFile;
      const metaValidation = validateFileOwnershipAndAppIdentity(
        verifiedRawMeta,
        activeAuthState.accountEmail
      );
      if (!metaValidation.ok) {
        return {
          outcome: metaValidation.denied ? 'access_denied' : 'failed',
          fileId: null,
          officialFile: null,
          verifiedHash: null,
          revision: null,
          recordCounts: null,
          unregisteredCreatedFileId: createdFileId,
          message: `Falha na validação dos metadados após criação (${metaValidation.reason}). O fileId NÃO foi registrado.`,
        };
      }

      // 7b. Re-read remote JSON content & verify canonical SHA-256 hash
      const mediaUrl = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
        createdFileId
      )}?alt=media`;

      const mediaRes = await fetchFn(mediaUrl, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${activeToken}`,
          Accept: 'application/json',
        },
      });

      if (!mediaRes.ok) {
        const detail = await readSafeDriveErrorDetail(mediaRes);
        if (mediaRes.status === 401) {
          auth.handleDriveHttpResponseStatus(401, detail);
        }
        return {
          outcome: mediaRes.status === 401 ? 'auth_required' : 'failed',
          fileId: null,
          officialFile: null,
          verifiedHash: null,
          revision: null,
          recordCounts: null,
          unregisteredCreatedFileId: createdFileId,
          message: `Falha ao reler o conteúdo do backup criado no Drive (${detail}). O fileId NÃO foi registrado.`,
        };
      }

      const remoteText = await mediaRes.text();
      let remoteParsed: ParsedCanonicalBackup;
      try {
        remoteParsed = JSON.parse(remoteText) as ParsedCanonicalBackup;
      } catch {
        return {
          outcome: 'failed',
          fileId: null,
          officialFile: null,
          verifiedHash: null,
          revision: null,
          recordCounts: null,
          unregisteredCreatedFileId: createdFileId,
          message:
            'Conteúdo relido do Google Drive não é um JSON válido. O fileId NÃO foi registrado.',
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
          outcome: 'failed',
          fileId: null,
          officialFile: null,
          verifiedHash: null,
          revision: null,
          recordCounts: null,
          unregisteredCreatedFileId: createdFileId,
          message:
            'Estrutura do JSON relido no Drive está corrompida ou incompleta. O fileId NÃO foi registrado.',
        };
      }

      if (
        remoteParsed.data.unidades.length !== localCheck.counts.unidades ||
        remoteParsed.data.moradores.length !== localCheck.counts.moradores ||
        remoteParsed.data.lancamentos.length !== localCheck.counts.lancamentos ||
        remoteParsed.revision !== localCheck.parsed.revision
      ) {
        return {
          outcome: 'failed',
          fileId: null,
          officialFile: null,
          verifiedHash: null,
          revision: null,
          recordCounts: null,
          unregisteredCreatedFileId: createdFileId,
          message:
            'Contagens ou revisão do arquivo relido divergem da base local. O fileId NÃO foi registrado.',
        };
      }

      const remoteComputedHash = await computeCanonicalHashBrowser(remoteParsed.data);
      if (
        remoteComputedHash.toLowerCase() !== localCheck.computedHash.toLowerCase() ||
        String(remoteParsed.hash || '').toLowerCase() !== localCheck.computedHash.toLowerCase()
      ) {
        return {
          outcome: 'failed',
          fileId: null,
          officialFile: null,
          verifiedHash: null,
          revision: null,
          recordCounts: null,
          unregisteredCreatedFileId: createdFileId,
          message:
            'Divergência de hash SHA-256 ao confirmar o conteúdo gravado no Drive. O fileId NÃO foi registrado.',
        };
      }

      // 8. Only after full metadata + content + SHA-256 confirmation, register official fileId
      locator.registerConfirmedOfficialFile(
        metaValidation.metadata,
        activeAuthState.accountEmail
      );

      return {
        outcome: 'created_and_verified',
        fileId: metaValidation.metadata.fileId,
        officialFile: metaValidation.metadata,
        verifiedHash: remoteComputedHash,
        revision: localCheck.parsed.revision,
        recordCounts: localCheck.counts,
        message: `Backup inicial ${OFFICIAL_BACKUP_FILE_NAME} criado no Google Drive e confirmado por releitura integral (Rev. #${localCheck.parsed.revision}, ${localCheck.counts.unidades}U · ${localCheck.counts.moradores}M · ${localCheck.counts.lancamentos}F, hash ${remoteComputedHash.slice(0, 12)}…).`,
      };
    } catch (err) {
      const safeMsg = sanitizeLocatorText(
        err instanceof Error ? err.message : 'Erro inesperado ao criar backup inicial no Drive.'
      );
      return {
        outcome: 'failed',
        fileId: null,
        officialFile: null,
        verifiedHash: null,
        revision: null,
        recordCounts: null,
        message: safeMsg,
      };
    } finally {
      isCreating = false;
    }
  };

  return { createInitialBackup };
}

export const googleDriveBackupCreator = createGoogleDriveBackupCreator();
