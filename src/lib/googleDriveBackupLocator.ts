import {
  GOOGLE_DRIVE_SCOPE,
  googleDriveAuth,
  type GoogleDriveAuthController,
} from './googleDriveAuth.ts';

export const OFFICIAL_BACKUP_FILE_NAME = 'KITNET_ADM_PRO_BACKUP.json';

export const DRIVE_APP_PROPERTIES = {
  appId: 'kitnet-adm-pro',
  backupKind: 'official_canonical_json',
} as const;

export const DRIVE_METADATA_FIELDS_LIST =
  'files(id,name,mimeType,modifiedTime,version,md5Checksum,headRevisionId,trashed,ownedByMe,appProperties,owners(emailAddress,me,displayName),capabilities(canEdit))';

export const DRIVE_METADATA_FIELDS_SINGLE =
  'id,name,mimeType,modifiedTime,version,md5Checksum,headRevisionId,trashed,ownedByMe,appProperties,owners(emailAddress,me,displayName),capabilities(canEdit)';

const REGISTERED_FILE_STORAGE_KEY = 'kitnet_adm_pro_official_drive_file_ref_v1';

export interface DriveBackupFileMetadata {
  fileId: string;
  name: string;
  mimeType: string;
  modifiedTime: string | null;
  version: string | null;
  md5Checksum: string | null;
  headRevisionId: string | null;
  appProperties: Record<string, string>;
  ownershipVerified: boolean;
  canEdit: boolean;
}

export interface RegisteredDriveFileRef {
  fileId: string;
  name: string;
  accountEmail: string | null;
  registeredAt: string;
}

export type DriveBackupLocateStatus =
  | 'idle'
  | 'searching'
  | 'located'
  | 'not_found'
  | 'duplicates_found'
  | 'auth_expired'
  | 'access_denied'
  | 'error';

export interface DriveBackupLocateState {
  status: DriveBackupLocateStatus;
  officialFile: DriveBackupFileMetadata | null;
  registeredFileRef: RegisteredDriveFileRef | null;
  duplicates: DriveBackupFileMetadata[];
  reusedRegisteredFileId: boolean;
  requiresInitialCreation: boolean;
  lastCheckedAt: string | null;
  message: string | null;
}

export interface StorageLike {
  getItem: (key: string) => string | null;
  setItem: (key: string, value: string) => void;
  removeItem: (key: string) => void;
}

interface RawDriveOwner {
  emailAddress?: string;
  me?: boolean;
  displayName?: string;
}

export interface RawDriveFile {
  id?: string;
  name?: string;
  mimeType?: string;
  modifiedTime?: string;
  version?: string | number;
  md5Checksum?: string;
  headRevisionId?: string;
  trashed?: boolean;
  ownedByMe?: boolean;
  appProperties?: Record<string, string>;
  owners?: RawDriveOwner[];
  capabilities?: { canEdit?: boolean };
}

interface RawDriveListResponse {
  files?: RawDriveFile[];
  error?: { code?: number; message?: string };
}

function getDefaultStorage(): StorageLike | null {
  if (typeof window === 'undefined' || !window.localStorage) return null;
  return window.localStorage;
}

export function sanitizeLocatorText(raw: string): string {
  return raw
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/\bya29\.[A-Za-z0-9._-]+\b/g, '[TOKEN_REDACTED]')
    .replace(
      /(password|passcode|token|secret|authorization|access_token|refresh_token)\s*[:=]\s*(?!Bearer\b)["']?[^\s"',}]+["']?/gi,
      '$1=[REDACTED]'
    )
    .replace(/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, '***.***.***-**');
}

