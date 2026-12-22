import crypto from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import type { Config } from '../../config/env.js';
import type { Database } from '../../db/database.js';
import { newId, nowIso } from '../../lib/crypto.js';
import { HttpError } from '../../lib/errors.js';
import { getEffectiveLimits } from '../../lib/plan-limits.js';
import { checkWebhookUrlResolved } from '../../lib/url-safety.js';
import {
  buttonsJson, effectiveButtons, parseButtonsJson,
  type OutgoingButton, type OutgoingList,
} from '../../lib/message-content.js';
import { asyncRoute, requireJwtOrApiKey } from '../../middleware/auth.js';
import type { MessageQueue } from '../../queue/message-queue.js';
import { SessionError, type SessionManager } from '../sessions/session-manager.js';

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
  // Body text, or the caption when imageUrl/button is present.
  text: z.string().min(1).max(4096),
  // Optional image (public https URL only; SSRF-checked in the route
  // because Baileys fetches it server-side).
  imageUrl: z.string().trim().min(1).max(2048).optional(),
  // EXPERIMENTAL interactive CTA URL button (image header optional).
  // Rendering on recipient phones is not guaranteed.
  button: z.object({
    text: z.string().trim().min(1).max(20),
    url: z.string().trim().min(1).max(2048),
  }).strict().optional(),
  // EXPERIMENTAL: up to 3 native-flow buttons. Reply buttons cannot mix
  // with url/copy/call (WhatsApp renders one kind only — a mix shows
  // nothing), enforced in the route.
  buttons: z.array(z.discriminatedUnion('type', [
    z.object({
      type: z.literal('url'),
      text: z.string().trim().min(1).max(20),
      url: z.string().trim().min(1).max(2048),
    }).strict(),
    z.object({
      type: z.literal('reply'),
      text: z.string().trim().min(1).max(20),
      id: z.string().trim().min(1).max(64),
    }).strict(),
    z.object({
      type: z.literal('copy'),
      text: z.string().trim().min(1).max(20),
      copyCode: z.string().trim().min(1).max(128),
    }).strict(),
    z.object({
      type: z.literal('call'),
      text: z.string().trim().min(1).max(20),
      phone: z.string().trim().min(7).max(24),
    }).strict(),
  ])).min(1).max(3).optional(),
  // EXPERIMENTAL single_select list (phone apps only; WA Web asks the
  // user to open the phone). Mutually exclusive with buttons/button.
  list: z.object({
    buttonText: z.string().trim().min(1).max(20),
    sections: z.array(z.object({
      title: z.string().trim().min(1).max(24).optional(),
      rows: z.array(z.object({
        id: z.string().trim().min(1).max(64),
        title: z.string().trim().min(1).max(24),
        description: z.string().trim().min(1).max(72).optional(),
      }).strict()).min(1).max(10),
    }).strict()).min(1).max(10),
  }).strict().optional(),
  // Safety rule: only people who opted in / messaged first. No cold bulk.
  recipientOptIn: z.literal(true),
  // STOP/START auto-reply for this send: when the recipient later taps
  // Stop / texts STOP (or START), send them one confirmation message.
  // Default ON; pass false to turn it off for this message. The latest
  // send to that number decides.
  stopAutoReply: z.boolean().default(true),
  // Which WhatsApp session (number) sends. Omit both = default session.
  // Both present must refer to the same session.
  sessionId: z.string().trim().min(1).max(128).optional(),
  externalId: z.string().trim().min(1).max(128).optional(),
}).strict();

// session_name / session_external_id come from a LEFT JOIN so messages
// sent before multi-session (session_id NULL) or via a since-deleted
// session still list fine, with null session fields.
const MESSAGE_COLUMNS = `m.id, m.session_id, s.name AS session_name,
  s.external_id AS session_external_id, m.recipient, m.text, m.status,
  m.image_url, m.button_text, m.button_url, m.buttons_json,
  m.stop_auto_reply, m.is_system, m.delivered_at, m.read_at,
  m.provider_message_id, m.error, m.attempts, m.created_at, m.updated_at`;
