import type { Database } from '../db/database.js';
import { newId, nowIso } from '../lib/crypto.js';
import { parseButtonsJson, type OutgoingMessage } from '../lib/message-content.js';

export type SendFn = (
  tenantId: string, sessionId: string, to: string, payload: OutgoingMessage,
) => Promise<string | null>;

const PERMANENT = /invalid.*(jid|number|recipient)|not on whatsapp|does not exist/i;
const NOT_CONNECTED = /not connected/i;
const BLOCKED = /timelock|rate.?limit|too many|paused|blocked by|reachout/i;

/**
 * In-process queue: concurrency 1 per WhatsApp session (different sessions
 * of the same tenant send in parallel; each number's pace is governed by
 * its own anti-ban middleware), retry max 3 with backoff for transient
 * errors only. Production: Redis + BullMQ (same interface).
 * NOTE: anti-ban pacing itself is inside baileys-antiban, not here.
 */
export interface EnqueueOptions {
  /** System confirmations (STOP/START auto-reply) must reach a number
   *  that just opted out — that one message is the confirmation itself. */
  bypassOptOut?: boolean;
  /** Small human-like pause before this message joins the session chain. */
  delayMs?: number;
}

export class MessageQueue {
  private chains = new Map<string, Promise<void>>(); // keyed by session id
  private active = new Set<string>(); // message ids queued/processing here
  private stopped = false;
  constructor(private db: Database, private sendFn: SendFn) {}

  enqueue(
    messageId: string, tenantId: string, sessionId: string, to: string,
    payload: OutgoingMessage, opts: EnqueueOptions = {},
  ) {
    // Same message enqueued twice (e.g. boot recovery racing a live
    // enqueue) must never send twice.
    if (this.active.has(messageId)) return this.chains.get(sessionId) ?? Promise.resolve();
    this.active.add(messageId);
    const prev = this.chains.get(sessionId) ?? Promise.resolve();
    const next: Promise<void> = prev
      .then(async () => {
        if (opts.delayMs) await new Promise((r) => setTimeout(r, opts.delayMs));
        return this.process(messageId, tenantId, sessionId, to, payload, opts);
      })
      .catch(() => undefined)
      .finally(() => {
        this.active.delete(messageId);
        // Avoid unbounded growth: drop the chain once it is the tail and done.
        if (this.chains.get(sessionId) === next) this.chains.delete(sessionId);
      });
    this.chains.set(sessionId, next);
    return next;
  }

  /**
   * Boot recovery: messages left 'queued' by a previous process (deploy /
   * restart while the anti-ban pace held them back) would otherwise sit
   * queued forever — nothing re-enqueued them. 'sending' rows are NOT
   * recovered: the previous process may have delivered them before
   * crashing, and a duplicate WhatsApp message is worse than a stuck
   * status the customer can see. Returns how many were re-enqueued.
   */
  async recoverQueued(limit = 1000): Promise<number> {
    const rows = await this.db.all(
      `SELECT id, tenant_id, session_id, recipient, text,
              image_url, button_text, button_url, buttons_json, is_system FROM messages
       WHERE status = 'queued' AND session_id IS NOT NULL
       ORDER BY created_at, id LIMIT ?`,
      limit,
    ).catch(() => []);
    for (const row of rows) {
      this.enqueue(row.id, row.tenant_id, row.session_id, row.recipient, {
        text: row.text,
        imageUrl: row.image_url ?? null,
        button: row.button_text && row.button_url
          ? { text: row.button_text, url: row.button_url } : null,
        ...parseButtonsJson(row.buttons_json),
      }, { bypassOptOut: Boolean(row.is_system) });
    }
    return rows.length;
  }

  /**
   * Queue a system confirmation (STOP/START auto-reply). Recorded as a
   * normal message row with is_system=1 so it shows in history and gets
   * delivery receipts, but it is NOT plan-charged (usage counts exclude
   * is_system) and it bypasses the opt-out block — it IS the opt-out
   * confirmation. Still goes through the per-session chain and the
   * anti-ban wrapped send path, after a short human-like delay.
   */
  async enqueueSystemMessage(
    tenantId: string, sessionId: string, to: string, text: string,
  ): Promise<string> {
    const id = newId();
    const now = nowIso();
    await this.db.run(
      `INSERT INTO messages
         (id, tenant_id, session_id, recipient, text, status, is_system,
          stop_auto_reply, created_at, updated_at)
       VALUES (?,?,?,?,?,'queued',1,0,?,?)`,
      id, tenantId, sessionId, to, text, now, now,
    );
    this.enqueue(id, tenantId, sessionId, to, { text },
      { bypassOptOut: true, delayMs: 1200 });
    return id;
  }

  /** Stop accepting retries and wait (bounded) for in-flight sends. */
  async shutdown(timeoutMs = 10_000) {
    this.stopped = true;
    const pending = [...this.chains.values()];
    await Promise.race([
      Promise.allSettled(pending),
      new Promise((r) => setTimeout(r, timeoutMs)),
    ]);
  }

  private async update(messageId: string, tenantId: string, sql: string, ...params: any[]) {
    await this.db.run(`UPDATE messages SET ${sql} WHERE id = ? AND tenant_id = ?`, ...params, messageId, tenantId)
      .catch(() => undefined); /* DB may be closing during shutdown */
  }

  private async process(
    messageId: string, tenantId: string, sessionId: string, to: string,
    payload: OutgoingMessage, opts: EnqueueOptions = {},
  ) {
    for (let attempt = 1; attempt <= 3; attempt++) {
      // A tenant disabled after enqueue must not get queued sends
      // delivered (the route check only covers new sends).
      const tenant = await this.db
        .get('SELECT disabled FROM tenants WHERE id = ?', tenantId).catch(() => null);
      const optedOut = opts.bypassOptOut ? null : await this.db
        .get('SELECT id FROM opt_outs WHERE tenant_id = ? AND phone = ?', tenantId, to)
        .catch(() => null);
      if (optedOut) {
        await this.update(messageId, tenantId, 'status=?, error=?, updated_at=?',
          'failed', 'Recipient opted out (STOP)', nowIso());
        return;
      }
      if (tenant?.disabled) {
        await this.update(messageId, tenantId, 'status=?, error=?, updated_at=?',
          'failed', 'Account is disabled', nowIso());
        return;
      }
      await this.update(messageId, tenantId, "status='sending', attempts=?, updated_at=?", attempt, nowIso());
      try {
        const providerId = await this.sendFn(tenantId, sessionId, to, payload);
        await this.update(messageId, tenantId,
          "status='sent', provider_message_id=?, error=NULL, updated_at=?", providerId, nowIso());
        return;
      } catch (err: any) {
        const message = String(err?.message ?? 'send failed').slice(0, 500);
        const blocked = BLOCKED.test(message);
        const permanent = PERMANENT.test(message);
        // Not-connected is transient across restarts/reconnects (boot
        // recovery re-enqueues before the socket finishes opening), so
        // it retries with a longer backoff instead of failing at once.
        const notConnected = NOT_CONNECTED.test(message);
        if (this.stopped || attempt === 3 || blocked || permanent) {
          await this.update(messageId, tenantId, 'status=?, error=?, updated_at=?',
            blocked ? 'blocked' : 'failed', message, nowIso());
          return;
        }
        await new Promise((r) => setTimeout(r, attempt * (notConnected ? 5000 : 2000)));
      }
    }
  }
}
