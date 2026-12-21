import { Router } from 'express';
import { z } from 'zod';
import type { Config } from '../../config/env.js';
import type { Database } from '../../db/database.js';
import { HttpError } from '../../lib/errors.js';
import { asyncRoute, requireAdmin } from '../../middleware/auth.js';

/**
 * External WapiX admin panel APIs.
 * Guarded by dashboard JWT + admin role in DB (see ADMIN_EMAILS).
 * Admins see cross-tenant data by design; customers never reach these routes.
 */
export function adminRoutes(config: Config, db: Database) {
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

  return router;
}
