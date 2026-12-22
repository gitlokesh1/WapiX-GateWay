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
       AND status IN ('queued','sending','sent')
       AND COALESCE(is_system, 0) = 0`, monthStartIso(),
    )).c;
    const messagesTotal = (await db.get('SELECT COUNT(*) AS c FROM messages')).c;
    // Live sockets are the truth; stored 'open' can be stale after a crash
    // (the tenants list already reports live counts the same way).
    const activeSessions = sessions
      ? sessions.liveOpenTotal()
      : (await db.get("SELECT COUNT(*) AS c FROM sessions WHERE status = 'open'")).c;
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
    const like = search ? `%${search.replace(/[\\%_]/g, (c) => `\\${c}`)}%` : null;
    const where = like ? "WHERE (t.name LIKE ? ESCAPE '\\' OR u.email LIKE ? ESCAPE '\\')" : '';
    const params: any[] = like ? [like, like] : [];
    const total = (await db.get(
      `SELECT COUNT(*) AS c FROM tenants t JOIN users u ON u.id = t.user_id ${where}`, ...params,
    )).c;
    const tenants = (await db.all(
      `SELECT t.id, t.name, t.plan_id AS plan, t.disabled, t.created_at,
              t.middleware_preset,
              t.custom_message_limit, t.custom_max_sessions,
              u.email AS owner_email, u.role AS owner_role,
              p.monthly_message_limit AS monthly_limit,
              COALESCE(p.max_sessions, 1) AS plan_max_sessions,
              COALESCE(p.is_custom, 0) AS is_custom,
              -- Compat: session_status/session_phone describe the DEFAULT session.
              COALESCE(s.status, 'closed') AS session_status, s.phone AS session_phone,
              (SELECT COUNT(*) FROM sessions sc WHERE sc.tenant_id = t.id)
                AS session_count,
              (SELECT COUNT(*) FROM sessions so
                WHERE so.tenant_id = t.id AND so.status = 'open')
                AS connected_sessions,
              COALESCE(mu.used, 0) AS used_this_month
       FROM tenants t
       JOIN users u ON u.id = t.user_id
       JOIN plans p ON p.id = t.plan_id
       LEFT JOIN sessions s ON s.tenant_id = t.id AND s.is_default = 1
       LEFT JOIN (SELECT tenant_id, COUNT(*) AS used FROM messages
                    WHERE created_at >= ? AND status IN ('queued','sending','sent')
                      AND COALESCE(is_system, 0) = 0
                    GROUP BY tenant_id) mu ON mu.tenant_id = t.id
       ${where}
       ORDER BY t.created_at DESC LIMIT ? OFFSET ?`,
      monthStartIso(), ...params, limit, offset,
    )).map((t: any) => ({
      ...t,
      disabled: Boolean(t.disabled),
      is_custom: Boolean(t.is_custom),
      // Live sockets are the truth in this process; stored 'open' can be
      // stale after a crash. Without a session manager, keep stored count.
      connected_sessions: sessions ? sessions.liveOpenCount(t.id) : t.connected_sessions,
    }));
    res.json({ tenants, pagination: { limit, offset, total } });
  }));

  router.patch('/tenants/:id/plan', asyncRoute(async (req, res) => {
    const parsed = z.object({ plan: z.string().trim().min(1).max(40) }).strict().safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, 'Invalid plan');
    const plan = await db.get('SELECT id FROM plans WHERE id = ?', parsed.data.plan);
    if (!plan) throw new HttpError(400, 'Unknown plan');
    const result: any = await db.run('UPDATE tenants SET plan_id = ? WHERE id = ?', parsed.data.plan, req.params.id);
    if (!result.changes) throw new HttpError(404, 'Tenant not found');
    // Downgrade below the session count: excess live numbers come down
    // now (credentials kept), not whenever they happen to reconnect.
    const disconnectedSessions = sessions
      ? await sessions.disconnectExcessSessions(req.params.id).catch(() => 0)
      : 0;
    res.json({ ok: true, tenantId: req.params.id, plan: parsed.data.plan, disconnectedSessions });
  }));

  router.patch('/tenants/:id/disabled', asyncRoute(async (req, res) => {
    const parsed = z.object({ disabled: z.boolean() }).strict().safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, 'disabled must be a boolean');
    const result: any = await db.run(
      'UPDATE tenants SET disabled = ? WHERE id = ?', parsed.data.disabled ? 1 : 0, req.params.id,
    );
    if (!result.changes) throw new HttpError(404, 'Tenant not found');
    // Disabling must stop live WhatsApp sessions too, not just block new
    // connects/sends: an open socket kept receiving (webhooks) and its
    // queued messages kept delivering. No logout — re-enable + restart
    // restores the same linked numbers.
    const disconnectedSessions = parsed.data.disabled && sessions
      ? await sessions.disconnectAllForTenant(req.params.id).catch(() => 0)
      : 0;
    res.json({
      ok: true, tenantId: req.params.id, disabled: parsed.data.disabled, disconnectedSessions,
    });
  }));

  // Custom-plan per-tenant limit overrides. Only take effect while the
  // tenant is on the custom plan (see getEffectiveLimits); null clears an
  // override back to the plan's base limit. Either field may be sent.
  router.patch('/tenants/:id/custom-limits', asyncRoute(async (req, res) => {
    const parsed = z.object({
      customMessageLimit: z.number().int().positive().max(10_000_000).nullable().optional(),
      customMaxSessions: z.number().int().positive().max(10_000).nullable().optional(),
    }).strict()
      .refine(
        (v) => v.customMessageLimit !== undefined || v.customMaxSessions !== undefined,
        { message: 'Provide customMessageLimit and/or customMaxSessions' },
      )
      .safeParse(req.body);
    if (!parsed.success) {
      throw new HttpError(400, 'customMessageLimit/customMaxSessions must be positive integers or null');
    }
    const tenant = await db.get('SELECT id FROM tenants WHERE id = ?', req.params.id);
    if (!tenant) throw new HttpError(404, 'Tenant not found');
    const sets: string[] = [];
    const params: any[] = [];
    if (parsed.data.customMessageLimit !== undefined) {
      sets.push('custom_message_limit = ?');
      params.push(parsed.data.customMessageLimit);
    }
    if (parsed.data.customMaxSessions !== undefined) {
      sets.push('custom_max_sessions = ?');
      params.push(parsed.data.customMaxSessions);
    }
    await db.run(`UPDATE tenants SET ${sets.join(', ')} WHERE id = ?`, ...params, req.params.id);
    const row = await db.get(
      'SELECT custom_message_limit, custom_max_sessions FROM tenants WHERE id = ?',
      req.params.id,
    );
    const disconnectedSessions = sessions
      ? await sessions.disconnectExcessSessions(req.params.id).catch(() => 0)
      : 0;
    res.json({
      ok: true, tenantId: req.params.id,
      customMessageLimit: row.custom_message_limit ?? null,
      customMaxSessions: row.custom_max_sessions ?? null,
      disconnectedSessions,
    });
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
    // Merge inside a serialized transaction: concurrent PATCHes used to
    // load-merge-save over each other and silently drop one update.
    const settings = await db.transaction(async (tx) => {
      await tx.lockKey('middleware-settings');
      const merged = { ...(await loadMiddlewareSettings(tx)), ...parsed.data };
      const valid = middlewareSettingsSchema.safeParse(merged);
      if (!valid.success) {
        const issue = valid.error.issues[0];
        throw new HttpError(400, `Invalid middleware setting: ${issue.path.join('.')} ${issue.message}`);
      }
      return saveMiddlewareSettings(tx, valid.data);
    });
    sessions?.invalidateMiddlewareSettings();
    res.json({ ok: true, settings, appliesOn: 'next-reconnect' });
  }));

  router.post('/middleware/reset', asyncRoute(async (_req, res) => {
    res.json({
      ok: true,
      settings: await saveSettings({ ...DEFAULT_MIDDLEWARE_SETTINGS }),
      appliesOn: 'next-reconnect',
    });
  }));

  router.get('/middleware/health', asyncRoute(async (req, res) => {
    const parsed = z.object({
      limit: z.coerce.number().int().min(1).max(200).default(200),
      offset: z.coerce.number().int().min(0).max(100_000).default(0),
    }).strict().safeParse(req.query);
    if (!parsed.success) throw new HttpError(400, 'Invalid pagination');
    const { limit, offset } = parsed.data;
    const total = (await db.get('SELECT COUNT(*) AS c FROM tenants')).c;
    const tenants = await db.all(
      `SELECT t.id, t.name, t.plan_id AS plan, t.middleware_preset,
              u.email AS owner_email,
              COALESCE(s.status, 'closed') AS session_status, s.phone AS session_phone
       FROM tenants t
       JOIN users u ON u.id = t.user_id
       -- Compat fields describe the DEFAULT session.
       LEFT JOIN sessions s ON s.tenant_id = t.id AND s.is_default = 1
       ORDER BY t.created_at DESC LIMIT ? OFFSET ?`,
      limit, offset,
    );
    const sessionRows = tenants.length
      ? await db.all(
        `SELECT id, tenant_id, name, external_id, is_default, status, phone,
                created_at, updated_at, last_connected_at
         FROM sessions
         WHERE tenant_id IN (${tenants.map(() => '?').join(',')})
         ORDER BY is_default DESC, created_at, id`,
        ...tenants.map((t: any) => t.id),
      )
      : [];
    const sessionsByTenant = new Map<string, any[]>();
    for (const row of sessionRows) {
      const list = sessionsByTenant.get(row.tenant_id) ?? [];
      list.push(row);
      sessionsByTenant.set(row.tenant_id, list);
    }
    const emptyHealth = (storedStatus: string) => ({
      live: false, status: storedStatus, paused: false,
      risk: null, riskScore: null, riskReasons: [], recommendation: null,
      warmUp: null, rateLimiter: null, messagesAllowed: null,
      messagesBlocked: null, appliedConfig: null,
    });
    res.json({
      pagination: { limit, offset, total },
      customers: tenants.map((t: any) => ({
        tenantId: t.id,
        name: t.name,
        ownerEmail: t.owner_email,
        plan: t.plan,
        middlewarePreset: t.middleware_preset ?? null,
        // Compat: top-level fields describe the DEFAULT session.
        storedStatus: t.session_status,
        phone: t.session_phone ?? null,
        // Live antiban stats when the session is running in this process;
        // otherwise stored status only (stats fields null).
        ...(sessions ? sessions.antibanHealth(t.id) : emptyHealth(t.session_status)),
        // Every session of this tenant, default first, each with its own
        // live antiban health.
        sessions: (sessionsByTenant.get(t.id) ?? []).map((s: any) => ({
          sessionId: s.id,
          name: s.name,
          externalId: s.external_id ?? null,
          isDefault: Boolean(s.is_default),
          storedStatus: s.status,
          phone: s.phone ?? null,
          createdAt: s.created_at,
          updatedAt: s.updated_at,
          lastConnectedAt: s.last_connected_at ?? null,
          ...(sessions ? sessions.antibanHealthForSession(s.id) : emptyHealth(s.status)),
        })),
      })),
    });
  }));

  // Tenant-level pause/resume: applies to ALL live sessions of the tenant
  // and reports count + sessionIds.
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

  // Per-session pause/resume.
  const pauseResumeSession = (paused: boolean) => asyncRoute(async (req, res) => {
    if (!sessions) throw new HttpError(503, 'Session manager unavailable');
    const row = await db.get(
      'SELECT id, tenant_id FROM sessions WHERE id = ?', req.params.sessionId,
    );
    if (!row) throw new HttpError(404, 'Session not found');
    try {
      res.json({ ok: true, ...sessions.setAntibanPausedForSession(req.params.sessionId, paused) });
    } catch (err) {
      if (err instanceof MiddlewareControlError) throw new HttpError(err.status, err.message);
      throw err;
    }
  });
  router.post('/middleware/sessions/:sessionId/pause', pauseResumeSession(true));
  router.post('/middleware/sessions/:sessionId/resume', pauseResumeSession(false));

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
