import { getApp, getApps, initializeApp, type FirebaseApp } from 'firebase/app';
import {
  GoogleAuthProvider,
  getAuth,
  inMemoryPersistence,
  onAuthStateChanged,
  setPersistence,
  signInWithPopup,
  signOut,
  type Auth,
  type Unsubscribe,
  type User,
} from 'firebase/auth';
import firebaseConfig from '../../firebase-applet-config.json';

// Exclusively least-privilege scope for app-created/opened Drive files (no spreadsheets, no broad drive)
export const GOOGLE_DRIVE_SCOPES = ['https://www.googleapis.com/auth/drive.file'] as const;
export const GOOGLE_DRIVE_SCOPE = GOOGLE_DRIVE_SCOPES[0];

export const DEFAULT_GOOGLE_TOKEN_TTL_MS = 3600 * 1000; // 60 minutes fallback
export const GOOGLE_TOKEN_EXPIRY_SKEW_MS = 60 * 1000; // Refresh/expire 60s before hard cutoff

export type GoogleDriveAuthStatus =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'expired'
  | 'paused_401'
  | 'error';

export interface GoogleDrivePublicAuthState {
  status: GoogleDriveAuthStatus;
  scope: string;
  accountEmail: string | null;
  accountName: string | null;
  expiresAt: number | null;
  remoteSyncPaused: boolean;
  needsReconnect: boolean;
  lastError: string | null;
}

interface GoogleDriveInMemoryTokenState {
  accessToken: string | null;
  expiresAt: number | null;
  accountEmail: string | null;
  accountName: string | null;
  status: GoogleDriveAuthStatus;
  remoteSyncPaused: boolean;
  needsReconnect: boolean;
  lastError: string | null;
}

type AuthListener = (state: GoogleDrivePublicAuthState) => void;

export interface GoogleDriveAuthController {
  getState: (now?: number) => GoogleDrivePublicAuthState;
  subscribe: (listener: AuthListener) => () => void;
  init: () => () => void;
  connect: (options?: { forceConsent?: boolean }) => Promise<GoogleDrivePublicAuthState>;
  disconnect: () => Promise<void>;
  getValidAccessToken: (now?: number) => string | null;
  isTokenExpired: (now?: number) => boolean;
  revalidate: (now?: number) => GoogleDrivePublicAuthState;
  handleDriveHttpResponseStatus: (status: number, detail?: string) => void;
  markRemoteSyncPausedOn401: (detail?: string) => void;
  setInMemorySessionForTest: (session: {
    accessToken: string;
    expiresAt: number;
    accountEmail?: string | null;
    accountName?: string | null;
  }) => void;
}

function sanitizeGoogleAuthError(raw: string): string {
  return raw
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(/\bya29\.[A-Za-z0-9._-]+\b/g, '[TOKEN_REDACTED]')
    .replace(
      /(password|passcode|token|secret|authorization|access_token|refresh_token)\s*[:=]\s*(?!Bearer\b)["']?[^\s"',}]+["']?/gi,
      '$1=[REDACTED]'
    )
    .replace(/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, '***.***.***-**');
}

function createFirebaseGoogleProvider(forceConsent: boolean): GoogleAuthProvider {
  const provider = new GoogleAuthProvider();
  for (const scope of GOOGLE_DRIVE_SCOPES) {
    provider.addScope(scope);
  }
  provider.setCustomParameters({
    prompt: forceConsent ? 'consent select_account' : 'select_account',
  });
  return provider;
}