const MESSAGE_FROM = `FROM messages m
  LEFT JOIN sessions s ON s.id = m.session_id AND s.tenant_id = m.tenant_id`;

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
    const { to, text, imageUrl, button, buttons, list, sessionId, externalId, stopAutoReply } = parsed.data;
    const tenantRow = await db.get('SELECT disabled FROM tenants WHERE id = ?', tenantId);
    if (tenantRow?.disabled) throw new HttpError(403, 'This account is disabled. Contact support.');

    // Image URL is fetched server-side by Baileys: public https only,
    // private/internal hosts blocked in every environment (SSRF).
    if (imageUrl) {
      const check = await checkWebhookUrlResolved(imageUrl, 'production');
      if (!check.ok) {
        throw new HttpError(400, check.reason.replace('Webhook', 'imageUrl'));
      }
    }
    if (button && buttons) {
      throw new HttpError(400, 'Send either button or buttons, not both');
    }
    if (list && (button || buttons)) {
      throw new HttpError(400, 'list cannot be combined with buttons');
    }
    const outgoingButtons: OutgoingButton[] = effectiveButtons({ text, button: button ?? null, buttons: buttons ?? null });
    const hasReply = outgoingButtons.some((b) => b.type === 'reply');
    const hasCta = outgoingButtons.some((b) => b.type !== 'reply');
    if (hasReply && hasCta) {
      throw new HttpError(400, 'Reply buttons cannot mix with link/copy/call buttons — WhatsApp shows only one kind. Send reply buttons alone, or link/copy/call together.');
    }
    const replyIds = outgoingButtons.filter((b) => b.type === 'reply').map((b) => (b as any).id);
    if (new Set(replyIds).size !== replyIds.length) {
      throw new HttpError(400, 'Reply button ids must be unique');
    }
    for (const b of outgoingButtons) {
      if (b.type === 'url') {
        let u: URL;
        try { u = new URL(b.url); } catch { throw new HttpError(400, 'button url must be a valid https URL'); }
        if (u.protocol !== 'https:' || u.username || u.password) {
          throw new HttpError(400, 'button url must be a valid https URL');
        }
      }
      if (b.type === 'call' && !normalizePhone(b.phone)) {
        throw new HttpError(400, 'call button phone must be an international number with country code');
      }
    }
    const outgoingList: OutgoingList | null = list ?? null;
    if (outgoingList) {
      const rowIds = outgoingList.sections.flatMap((sec) => sec.rows.map((r) => r.id));
      if (new Set(rowIds).size !== rowIds.length) {
        throw new HttpError(400, 'List row ids must be unique');
      }
    }
    const payload = {
      text, imageUrl: imageUrl ?? null,
      button: button ?? null,
      buttons: outgoingButtons.length ? outgoingButtons : null,
      list: outgoingList,
    };
    // Opt-out: a number that sent STOP/UNSUBSCRIBE gets nothing more.
    // Rejected before queue/plan charge; START/JOIN or dashboard removal
    // clears it.
    const optedOut = await db.get(
      'SELECT id FROM opt_outs WHERE tenant_id = ? AND phone = ?', tenantId, to,
    ).catch(() => null);
    if (optedOut) {
      throw new HttpError(403, 'This number opted out (STOP). Message not sent. They can send START to opt back in.');
    }

    // Resolve the sending session first: the idempotency hash binds the
    // resolved session, so replaying via sessionId vs externalId of the
    // same session is the same payload, and another session is not.
    let session;
    try {
      session = await sessions.resolveSession(tenantId, { sessionId, externalId });
    } catch (err) {
      if (err instanceof SessionError) throw new HttpError(err.status, err.message);
      throw err;
    }

    const idempotencyKey = req.header('idempotency-key') ?? null;
    if (idempotencyKey !== null && !/^[a-zA-Z0-9_-]{8,128}$/.test(idempotencyKey)) {
      throw new HttpError(400, 'Idempotency-Key must be 8-128 chars [A-Za-z0-9_-]');
    }
    const requestHash = crypto.createHash('sha256')
      .update(JSON.stringify({
        to, text, imageUrl: imageUrl ?? null, button: button ?? null,
        buttons: payload.buttons, list: payload.list, stopAutoReply,
        sessionId: session.id, externalId: session.external_id,
      }))
      .digest('hex');

    // Idempotent replay: same key + same payload returns the original message.
    const findExisting = (handle: { get: Database['get'] }) => (idempotencyKey
      ? handle.get(
        'SELECT id, status, session_id, request_hash FROM messages WHERE tenant_id = ? AND idempotency_key = ?',
        tenantId, idempotencyKey,
      )
      : Promise.resolve(null));
    const replay = (existing: any) => {
      if (existing.request_hash !== requestHash) {
        throw new HttpError(409, 'Idempotency-Key already used with a different payload');
      }
      return res.status(200).json({
        ok: true, messageId: existing.id, status: existing.status,
        sessionId: existing.session_id ?? session.id, idempotentReplay: true,
      });
    };
    const existing = await findExisting(db);
    if (existing) return replay(existing);

    // Excess session after a plan downgrade: already-open sockets are
    // disconnected by the admin change, but never let one send anyway.
    try {
      await sessions.assertSessionWithinPlanLimit(session);
    } catch (err) {
      if (err instanceof SessionError) throw new HttpError(err.status, err.message);
      throw err;
    }

    const monthStart = new Date(); monthStart.setUTCDate(1); monthStart.setUTCHours(0, 0, 0, 0);
    const usedThisMonth = async (handle: { get: Database['get'] }) => (await handle.get(
      `SELECT COUNT(*) AS c FROM messages WHERE tenant_id = ? AND created_at >= ?
       AND status IN ('queued','sending','sent')
       AND COALESCE(is_system, 0) = 0`,
      tenantId, monthStart.toISOString(),
    )).c;

    // Fast plan-limit pre-check (authoritative check is in the transaction below).
    {
      const limits = await getEffectiveLimits(db, tenantId);
      if (limits && (await usedThisMonth(db)) >= limits.messageLimit) {
        throw new HttpError(429, 'Monthly message limit reached for your plan');
      }
    }

    if (!sessions.isOpenSession(session.id)) {
      const id = newId();
      const now = nowIso();
      try {
        await db.run(
          `INSERT INTO messages
             (id, tenant_id, session_id, recipient, text, image_url,
              button_text, button_url, buttons_json, stop_auto_reply, status, error,
              idempotency_key, request_hash, created_at, updated_at)
           VALUES (?,?,?,?,?,?,?,?,?,?,'failed','WhatsApp session is not connected',?,?,?,?)`,
          id, tenantId, session.id, to, text, imageUrl ?? null,
          button?.text ?? null, button?.url ?? null, buttonsJson(payload),
          stopAutoReply ? 1 : 0,
          idempotencyKey, requestHash, now, now,
        );
      } catch (err: any) {
        // Idempotency race: a concurrent request with this key won.
        // Report ITS message id (the old code reported a phantom id that
        // was never inserted), or replay/conflict by payload hash.
        if (err?.code === '23505' || /UNIQUE|unique/.test(err?.message ?? '')) {
          const winner = await findExisting(db);
          if (winner) {
            if (winner.request_hash !== requestHash) {
              throw new HttpError(409, 'Idempotency-Key already used with a different payload');
            }
            if (winner.status !== 'failed') return replay(winner);
            throw new HttpError(
              409,
              'WhatsApp session is not connected. Connect via POST /api/sessions/connect and scan QR first',
              { messageId: winner.id, sessionId: session.id },
            );
          }
        }
        throw err;
      }
      throw new HttpError(
        409,
        'WhatsApp session is not connected. Connect via POST /api/sessions/connect and scan QR first',
        { messageId: id, sessionId: session.id },
      );
    }

    // Plan-limit check + insert in one transaction: no race past the limit.
    const id = newId();
    const now = nowIso();
    let raceWinner: any = null;
    await db.transaction(async (tx) => {
      // Serialize concurrent sends for this tenant so the limit check+insert
      // cannot race past the plan limit (advisory lock on PostgreSQL).
      await tx.lockKey(`send:${tenantId}`);
      // Re-check idempotency under the lock: a concurrent same-key send
      // that committed first is now visible. Without this the insert hit
      // the unique index and the loser got a 500 instead of a replay.
      raceWinner = await findExisting(tx);
      if (raceWinner) return;
      const limits = await getEffectiveLimits(tx, tenantId);
      if (!limits) throw new HttpError(404, 'Tenant not found');
      if ((await usedThisMonth(tx)) >= limits.messageLimit) {
        throw new HttpError(429, 'Monthly message limit reached for your plan');
      }
      await tx.run(
        `INSERT INTO messages
           (id, tenant_id, session_id, recipient, text, image_url,
            button_text, button_url, buttons_json, stop_auto_reply, status,
            idempotency_key, request_hash, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,'queued',?,?,?,?)`,
        id, tenantId, session.id, to, text, imageUrl ?? null,
        button?.text ?? null, button?.url ?? null, buttonsJson(payload),
        stopAutoReply ? 1 : 0,
        idempotencyKey, requestHash, now, now,
      );
    });

    if (raceWinner) return replay(raceWinner);
    queue.enqueue(id, tenantId, session.id, to, payload);
    res.status(202).json({ ok: true, messageId: id, status: 'queued', sessionId: session.id });
  }));

  router.get('/messages', requireJwtOrApiKey(config, db), asyncRoute(async (req, res) => {
    const parsed = z.object({
      limit: z.coerce.number().int().min(1).max(200).default(50),
      offset: z.coerce.number().int().min(0).max(100_000).default(0),
      status: z.enum(['queued', 'sending', 'sent', 'failed', 'blocked']).optional(),
    }).safeParse(req.query);
    if (!parsed.success) throw new HttpError(400, 'Invalid pagination/status');
    const { limit, offset, status } = parsed.data;
    const where = status ? 'm.tenant_id = ? AND m.status = ?' : 'm.tenant_id = ?';
    const params: any[] = status ? [req.tenantId, status] : [req.tenantId];
    const total = (await db.get(
      `SELECT COUNT(*) AS c FROM messages m WHERE ${where}`, ...params,
    )).c;
    const messages = await db.all(
      `SELECT ${MESSAGE_COLUMNS} ${MESSAGE_FROM}
       WHERE ${where} ORDER BY m.created_at DESC, m.id DESC LIMIT ? OFFSET ?`,
      ...params, limit, offset,
    );
    res.json({ messages: messages.map(withParsedButtons), pagination: { limit, offset, total } });
  }));

  router.get('/messages/:id', requireJwtOrApiKey(config, db), asyncRoute(async (req, res) => {
    const message = await db.get(
      `SELECT ${MESSAGE_COLUMNS} ${MESSAGE_FROM}
       WHERE m.id = ? AND m.tenant_id = ?`,
      req.params.id, req.tenantId,
    );
    if (!message) throw new HttpError(404, 'Message not found');
    res.json({ message: withParsedButtons(message) });
  }));

  router.get('/opt-outs', requireJwtOrApiKey(config, db), asyncRoute(async (req, res) => {
    const optOuts = await db.all(
      `SELECT id, phone, source, created_at FROM opt_outs
       WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 500`,
      req.tenantId,
    );
    res.json({ optOuts });
  }));

  router.delete('/opt-outs/:phone', requireJwtOrApiKey(config, db), asyncRoute(async (req, res) => {
    const phone = normalizePhone(req.params.phone);
    if (!phone) throw new HttpError(400, 'phone must be an international number with country code');
    const result = await db.run(
      'DELETE FROM opt_outs WHERE tenant_id = ? AND phone = ?', req.tenantId, phone,
    );
    if (!result.changes) throw new HttpError(404, 'Opt-out not found');
    res.json({ ok: true, phone });
  }));

  return router;
}

/** Add parsed buttons/list alongside the raw buttons_json column. */
function withParsedButtons(row: any) {
  const { buttons, list } = parseButtonsJson(row?.buttons_json);
  return { ...row, buttons, list };
}
