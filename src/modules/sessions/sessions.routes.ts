import { Router } from 'express';
import { z } from 'zod';
import type { Config } from '../../config/env.js';
import type { Database } from '../../db/database.js';
import { HttpError } from '../../lib/errors.js';
import { getEffectiveLimits } from '../../lib/plan-limits.js';
import { asyncRoute, requireJwtOrApiKey } from '../../middleware/auth.js';
import { normalizePhone } from '../messages/messages.routes.js';
import {
  PairingCodeError, RestartSessionError, SessionError,
  type SessionManager, type SessionRow,
} from './session-manager.js';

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

const createSessionSchema = z.object({
  name: z.string().trim().min(1).max(80).nullable().optional(),
  // Platform's own id for this number/user, e.g. "user_123". Unique per tenant.
  externalId: z.string().trim().min(1).max(128)
    .regex(/^[A-Za-z0-9._:@+-]+$/, 'externalId may contain letters, digits and . _ : @ + -')
    .nullable().optional(),
}).strict();

const disconnectSchema = z.object({ logout: z.boolean().default(false) }).strict();

/** Tenant is always resolved from JWT/API key — never from client input. */
export function sessionRoutes(config: Config, db: Database, sessions: SessionManager) {
  const router = Router();
  router.use(requireJwtOrApiKey(config, db));

  const assertNotDisabled = async (tenantId: string) => {
    const tenant = await db.get('SELECT disabled FROM tenants WHERE id = ?', tenantId);
    if (tenant?.disabled) throw new HttpError(403, 'This account is disabled. Contact support.');
  };

  /** Session row of this tenant or 404 (cross-tenant ids look nonexistent). */
  const ownSession = async (tenantId: string, sessionId: string): Promise<SessionRow> => {
    const row = await sessions.getSessionRow(tenantId, sessionId);
    if (!row) throw new HttpError(404, 'Session not found');
    return row;
  };

  /** Start a session and wait briefly for a QR/open event. */
  const connectAndWait = async (row: SessionRow) => {
    try {
      await sessions.startSession(row);
    } catch (err) {
      // e.g. deleted mid-start (404), disabled/downgraded (403): these
      // used to escape as 500s because only Pairing/Restart errors mapped.
      if (err instanceof SessionError) throw new HttpError(err.status, err.message);
      throw err;
    }
    const deadline = Date.now() + 5000;
    let session = await sessions.sessionObject(row);
    while (Date.now() < deadline && session.status === 'connecting') {
      await new Promise((r) => setTimeout(r, 250));
      const fresh = await sessions.getSessionRow(row.tenant_id, row.id);
      session = await sessions.sessionObject(fresh ?? row);
    }
    return session;
  };

  const pairing = async (row: SessionRow, body: unknown) => {
    const parsed = pairingCodeSchema.safeParse(body ?? {});
    if (!parsed.success) {
      throw new HttpError(400, 'Invalid phone number. Enter it with country code, e.g. 919999999999.');
    }
    try {
      return await sessions.requestPairingCodeForSession(row, parsed.data.phone);
    } catch (err) {
      if (err instanceof PairingCodeError) throw new HttpError(err.status, err.message);
      if (err instanceof SessionError) throw new HttpError(err.status, err.message);
      throw err;
    }
  };

  const restart = async (row: SessionRow) => {
    try {
      return await sessions.restartSession(row);
    } catch (err) {
      if (err instanceof RestartSessionError) throw new HttpError(err.status, err.message);
      if (err instanceof SessionError) throw new HttpError(err.status, err.message);
      throw err;
    }
  };

  const disconnect = async (row: SessionRow, body: unknown) => {
    const parsed = disconnectSchema.safeParse(body ?? {});
    if (!parsed.success) throw new HttpError(400, 'Invalid input: logout must be a boolean');
    return sessions.disconnectSession(row, parsed.data.logout);
  };

  // ---- multi-session CRUD -------------------------------------------------

  router.post('/', asyncRoute(async (req, res) => {
    await assertNotDisabled(req.tenantId!);
    const parsed = createSessionSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      throw new HttpError(400, 'Invalid input: name (1-80 chars) and externalId (1-128 chars) are optional', parsed.error.flatten());
    }
    try {
      const row = await sessions.createSession(req.tenantId!, {
        name: parsed.data.name ?? null,
        externalId: parsed.data.externalId ?? null,
      });
      res.status(201).json({ session: await sessions.sessionObject(row) });
    } catch (err) {
      if (err instanceof SessionError) throw new HttpError(err.status, err.message);
      throw err;
    }
  }));

  router.get('/', asyncRoute(async (req, res) => {
    // Lazy default: legacy tenants always see (at least) their default.
    await sessions.ensureDefaultSession(req.tenantId!);
    const list = await sessions.listSessionObjects(req.tenantId!);
    const limits = await getEffectiveLimits(db, req.tenantId!);
    res.json({
      sessions: list,
      usage: { used: list.length, limit: limits?.maxSessions ?? 1 },
    });
  }));

  // ---- legacy single-session endpoints (default session) -------------------
  // Defined before /:id so GET /status is not captured as a session id.

  router.post('/connect', asyncRoute(async (req, res) => {
    await assertNotDisabled(req.tenantId!);
    const row = await sessions.ensureDefaultSession(req.tenantId!);
    await connectAndWait(row);
    res.json(await sessions.status(req.tenantId!));
  }));

  router.post('/pairing-code', asyncRoute(async (req, res) => {
    await assertNotDisabled(req.tenantId!);
    const row = await sessions.ensureDefaultSession(req.tenantId!);
    res.json(await pairing(row, req.body));
  }));

  // Restart/Reconnect from database-stored auth — no QR/pairing code when
  // the device is still linked in WhatsApp (e.g. after a server restart).
  router.post('/restart', asyncRoute(async (req, res) => {
    await assertNotDisabled(req.tenantId!);
    const row = await sessions.ensureDefaultSession(req.tenantId!);
    await restart(row);
    res.json(await sessions.status(req.tenantId!));
  }));

  router.get('/status', asyncRoute(async (req, res) => {
    res.json(await sessions.status(req.tenantId!));
  }));

  router.post('/disconnect', asyncRoute(async (req, res) => {
    const row = await sessions.ensureDefaultSession(req.tenantId!);
    res.json(await disconnect(row, req.body));
  }));

  // ---- per-session endpoints ------------------------------------------------

  router.get('/:id', asyncRoute(async (req, res) => {
    const row = await ownSession(req.tenantId!, req.params.id);
    res.json({ session: await sessions.sessionObject(row) });
  }));

  router.delete('/:id', asyncRoute(async (req, res) => {
    try {
      // Allowed even for disabled tenants (cleanup). Deleting the default
      // promotes the oldest remaining session; deleting the only session
      // recreates a fresh empty default.
      res.json(await sessions.deleteSession(req.tenantId!, req.params.id));
    } catch (err) {
      if (err instanceof SessionError) throw new HttpError(err.status, err.message);
      throw err;
    }
  }));

  router.post('/:id/connect', asyncRoute(async (req, res) => {
    await assertNotDisabled(req.tenantId!);
    const row = await ownSession(req.tenantId!, req.params.id);
    res.json(await connectAndWait(row));
  }));

  router.post('/:id/pairing-code', asyncRoute(async (req, res) => {
    await assertNotDisabled(req.tenantId!);
    const row = await ownSession(req.tenantId!, req.params.id);
    res.json(await pairing(row, req.body));
  }));

  router.post('/:id/restart', asyncRoute(async (req, res) => {
    await assertNotDisabled(req.tenantId!);
    const row = await ownSession(req.tenantId!, req.params.id);
    res.json(await restart(row));
  }));

  router.post('/:id/disconnect', asyncRoute(async (req, res) => {
    const row = await ownSession(req.tenantId!, req.params.id);
    res.json(await disconnect(row, req.body));
  }));

  return router;
}