export function createGoogleDriveAuthController(): GoogleDriveAuthController {
  // Strictly held in JS heap memory; never persisted to localStorage, sessionStorage, IndexedDB, or JSON
  const state: GoogleDriveInMemoryTokenState = {
    accessToken: null,
    expiresAt: null,
    accountEmail: null,
    accountName: null,
    status: 'disconnected',
    remoteSyncPaused: false,
    needsReconnect: false,
    lastError: null,
  };

  const listeners = new Set<AuthListener>();
  let firebaseApp: FirebaseApp | null = null;
  let firebaseAuth: Auth | null = null;
  let authUnsubscribe: Unsubscribe | null = null;
  let isConnecting = false;

  const toPublicState = (): GoogleDrivePublicAuthState => ({
    status: state.status,
    scope: GOOGLE_DRIVE_SCOPE,
    accountEmail: state.accountEmail,
    accountName: state.accountName,
    expiresAt: state.expiresAt,
    remoteSyncPaused: state.remoteSyncPaused,
    needsReconnect: state.needsReconnect,
    lastError: state.lastError,
  });

  const emit = () => {
    const snapshot = toPublicState();
    for (const listener of listeners) {
      listener(snapshot);
    }
  };

  const clearTokenData = (nextStatus: GoogleDriveAuthStatus, opts?: {
    keepAccount?: boolean;
    remoteSyncPaused?: boolean;
    needsReconnect?: boolean;
    lastError?: string | null;
  }) => {
    state.accessToken = null;
    state.expiresAt = null;
    if (!opts?.keepAccount) {
      state.accountEmail = null;
      state.accountName = null;
    }
    state.status = nextStatus;
    state.remoteSyncPaused = Boolean(opts?.remoteSyncPaused);
    state.needsReconnect = Boolean(opts?.needsReconnect);
    state.lastError = opts?.lastError ?? null;
    emit();
  };

  const ensureFirebaseAuth = async (): Promise<Auth> => {
    if (!firebaseApp) {
      firebaseApp = getApps().length > 0 ? getApp() : initializeApp(firebaseConfig);
    }
    if (!firebaseAuth) {
      firebaseAuth = getAuth(firebaseApp);
      // Enforce in-memory Firebase persistence so no Google/Firebase tokens are written to IndexedDB/localStorage
      await setPersistence(firebaseAuth, inMemoryPersistence);
    }
    return firebaseAuth;
  };

  const isTokenExpired = (now = Date.now()): boolean => {
    if (!state.accessToken || !state.expiresAt) return true;
    return now >= state.expiresAt - GOOGLE_TOKEN_EXPIRY_SKEW_MS;
  };

  const evaluateExpiration = (now = Date.now()): boolean => {
    if (state.status === 'connected' && isTokenExpired(now)) {
      clearTokenData('expired', {
        keepAccount: true,
        remoteSyncPaused: true,
        needsReconnect: true,
        lastError:
          'A autorização com o Google Drive expirou. A sincronização remota está pausada até você reconectar.',
      });
      return true;
    }
    return false;
  };

  const getState = (now = Date.now()): GoogleDrivePublicAuthState => {
    evaluateExpiration(now);
    return toPublicState();
  };

  const getValidAccessToken = (now = Date.now()): string | null => {
    if (evaluateExpiration(now)) return null;
    if (!state.accessToken || isTokenExpired(now)) return null;
    return state.accessToken;
  };

  const revalidate = (now = Date.now()): GoogleDrivePublicAuthState => {
    evaluateExpiration(now);
    if (state.status === 'connected' && (!state.accessToken || isTokenExpired(now))) {
      clearTokenData('expired', {
        keepAccount: true,
        remoteSyncPaused: true,
        needsReconnect: true,
        lastError:
          'A autorização com o Google Drive expirou. A sincronização remota está pausada até você reconectar.',
      });
    }
    return toPublicState();
  };

  const markRemoteSyncPausedOn401 = (detail?: string) => {
    const safeDetail = detail ? sanitizeGoogleAuthError(detail) : null;
    clearTokenData('paused_401', {
      keepAccount: true,
      remoteSyncPaused: true,
      needsReconnect: true,
      lastError:
        safeDetail ||
        'Google Drive retornou HTTP 401 (autorização expirada ou revogada). Sincronização remota pausada — reconecte para retomar.',
    });
  };

  const handleDriveHttpResponseStatus = (status: number, detail?: string) => {
    if (status === 401) {
      markRemoteSyncPausedOn401(detail);
    }
  };

  const subscribe = (listener: AuthListener): (() => void) => {
    listeners.add(listener);
    listener(getState());
    return () => {
      listeners.delete(listener);
    };
  };

  const init = (): (() => void) => {
    if (typeof window === 'undefined') {
      return () => undefined;
    }

    let disposed = false;
    void ensureFirebaseAuth()
      .then((auth) => {
        if (disposed || authUnsubscribe) return;
        authUnsubscribe = onAuthStateChanged(auth, (user: User | null) => {
          if (!user) {
            if (!isConnecting && state.status !== 'disconnected') {
              clearTokenData('disconnected');
            }
            return;
          }
          if (!state.accessToken && !isConnecting && state.status === 'connected') {
            clearTokenData('expired', {
              keepAccount: true,
              remoteSyncPaused: true,
              needsReconnect: true,
              lastError: 'Sessão Google Drive reiniciada. Reconecte para emitir um novo token em memória.',
            });
          }
        });
      })
      .catch(() => {
        // Keep disconnected state if browser environment cannot initialize Firebase Auth
      });

    return () => {
      disposed = true;
      if (authUnsubscribe) {
        authUnsubscribe();
        authUnsubscribe = null;
      }
    };
  };

  const connect = async (options?: { forceConsent?: boolean }): Promise<GoogleDrivePublicAuthState> => {
    if (isConnecting) {
      return toPublicState();
    }
    if (typeof navigator !== 'undefined' && !navigator.onLine) {
      clearTokenData('error', {
        keepAccount: Boolean(state.accountEmail),
        remoteSyncPaused: state.remoteSyncPaused,
        needsReconnect: state.needsReconnect,
        lastError: 'Sem conexão com a internet para autorizar o Google Drive. O modo offline local continua ativo.',
      });
      throw new Error('Sem conexão com a internet para autorizar o Google Drive.');
    }

    const priorStatus = state.status;
    isConnecting = true;
    state.status = 'connecting';
    state.lastError = null;
    emit();

    try {
      const auth = await ensureFirebaseAuth();
      const forceConsent = options?.forceConsent ?? true;
      const provider = createFirebaseGoogleProvider(forceConsent);
      const result = await signInWithPopup(auth, provider);
      const credential = GoogleAuthProvider.credentialFromResult(result);

      if (!credential?.accessToken) {
        throw new Error('O Google não retornou um token de acesso para o Drive.');
      }

      const rawTokenResponse = (result as unknown as {
        _tokenResponse?: { oauthExpireIn?: string | number };
      })?._tokenResponse;
      const parsedExpireSeconds = Number(rawTokenResponse?.oauthExpireIn);
      const ttlMs =
        Number.isFinite(parsedExpireSeconds) && parsedExpireSeconds > 0
          ? parsedExpireSeconds * 1000
          : DEFAULT_GOOGLE_TOKEN_TTL_MS;

      state.accessToken = credential.accessToken;
      state.expiresAt = Date.now() + ttlMs;
      state.accountEmail = result.user.email || null;
      state.accountName = result.user.displayName || null;
      state.status = 'connected';
      state.remoteSyncPaused = false;
      state.needsReconnect = false;
      state.lastError = null;
      emit();

      return toPublicState();
    } catch (err) {
      const code =
        typeof err === 'object' && err !== null && 'code' in err
          ? String((err as { code?: unknown }).code || '')
          : '';
      let message =
        err instanceof Error
          ? err.message
          : 'Não foi possível concluir a autorização com o Google Drive.';

      if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
        message = 'Autorização cancelada pelo usuário antes da conclusão.';
      } else if (code === 'auth/popup-blocked') {
        message = 'O navegador bloqueou a janela de consentimento do Google. Libere pop-ups e tente novamente.';
      } else if (code === 'auth/network-request-failed') {
        message = 'Falha de rede ao contatar a autenticação Google. Verifique sua conexão.';
      }

      const safeMessage = sanitizeGoogleAuthError(message);
      const fallbackStatus: GoogleDriveAuthStatus =
        priorStatus === 'paused_401' || priorStatus === 'expired' ? priorStatus : 'error';
      clearTokenData(fallbackStatus, {
        keepAccount: Boolean(state.accountEmail),
        remoteSyncPaused: state.remoteSyncPaused,
        needsReconnect: state.needsReconnect,
        lastError: safeMessage,
      });
      throw new Error(safeMessage);
    } finally {
      isConnecting = false;
    }
  };

  const disconnect = async (): Promise<void> => {
    clearTokenData('disconnected');
    if (firebaseAuth) {
      try {
        await signOut(firebaseAuth);
      } catch {
        // In-memory token is already wiped even if remote signOut fails offline
      }
    }
  };

  const setInMemorySessionForTest = (session: {
    accessToken: string;
    expiresAt: number;
    accountEmail?: string | null;
    accountName?: string | null;
  }) => {
    state.accessToken = session.accessToken;
    state.expiresAt = session.expiresAt;
    state.accountEmail = session.accountEmail ?? null;
    state.accountName = session.accountName ?? null;
    state.status = 'connected';
    state.remoteSyncPaused = false;
    state.needsReconnect = false;
    state.lastError = null;
    emit();
  };

  return {
    getState,
    subscribe,
    init,
    connect,
    disconnect,
    getValidAccessToken,
    isTokenExpired,
    revalidate,
    handleDriveHttpResponseStatus,
    markRemoteSyncPausedOn401,
    setInMemorySessionForTest,
  };
}

export const googleDriveAuth = createGoogleDriveAuthController();
