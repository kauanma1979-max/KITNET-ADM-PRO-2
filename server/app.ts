import express from 'express';
import {
  getAuthStatus,
  issueSessionToken,
  requireAuth,
  setupFirstRunPassword,
  verifyAdminPassword,
} from './auth.ts';
import {
  RevisionRegressionError,
  createManualSnapshot,
  createResident,
  createTransaction,
  createUnit,
  deleteTransaction,
  getFullPrivateBackupJson,
  getPublicDataset,
  getResidentUnmaskedCpf,
  resolveDiscrepancy,
  restoreFromJsonBackup,
  updateResident,
  updateSettings,
  updateTransaction,
  updateUnit,
} from './store.ts';

function sanitizeServerError(err: unknown, fallback: string): string {
  const raw = err instanceof Error ? err.message : fallback;
  return raw
    .replace(/Bearer\s+[A-Za-z0-9._-]+/gi, 'Bearer [REDACTED]')
    .replace(
      /(password|passcode|token|secret|authorization)\s*[:=]\s*(?!Bearer\b)["']?[^\s"',}]+["']?/gi,
      '$1=[REDACTED]'
    )
    .replace(/\b\d{3}\.?\d{3}\.?\d{3}-?\d{2}\b/g, '***.***.***-**');
}

interface RateLimitBucket {
  failures: number[];
}

export function createAuthRateLimiter(options?: {
  maxAttempts?: number;
  windowMs?: number;
}) {
  const maxAttempts = options?.maxAttempts ?? 10;
  const windowMs = options?.windowMs ?? 15 * 60 * 1000;
  const buckets = new Map<string, RateLimitBucket>();

  const prune = (bucket: RateLimitBucket, now: number) => {
    const cutoff = now - windowMs;
    bucket.failures = bucket.failures.filter((ts) => ts > cutoff);
  };

  return {
    check(key: string, now = Date.now()): { allowed: boolean; retryAfterSec: number } {
      const bucket = buckets.get(key);
      if (!bucket) return { allowed: true, retryAfterSec: 0 };
      prune(bucket, now);
      if (bucket.failures.length === 0) {
        buckets.delete(key);
        return { allowed: true, retryAfterSec: 0 };
      }
      if (bucket.failures.length >= maxAttempts) {
        const oldest = bucket.failures[0];
        const retryAfterSec = Math.max(1, Math.ceil((oldest + windowMs - now) / 1000));
        return { allowed: false, retryAfterSec };
      }
      return { allowed: true, retryAfterSec: 0 };
    },
    recordFailure(key: string, now = Date.now()): void {
      let bucket = buckets.get(key);
      if (!bucket) {
        bucket = { failures: [] };
        buckets.set(key, bucket);
      }
      prune(bucket, now);
      bucket.failures.push(now);
      if (buckets.size > 2000) {
        const firstKey = buckets.keys().next().value;
        if (firstKey) buckets.delete(firstKey);
      }
    },
    reset(key: string): void {
      buckets.delete(key);
    },
  };
}

function getClientKey(req: express.Request): string {
  return req.ip || req.socket?.remoteAddress || 'unknown';
}

