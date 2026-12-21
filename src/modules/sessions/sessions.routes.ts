import { Router } from 'express';
import { z } from 'zod';
import type { Config } from '../../config/env.js';
import type { Database } from '../../db/database.js';
import { HttpError } from '../../lib/errors.js';
import { asyncRoute, requireJwtOrApiKey } from '../../middleware/auth.js';
import type { SessionManager } from './session-manager.js';

/** Tenant is always resolved from JWT/API key — never from client input. */
export function sessionRoutes(config: Config, db: Database, sessions: SessionManager) {
  const router = Router();
  router.use(requireJwtOrApiKey(config, db));

  router.post('/connect', asyncRoute(async (req, res) => {
    const tenant = db.get('SELECT disabled FROM tenants WHERE id = ?', req.tenantId);
    if (tenant?.disabled) throw new HttpError(403, 'This account is disabled. Contact support.');
    await sessions.start(req.tenantId!);
    // Wait briefly for a QR/open event instead of a blind fixed sleep.
    const deadline = Date.now() + 5000;
    let status = sessions.status(req.tenantId!);
    while (Date.now() < deadline && status.status === 'connecting') {
      await new Promise((r) => setTimeout(r, 250));
      status = sessions.status(req.tenantId!);
    }
    res.json(status);
  }));

  router.get('/status', asyncRoute(async (req, res) => {
    res.json(sessions.status(req.tenantId!));
  }));

  router.post('/disconnect', asyncRoute(async (req, res) => {
    const parsed = z.object({ logout: z.boolean().default(false) }).strict().safeParse(req.body ?? {});
    if (!parsed.success) throw new HttpError(400, 'Invalid input: logout must be a boolean');
    await sessions.disconnect(req.tenantId!, parsed.data.logout);
    res.json({ ok: true, status: 'closed' });
  }));

  return router;
}
