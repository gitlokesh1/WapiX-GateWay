import type { Database } from '../db/database.js';
import { nowIso } from '../lib/crypto.js';

export type SendFn = (
  tenantId: string, sessionId: string, to: string, text: string,
) => Promise<string | null>;

const PERMANENT = /not connected|invalid.*(jid|number|recipient)|not on whatsapp|does not exist/i;
const BLOCKED = /timelock|rate.?limit|too many|paused|blocked by|reachout/i;

/**
 * In-process queue: concurrency 1 per WhatsApp session (different sessions
 * of the same tenant send in parallel; each number's pace is governed by
 * its own anti-ban middleware), retry max 3 with backoff for transient
 * errors only. Production: Redis + BullMQ (same interface).
 * NOTE: anti-ban pacing itself is inside baileys-antiban, not here.
 */
export class MessageQueue {
  private chains = new Map<string, Promise<void>>(); // keyed by session id
  private stopped = false;
  constructor(private db: Database, private sendFn: SendFn) {}

  enqueue(messageId: string, tenantId: string, sessionId: string, to: string, text: string) {
    const prev = this.chains.get(sessionId) ?? Promise.resolve();
    const next: Promise<void> = prev
      .then(() => this.process(messageId, tenantId, sessionId, to, text))
      .catch(() => undefined)
      .finally(() => {
        // Avoid unbounded growth: drop the chain once it is the tail and done.
        if (this.chains.get(sessionId) === next) this.chains.delete(sessionId);
      });
    this.chains.set(sessionId, next);
    return next;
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

  private async process(messageId: string, tenantId: string, sessionId: string, to: string, text: string) {
    for (let attempt = 1; attempt <= 3; attempt++) {
      await this.update(messageId, tenantId, "status='sending', attempts=?, updated_at=?", attempt, nowIso());
      try {
        const providerId = await this.sendFn(tenantId, sessionId, to, text);
        await this.update(messageId, tenantId,
          "status='sent', provider_message_id=?, error=NULL, updated_at=?", providerId, nowIso());
        return;
      } catch (err: any) {
        const message = String(err?.message ?? 'send failed').slice(0, 500);
        const blocked = BLOCKED.test(message);
        const permanent = PERMANENT.test(message);
        if (this.stopped || attempt === 3 || blocked || permanent) {
          await this.update(messageId, tenantId, 'status=?, error=?, updated_at=?',
            blocked ? 'blocked' : 'failed', message, nowIso());
          return;
        }
        await new Promise((r) => setTimeout(r, attempt * 2000));
      }
    }
  }
}
