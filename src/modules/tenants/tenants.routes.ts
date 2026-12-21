import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import type { Config } from '../../config/env.js';
import type { Database } from '../../db/database.js';
import { HttpError } from '../../lib/errors.js';
import { checkWebhookUrlResolved } from '../../lib/url-safety.js';
import { asyncRoute, requireJwt, requireJwtOrApiKey } from '../../middleware/auth.js';

export function tenantRoutes(config: Config, db: Database) {
  const router = Router();

  router.get('/plans', asyncRoute(async (_req, res) => {
    res.json({ plans: await db.all('SELECT id, name, monthly_message_limit, price_inr FROM plans ORDER BY price_inr') });
  }));

  router.get('/usage', requireJwtOrApiKey(config, db), asyncRoute(async (req, res) => {
    const tenant = await db.get(
      `SELECT t.plan_id, p.monthly_message_limit FROM tenants t
       JOIN plans p ON p.id = t.plan_id WHERE t.id = ?`, req.tenantId,
    );
    if (!tenant) throw new HttpError(404, 'Tenant not found');
    const monthStart = new Date(); monthStart.setUTCDate(1); monthStart.setUTCHours(0, 0, 0, 0);
    const usage = await db.get(
      `SELECT COUNT(*) AS c FROM messages WHERE tenant_id = ? AND created_at >= ?
       AND status IN ('queued','sending','sent')`,
      req.tenantId, monthStart.toISOString(),
    );
    res.json({
      plan: tenant.plan_id,
      monthlyLimit: tenant.monthly_message_limit,
      usedThisMonth: usage.c,
      remaining: Math.max(0, tenant.monthly_message_limit - usage.c),
    });
  }));

  router.put('/tenant/webhook', requireJwt(config, db), asyncRoute(async (req, res) => {
    const parsed = z.object({
      url: z.string().trim().min(1).max(2048),
      secret: z.string().min(16).max(256).optional(),
    }).strict().safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, 'Invalid webhook URL');
    const check = await checkWebhookUrlResolved(parsed.data.url, config.NODE_ENV);
    if (!check.ok) throw new HttpError(400, check.reason);
    const secret = parsed.data.secret ?? crypto.randomBytes(32).toString('hex');
    await db.run('UPDATE tenants SET webhook_url = ?, webhook_secret = ? WHERE id = ?',
      check.url.toString(), secret, req.tenantId);
    res.json({ ok: true, webhookUrl: check.url.toString(), webhookSecret: secret,
      note: 'Verify x-gateway-signature = sha256=HMAC_SHA256(secret, raw body). Save the secret now.' });
  }));

  router.delete('/tenant/webhook', requireJwt(config, db), asyncRoute(async (req, res) => {
    await db.run('UPDATE tenants SET webhook_url = NULL, webhook_secret = NULL WHERE id = ?', req.tenantId);
    res.json({ ok: true });
  }));

  return router;
}
