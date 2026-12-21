import { Router } from 'express';
import { z } from 'zod';
import type { Config } from '../../config/env.js';
import type { Database } from '../../db/database.js';
import { HttpError } from '../../lib/errors.js';
import { asyncRoute, requireAdmin } from '../../middleware/auth.js';
import {
  DEFAULT_MIDDLEWARE_SETTINGS, PRESET_NAMES, loadMiddlewareSettings,
  middlewareSettingsPatchSchema, middlewareSettingsSchema, presetSummaries,
  saveMiddlewareSettings,
} from '../middleware/settings.js';
import {
  MiddlewareControlError, type SessionManager,
} from '../sessions/session-manager.js';

/**
 * External WapiX admin panel APIs.
 * Guarded by dashboard JWT + admin role in DB (see ADMIN_EMAILS).
 * Admins see cross-tenant data by design; customers never reach these routes.
 */
export function adminRoutes(config: Config, db: Database, sessions?: SessionManager) {
  const router = Router();
  router.use(requireAdmin(config, db));

  const monthStartIso = () => {
    const d = new Date();
    d.setUTCDate(1);
    d.setUTCHours(0, 0, 0, 0);
    return d.toISOString();
  };

  router.get('/stats', asyncRoute(async (_req, res) => {
    const users = (await db.get('SELECT COUNT(*) AS c FROM users')).c;
    const tenants = (await db.get('SELECT COUNT(*) AS c FROM tenants')).c;
    const disabledTenants = (await db.get('SELECT COUNT(*) AS c FROM tenants WHERE disabled = 1')).c;
    const messagesThisMonth = (await db.get(
      `SELECT COUNT(*) AS c FROM messages WHERE created_at >= ?
       AND status IN ('queued','sending','sent')`, monthStartIso(),
    )).c;
    const messagesTotal = (await db.get('SELECT COUNT(*) AS c FROM messages')).c;
    const activeSessions = (await db.get("SELECT COUNT(*) AS c FROM sessions WHERE status = 'open'")).c;
    const tenantsByPlan = await db.all(
      'SELECT plan_id AS plan, COUNT(*) AS count FROM tenants GROUP BY plan_id ORDER BY plan_id',
    );
    res.json({
      users, tenants, disabledTenants, messagesThisMonth, messagesTotal,
      activeSessions, tenantsByPlan,
    });
  }));

  router.get('/tenants', asyncRoute(async (req, res) => {
    const parsed = z.object({
      limit: z.coerce.number().int().min(1).max(200).default(100),
      offset: z.coerce.number().int().min(0).max(100_000).default(0),
      search: z.string().trim().max(120).optional(),
    }).strict().safeParse(req.query);
    if (!parsed.success) throw new HttpError(400, 'Invalid pagination/search');
    const { limit, offset, search } = parsed.data;
    const like = search ? `%${search.replace(/[%_]/g, '')}%` : null;
    const where = like ? 'WHERE (t.name LIKE ? OR u.email LIKE ?)' : '';
    const params: any[] = like ? [like, like] : [];
    const total = (await db.get(
      `SELECT COUNT(*) AS c FROM tenants t JOIN users u ON u.id = t.user_id ${where}`, ...params,
    )).c;
    const tenants = (await db.all(
      `SELECT t.id, t.name, t.plan_id AS plan, t.disabled, t.created_at,
              t.middleware_preset,
              u.email AS owner_email, u.role AS owner_role,
              p.monthly_message_limit AS monthly_limit,
              COALESCE(s.status, 'closed') AS session_status, s.phone AS session_phone,
              COALESCE(mu.used, 0) AS used_this_month
       FROM tenants t
       JOIN users u ON u.id = t.user_id
       JOIN plans p ON p.id = t.plan_id
       LEFT JOIN sessions s ON s.tenant_id = t.id
       LEFT JOIN (SELECT tenant_id, COUNT(*) AS used FROM messages
                    WHERE created_at >= ? AND status IN ('queued','sending','sent')
                    GROUP BY tenant_id) mu ON mu.tenant_id = t.id
       ${where}
       ORDER BY t.created_at DESC LIMIT ? OFFSET ?`,
      monthStartIso(), ...params, limit, offset,
    )).map((t: any) => ({ ...t, disabled: Boolean(t.disabled) }));
    res.json({ tenants, pagination: { limit, offset, total } });
  }));

  router.patch('/tenants/:id/plan', asyncRoute(async (req, res) => {
    const parsed = z.object({ plan: z.string().trim().min(1).max(40) }).strict().safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, 'Invalid plan');
    const plan = await db.get('SELECT id FROM plans WHERE id = ?', parsed.data.plan);
    if (!plan) throw new HttpError(400, 'Unknown plan');
    const result: any = await db.run('UPDATE tenants SET plan_id = ? WHERE id = ?', parsed.data.plan, req.params.id);
    if (!result.changes) throw new HttpError(404, 'Tenant not found');
    res.json({ ok: true, tenantId: req.params.id, plan: parsed.data.plan });
  }));

  router.patch('/tenants/:id/disabled', asyncRoute(async (req, res) => {
    const parsed = z.object({ disabled: z.boolean() }).strict().safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, 'disabled must be a boolean');
    const result: any = await db.run(
      'UPDATE tenants SET disabled = ? WHERE id = ?', parsed.data.disabled ? 1 : 0, req.params.id,
    );
    if (!result.changes) throw new HttpError(404, 'Tenant not found');
    res.json({ ok: true, tenantId: req.params.id, disabled: parsed.data.disabled });
  }));

  // ---- Middleware Control -------------------------------------------------
  // Middleware code/defaults are never changed here; admins only choose the
  // supported wrapSocket config. Changes apply on each customer's next
  // WhatsApp reconnect (there is no live config-change API in the middleware).

  router.get('/middleware', asyncRoute(async (_req, res) => {
    res.json({
      settings: await loadMiddlewareSettings(db),
      defaults: DEFAULT_MIDDLEWARE_SETTINGS,
      presets: presetSummaries(),
      appliesOn: 'next-reconnect',
    });
  }));

  const saveSettings = async (settings: unknown) => {
    const parsed = middlewareSettingsSchema.safeParse(settings);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new HttpError(400, `Invalid middleware setting: ${issue.path.join('.')} ${issue.message}`);
    }
    const saved = await saveMiddlewareSettings(db, parsed.data);
    sessions?.invalidateMiddlewareSettings();
    return saved;
  };

  router.put('/middleware', asyncRoute(async (req, res) => {
    res.json({ ok: true, settings: await saveSettings(req.body), appliesOn: 'next-reconnect' });
  }));

  router.patch('/middleware', asyncRoute(async (req, res) => {
    const parsed = middlewareSettingsPatchSchema.safeParse(req.body);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new HttpError(400, `Invalid middleware setting: ${issue.path.join('.')} ${issue.message}`);
    }
    const merged = { ...(await loadMiddlewareSettings(db)), ...parsed.data };
    res.json({ ok: true, settings: await saveSettings(merged), appliesOn: 'next-reconnect' });
  }));

  router.post('/middleware/reset', asyncRoute(async (_req, res) => {
    res.json({
      ok: true,
      settings: await saveSettings({ ...DEFAULT_MIDDLEWARE_SETTINGS }),
      appliesOn: 'next-reconnect',
    });
  }));

  router.get('/middleware/health', asyncRoute(async (_req, res) => {
    const tenants = await db.all(
      `SELECT t.id, t.name, t.plan_id AS plan, t.middleware_preset,
              u.email AS owner_email,
              COALESCE(s.status, 'closed') AS session_status, s.phone AS session_phone
       FROM tenants t
       JOIN users u ON u.id = t.user_id
       LEFT JOIN sessions s ON s.tenant_id = t.id
       ORDER BY t.created_at DESC LIMIT 200`,
    );
    res.json({
      customers: tenants.map((t: any) => ({
        tenantId: t.id,
        name: t.name,
        ownerEmail: t.owner_email,
        plan: t.plan,
        middlewarePreset: t.middleware_preset ?? null,
        storedStatus: t.session_status,
        phone: t.session_phone ?? null,
        // Live antiban stats when the session is running in this process;
        // otherwise stored status only (stats fields null).
        ...(sessions ? sessions.antibanHealth(t.id) : {
          live: false, status: t.session_status, paused: false,
          risk: null, riskScore: null, riskReasons: [], recommendation: null,
          warmUp: null, rateLimiter: null, messagesAllowed: null,
          messagesBlocked: null, appliedConfig: null,
        }),
      })),
    });
  }));

  const pauseResume = (paused: boolean) => asyncRoute(async (req, res) => {
    if (!sessions) throw new HttpError(503, 'Session manager unavailable');
    const tenant = await db.get('SELECT id FROM tenants WHERE id = ?', req.params.id);
    if (!tenant) throw new HttpError(404, 'Tenant not found');
    try {
      res.json({ ok: true, ...sessions.setAntibanPaused(req.params.id, paused) });
    } catch (err) {
      if (err instanceof MiddlewareControlError) throw new HttpError(err.status, err.message);
      throw err;
    }
  });
  router.post('/middleware/tenants/:id/pause', pauseResume(true));
  router.post('/middleware/tenants/:id/resume', pauseResume(false));

  // Per-customer preset override (null = global settings).
  router.patch('/middleware/tenants/:id/preset', asyncRoute(async (req, res) => {
    const parsed = z.object({
      preset: z.enum(PRESET_NAMES).nullable(),
    }).strict().safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, 'preset must be a valid preset name or null');
    const result: any = await db.run(
      'UPDATE tenants SET middleware_preset = ? WHERE id = ?',
      parsed.data.preset, req.params.id,
    );
    if (!result.changes) throw new HttpError(404, 'Tenant not found');
    sessions?.invalidateMiddlewareSettings();
    res.json({
      ok: true, tenantId: req.params.id,
      middlewarePreset: parsed.data.preset, appliesOn: 'next-reconnect',
    });
  }));

  return router;
}
