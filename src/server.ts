import { createApp } from './app.js';
import { loadConfig } from './config/env.js';

const config = loadConfig();
const { app, sessions, logger, shutdown } = createApp(config);

const server = app.listen(config.PORT, () => {
  logger.info(`WhatsApp gateway listening on port ${config.PORT}`);
  // Best-effort: reconnect tenants whose session was active before restart.
  sessions.restoreAll().catch((err) => logger.error({ err: err?.message }, 'session restore failed'));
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