export function buildOfficialBackupDriveQuery(): string {
  const escapedName = OFFICIAL_BACKUP_FILE_NAME.replace(/'/g, "\\'");
  return [
    `name = '${escapedName}'`,
    'trashed = false',
    `appProperties has { key='appId' and value='${DRIVE_APP_PROPERTIES.appId}' }`,
    `appProperties has { key='backupKind' and value='${DRIVE_APP_PROPERTIES.backupKind}' }`,
  ].join(' and ');
}

export function validateFileOwnershipAndAppIdentity(
  raw: RawDriveFile,
  authorizedEmail: string | null
): { ok: true; metadata: DriveBackupFileMetadata } | { ok: false; reason: string; denied?: boolean } {
  if (!raw.id || !raw.name) {
    return { ok: false, reason: 'Metadados incompletos retornados pelo Google Drive.' };
  }
  if (raw.trashed) {
    return { ok: false, reason: 'O arquivo localizado está na lixeira do Google Drive.' };
  }
  if (raw.name !== OFFICIAL_BACKUP_FILE_NAME) {
    return {
      ok: false,
      reason: `Nome divergente: esperado ${OFFICIAL_BACKUP_FILE_NAME}, recebido ${raw.name}.`,
    };
  }
  const props = raw.appProperties || {};
  if (
    props.appId !== DRIVE_APP_PROPERTIES.appId ||
    props.backupKind !== DRIVE_APP_PROPERTIES.backupKind
  ) {
    return {
      ok: false,
      denied: true,
      reason: 'O arquivo não possui as appProperties oficiais do aplicativo KITNET ADM PRÓ.',
    };
  }

  if (raw.mimeType && raw.mimeType !== 'application/json') {
    return {
      ok: false,
      reason: `Tipo MIME inválido (${raw.mimeType}). Esperado application/json.`,
    };
  }

  if (raw.ownedByMe === false) {
    return {
      ok: false,
      denied: true,
      reason: 'Propriedade do arquivo negada (ownedByMe=false) para a conta Google autorizada.',
    };
  }

  const normalizedEmail = authorizedEmail?.trim().toLowerCase() || null;
  const hasOwnersList = Array.isArray(raw.owners) && raw.owners.length > 0;
  const ownerMatches = hasOwnersList
    ? raw.owners!.some(
        (owner) =>
          owner.me === true ||
          (normalizedEmail !== null &&
            typeof owner.emailAddress === 'string' &&
            owner.emailAddress.trim().toLowerCase() === normalizedEmail)
      )
    : false;

  if (hasOwnersList && !ownerMatches) {
    return {
      ok: false,
      denied: true,
      reason: 'Propriedade do arquivo não pertence à conta Google autorizada nesta sessão.',
    };
  }

  const ownershipVerified = raw.ownedByMe === true || ownerMatches;
  if (!ownershipVerified) {
    return {
      ok: false,
      denied: true,
      reason: 'Não foi possível confirmar a propriedade do arquivo para a conta Google conectada.',
    };
  }

  const canEdit = raw.capabilities?.canEdit !== false;
  if (!canEdit) {
    return {
      ok: false,
      denied: true,
      reason: 'A conta Google conectada não possui autorização de edição neste arquivo.',
    };
  }

  return {
    ok: true,
    metadata: {
      fileId: raw.id,
      name: raw.name,
      mimeType: raw.mimeType || 'application/json',
      modifiedTime: raw.modifiedTime ?? null,
      version: raw.version !== undefined && raw.version !== null ? String(raw.version) : null,
      md5Checksum: raw.md5Checksum ?? null,
      headRevisionId: raw.headRevisionId ?? null,
      appProperties: { ...props },
      ownershipVerified,
      canEdit,
    },
  };
}

export interface GoogleDriveBackupLocatorDeps {
  auth?: GoogleDriveAuthController;
  fetchImpl?: typeof fetch;
  storage?: StorageLike | null;
}

export interface GoogleDriveBackupLocator {
  getState: () => DriveBackupLocateState;
  subscribe: (listener: (state: DriveBackupLocateState) => void) => () => void;
  getRegisteredFileRef: () => RegisteredDriveFileRef | null;
  clearRegisteredFileRef: () => void;
  locateOfficialBackup: (options?: { bypassRegisteredProbe?: boolean }) => Promise<DriveBackupLocateState>;
  selectOfficialDuplicate: (fileId: string) => Promise<DriveBackupLocateState>;
  registerConfirmedOfficialFile: (
    metadata: DriveBackupFileMetadata,
    accountEmail: string | null
  ) => DriveBackupLocateState;
  resetOnDisconnect: () => void;
}

export function createGoogleDriveBackupLocator(
  deps: GoogleDriveBackupLocatorDeps = {}
): GoogleDriveBackupLocator {
  const auth = deps.auth ?? googleDriveAuth;
  const fetchFn = deps.fetchImpl ?? ((...args: Parameters<typeof fetch>) => fetch(...args));
  const storage = deps.storage === undefined ? getDefaultStorage() : deps.storage;

  const loadStoredRef = (): RegisteredDriveFileRef | null => {
    if (!storage) return null;
    try {
      const raw = storage.getItem(REGISTERED_FILE_STORAGE_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw) as Partial<RegisteredDriveFileRef>;
      if (!parsed || typeof parsed.fileId !== 'string' || !parsed.fileId.trim()) {
        return null;
      }
      return {
        fileId: parsed.fileId.trim(),
        name: parsed.name || OFFICIAL_BACKUP_FILE_NAME,
        accountEmail: parsed.accountEmail ?? null,
        registeredAt: parsed.registeredAt || new Date().toISOString(),
      };
    } catch {
      return null;
    }
  };

  const persistRef = (ref: RegisteredDriveFileRef | null) => {
    state.registeredFileRef = ref;
    if (!storage) return;
    try {
      if (!ref) {
        storage.removeItem(REGISTERED_FILE_STORAGE_KEY);
      } else {
        storage.setItem(REGISTERED_FILE_STORAGE_KEY, JSON.stringify(ref));
      }
    } catch {
      // Non-fatal if storage quota unavailable
    }
  };

  const state: DriveBackupLocateState = {
    status: 'idle',
    officialFile: null,
    registeredFileRef: loadStoredRef(),
    duplicates: [],
    reusedRegisteredFileId: false,
    requiresInitialCreation: false,
    lastCheckedAt: null,
    message: null,
  };

  const listeners = new Set<(snapshot: DriveBackupLocateState) => void>();

  const getState = (): DriveBackupLocateState => ({
    ...state,
    officialFile: state.officialFile ? { ...state.officialFile } : null,
    registeredFileRef: state.registeredFileRef ? { ...state.registeredFileRef } : null,
    duplicates: state.duplicates.map((d) => ({ ...d })),
  });

  const emit = () => {
    const snap = getState();
    for (const listener of listeners) {
      listener(snap);
    }
  };

  const subscribe = (listener: (snapshot: DriveBackupLocateState) => void): (() => void) => {
    listeners.add(listener);
    listener(getState());
    return () => {
      listeners.delete(listener);
    };
  };

  const requireValidDriveSession = ():
    | { ok: true; accessToken: string; accountEmail: string | null }
    | { ok: false; nextState: DriveBackupLocateState } => {
    const authState = auth.getState();
    const accessToken = auth.getValidAccessToken();
    if (authState.scope !== GOOGLE_DRIVE_SCOPE) {
      const next: DriveBackupLocateState = {
        ...state,
        status: 'access_denied',
        officialFile: null,
        duplicates: [],
        reusedRegisteredFileId: false,
        requiresInitialCreation: false,
        lastCheckedAt: new Date().toISOString(),
        message: 'Escopo Google Drive inválido. Exigido exclusivamente drive.file.',
      };
      Object.assign(state, next);
      emit();
      return { ok: false, nextState: getState() };
    }

    if (!accessToken || authState.status !== 'connected') {
      const expired = authState.status === 'expired' || authState.status === 'paused_401';
      Object.assign(state, {
        status: 'auth_expired',
        officialFile: null,
        duplicates: [],
        reusedRegisteredFileId: false,
        requiresInitialCreation: false,
        lastCheckedAt: new Date().toISOString(),
        message: expired
          ? 'Autorização do Google Drive expirada ou pausada. Reconecte para localizar o backup.'
          : 'Conecte sua conta Google Drive (escopo drive.file) antes de localizar o arquivo oficial.',
      });
      emit();
      return { ok: false, nextState: getState() };
    }

    return { ok: true, accessToken, accountEmail: authState.accountEmail };
  };

  const fetchDriveMetadataGet = async (
    url: string,
    accessToken: string
  ): Promise<Response> => {
    return fetchFn(url, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: 'application/json',
      },
    });
  };

  const handleHttpErrorResponse = async (
    res: Response,
    fallbackMessage: string
  ): Promise<DriveBackupLocateState> => {
    let rawDetail = '';
    try {
      const body = (await res.json()) as { error?: { message?: string } };
      rawDetail = body?.error?.message || '';
    } catch {
      rawDetail = res.statusText || '';
    }
    const safeDetail = sanitizeLocatorText(rawDetail);

    if (res.status === 401) {
      auth.handleDriveHttpResponseStatus(401, safeDetail);
      Object.assign(state, {
        status: 'auth_expired',
        officialFile: null,
        duplicates: [],
        reusedRegisteredFileId: false,
        requiresInitialCreation: false,
        lastCheckedAt: new Date().toISOString(),
        message:
          'Google Drive retornou HTTP 401 (token expirado ou revogado). Reconecte sua conta para continuar.',
      });
      emit();
      return getState();
    }

    if (res.status === 403) {
      Object.assign(state, {
        status: 'access_denied',
        officialFile: null,
        duplicates: [],
        reusedRegisteredFileId: false,
        requiresInitialCreation: false,
        lastCheckedAt: new Date().toISOString(),
        message:
          safeDetail ||
          'Acesso negado pelo Google Drive (HTTP 403). Verifique se o arquivo pertence à conta autorizada e foi concedido pelo escopo drive.file.',
      });
      emit();
      return getState();
    }

    Object.assign(state, {
      status: 'error',
      officialFile: null,
      duplicates: [],
      reusedRegisteredFileId: false,
      requiresInitialCreation: false,
      lastCheckedAt: new Date().toISOString(),
      message: safeDetail || `${fallbackMessage} (HTTP ${res.status}).`,
    });
    emit();
    return getState();
  };

  const fetchSingleFileMetadata = async (
    fileId: string,
    accessToken: string,
    accountEmail: string | null
  ): Promise<
    | { kind: 'ok'; metadata: DriveBackupFileMetadata }
    | { kind: 'not_found' }
    | { kind: 'error'; nextState: DriveBackupLocateState }
  > => {
    const url = `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(
      fileId
    )}?fields=${encodeURIComponent(DRIVE_METADATA_FIELDS_SINGLE)}&supportsAllDrives=false`;

    const res = await fetchDriveMetadataGet(url, accessToken);
    if (res.status === 404) {
      return { kind: 'not_found' };
    }
    if (!res.ok) {
      return {
        kind: 'error',
        nextState: await handleHttpErrorResponse(
          res,
          'Não foi possível validar o fileId oficial no Google Drive'
        ),
      };
    }

    const raw = (await res.json()) as RawDriveFile;
    if (raw.trashed) {
      return { kind: 'not_found' };
    }
    const validation = validateFileOwnershipAndAppIdentity(raw, accountEmail);
    if (!validation.ok) {
      const errorResStatus: DriveBackupLocateStatus = validation.denied ? 'access_denied' : 'error';
      Object.assign(state, {
        status: errorResStatus,
        officialFile: null,
        duplicates: [],
        reusedRegisteredFileId: false,
        requiresInitialCreation: false,
        lastCheckedAt: new Date().toISOString(),
        message: validation.reason,
      });
      emit();
      return { kind: 'error', nextState: getState() };
    }

    return { kind: 'ok', metadata: validation.metadata };
  };

  const locateOfficialBackup = async (
    options?: { bypassRegisteredProbe?: boolean }
  ): Promise<DriveBackupLocateState> => {
    const session = requireValidDriveSession();
    if (!session.ok) {
      return session.nextState;
    }

    Object.assign(state, {
      status: 'searching',
      duplicates: [],
      message: 'Localizando KITNET_ADM_PRO_BACKUP.json no Google Drive (somente metadados)...',
    });
    emit();

    try {
      // First query Drive by exact file name + appProperties so duplicates are always detected
      const q = buildOfficialBackupDriveQuery();
      const listUrl =
        `https://www.googleapis.com/drive/v3/files?` +
        `q=${encodeURIComponent(q)}` +
        `&spaces=drive` +
        `&pageSize=20` +
        `&includeItemsFromAllDrives=false` +
        `&supportsAllDrives=false` +
        `&fields=${encodeURIComponent(DRIVE_METADATA_FIELDS_LIST)}`;

      const listRes = await fetchDriveMetadataGet(listUrl, session.accessToken);
      if (!listRes.ok) {
        return await handleHttpErrorResponse(
          listRes,
          'Erro ao consultar metadados no Google Drive'
        );
      }

      const payload = (await listRes.json()) as RawDriveListResponse;
      const rawFiles = Array.isArray(payload.files) ? payload.files : [];

      const validatedFiles: DriveBackupFileMetadata[] = [];
      let firstValidationError: { reason: string; denied?: boolean } | null = null;

      for (const raw of rawFiles) {
        const result = validateFileOwnershipAndAppIdentity(raw, session.accountEmail);
        if (result.ok) {
          validatedFiles.push(result.metadata);
        } else if (!firstValidationError) {
          firstValidationError = { reason: result.reason, denied: result.denied };
        }
      }

      // If files were returned by query but failed ownership or app validation, fail explicitly
      if (rawFiles.length > 0 && validatedFiles.length === 0 && firstValidationError) {
        Object.assign(state, {
          status: firstValidationError.denied ? 'access_denied' : 'error',
          officialFile: null,
          duplicates: [],
          reusedRegisteredFileId: false,
          requiresInitialCreation: false,
          lastCheckedAt: new Date().toISOString(),
          message: firstValidationError.reason,
        });
        emit();
        return getState();
      }

      // Check existing registered fileId for the same account
      const currentRegistered = state.registeredFileRef;
      const sameAccountRegistered =
        currentRegistered &&
        (!currentRegistered.accountEmail ||
          !session.accountEmail ||
          currentRegistered.accountEmail.toLowerCase() === session.accountEmail.toLowerCase())
          ? currentRegistered
          : null;

      // Never auto-pick or delete if duplicates exist
      if (validatedFiles.length > 1) {
        // If user explicitly wants to bypass? No: always report duplicates clearly unless resolved
        Object.assign(state, {
          status: 'duplicates_found',
          officialFile: null,
          duplicates: validatedFiles,
          reusedRegisteredFileId: false,
          requiresInitialCreation: false,
          lastCheckedAt: new Date().toISOString(),
          message: `Foram encontrados ${validatedFiles.length} arquivos "${OFFICIAL_BACKUP_FILE_NAME}" compatíveis no Google Drive. A seleção automática foi interrompida — escolha manualmente qual fileId oficial utilizar ou remova duplicados no Drive.`,
        });
        emit();
        return getState();
      }

      // Case: 0 matches in search query -> check if a registered fileId exists to distinguish 403 vs 404
      if (validatedFiles.length === 0) {
        if (sameAccountRegistered && !options?.bypassRegisteredProbe) {
          const probe = await fetchSingleFileMetadata(
            sameAccountRegistered.fileId,
            session.accessToken,
            session.accountEmail
          );
          if (probe.kind === 'error') {
            return probe.nextState;
          }
          if (probe.kind === 'ok') {
            Object.assign(state, {
              status: 'located',
              officialFile: probe.metadata,
              duplicates: [],
              reusedRegisteredFileId: true,
              requiresInitialCreation: false,
              lastCheckedAt: new Date().toISOString(),
              message: `Arquivo oficial reutilizado pelo fileId registrado (${probe.metadata.fileId}).`,
            });
            emit();
            return getState();
          }
          // Registered fileId is missing/trashed (404): clear stale reference
          persistRef(null);
        }

        Object.assign(state, {
          status: 'not_found',
          officialFile: null,
          duplicates: [],
          reusedRegisteredFileId: false,
          requiresInitialCreation: true,
          lastCheckedAt: new Date().toISOString(),
          message: `Nenhum arquivo oficial "${OFFICIAL_BACKUP_FILE_NAME}" encontrado nesta conta Google Drive. Será necessária a criação inicial na etapa de gravação (nenhum arquivo foi criado agora).`,
        });
        emit();
        return getState();
      }

      // Case: Exactly 1 matching file
      const single = validatedFiles[0];
      const reused = Boolean(sameAccountRegistered && sameAccountRegistered.fileId === single.fileId);

      // Probe directly by fileId when reusing an already-registered official fileId
      let finalMetadata = single;
      if (reused) {
        const directProbe = await fetchSingleFileMetadata(
          single.fileId,
          session.accessToken,
          session.accountEmail
        );
        if (directProbe.kind === 'error') {
          return directProbe.nextState;
        }
        if (directProbe.kind === 'not_found') {
          persistRef(null);
          Object.assign(state, {
            status: 'not_found',
            officialFile: null,
            duplicates: [],
            reusedRegisteredFileId: false,
            requiresInitialCreation: true,
            lastCheckedAt: new Date().toISOString(),
            message: `O fileId oficial registrado não está mais acessível no Google Drive. Será necessária nova localização ou criação inicial.`,
          });
          emit();
          return getState();
        }
        finalMetadata = directProbe.metadata;
      } else {
        persistRef({
          fileId: single.fileId,
          name: single.name,
          accountEmail: session.accountEmail,
          registeredAt: new Date().toISOString(),
        });
      }

      Object.assign(state, {
        status: 'located',
        officialFile: finalMetadata,
        duplicates: [],
        reusedRegisteredFileId: reused,
        requiresInitialCreation: false,
        lastCheckedAt: new Date().toISOString(),
        message: reused
          ? `Arquivo oficial localizado e validado reutilizando o fileId registrado (${finalMetadata.fileId}).`
          : `Arquivo oficial localizado e registrado com fileId único (${finalMetadata.fileId}).`,
      });
      emit();
      return getState();
    } catch (err) {
      const safeErr = sanitizeLocatorText(
        err instanceof Error ? err.message : 'Erro de rede ao consultar o Google Drive.'
      );
      Object.assign(state, {
        status: 'error',
        officialFile: null,
        duplicates: [],
        reusedRegisteredFileId: false,
        requiresInitialCreation: false,
        lastCheckedAt: new Date().toISOString(),
        message: safeErr,
      });
      emit();
      return getState();
    }
  };

  const selectOfficialDuplicate = async (fileId: string): Promise<DriveBackupLocateState> => {
    const session = requireValidDriveSession();
    if (!session.ok) {
      return session.nextState;
    }

    const candidate = state.duplicates.find((d) => d.fileId === fileId);
    if (!candidate) {
      Object.assign(state, {
        status: 'error',
        message: 'O fileId selecionado não faz parte da lista de duplicados verificados.',
      });
      emit();
      return getState();
    }

    // Re-validate directly via read-only GET /files/{fileId} metadata endpoint
    const probe = await fetchSingleFileMetadata(fileId, session.accessToken, session.accountEmail);
    if (probe.kind === 'error') {
      return probe.nextState;
    }
    if (probe.kind === 'not_found') {
      Object.assign(state, {
        status: 'not_found',
        officialFile: null,
        duplicates: [],
        reusedRegisteredFileId: false,
        requiresInitialCreation: true,
        lastCheckedAt: new Date().toISOString(),
        message: 'O arquivo selecionado não foi encontrado no Google Drive.',
      });
      emit();
      return getState();
    }

    persistRef({
      fileId: probe.metadata.fileId,
      name: probe.metadata.name,
      accountEmail: session.accountEmail,
      registeredAt: new Date().toISOString(),
    });

    Object.assign(state, {
      status: 'located',
      officialFile: probe.metadata,
      duplicates: [],
      reusedRegisteredFileId: false,
      requiresInitialCreation: false,
      lastCheckedAt: new Date().toISOString(),
      message: `fileId oficial registrado manualmente pelo administrador (${probe.metadata.fileId}). Nenhum outro arquivo foi modificado ou excluído no Drive.`,
    });
    emit();
    return getState();
  };

  const clearRegisteredFileRef = () => {
    persistRef(null);
    Object.assign(state, {
      status: 'idle',
      officialFile: null,
      duplicates: [],
      reusedRegisteredFileId: false,
      requiresInitialCreation: false,
      message: 'Vínculo local de fileId limpo. Execute uma nova localização quando desejar.',
    });
    emit();
  };

  const resetOnDisconnect = () => {
    Object.assign(state, {
      status: 'idle',
      officialFile: null,
      duplicates: [],
      reusedRegisteredFileId: false,
      requiresInitialCreation: false,
      lastCheckedAt: null,
      message: null,
    });
    emit();
  };

  const registerConfirmedOfficialFile = (
    metadata: DriveBackupFileMetadata,
    accountEmail: string | null
  ): DriveBackupLocateState => {
    persistRef({
      fileId: metadata.fileId,
      name: metadata.name,
      accountEmail,
      registeredAt: new Date().toISOString(),
    });
    Object.assign(state, {
      status: 'located',
      officialFile: { ...metadata },
      duplicates: [],
      reusedRegisteredFileId: false,
      requiresInitialCreation: false,
      lastCheckedAt: new Date().toISOString(),
      message: `Backup oficial criado, verificado por releitura (metadados + conteúdo + hash SHA-256) e registrado com fileId único (${metadata.fileId}).`,
    });
    emit();
    return getState();
  };

  return {
    getState,
    subscribe,
    getRegisteredFileRef: () => (state.registeredFileRef ? { ...state.registeredFileRef } : null),
    clearRegisteredFileRef,
    locateOfficialBackup,
    selectOfficialDuplicate,
    registerConfirmedOfficialFile,
    resetOnDisconnect,
  };
}

export const googleDriveBackupLocator = createGoogleDriveBackupLocator();
