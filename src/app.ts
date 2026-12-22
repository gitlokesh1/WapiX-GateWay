import express from 'express';
import pino from 'pino';
import type { Config } from './config/env.js';
import { Database } from './db/database.js';
import { errorHandler, rateLimit, requestId, securityAndCors } from './middleware/auth.js';
import { adminRoutes } from './modules/admin/admin.routes.js';
import { apiKeyRoutes } from './modules/api-keys/api-keys.routes.js';
import { authRoutes } from './modules/auth/auth.routes.js';
import { messageRoutes } from './modules/messages/messages.routes.js';
import { SessionManager, type SessionManagerDeps } from './modules/sessions/session-manager.js';
import { sessionRoutes } from './modules/sessions/sessions.routes.js';
import { tenantRoutes } from './modules/tenants/tenants.routes.js';
import { openApiSpec } from './docs/openapi.js';
import { WebhookService } from './modules/webhooks/webhook-service.js';
import { MessageQueue } from './queue/message-queue.js';

export function createApp(
  config: Config,
  opts: { pgPool?: any; sessionDeps?: SessionManagerDeps } = {},
) {
  const logger = pino({ level: config.LOG_LEVEL });
  const db = new Database({ databaseUrl: config.databaseUrl, databasePath: config.databasePath, pgPool: opts.pgPool });
  const webhooks = new WebhookService(db, config.NODE_ENV);
  // sessionDeps is a test seam (mock sockets); production uses real Baileys.
  const sessions = new SessionManager(config, db, webhooks, undefined, opts.sessionDeps ?? {});
  const queue = new MessageQueue(
    db, (_tenantId, sessionId, to, payload) => sessions.sendContentViaSession(sessionId, to, payload),
  );
  // STOP/START confirmations queue through the same per-session chain.
  sessions.setSystemMessageQueue(queue);

  const app = express();
  app.disable('x-powered-by');
  if (config.TRUST_PROXY === 'true') app.set('trust proxy', 1);
  app.use(requestId);
  app.use(securityAndCors(config));
  app.use(express.json({ limit: '256kb' }));
  app.use((req, res, next) => {
    const started = Date.now();
    res.on('finish', () => {
      // Path only (no query string) so secrets in URLs are never logged.
      logger.info({ requestId: req.requestId, method: req.method, path: req.path, status: res.statusCode, ms: Date.now() - started });
    });
    next();
  });

  app.get('/health', (_req, res) => res.json({ ok: true }));
  app.get('/ready', async (_req, res) => {
    try {
      await db.get('SELECT 1 AS ok');
      res.json({ ok: true, database: 'up' });
    } catch {
      res.status(503).json({ ok: false, database: 'down' });
    }
  });

  app.use('/api', rateLimit(120));
  app.use('/api/auth', authRoutes(config, db));
  app.use('/api/api-keys', apiKeyRoutes(config, db));
  app.use('/api/sessions', sessionRoutes(config, db, sessions));
  app.use('/api', messageRoutes(config, db, sessions, queue));
  app.use('/api/admin', adminRoutes(config, db, sessions));
  app.use('/api', tenantRoutes(config, db));

  // Public OpenAPI 3.1 spec (customer routes only; no admin paths).
  app.get('/openapi.json', (_req, res) => {
    res.set('Cache-Control', 'public, max-age=300');
    res.json(openApiSpec);
  });

  app.use((_req, res) => res.status(404).json({ error: 'Not found' }));
  app.use(errorHandler);

  async function shutdown() {
    await queue.shutdown().catch(() => undefined);
    await sessions.shutdown().catch(() => undefined);
    await db.close();
  }

  return { app, db, sessions, queue, logger, shutdown };
}
