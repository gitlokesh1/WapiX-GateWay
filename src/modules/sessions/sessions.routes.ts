import { Router } from 'express';
import { z } from 'zod';
import type { Config } from '../../config/env.js';
import type { Database } from '../../db/database.js';
import { HttpError } from '../../lib/errors.js';
import { asyncRoute, requireJwtOrApiKey } from '../../middleware/auth.js';
import { normalizePhone } from '../messages/messages.routes.js';
import { PairingCodeError, RestartSessionError, type SessionManager } from './session-manager.js';

const pairingCodeSchema = z.object({
  phone: z.string().min(7).max(24).transform((v, ctx) => {
    const normalized = normalizePhone(v);
    if (!normalized) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'phone must be an international number with country code, e.g. 919999999999' });
      return z.NEVER;
    }
    return normalized;
  }),
}).strict();

/** Tenant is always resolved from JWT/API key — never from client input. */
export function sessionRoutes(config: Config, db: Database, sessions: SessionManager) {
  const router = Router();
  router.use(requireJwtOrApiKey(config, db));

  router.post('/connect', asyncRoute(async (req, res) => {
    const tenant = await db.get('SELECT disabled FROM tenants WHERE id = ?', req.tenantId);
    if (tenant?.disabled) throw new HttpError(403, 'This account is disabled. Contact support.');
    await sessions.start(req.tenantId!);
    // Wait briefly for a QR/open event instead of a blind fixed sleep.
    const deadline = Date.now() + 5000;
    let status = await sessions.status(req.tenantId!);
    while (Date.now() < deadline && status.status === 'connecting') {
      await new Promise((r) => setTimeout(r, 250));
      status = await sessions.status(req.tenantId!);
    }
    res.json(status);
  }));

  router.post('/pairing-code', asyncRoute(async (req, res) => {
    const tenant = await db.get('SELECT disabled FROM tenants WHERE id = ?', req.tenantId);
    if (tenant?.disabled) throw new HttpError(403, 'This account is disabled. Contact support.');
    const parsed = pairingCodeSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      throw new HttpError(400, 'Invalid phone number. Enter it with country code, e.g. 919999999999.');
    }
    try {
      const result = await sessions.requestPairingCode(req.tenantId!, parsed.data.phone);
      res.json(result);
    } catch (err) {
      if (err instanceof PairingCodeError) throw new HttpError(err.status, err.message);
      throw err;
    }
  }));

  // Restart/Reconnect from database-stored auth — no QR/pairing code when
  // the device is still linked in WhatsApp (e.g. after a server restart).
  router.post('/restart', asyncRoute(async (req, res) => {
    const tenant = await db.get('SELECT disabled FROM tenants WHERE id = ?', req.tenantId);
    if (tenant?.disabled) throw new HttpError(403, 'This account is disabled. Contact support.');
    try {
      res.json(await sessions.restart(req.tenantId!));
    } catch (err) {
      if (err instanceof RestartSessionError) throw new HttpError(err.status, err.message);
      throw err;
    }
  }));

  router.get('/status', asyncRoute(async (req, res) => {
    res.json(await sessions.status(req.tenantId!));
  }));

  router.post('/disconnect', asyncRoute(async (req, res) => {
    const parsed = z.object({ logout: z.boolean().default(false) }).strict().safeParse(req.body ?? {});
    if (!parsed.success) throw new HttpError(400, 'Invalid input: logout must be a boolean');
    await sessions.disconnect(req.tenantId!, parsed.data.logout);
    res.json({ ok: true, status: 'closed' });
  }));

  return router;
}