export function createApiApp(): express.Express {
  const app = express();
  const authLimiter = createAuthRateLimiter();

  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '5mb' }));

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    next();
  });

  app.use('/api', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });

  // Explicitly block any legacy or private server directories from static exposure
  app.use(['/assets/aistudio', '/server'], (_req, res) => {
    res.status(403).json({ error: 'Acesso proibido.' });
  });

  // Healthcheck
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, service: 'KITNET ADM PRÓ', timestamp: new Date().toISOString() });
  });

  // Administrative auth status & session endpoints (strictly ADMIN_PASSCODE / auth.json, separate from Google OAuth)
  app.get('/api/auth/status', (_req, res) => {
    res.json(getAuthStatus());
  });

  app.post('/api/auth/setup', (req, res) => {
    const clientKey = `setup:${getClientKey(req)}`;
    const rate = authLimiter.check(clientKey);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      res.status(429).json({
        error: 'Muitas tentativas seguidas. Aguarde alguns minutos antes de tentar novamente.',
      });
      return;
    }

    const status = getAuthStatus();
    if (status.configured) {
      authLimiter.recordFailure(clientKey);
      res.status(409).json({ error: 'A senha administrativa já está configurada.' });
      return;
    }
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const result = setupFirstRunPassword(password);
    if (!result.ok) {
      authLimiter.recordFailure(clientKey);
      res.status(400).json({ error: result.error || 'Não foi possível configurar a senha administrativa.' });
      return;
    }
    authLimiter.reset(clientKey);
    res.status(201).json({ token: issueSessionToken('admin') });
  });

  app.post('/api/auth/login', (req, res) => {
    const clientKey = `login:${getClientKey(req)}`;
    const rate = authLimiter.check(clientKey);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      res.status(429).json({
        error: 'Muitas tentativas de login inválidas. Aguarde antes de tentar novamente.',
      });
      return;
    }

    const status = getAuthStatus();
    if (!status.configured) {
      res.status(409).json({ error: 'Configure a senha administrativa inicial antes de autenticar.' });
      return;
    }
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!verifyAdminPassword(password)) {
      authLimiter.recordFailure(clientKey);
      res.status(401).json({ error: 'Senha administrativa inválida.' });
      return;
    }
    authLimiter.reset(clientKey);
    res.json({ token: issueSessionToken('admin') });
  });

  // Public masked dataset read for operational dashboard & preview (never exposes unmasked CPFs)
  app.get('/api/data', (_req, res) => {
    try {
      res.json(getPublicDataset());
    } catch (err) {
      res.status(500).json({ error: sanitizeServerError(err, 'Erro ao carregar dados.') });
    }
  });

  app.post('/api/units', requireAuth, async (req, res) => {
    try {
      const idempotencyKey =
        typeof req.headers['x-idempotency-key'] === 'string'
          ? req.headers['x-idempotency-key']
          : req.body?.idempotencyKey;
      const changeId =
        typeof req.headers['x-change-id'] === 'string'
          ? req.headers['x-change-id']
          : req.body?.changeId;
      const baseHash =
        typeof req.headers['x-base-hash'] === 'string'
          ? req.headers['x-base-hash']
          : req.body?.baseHash;
      const result = await createUnit({ ...req.body, idempotencyKey, changeId, baseHash });
      res.status(result.duplicate ? 200 : 201).json(result);
    } catch (err) {
      const msg = sanitizeServerError(err, 'Erro ao cadastrar unidade.');
      res.status(msg.includes('Conflito de revisão') ? 409 : 400).json({ error: msg });
    }
  });

  app.patch('/api/units/:id', requireAuth, async (req, res) => {
    try {
      const idempotencyKey =
        typeof req.headers['x-idempotency-key'] === 'string'
          ? req.headers['x-idempotency-key']
          : typeof req.body?.idempotencyKey === 'string'
          ? req.body.idempotencyKey
          : undefined;
      const changeId =
        typeof req.headers['x-change-id'] === 'string'
          ? req.headers['x-change-id']
          : req.body?.changeId;
      const baseHash =
        typeof req.headers['x-base-hash'] === 'string'
          ? req.headers['x-base-hash']
          : req.body?.baseHash;
      const unit = await updateUnit(req.params.id, req.body, idempotencyKey, changeId, baseHash);
      res.json({ unit });
    } catch (err) {
      const msg = sanitizeServerError(err, 'Erro ao atualizar unidade.');
      res.status(msg.includes('Conflito de revisão') ? 409 : 400).json({ error: msg });
    }
  });

  app.post('/api/residents', requireAuth, async (req, res) => {
    try {
      const idempotencyKey =
        typeof req.headers['x-idempotency-key'] === 'string'
          ? req.headers['x-idempotency-key']
          : req.body?.idempotencyKey;
      const changeId =
        typeof req.headers['x-change-id'] === 'string'
          ? req.headers['x-change-id']
          : req.body?.changeId;
      const baseHash =
        typeof req.headers['x-base-hash'] === 'string'
          ? req.headers['x-base-hash']
          : req.body?.baseHash;
      const result = await createResident({ ...req.body, idempotencyKey, changeId, baseHash });
      res.status(result.duplicate ? 200 : 201).json(result);
    } catch (err) {
      const msg = sanitizeServerError(err, 'Erro ao cadastrar morador.');
      res.status(msg.includes('Conflito de revisão') ? 409 : 400).json({ error: msg });
    }
  });

  app.patch('/api/residents/:id', requireAuth, async (req, res) => {
    try {
      const idempotencyKey =
        typeof req.headers['x-idempotency-key'] === 'string'
          ? req.headers['x-idempotency-key']
          : typeof req.body?.idempotencyKey === 'string'
          ? req.body.idempotencyKey
          : undefined;
      const changeId =
        typeof req.headers['x-change-id'] === 'string'
          ? req.headers['x-change-id']
          : req.body?.changeId;
      const baseHash =
        typeof req.headers['x-base-hash'] === 'string'
          ? req.headers['x-base-hash']
          : req.body?.baseHash;
      const resident = await updateResident(
        req.params.id,
        req.body,
        idempotencyKey,
        changeId,
        baseHash
      );
      res.json({ resident });
    } catch (err) {
      const msg = sanitizeServerError(err, 'Erro ao atualizar morador.');
      res.status(msg.includes('Conflito de revisão') ? 409 : 400).json({ error: msg });
    }
  });

  app.post('/api/residents/:id/reveal-cpf', (req, res) => {
    const clientKey = `reveal:${getClientKey(req)}`;
    const rate = authLimiter.check(clientKey);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSec));
      res.status(429).json({
        error: 'Muitas tentativas inválidas de visualização de CPF. Aguarde alguns minutos.',
      });
      return;
    }

    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!verifyAdminPassword(password)) {
      authLimiter.recordFailure(clientKey);
      res.status(403).json({ error: 'Senha administrativa inválida para visualização do CPF.' });
      return;
    }
    authLimiter.reset(clientKey);
    const result = getResidentUnmaskedCpf(req.params.id);
    if (!result) {
      res.status(404).json({ error: 'Morador não encontrado.' });
      return;
    }
    res.json(result);
  });

  app.post('/api/transactions', requireAuth, async (req, res) => {
    try {
      const idempotencyKey =
        typeof req.headers['x-idempotency-key'] === 'string'
          ? req.headers['x-idempotency-key']
          : req.body?.idempotencyKey;
      const changeId =
        typeof req.headers['x-change-id'] === 'string'
          ? req.headers['x-change-id']
          : req.body?.changeId;
      const baseHash =
        typeof req.headers['x-base-hash'] === 'string'
          ? req.headers['x-base-hash']
          : req.body?.baseHash;
      const result = await createTransaction({ ...req.body, idempotencyKey, changeId, baseHash });
      res.status(result.duplicate ? 200 : 201).json(result);
    } catch (err) {
      const msg = sanitizeServerError(err, 'Erro ao registrar lançamento.');
      res.status(msg.includes('Conflito de revisão') ? 409 : 400).json({ error: msg });
    }
  });

  app.patch('/api/transactions/:id', requireAuth, async (req, res) => {
    try {
      const idempotencyKey =
        typeof req.headers['x-idempotency-key'] === 'string'
          ? req.headers['x-idempotency-key']
          : typeof req.body?.idempotencyKey === 'string'
          ? req.body.idempotencyKey
          : undefined;
      const changeId =
        typeof req.headers['x-change-id'] === 'string'
          ? req.headers['x-change-id']
          : req.body?.changeId;
      const baseHash =
        typeof req.headers['x-base-hash'] === 'string'
          ? req.headers['x-base-hash']
          : req.body?.baseHash;
      const transaction = await updateTransaction(
        req.params.id,
        req.body,
        idempotencyKey,
        changeId,
        baseHash
      );
      res.json({ transaction });
    } catch (err) {
      const msg = sanitizeServerError(err, 'Erro ao atualizar lançamento.');
      res.status(msg.includes('Conflito de revisão') ? 409 : 400).json({ error: msg });
    }
  });

  app.delete('/api/transactions/:id', requireAuth, async (req, res) => {
    try {
      const idempotencyKey =
        typeof req.headers['x-idempotency-key'] === 'string'
          ? req.headers['x-idempotency-key']
          : typeof req.body?.idempotencyKey === 'string'
          ? req.body.idempotencyKey
          : undefined;
      const changeId =
        typeof req.headers['x-change-id'] === 'string'
          ? req.headers['x-change-id']
          : typeof req.body?.changeId === 'string'
          ? req.body.changeId
          : undefined;
      const baseHash =
        typeof req.headers['x-base-hash'] === 'string'
          ? req.headers['x-base-hash']
          : typeof req.body?.baseHash === 'string'
          ? req.body.baseHash
          : undefined;
      await deleteTransaction(req.params.id, idempotencyKey, changeId, baseHash);
      res.json({ ok: true });
    } catch (err) {
      const msg = sanitizeServerError(err, 'Erro ao excluir lançamento.');
      res.status(msg.includes('Conflito de revisão') ? 409 : 400).json({ error: msg });
    }
  });

  app.post('/api/discrepancies/:id/resolve', requireAuth, async (req, res) => {
    try {
      const idempotencyKey =
        typeof req.headers['x-idempotency-key'] === 'string'
          ? req.headers['x-idempotency-key']
          : req.body?.idempotencyKey;
      const changeId =
        typeof req.headers['x-change-id'] === 'string'
          ? req.headers['x-change-id']
          : req.body?.changeId;
      const baseHash =
        typeof req.headers['x-base-hash'] === 'string'
          ? req.headers['x-base-hash']
          : req.body?.baseHash;
      const disc = await resolveDiscrepancy(
        req.params.id,
        req.body.status,
        req.body.resolutionNote,
        changeId,
        idempotencyKey,
        baseHash
      );
      res.json({ discrepancy: disc });
    } catch (err) {
      const msg = sanitizeServerError(err, 'Erro ao atualizar divergência.');
      res.status(msg.includes('Conflito de revisão') ? 409 : 400).json({ error: msg });
    }
  });

  app.patch('/api/settings', requireAuth, async (req, res) => {
    try {
      const idempotencyKey =
        typeof req.headers['x-idempotency-key'] === 'string'
          ? req.headers['x-idempotency-key']
          : req.body?.idempotencyKey;
      const changeId =
        typeof req.headers['x-change-id'] === 'string'
          ? req.headers['x-change-id']
          : req.body?.changeId;
      const baseHash =
        typeof req.headers['x-base-hash'] === 'string'
          ? req.headers['x-base-hash']
          : req.body?.baseHash;
      const settings = await updateSettings(req.body, changeId, idempotencyKey, baseHash);
      res.json({ settings });
    } catch (err) {
      const msg = sanitizeServerError(err, 'Erro ao salvar configurações.');
      res.status(msg.includes('Conflito de revisão') ? 409 : 400).json({ error: msg });
    }
  });

  app.post('/api/backup/snapshot', requireAuth, async (req, res) => {
    try {
      const reason = typeof req.body?.reason === 'string' ? req.body.reason : 'Snapshot manual';
      const dataset = await createManualSnapshot(reason);
      res.json(dataset);
    } catch (err) {
      res
        .status(500)
        .json({ error: sanitizeServerError(err, 'Erro ao criar snapshot.') });
    }
  });

  app.get('/api/backup/export', requireAuth, (_req, res) => {
    try {
      const { fileName, data } = getFullPrivateBackupJson();
      const safeFileName = fileName.replace(/["\r\n]/g, '');
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${safeFileName}"`);
      res.setHeader('Cache-Control', 'no-store');
      res.send(JSON.stringify(data, null, 2));
    } catch (err) {
      res
        .status(500)
        .json({ error: sanitizeServerError(err, 'Erro ao exportar backup.') });
    }
  });

  app.post('/api/backup/restore', requireAuth, async (req, res) => {
    try {
      const rawBody = req.body as Record<string, unknown> | undefined;
      const isEnvelope = Boolean(
        rawBody &&
          typeof rawBody === 'object' &&
          'backup' in rawBody &&
          rawBody.backup &&
          typeof rawBody.backup === 'object'
      );
      const backupPayload = isEnvelope ? rawBody!.backup : rawBody;
      const confirmRegression = isEnvelope ? Boolean(rawBody!.confirmRegression) : false;
      const regressionReason =
        isEnvelope && typeof rawBody!.regressionReason === 'string'
          ? rawBody!.regressionReason
          : undefined;
      const adminPassword =
        isEnvelope && typeof rawBody!.adminPassword === 'string'
          ? rawBody!.adminPassword
          : '';

      let adminConfirmed = false;
      if (confirmRegression) {
        const clientKey = `regression:${getClientKey(req)}`;
        const rate = authLimiter.check(clientKey);
        if (!rate.allowed) {
          res.setHeader('Retry-After', String(rate.retryAfterSec));
          res.status(429).json({
            error: 'Muitas tentativas inválidas de confirmação. Aguarde alguns minutos.',
          });
          return;
        }
        if (!adminPassword || !verifyAdminPassword(adminPassword)) {
          authLimiter.recordFailure(clientKey);
          res.status(403).json({
            error:
              'Senha administrativa inválida ou ausente para confirmar restauração com regressão de revisão.',
          });
          return;
        }
        authLimiter.reset(clientKey);
        adminConfirmed = true;
      }

      const dataset = await restoreFromJsonBackup(backupPayload, {
        confirmRegression,
        adminConfirmed,
        regressionReason,
      });
      res.json(dataset);
    } catch (err) {
      if (err instanceof RevisionRegressionError) {
        res.status(409).json({
          error: err.message,
          code: err.code,
          currentRevision: err.currentRevision,
          incomingRevision: err.incomingRevision,
          requiresExplicitConfirmation: true,
        });
        return;
      }
      res
        .status(400)
        .json({ error: sanitizeServerError(err, 'Erro ao restaurar backup JSON.') });
    }
  });

  return app;
}
