import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import type { Config } from '../../config/env.js';
import type { Database } from '../../db/database.js';
import { newId, nowIso } from '../../lib/crypto.js';
import { HttpError } from '../../lib/errors.js';
import { asyncRoute, requireJwtOrApiKey } from '../../middleware/auth.js';
import type { MessageQueue } from '../../queue/message-queue.js';
import type { SessionManager } from '../sessions/session-manager.js';

/** Normalize to international digits (country code + number), e.g. 919999999999. */
export function normalizePhone(raw: string): string | null {
  const trimmed = raw.trim();
  if (!/^\+?[0-9\s()-]+$/.test(trimmed)) return null;
  const digits = trimmed.replace(/\D/g, '');
  if (digits.length < 10 || digits.length > 15) return null;
  if (digits.startsWith('0')) return null; // must include country code
  return digits;
}

export const sendMessageSchema = z.object({
  to: z.string().min(7).max(24).transform((v, ctx) => {
    const normalized = normalizePhone(v);
    if (!normalized) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'to must be an international number with country code, e.g. 919999999999' });
      return z.NEVER;
    }
    return normalized;
  }),
  text: z.string().min(1).max(4096),
  // Safety rule: only people who opted in / messaged first. No cold bulk.
  recipientOptIn: z.literal(true),
}).strict();

const MESSAGE_COLUMNS = 'id, recipient, text, status, provider_message_id, error, attempts, created_at, updated_at';

export function messageRoutes(config: Config, db: Database, sessions: SessionManager, queue: MessageQueue) {
  const router = Router();
  // Per-route auth (not router.use): this router is mounted at /api, so a
  // blanket middleware would block JWT-only tenant routes mounted after it.

  router.post('/send-message', requireJwtOrApiKey(config, db), asyncRoute(async (req, res) => {
    const parsed = sendMessageSchema.safeParse(req.body);
    if (!parsed.success) {
      throw new HttpError(400, 'Invalid input. recipientOptIn=true is required (opt-in recipients only)', parsed.error.flatten());
    }
    const tenantId = req.tenantId!;
    const { to, text } = parsed.data;
    const tenantRow = await db.get('SELECT disabled FROM tenants WHERE id = ?', tenantId);
    if (tenantRow?.disabled) throw new HttpError(403, 'This account is disabled. Contact support.');

    const idempotencyKey = req.header('idempotency-key') ?? null;
    if (idempotencyKey !== null && !/^[a-zA-Z0-9_-]{8,128}$/.test(idempotencyKey)) {
      throw new HttpError(400, 'Idempotency-Key must be 8-128 chars [A-Za-z0-9_-]');
    }
    const requestHash = crypto.createHash('sha256').update(JSON.stringify({ to, text })).digest('hex');

    // Idempotent replay: same key + same payload returns the original message.
    if (idempotencyKey) {
      const existing = await db.get(
        'SELECT id, status, request_hash FROM messages WHERE tenant_id = ? AND idempotency_key = ?',
        tenantId, idempotencyKey,
      );
      if (existing) {
        if (existing.request_hash !== requestHash) {
          throw new HttpError(409, 'Idempotency-Key already used with a different payload');
        }
        return res.status(200).json({ ok: true, messageId: existing.id, status: existing.status, idempotentReplay: true });
      }
    }

    // Fast plan-limit pre-check (authoritative check is in the transaction below).
    {
      const tenant = await db.get(
        `SELECT p.monthly_message_limit AS lim FROM tenants t JOIN plans p ON p.id = t.plan_id WHERE t.id = ?`,
        tenantId,
      );
      const monthStart = new Date(); monthStart.setUTCDate(1); monthStart.setUTCHours(0, 0, 0, 0);
      const used = (await db.get(
        `SELECT COUNT(*) AS c FROM messages WHERE tenant_id = ? AND created_at >= ?
         AND status IN ('queued','sending','sent')`,
        tenantId, monthStart.toISOString(),
      )).c;
      if (tenant && used >= tenant.lim) throw new HttpError(429, 'Monthly message limit reached for your plan');
    }

    if (!sessions.isOpen(tenantId)) {
      const id = newId();
      const now = nowIso();
      try {
        await db.run(
          "INSERT INTO messages (id, tenant_id, recipient, text, status, error, idempotency_key, request_hash, created_at, updated_at) VALUES (?,?,?,?,'failed','WhatsApp session is not connected',?,?,?,?)",
          id, tenantId, to, text, idempotencyKey, requestHash, now, now,
        );
      } catch { /* idempotency race: another request won; fall through to 409 */ }
      throw new HttpError(409, 'WhatsApp session is not connected. Connect via POST /api/sessions/connect and scan QR first', { messageId: id });
    }

    // Plan-limit check + insert in one transaction: no race past the limit.
    const id = newId();
    const now = nowIso();
    await db.transaction(async (tx) => {
      // Serialize concurrent sends for this tenant so the limit check+insert
      // cannot race past the plan limit (advisory lock on PostgreSQL).
      await tx.lockKey(`send:${tenantId}`);
      const tenant = await tx.get(
        `SELECT p.monthly_message_limit AS lim FROM tenants t JOIN plans p ON p.id = t.plan_id WHERE t.id = ?`,
        tenantId,
      );
      if (!tenant) throw new HttpError(404, 'Tenant not found');
      const monthStart = new Date(); monthStart.setUTCDate(1); monthStart.setUTCHours(0, 0, 0, 0);
      const used = (await db.get(
        `SELECT COUNT(*) AS c FROM messages WHERE tenant_id = ? AND created_at >= ?
         AND status IN ('queued','sending','sent')`,
        tenantId, monthStart.toISOString(),
      )).c;
      if (used >= tenant.lim) throw new HttpError(429, 'Monthly message limit reached for your plan');
      await db.run(
        "INSERT INTO messages (id, tenant_id, recipient, text, status, idempotency_key, request_hash, created_at, updated_at) VALUES (?,?,?,?,'queued',?,?,?,?)",
        id, tenantId, to, text, idempotencyKey, requestHash, now, now,
      );
    });

    queue.enqueue(id, tenantId, to, text);
    res.status(202).json({ ok: true, messageId: id, status: 'queued' });
  }));

  router.get('/messages', requireJwtOrApiKey(config, db), asyncRoute(async (req, res) => {
    const parsed = z.object({
      limit: z.coerce.number().int().min(1).max(200).default(50),
      offset: z.coerce.number().int().min(0).max(100_000).default(0),
      status: z.enum(['queued', 'sending', 'sent', 'failed', 'blocked']).optional(),
    }).safeParse(req.query);
    if (!parsed.success) throw new HttpError(400, 'Invalid pagination/status');
    const { limit, offset, status } = parsed.data;
    const where = status ? 'tenant_id = ? AND status = ?' : 'tenant_id = ?';
    const params: any[] = status ? [req.tenantId, status] : [req.tenantId];
    const total = (await db.get(`SELECT COUNT(*) AS c FROM messages WHERE ${where}`, ...params)).c;
    const messages = await db.all(
      `SELECT ${MESSAGE_COLUMNS} FROM messages WHERE ${where} ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?`,
      ...params, limit, offset,
    );
    res.json({ messages, pagination: { limit, offset, total } });
  }));

  router.get('/messages/:id', requireJwtOrApiKey(config, db), asyncRoute(async (req, res) => {
    const message = await db.get(
      `SELECT ${MESSAGE_COLUMNS} FROM messages WHERE id = ? AND tenant_id = ?`,
      req.params.id, req.tenantId,
    );
    if (!message) throw new HttpError(404, 'Message not found');
    res.json({ message });
  }));

  return router;
}
