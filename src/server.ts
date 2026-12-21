import { createApp } from './app.js';
import { loadConfig } from './config/env.js';

const config = loadConfig();
const { app, db, sessions, queue, logger, shutdown } = createApp(config);

// Wait for DB schema migration (PostgreSQL in production) before accepting
// traffic, so the first request never races table creation.
await db.ready;
logger.info(`database ready (${db.dialect})`);

const server = app.listen(config.PORT, () => {
  logger.info(`WhatsApp gateway listening on port ${config.PORT}`);
  // Best-effort: reconnect tenants whose session was active before restart.
  sessions.restoreAll()
    .catch((err) => logger.error({ err: err?.message }, 'session restore failed'))
    .then(() => queue.recoverQueued())
    .then((n) => { if (n) logger.info(`re-enqueued ${n} queued message(s) from before restart`); })
    .catch((err) => logger.error({ err: err?.message }, 'queued message recovery failed'));
});

let closing = false;
async function graceful(signal: string) {
  if (closing) return;
  closing = true;
  logger.info(`${signal} received, shutting down gracefully`);
  const force = setTimeout(() => process.exit(1), 15_000);
  force.unref();
  server.close(async () => {
    await shutdown().catch(() => undefined);
    clearTimeout(force);
    process.exit(0);
  });
}
process.on('SIGTERM', () => void graceful('SIGTERM'));
process.on('SIGINT', () => void graceful('SIGINT'));
