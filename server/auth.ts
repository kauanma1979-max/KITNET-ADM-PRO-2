import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Request, Response, NextFunction } from 'express';

const REPO_DATA_DIR = path.resolve(process.cwd(), 'server', 'data');

function resolveWritableAuthDir(): string {
  const customDir = process.env.KITNET_DATA_DIR?.trim();
  if (customDir) {
    return path.resolve(customDir);
  }
  if (process.env.VERCEL) {
    return path.join(os.tmpdir(), 'kitnet-adm-pro-data');
  }
  try {
    if (!fs.existsSync(REPO_DATA_DIR)) {
      fs.mkdirSync(REPO_DATA_DIR, { recursive: true });
    }
    fs.accessSync(REPO_DATA_DIR, fs.constants.W_OK);
    return REPO_DATA_DIR;
  } catch {
    return path.join(os.tmpdir(), 'kitnet-adm-pro-data');
  }
}

const DATA_DIR = resolveWritableAuthDir();
const AUTH_FILE = path.join(DATA_DIR, 'auth.json');

interface StoredAdminCredential {
  salt: string;
  hash: string;
  createdAt: string;
}

// Ephemeral in-memory signing key fallback when SESSION_SECRET is not provided.
const IN_MEMORY_SIGNING_KEY = process.env.SESSION_SECRET || crypto.randomBytes(32).toString('hex');

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function readStoredCredential(): StoredAdminCredential | null {
  if (!fs.existsSync(AUTH_FILE)) return null;
  try {
    const raw = fs.readFileSync(AUTH_FILE, 'utf-8');
    const parsed = JSON.parse(raw) as StoredAdminCredential;
    if (parsed && typeof parsed.salt === 'string' && typeof parsed.hash === 'string') {
      return parsed;
    }
    return null;
  } catch {
    return null;
  }
}

export function getAuthStatus(): { configured: boolean; source: 'env' | 'claimed' | 'unconfigured' } {
  const envPass = process.env.ADMIN_PASSCODE?.trim();
  if (envPass) {
    return { configured: true, source: 'env' };
  }
  const stored = readStoredCredential();
  if (stored) {
    return { configured: true, source: 'claimed' };
  }
  return { configured: false, source: 'unconfigured' };
}

function scryptHash(password: string, salt: string): Buffer {
  return crypto.scryptSync(password, salt, 64);
}

export function setupFirstRunPassword(password: string): { ok: boolean; error?: string } {
  const status = getAuthStatus();
  if (status.configured) {
    return { ok: false, error: 'A senha administrativa já foi configurada.' };
  }
  if (!password || password.trim().length < 6) {
    return { ok: false, error: 'A senha deve ter pelo menos 6 caracteres.' };
  }

  ensureDataDir();
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = scryptHash(password, salt).toString('hex');
  const payload: StoredAdminCredential = {
    salt,
    hash,
    createdAt: new Date().toISOString(),
  };
  fs.writeFileSync(AUTH_FILE, JSON.stringify(payload, null, 2), { encoding: 'utf-8', mode: 0o600 });
  return { ok: true };
}

export function verifyAdminPassword(password: string): boolean {
  if (!password) return false;
  const envPass = process.env.ADMIN_PASSCODE?.trim();
  if (envPass) {
    const a = crypto.createHash('sha256').update(password).digest();
    const b = crypto.createHash('sha256').update(envPass).digest();
    return crypto.timingSafeEqual(a, b);
  }

  const stored = readStoredCredential();
  if (!stored) return false;

  const derived = scryptHash(password, stored.salt);
  const expected = Buffer.from(stored.hash, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

export function issueSessionToken(role = 'admin'): string {
  const payload = {
    sub: 'kitnet-admin',
    role,
    iat: Date.now(),
    exp: Date.now() + 12 * 60 * 60 * 1000,
    jti: crypto.randomUUID(),
  };
  const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url');
  const sig = crypto.createHmac('sha256', IN_MEMORY_SIGNING_KEY).update(encoded).digest('base64url');
  return `${encoded}.${sig}`;
}

export function verifySessionToken(token: string | undefined | null): { valid: boolean; sub?: string } {
  if (!token || typeof token !== 'string') return { valid: false };
  const parts = token.split('.');
  if (parts.length !== 2) return { valid: false };
  const [encoded, sig] = parts;
  if (!encoded || !sig) return { valid: false };

  const expectedSig = crypto
    .createHmac('sha256', IN_MEMORY_SIGNING_KEY)
    .update(encoded)
    .digest('base64url');

  const sigBuf = Buffer.from(sig);
  const expBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expBuf.length || !crypto.timingSafeEqual(sigBuf, expBuf)) {
    return { valid: false };
  }

  try {
    const decoded = JSON.parse(Buffer.from(encoded, 'base64url').toString('utf-8')) as {
      sub?: string;
      role?: string;
      exp?: number;
    };
    if (
      decoded.sub !== 'kitnet-admin' ||
      decoded.role !== 'admin' ||
      !decoded.exp ||
      decoded.exp < Date.now()
    ) {
      return { valid: false };
    }
    return { valid: true, sub: decoded.sub };
  } catch {
    return { valid: false };
  }
}

export function requireAuth(req: Request, res: Response, next: NextFunction): void {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Autenticação administrativa necessária.' });
    return;
  }
  const token = header.slice('Bearer '.length).trim();
  const check = verifySessionToken(token);
  if (!check.valid) {
    res.status(401).json({ error: 'Sessão expirada ou inválida. Faça login novamente.' });
    return;
  }
  next();
}
