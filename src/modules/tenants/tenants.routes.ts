import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import type { Config } from '../../config/env.js';
import type { Database } from '../../db/database.js';
import { HttpError } from '../../lib/errors.js';
import { getEffectiveLimits } from '../../lib/plan-limits.js';
import { checkWebhookUrlResolved } from '../../lib/url-safety.js';
import { asyncRoute, requireJwt, requireJwtOrApiKey } from '../../middleware/auth.js';
import { ensureDefaultSessionRow } from '../sessions/session-store.js';
import { DEFAULT_START_REPLY, DEFAULT_STOP_REPLY } from '../../lib/auto-reply.js';

export function tenantRoutes(config: Config, db: Database) {
  const router = Router();

  router.get('/plans', asyncRoute(async (_req, res) => {
    // Custom (contact-sales) last: price_inr 0 is a sentinel, is_custom=1
    // tells clients to display "Custom" instead of a price.
    const plans = await db.all(
      `SELECT id, name, monthly_message_limit, price_inr,
              COALESCE(max_sessions, 1) AS max_sessions,
              COALESCE(is_custom, 0) AS is_custom
       FROM plans ORDER BY COALESCE(is_custom, 0), price_inr, id`,
    );
    res.json({ plans });
  }));

  router.get('/usage', requireJwtOrApiKey(config, db), asyncRoute(async (req, res) => {
    const limits = await getEffectiveLimits(db, req.tenantId!);
    if (!limits) throw new HttpError(404, 'Tenant not found');
    // Lazy default so session usage counts the default session too.
    await ensureDefaultSessionRow(db, req.tenantId!);
    const monthStart = new Date(); monthStart.setUTCDate(1); monthStart.setUTCHours(0, 0, 0, 0);
    const usage = await db.get(
      `SELECT COUNT(*) AS c FROM messages WHERE tenant_id = ? AND created_at >= ?
       AND status IN ('queued','sending','sent')
       AND COALESCE(is_system, 0) = 0`,
      req.tenantId, monthStart.toISOString(),
    );
    const sessionCount = (await db.get(
      'SELECT COUNT(*) AS c FROM sessions WHERE tenant_id = ?', req.tenantId,
    )).c;
    res.json({
      plan: limits.planId,
      // Effective limits: custom-plan per-tenant overrides already applied.
      monthlyLimit: limits.messageLimit,
      usedThisMonth: usage.c,
      remaining: Math.max(0, limits.messageLimit - usage.c),
      maxSessions: limits.maxSessions,
      sessions: { used: sessionCount, limit: limits.maxSessions },
      isCustom: limits.isCustom,
      customMessageLimit: limits.customMessageLimit,
      customMaxSessions: limits.customMaxSessions,
    });
  }));

  router.put('/tenant/webhook', requireJwt(config, db), asyncRoute(async (req, res) => {
    const parsed = z.object({
      url: z.string().trim().min(1).max(2048),
      secret: z.string().min(16).max(256).optional(),
    }).strict().safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, 'Invalid webhook URL');
    const tenant = await db.get('SELECT disabled FROM tenants WHERE id = ?', req.tenantId);
    if (tenant?.disabled) throw new HttpError(403, 'This account is disabled. Contact support.');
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

  // STOP/START auto-reply texts (null = built-in default). The per-send
  // stopAutoReply flag decides whether a confirmation is sent at all;
  // these only change its wording.
  router.get('/tenant/auto-reply', requireJwtOrApiKey(config, db), asyncRoute(async (req, res) => {
    const tenant = await db.get(
      'SELECT stop_reply_text, start_reply_text FROM tenants WHERE id = ?', req.tenantId,
    );
    if (!tenant) throw new HttpError(404, 'Tenant not found');
    res.json({
      stopReplyText: tenant.stop_reply_text ?? null,
      startReplyText: tenant.start_reply_text ?? null,
      defaults: {
        stopReplyText: DEFAULT_STOP_REPLY,
        startReplyText: DEFAULT_START_REPLY,
      },
    });
  }));

  router.put('/tenant/auto-reply', requireJwtOrApiKey(config, db), asyncRoute(async (req, res) => {
    const parsed = z.object({
      stopReplyText: z.string().trim().max(500).nullable().optional(),
      startReplyText: z.string().trim().max(500).nullable().optional(),
    }).strict().safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, 'Invalid auto-reply text (max 500 chars)');
    const clean = (v: string | null | undefined) => (v ? v : null);
    await db.run(
      `UPDATE tenants SET
         stop_reply_text = CASE WHEN ? = 1 THEN ? ELSE stop_reply_text END,
         start_reply_text = CASE WHEN ? = 1 THEN ? ELSE start_reply_text END
       WHERE id = ?`,
      parsed.data.stopReplyText !== undefined ? 1 : 0, clean(parsed.data.stopReplyText),
      parsed.data.startReplyText !== undefined ? 1 : 0, clean(parsed.data.startReplyText),
      req.tenantId,
    );
    const tenant = await db.get(
      'SELECT stop_reply_text, start_reply_text FROM tenants WHERE id = ?', req.tenantId,
    );
    res.json({
      ok: true,
      stopReplyText: tenant?.stop_reply_text ?? null,
      startReplyText: tenant?.start_reply_text ?? null,
    });
  }));

  return router;
}
