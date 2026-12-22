import fs from 'node:fs/promises';
import path from 'node:path';
import pino from 'pino';
import QRCode from 'qrcode';
import makeWASocket, { DisconnectReason, fetchLatestBaileysVersion } from '@whiskeysockets/baileys';
// Ready-made middleware only. We do NOT write our own anti-ban logic.
import { wrapSocket } from 'baileys-antiban';
import type { Config } from '../../config/env.js';
import type { Database } from '../../db/database.js';
import { newId, nowIso } from '../../lib/crypto.js';
import { getEffectiveLimits } from '../../lib/plan-limits.js';
import { buildMessageContent, type OutgoingMessage } from '../../lib/message-content.js';
import { optKeyword, parseIncomingMessage, phoneFromJid as senderPhoneFromJid } from '../../lib/incoming.js';
import {
  DEFAULT_START_REPLY, DEFAULT_STOP_REPLY, receiptStatus,
} from '../../lib/auto-reply.js';
import { AuthStateStore, type DbAuthState } from './auth-state.js';
import {
  ensureDefaultSessionRow, getSessionRow, getSessionRowByExternalId,
  listSessionRows, type SessionRow,
} from './session-store.js';
import type { WebhookService } from '../webhooks/webhook-service.js';
import {
  buildWrapArgs, effectiveSettings, loadMiddlewareSettings,
  type MiddlewareSettings,
} from '../middleware/settings.js';

export type { SessionRow };

export type SessionStatus = 'connecting' | 'qr' | 'open' | 'closed';

/** The public Session object (API contract). */
export interface SessionObject {
  id: string;
  tenantId: string;
  name: string;
  externalId: string | null;
  isDefault: boolean;
  status: SessionStatus;
  phone: string | null;
  qrDataUrl: string | null;
  /** Same-phone link button URL (the raw QR payload) while QR is valid. */
  qrLink: string | null;
  qrExpiresAt: string | null;
  hasStoredSession: boolean;
  canRestart: boolean;
  lastConnectedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

type LiveSession = {
  id: string;
  tenantId: string;
  name: string;
  externalId: string | null;
  isDefault: boolean;
  sock: any;
  status: SessionStatus;
  phone?: string | null;
  registered?: boolean;
  qrDataUrl?: string;
  qrLink?: string;
  qrExpiresAt?: number;
  intentionalClose: boolean;
  reconnectAttempts: number;
  reconnectTimer?: ReturnType<typeof setTimeout>;
  auth?: DbAuthState;
};

const QR_TTL_MS = 60_000;
const MAX_RECONNECT_ATTEMPTS = 10;
const PAIRING_WAIT_MS = 20_000;
const PAIRING_MIN_INTERVAL_MS = 30_000;
const PAIRING_MAX_PER_HOUR = 5; // per session
const PAIRING_MAX_PER_HOUR_TENANT = 50; // across all of a tenant's sessions

export class PairingCodeError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export class RestartSessionError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export class MiddlewareControlError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

/** Session CRUD / selector errors carrying an HTTP status for routes. */
export class SessionError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

type WrapSocketFn = (sock: any, config: any, warmUpState: any, wrapOptions: any) => any;
export type SessionManagerDeps = {
  wrapSocketFn?: WrapSocketFn;
  makeSocketFn?: (opts: any) => any;
};

export function formatPairingCode(code: string): string {
  const clean = code.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  return clean.length === 8 ? `${clean.slice(0, 4)}-${clean.slice(4)}` : clean;
}

/**
 * Baileys' QR payload is already a full wa.me linked-devices URL
 * (buildPairingQRData). Expose it as a same-phone "Open WhatsApp to
 * Link" button only when it has exactly that shape; anything else
 * (older/other payload formats) yields null and the QR image is used.
 * The link is a secret like the QR itself: never log it.
 */
export function qrLinkFromQr(qr: unknown): string | null {
  return typeof qr === 'string'
    && qr.startsWith('https://wa.me/settings/linked_devices#')
    ? qr
    : null;
}

/** Turn cryptic library errors into a clear stored message for the dashboard. */
export function describeSendError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err ?? 'send failed');
  if (/cannot read properties of (undefined|null)/i.test(message)) {
    return `WhatsApp send failed due to an internal error (${message}). Please try again; if it keeps happening, disconnect and reconnect WhatsApp.`;
  }
  return message;
}

function phoneFromJid(jid: unknown): string | null {
  if (typeof jid !== 'string' || !jid) return null;
  return jid.split(':')[0]?.split('@')[0] || null;
}

/**
 * Owns every live WhatsApp socket, keyed by session id. A tenant may have
 * many sessions (plan-limited); exactly one is the default, and the legacy
 * single-session endpoints operate on that default. Middleware behaviour
 * is untouched: each session is wrapped with the same supported
 * wrapSocket config as before, only the antiban persist path is now
 * per-session (DATA_DIR/sessions/<tenantId>/<sessionId>/antiban-state.json).
 */
export class SessionManager {
  private sessions = new Map<string, LiveSession>();
  private starting = new Map<string, Promise<LiveSession>>();
  private shuttingDown = false;
  private pairingAttempts = new Map<string, number[]>(); // per session id
  private pairingAttemptsTenant = new Map<string, number[]>(); // per tenant id
  private pairingInFlight = new Set<string>(); // session ids with a pairing request running
  private settingsCache: { value: MiddlewareSettings; at: number } | null = null;
  private adminPaused = new Set<string>(); // session ids
  private wrapSocketFn: WrapSocketFn;
  private makeSocketFn: (opts: any) => any;
  private authStore: AuthStateStore;
  /** STOP/START confirmations go through the message queue (set in app.ts
   *  after the queue exists; queue sendFn points back here). */
  private systemQueue: {
    enqueueSystemMessage(tenantId: string, sessionId: string, to: string, text: string): Promise<string>;
  } | null = null;
  /** Last session.status webhook value per session id (dedupe). */
  private notifiedSessionStatus = new Map<string, string>();

  constructor(
    private config: Config,
    private db: Database,
    private webhooks: WebhookService,
    private pairingWaitMs = PAIRING_WAIT_MS,
    deps: SessionManagerDeps = {},
  ) {
    this.wrapSocketFn = deps.wrapSocketFn ?? (wrapSocket as unknown as WrapSocketFn);
    this.makeSocketFn = deps.makeSocketFn ?? ((opts: any) => makeWASocket(opts));
    this.authStore = new AuthStateStore(db, config.sessionEncryptionKey);
    if (config.sessionKeyIsFallback && config.NODE_ENV === 'production') {
      console.warn('SESSION_ENCRYPTION_KEY is not set: stored WhatsApp sessions are encrypted with a JWT_SECRET-derived key. Set a dedicated SESSION_ENCRYPTION_KEY.');
    }
    if (!config.sessionKeyIsFallback && config.sessionEncryptionKey.length < 32
      && config.NODE_ENV === 'production') {
      console.warn('SESSION_ENCRYPTION_KEY is short (<32 chars): stored WhatsApp sessions are only as strong as this secret. Use a long random value (64-char hex or base64 32-byte key).');
    }
  }

  setSystemMessageQueue(queue: NonNullable<SessionManager['systemQueue']>) {
    this.systemQueue = queue;
  }

  /**
   * session.status webhook on real transitions only: repeated close
   * events / reconnect attempts with the same value are deduped, so a
   * flapping socket cannot spam the customer's endpoint.
   */
  private emitSessionStatus(
    tenantId: string, sessionId: string, externalId: string | null,
    phone: string | null, status: 'connected' | 'disconnected' | 'logged_out',
  ) {
    if (this.notifiedSessionStatus.get(sessionId) === status) return;
    this.notifiedSessionStatus.set(sessionId, status);
    void this.webhooks.deliver(tenantId, 'session.status', {
      sessionId, externalId, phone, status,
    }).catch(() => undefined);
  }

  /** Admin saved new settings: next session start must re-read them. */
  invalidateMiddlewareSettings() { this.settingsCache = null; }

  private async middlewareSettings(tenantId: string): Promise<MiddlewareSettings> {
    const TTL_MS = 30_000;
    if (!this.settingsCache || Date.now() - this.settingsCache.at > TTL_MS) {
      this.settingsCache = { value: await loadMiddlewareSettings(this.db), at: Date.now() };
    }
    const tenant = await this.db
      .get('SELECT middleware_preset FROM tenants WHERE id = ?', tenantId)
      .catch(() => null);
    return effectiveSettings(this.settingsCache.value, tenant?.middleware_preset ?? null);
  }

  // ---- session rows ----------------------------------------------------

  ensureDefaultSession(tenantId: string): Promise<SessionRow> {
    return ensureDefaultSessionRow(this.db, tenantId);
  }

  listSessionRows(tenantId: string): Promise<SessionRow[]> {
    return listSessionRows(this.db, tenantId);
  }

  getSessionRow(tenantId: string, sessionId: string): Promise<SessionRow | null> {
    return getSessionRow(this.db, tenantId, sessionId);
  }

  /**
   * Resolve a send/API session selector to a row of this tenant.
   * Neither selector -> default session. Both present must name the same
   * session (400). Unknown or another tenant's session -> 404.
   */
  async resolveSession(
    tenantId: string,
    selector: { sessionId?: string | null; externalId?: string | null },
  ): Promise<SessionRow> {
    const { sessionId, externalId } = selector;
    if (!sessionId && !externalId) return this.ensureDefaultSession(tenantId);
    const byId = sessionId ? await getSessionRow(this.db, tenantId, sessionId) : null;
    if (sessionId && !byId) throw new SessionError(404, 'Session not found');
    const byExternal = externalId
      ? await getSessionRowByExternalId(this.db, tenantId, externalId) : null;
    if (externalId && !byExternal) throw new SessionError(404, 'Session not found');
    if (byId && byExternal && byId.id !== byExternal.id) {
      throw new SessionError(400, 'sessionId and externalId refer to different sessions');
    }
    return (byId ?? byExternal)!;
  }

  /**
   * Sessions ranked default-first, then oldest: the first maxSessions are
   * within the plan. After a downgrade below the session count the excess
   * sessions (rank >= limit) must not connect or send — creation-time
   * checks alone let already-created excess numbers keep working forever.
   */
  async sessionWithinPlanLimit(row: SessionRow): Promise<boolean> {
    const limits = await getEffectiveLimits(this.db, row.tenant_id);
    if (!limits) return false;
    const rows = await listSessionRows(this.db, row.tenant_id);
    const rank = rows.findIndex((r) => r.id === row.id);
    return rank >= 0 && rank < limits.maxSessions;
  }

  async assertSessionWithinPlanLimit(row: SessionRow): Promise<void> {
    if (!(await this.sessionWithinPlanLimit(row))) {
      const limits = await getEffectiveLimits(this.db, row.tenant_id);
      throw new SessionError(
        403,
        `Session limit reached: your ${limits?.planId ?? 'current'} plan allows ` +
        `${limits?.maxSessions ?? 0} WhatsApp session${limits?.maxSessions === 1 ? '' : 's'}. ` +
        'Upgrade your plan or delete an existing session to use this number.',
      );
    }
  }

  /** Disconnect (no logout) every live session of a tenant. Returns count. */
  async disconnectAllForTenant(tenantId: string): Promise<number> {
    const rows = await listSessionRows(this.db, tenantId).catch(() => []);
    let count = 0;
    for (const row of rows) {
      if (this.sessions.has(row.id) || this.starting.has(row.id)) {
        await this.disconnectSession(row, false).catch(() => undefined);
        count += 1;
      }
    }
    return count;
  }

  /**
   * After a plan downgrade / custom-limit cut: disconnect live sessions
   * beyond the effective limit (default + oldest keep working). Stored
   * credentials are kept, so upgrading again restores them via restart.
   */
  async disconnectExcessSessions(tenantId: string): Promise<number> {
    const limits = await getEffectiveLimits(this.db, tenantId).catch(() => null);
    if (!limits) return 0;
    const rows = await listSessionRows(this.db, tenantId).catch(() => []);
    let count = 0;
    for (const row of rows.slice(Math.max(0, limits.maxSessions))) {
      if (this.sessions.has(row.id) || this.starting.has(row.id)) {
        await this.disconnectSession(row, false).catch(() => undefined);
        count += 1;
      }
    }
    return count;
  }

  /**
   * Create a session row (not connected yet). Enforces the plan's
   * max_sessions (custom-plan override aware) and per-tenant externalId
   * uniqueness inside a per-tenant serialized transaction.
   */
  async createSession(
    tenantId: string,
    input: { name?: string | null; externalId?: string | null },
  ): Promise<SessionRow> {
    // The default session counts toward the limit, so make sure it exists
    // before counting (a Free tenant's first create is already over).
    await this.ensureDefaultSession(tenantId);
    const externalId = input.externalId?.trim() || null;
    return this.db.transaction(async (tx) => {
      await tx.lockKey(`sessions:${tenantId}`);
      const limits = await getEffectiveLimits(tx, tenantId);
      if (!limits) throw new SessionError(404, 'Tenant not found');
      const count = (await tx.get(
        'SELECT COUNT(*) AS c FROM sessions WHERE tenant_id = ?', tenantId,
      )).c;
      if (count >= limits.maxSessions) {
        throw new SessionError(
          403,
          `Session limit reached: your ${limits.planId} plan allows ${limits.maxSessions} ` +
          `WhatsApp session${limits.maxSessions === 1 ? '' : 's'}. ` +
          'Upgrade your plan or delete an existing session to add another number.',
        );
      }
      if (externalId) {
        const dup = await tx.get(
          'SELECT id FROM sessions WHERE tenant_id = ? AND external_id = ?',
          tenantId, externalId,
        );
        if (dup) {
          throw new SessionError(
            409, `A session with externalId "${externalId}" already exists for this account.`,
          );
        }
      }
      const now = nowIso();
      const row: SessionRow = {
        id: newId(), tenant_id: tenantId,
        name: input.name?.trim() || externalId || `Session ${count + 1}`,
        external_id: externalId, is_default: 0, status: 'closed', phone: null,
        created_at: now, updated_at: now, last_connected_at: null,
      };
      try {
        await tx.run(
          `INSERT INTO sessions
             (id, tenant_id, name, external_id, is_default, status, phone,
              created_at, updated_at, last_connected_at)
           VALUES (?,?,?,?,0,'closed',NULL,?,?,NULL)`,
          row.id, tenantId, row.name, externalId, now, now,
        );
      } catch (err: any) {
        // Unique-index backstop for a race the lock did not cover.
        if (err?.code === '23505' || /UNIQUE|unique/.test(err?.message ?? '')) {
          throw new SessionError(
            409, `A session with externalId "${externalId}" already exists for this account.`,
          );
        }
        throw err;
      }
      return row;
    });
  }

  /**
   * Delete a session: logout the live socket (best effort), delete stored
   * credentials and the row. Deleting the default promotes the oldest
   * remaining session; deleting the only session recreates a fresh empty
   * default, so the legacy single-session API always has a target.
   */
  async deleteSession(tenantId: string, sessionId: string) {
    const row = await getSessionRow(this.db, tenantId, sessionId);
    if (!row) throw new SessionError(404, 'Session not found');
    const wasLive = await this.teardownLive(row, { logout: true });
    if (wasLive) {
      this.emitSessionStatus(
        tenantId, sessionId, row.external_id ?? null,
        wasLive.phone ?? row.phone ?? null, 'logged_out');
    }
    this.notifiedSessionStatus.delete(sessionId);
    this.adminPaused.delete(sessionId);
    this.pairingAttempts.delete(sessionId);
    const result = await this.db.transaction(async (tx) => {
      await tx.lockKey(`sessions:${tenantId}`);
      const current = await getSessionRow(tx, tenantId, sessionId);
      if (!current) throw new SessionError(404, 'Session not found');
      await tx.run(
        'DELETE FROM whatsapp_auth WHERE tenant_id = ? AND session_id = ?',
        tenantId, sessionId,
      );
      await tx.run('DELETE FROM sessions WHERE id = ? AND tenant_id = ?', sessionId, tenantId);
      let defaultSessionId: string | null = null;
      if (current.is_default) {
        const oldest = await tx.get(
          `SELECT id FROM sessions WHERE tenant_id = ?
           ORDER BY created_at, id LIMIT 1`,
          tenantId,
        );
        if (oldest) {
          await tx.run(
            'UPDATE sessions SET is_default = 1, updated_at = ? WHERE id = ?',
            nowIso(), oldest.id,
          );
          defaultSessionId = oldest.id;
          const live = this.sessions.get(oldest.id);
          if (live) live.isDefault = true;
        } else {
          const now = nowIso();
          defaultSessionId = newId();
          await tx.run(
            `INSERT INTO sessions
               (id, tenant_id, name, external_id, is_default, status, phone,
                created_at, updated_at, last_connected_at)
             VALUES (?,?, 'Default', NULL, 1, 'closed', NULL, ?, ?, NULL)`,
            defaultSessionId, tenantId, now, now,
          );
        }
      } else {
        const def = await tx.get(
          'SELECT id FROM sessions WHERE tenant_id = ? AND is_default = 1', tenantId,
        );
        defaultSessionId = def?.id ?? null;
      }
      return { defaultSessionId };
    });
    await fs.rm(this.sessionDir(tenantId, sessionId), { recursive: true, force: true })
      .catch(() => undefined);
    if (row.is_default) await this.clearLegacyFiles(tenantId);
    return { ok: true as const, deletedSessionId: sessionId, defaultSessionId: result.defaultSessionId };
  }

  // ---- session objects / status ----------------------------------------

  private toSessionObject(row: SessionRow, hasStoredSession: boolean): SessionObject {
    const live = this.sessions.get(row.id);
    const qrValid = live?.qrDataUrl && live.qrExpiresAt && live.qrExpiresAt > Date.now();
    return {
      id: row.id,
      tenantId: row.tenant_id,
      name: row.name,
      externalId: row.external_id ?? null,
      isDefault: Boolean(row.is_default),
      // Live state wins; a stale DB 'open' after a crash must not look connected.
      status: live?.status ?? 'closed',
      phone: live?.phone ?? phoneFromJid(live?.sock?.user?.id) ?? row.phone ?? null,
      qrDataUrl: qrValid ? live!.qrDataUrl! : null,
      qrLink: qrValid ? (live!.qrLink ?? null) : null,
      qrExpiresAt: qrValid ? new Date(live!.qrExpiresAt!).toISOString() : null,
      hasStoredSession,
      canRestart: hasStoredSession,
      lastConnectedAt: row.last_connected_at ?? null,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  async sessionObject(row: SessionRow): Promise<SessionObject> {
    const hasStored = await this.authStore
      .hasStoredSession(row.tenant_id, row.id).catch(() => false);
    return this.toSessionObject(row, hasStored);
  }

  async listSessionObjects(tenantId: string): Promise<SessionObject[]> {
    const rows = await listSessionRows(this.db, tenantId);
    const stored = await this.authStore
      .hasStoredSessions(tenantId, rows.map((r) => r.id)).catch(() => new Map());
    return rows.map((row) => this.toSessionObject(row, stored.get(row.id) ?? false));
  }

  /** Legacy single-session status: the default session + legacy fields. */
  async status(tenantId: string) {
    const row = await this.ensureDefaultSession(tenantId);
    const session = await this.sessionObject(row);
    const live = this.sessions.get(row.id);
    let antibanStats: unknown = null;
    try { antibanStats = live?.sock?.antiban?.getStats?.() ?? null; } catch { /* ignore */ }
    return {
      ...session,
      sessionId: session.id,
      antibanStats,
    };
  }

  /** True when a registered session is stored in DB (survives restart). */
  async hasStoredSession(tenantId: string, sessionId?: string): Promise<boolean> {
    if (sessionId) return this.authStore.hasStoredSession(tenantId, sessionId);
    const row = await this.ensureDefaultSession(tenantId);
    return this.authStore.hasStoredSession(tenantId, row.id);
  }

  getLive(sessionId: string) { return this.sessions.get(sessionId); }
  isOpenSession(sessionId: string) { return this.sessions.get(sessionId)?.status === 'open'; }
  /** Legacy: is the tenant's default session open? */
  isOpen(tenantId: string) {
    for (const live of this.sessions.values()) {
      if (live.tenantId === tenantId && live.isDefault) return live.status === 'open';
    }
    return false;
  }
  liveOpenCount(tenantId: string): number {
    let count = 0;
    for (const live of this.sessions.values()) {
      if (live.tenantId === tenantId && live.status === 'open') count++;
    }
    return count;
  }
  liveOpenTotal(): number {
    let count = 0;
    for (const live of this.sessions.values()) if (live.status === 'open') count++;
    return count;
  }
  hasLiveSessions(tenantId: string): boolean {
    for (const live of this.sessions.values()) {
      if (live.tenantId === tenantId && live.status !== 'closed') return true;
    }
    return false;
  }

  // ---- antiban health / pause -------------------------------------------

  private healthOf(live: LiveSession | undefined, sessionId: string) {
    let stats: any = null;
    try { stats = live?.sock?.antiban?.getStats?.() ?? null; } catch { /* ignore */ }
    let appliedConfig: any = null;
    try { appliedConfig = live?.sock?.antiban?.getConfig?.() ?? null; } catch { /* ignore */ }
    return {
      live: Boolean(live && live.status !== 'closed'),
      status: live?.status ?? 'closed',
      paused: this.adminPaused.has(sessionId),
      risk: stats?.health?.risk ?? null,
      riskScore: stats?.health?.score ?? null,
      riskReasons: stats?.health?.reasons ?? [],
      recommendation: stats?.health?.recommendation ?? null,
      warmUp: stats?.warmUp ?? null,
      rateLimiter: stats?.rateLimiter ?? null,
      messagesAllowed: stats?.messagesAllowed ?? null,
      messagesBlocked: stats?.messagesBlocked ?? null,
      appliedConfig: appliedConfig ? {
        maxPerMinute: appliedConfig.maxPerMinute,
        maxPerHour: appliedConfig.maxPerHour,
        maxPerDay: appliedConfig.maxPerDay,
        autoPauseAt: appliedConfig.autoPauseAt,
      } : null,
    };
  }

  /** Live antiban health for one session (null stats when not live). */
  antibanHealthForSession(sessionId: string) {
    return this.healthOf(this.sessions.get(sessionId), sessionId);
  }

  /** Legacy/admin-compat: health of the tenant's default session. */
  antibanHealth(tenantId: string) {
    for (const live of this.sessions.values()) {
      if (live.tenantId === tenantId && live.isDefault) {
        return this.healthOf(live, live.id);
      }
    }
    return this.healthOf(undefined, '');
  }

  /** Runtime pause/resume via the middleware's own API (one live session). */
  setAntibanPausedForSession(sessionId: string, paused: boolean) {
    const live = this.sessions.get(sessionId);
    if (!live || live.status === 'closed' || typeof live.sock?.antiban?.pause !== 'function') {
      throw new MiddlewareControlError(
        409, 'Customer ka WhatsApp session abhi live nahi hai, isliye pause/resume nahi ho sakta.',
      );
    }
    try {
      if (paused) { live.sock.antiban.pause(); this.adminPaused.add(sessionId); }
      else { live.sock.antiban.resume(); this.adminPaused.delete(sessionId); }
    } catch {
      throw new MiddlewareControlError(503, 'Middleware pause/resume failed for this session. Please try again.');
    }
    return { sessionId, tenantId: live.tenantId, paused };
  }

  /**
   * Tenant-level pause/resume (admin compat route): applies to ALL live
   * sessions of the tenant and reports how many were affected.
   */
  setAntibanPaused(tenantId: string, paused: boolean) {
    const liveSessions = [...this.sessions.values()].filter(
      (s) => s.tenantId === tenantId && s.status !== 'closed'
        && typeof s.sock?.antiban?.pause === 'function',
    );
    if (!liveSessions.length) {
      throw new MiddlewareControlError(
        409, 'Customer ka WhatsApp session abhi live nahi hai, isliye pause/resume nahi ho sakta.',
      );
    }
    const done: string[] = [];
    for (const live of liveSessions) {
      try {
        if (paused) { live.sock.antiban.pause(); this.adminPaused.add(live.id); }
        else { live.sock.antiban.resume(); this.adminPaused.delete(live.id); }
        done.push(live.id);
      } catch { /* best effort per session; report only successes */ }
    }
    if (!done.length) {
      throw new MiddlewareControlError(503, 'Middleware pause/resume failed. Please try again.');
    }
    return { tenantId, paused, count: done.length, sessionIds: done };
  }

  // ---- directories --------------------------------------------------------

  private safeSegment(value: string, label: string): string {
    // Ids are server-generated UUIDs; still, never trust them as raw paths.
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(value)) throw new Error(`Invalid ${label} id`);
    return value;
  }

  /** Pre-multi-session per-tenant folder (legacy file auth + antiban state). */
  private legacyAuthDir(tenantId: string) {
    return path.join(this.config.DATA_DIR, 'sessions', this.safeSegment(tenantId, 'tenant'));
  }

  private sessionDir(tenantId: string, sessionId: string) {
    return path.join(
      this.config.DATA_DIR, 'sessions',
      this.safeSegment(tenantId, 'tenant'), this.safeSegment(sessionId, 'session'),
    );
  }

  /** Remove legacy per-tenant files (not the per-session subfolders). */
  private async clearLegacyFiles(tenantId: string) {
    const dir = this.legacyAuthDir(tenantId);
    let files: string[] = [];
    try { files = await fs.readdir(dir); } catch { return; }
    await Promise.all(files
      .filter((f) => f.endsWith('.json'))
      .map((f) => fs.rm(path.join(dir, f), { force: true }).catch(() => undefined)));
  }

  private setStatus(row: SessionRow, status: SessionStatus, phone?: string | null) {
    // Fire-and-forget persistence; live in-memory state is the source of truth.
    // Phone is only overwritten with a known number (closing a session must
    // not erase which number it was; logout nulls it explicitly).
    const now = nowIso();
    const sets = ['status = ?', 'updated_at = ?'];
    const params: any[] = [status, now];
    if (phone) { sets.push('phone = ?'); params.push(phone); }
    if (status === 'open') { sets.push('last_connected_at = ?'); params.push(now); }
    void this.db.run(
      `UPDATE sessions SET ${sets.join(', ')} WHERE id = ? AND tenant_id = ?`,
      ...params, row.id, row.tenant_id,
    ).catch(() => undefined); /* DB may be closing during shutdown */
  }

  // ---- start / connect ----------------------------------------------------

  /** Legacy: start the tenant's default session. */
  async start(tenantId: string): Promise<LiveSession> {
    return this.startSession(await this.ensureDefaultSession(tenantId));
  }

  async startSession(row: SessionRow): Promise<LiveSession> {
    const existing = this.sessions.get(row.id);
    if (existing && existing.status !== 'closed') return existing;
    const inFlight = this.starting.get(row.id);
    if (inFlight) return inFlight; // concurrent connect calls share one socket
    const promise = this.startInternal(row).finally(() => this.starting.delete(row.id));
    this.starting.set(row.id, promise);
    return promise;
  }

  private async startInternal(row: SessionRow): Promise<LiveSession> {
    const { tenant_id: tenantId, id: sessionId } = row;
    // The row may have been deleted after the caller resolved it; never
    // start a socket (or write auth rows) for a session that is gone.
    const current = await getSessionRow(this.db, tenantId, sessionId).catch(() => null);
    if (!current) throw new SessionError(404, 'Session not found');
    row = current;
    // Gate every start path (connect, pairing, restart, auto-reconnect,
    // boot restore) on disabled + plan session limit, not just the HTTP
    // routes: a tenant disabled/downgraded while a socket was down must
    // not come back via the reconnect timer or restoreAll.
    const tenant = await this.db
      .get('SELECT disabled FROM tenants WHERE id = ?', tenantId).catch(() => null);
    if (tenant?.disabled) {
      throw new SessionError(403, 'This account is disabled. Contact support.');
    }
    await this.assertSessionWithinPlanLimit(row);
    const sessionDir = this.sessionDir(tenantId, sessionId);
    await fs.mkdir(sessionDir, { recursive: true, mode: 0o700 });
    try { await fs.chmod(sessionDir, 0o700); } catch { /* best effort */ }
    // Auth state lives encrypted in the database (Postgres in production),
    // so a linked session survives server restart without re-pairing.
    // A legacy file-auth folder, if present, is imported once — for the
    // default session only, since that is the number it belonged to.
    const auth = await this.authStore.load(
      tenantId, sessionId, row.is_default ? this.legacyAuthDir(tenantId) : undefined,
    );
    const { state, saveCreds } = auth;

    // The session may have been deleted while auth/settings loaded;
    // never create a socket (or auth rows) for a row that is gone.
    if (!(await getSessionRow(this.db, tenantId, sessionId).catch(() => null))) {
      throw new SessionError(404, 'Session not found');
    }
    // Report the current WhatsApp Web version: a stale bundled version
    // can get every connection refused (405) after WhatsApp updates.
    // Best-effort with a short timeout; fall back to the library default.
    let version: [number, number, number] | undefined;
    if (this.config.NODE_ENV !== 'test') {
      try {
        const fetched = await Promise.race([
          fetchLatestBaileysVersion(),
          new Promise<never>((_, reject) => setTimeout(() => reject(new Error('timeout')), 5000)),
        ]);
        if (Array.isArray(fetched?.version)) version = fetched.version as [number, number, number];
      } catch { /* library default version */ }
    }
    const rawSock = this.makeSocketFn({
      auth: state,
      ...(version ? { version } : {}),
      logger: pino({ level: 'silent' }) as any,
      printQRInTerminal: false,
    });

    // All anti-ban behaviour (rate limit, warm-up, health, timelock)
    // is inside this ready-made middleware. Middleware code/defaults are
    // untouched; the admin panel only supplies supported config here.
    // Settings are read at session start, so admin changes apply on the
    // customer's next reconnect. Persist path is per session so each
    // number keeps its own warm-up/health state.
    const settings = await this.middlewareSettings(tenantId);
    const persistPath = path.join(sessionDir, 'antiban-state.json');
    if (row.is_default) {
      // One-time carry-over of the pre-multi-session antiban state so the
      // existing number does not lose its warm-up history.
      const legacyPersist = path.join(this.legacyAuthDir(tenantId), 'antiban-state.json');
      await fs.copyFile(legacyPersist, persistPath, fs.constants.COPYFILE_EXCL)
        .catch(() => undefined);
    }
    const { config: wrapConfig, wrapOptions } = buildWrapArgs(
      settings, persistPath, this.config.NODE_ENV !== 'test',
    );
    const sock: any = this.wrapSocketFn(rawSock as any, wrapConfig, undefined, wrapOptions);

    const previous = this.sessions.get(sessionId);
    const session: LiveSession = {
      id: sessionId, tenantId, name: row.name,
      externalId: row.external_id ?? null, isDefault: Boolean(row.is_default),
      sock, status: 'connecting', phone: row.phone ?? null,
      registered: auth.registered,
      auth,
      intentionalClose: false,
      reconnectAttempts: previous?.reconnectAttempts ?? 0,
    };
    this.sessions.set(sessionId, session);
    this.setStatus(row, 'connecting');

    sock.ev.on('creds.update', saveCreds);
    sock.ev.on('connection.update', async (update: any) => {
      if (this.sessions.get(sessionId) !== session) return; // stale socket event
      const { connection, lastDisconnect, qr } = update;
      if (qr) {
        session.status = 'qr';
        const qrDataUrl = await QRCode.toDataURL(qr);
        // The socket may have opened/closed while the QR image was being
        // rendered; never resurrect a stale QR/link after that.
        if (this.sessions.get(sessionId) === session && session.status === 'qr') {
          session.qrDataUrl = qrDataUrl;
          session.qrLink = qrLinkFromQr(qr) ?? undefined;
          session.qrExpiresAt = Date.now() + QR_TTL_MS;
          this.setStatus(row, 'qr');
        }
      }
      if (connection === 'open') {
        session.status = 'open';
        // Admin pause is per-session intent, not per-socket: a reconnect
        // creates a fresh unpaused middleware, so re-apply it.
        if (this.adminPaused.has(sessionId)) {
          try { sock.antiban?.pause?.(); } catch { /* ignore */ }
        }
        session.qrDataUrl = undefined;
        session.qrLink = undefined;
        session.qrExpiresAt = undefined;
        session.reconnectAttempts = 0;
        session.phone = phoneFromJid(sock.user?.id) ?? session.phone ?? null;
        this.setStatus(row, 'open', session.phone);
        this.emitSessionStatus(
          tenantId, sessionId, session.externalId, session.phone, 'connected');
      }
      if (connection === 'close') {
        session.status = 'closed';
        session.qrDataUrl = undefined;
        session.qrLink = undefined;
        session.qrExpiresAt = undefined;
        this.setStatus(row, 'closed');
        const disconnectCode = lastDisconnect?.error?.output?.statusCode;
        // Always log the code: without it a dead session is undiagnosable
        // (401 device removed vs 440 conflict vs 403 forbidden vs 515).
        console.warn('whatsapp session closed', tenantId, sessionId, 'code', disconnectCode ?? 'unknown');
        const loggedOut = disconnectCode === DisconnectReason.loggedOut;
        if (!session.intentionalClose && !this.shuttingDown) {
          this.emitSessionStatus(
            tenantId, sessionId, session.externalId, session.phone ?? null,
            loggedOut ? 'logged_out' : 'disconnected');
        }
        // 440 connectionReplaced: another instance/process opened this
        // same session (e.g. Render deploy overlap: old + new instance
        // both restore). Reconnecting here starts a fight — each side
        // kicks the other, and repeated conflicts can escalate to
        // WhatsApp removing the linked device. Baileys docs: do not
        // reconnect. 403 forbidden / 411 multideviceMismatch likewise
        // will not heal by reconnecting and only add abuse signals.
        const doNotReconnect = loggedOut
          || disconnectCode === DisconnectReason.connectionReplaced
          || disconnectCode === DisconnectReason.forbidden
          || disconnectCode === DisconnectReason.multideviceMismatch;
        if (loggedOut) {
          // WhatsApp unlinked this device: stored creds are dead. Clear them
          // so status/canRestart are honest and the user pairs fresh.
          void this.authStore.clear(tenantId, sessionId).catch(() => undefined);
          void this.db.run(
            'UPDATE sessions SET phone = NULL WHERE id = ? AND tenant_id = ?',
            sessionId, tenantId,
          ).catch(() => undefined);
          session.phone = null;
        }
        const shouldReconnect = !doNotReconnect && !session.intentionalClose && !this.shuttingDown;
        if (!shouldReconnect) {
          if (this.sessions.get(sessionId) === session) this.sessions.delete(sessionId);
          return;
        }
        // Exponential backoff with cap + max attempts (no infinite 3s loop).
        session.reconnectAttempts += 1;
        if (session.reconnectAttempts > MAX_RECONNECT_ATTEMPTS) {
          if (this.sessions.get(sessionId) === session) this.sessions.delete(sessionId);
          return;
        }
        const delay = Math.min(60_000, 3000 * 2 ** (session.reconnectAttempts - 1));
        session.reconnectTimer = setTimeout(() => {
          if (session.intentionalClose || this.shuttingDown) return;
          if (this.sessions.get(sessionId) === session) this.sessions.delete(sessionId);
          // Re-read the row: the session may have been deleted meanwhile.
          getSessionRow(this.db, tenantId, sessionId)
            .then((fresh) => {
              if (!fresh) return undefined;
              return this.startSession(fresh)
                .then((s) => { s.reconnectAttempts = session.reconnectAttempts; });
            })
            .catch((err) => console.error('reconnect failed', tenantId, sessionId, err?.message));
        }, delay);
        session.reconnectTimer.unref?.();
      }
    });

    sock.ev.on('messages.upsert', ({ messages }: any) => {
      for (const msg of messages) {
        if (!msg.message || msg.key.fromMe) continue;
        if (msg.key.remoteJid === 'status@broadcast') continue; // status posts, not chats
        const parsed = parseIncomingMessage(msg.message);
        const senderPhone = senderPhoneFromJid(msg.key.remoteJid);
        const keyword = optKeyword(
          parsed.buttonReply?.id, parsed.buttonReply?.text,
          parsed.listReply?.id, parsed.text,
        );
        // STOP/START (button tap or plain text) flip the opt-out state.
        // Direct chats only — a group participant tapping STOP must not
        // opt out the group (senderPhone is null for group JIDs).
        // Webhook + auto-reply fire only on an actual state change, so
        // repeat STOPs never re-confirm (no auto-reply loops).
        if (senderPhone && keyword) {
          const source = parsed.buttonReply || parsed.listReply ? 'button' : 'text';
          void this.handleOptKeyword(
            tenantId, session, senderPhone, keyword, source,
          ).catch(() => undefined);
        }
        // Do not block message processing on a slow customer webhook.
        void this.webhooks.deliver(tenantId, 'message.received', {
          from: msg.key.remoteJid,
          // Group messages: `from` is the group JID, participant is the sender.
          participant: msg.key.participant ?? null,
          messageId: msg.key.id,
          text: parsed.text,
          buttonReply: parsed.buttonReply,
          listReply: parsed.listReply,
          sessionId,
          externalId: session.externalId,
          sessionPhone: session.phone ?? phoneFromJid(sock.user?.id),
        }).catch(() => undefined);
      }
    });

    // Delivery/read receipts for messages WE sent -> message.status
    // webhook + delivered_at/read_at stamps. Direct chats only: a group
    // receipt is per-participant and would falsely mark delivered.
    sock.ev.on('messages.update', (updates: any) => {
      for (const entry of updates ?? []) {
        const status = receiptStatus(entry?.update?.status);
        if (!status || !entry?.key?.fromMe || !entry.key.id) continue;
        if (String(entry.key.remoteJid ?? '').endsWith('@g.us')) continue;
        void this.handleReceipt(tenantId, sessionId, entry.key.id, status)
          .catch(() => undefined);
      }
    });
    sock.ev.on('message-receipt.update', (updates: any) => {
      for (const entry of updates ?? []) {
        if (!entry?.key?.fromMe || !entry.key.id) continue;
        if (String(entry.key.remoteJid ?? '').endsWith('@g.us')) continue;
        const receipt = entry.receipt ?? {};
        const status = receipt.readTimestamp || receipt.playedTimestamp
          ? 'read' : receipt.receiptTimestamp ? 'delivered' : null;
        if (!status) continue;
        void this.handleReceipt(tenantId, sessionId, entry.key.id, status)
          .catch(() => undefined);
      }
    });

    return session;
  }

  /**
   * STOP/START state change: persist opt-out/in, fire opt_out/opt_in
   * webhook, and — when the latest outbound (non-system) message to this
   * number was sent with stopAutoReply on — queue one confirmation via
   * the system queue (bypasses the opt-out block, not plan-charged,
   * anti-ban send path). No state change = no webhook, no reply.
   */
  private async handleOptKeyword(
    tenantId: string, session: LiveSession, phone: string,
    keyword: 'stop' | 'start', source: 'button' | 'text',
  ) {
    let changed = false;
    if (keyword === 'stop') {
      const res = await this.db.run(
        `INSERT INTO opt_outs (id, tenant_id, phone, source, created_at)
         VALUES (?,?,?,?,?)
         ON CONFLICT (tenant_id, phone) DO NOTHING`,
        newId(), tenantId, phone, source, nowIso(),
      );
      changed = res.changes > 0;
    } else {
      const res = await this.db.run(
        'DELETE FROM opt_outs WHERE tenant_id = ? AND phone = ?', tenantId, phone,
      );
      changed = res.changes > 0;
    }
    if (!changed) return;
    void this.webhooks.deliver(
      tenantId, keyword === 'stop' ? 'opt_out' : 'opt_in',
      { phone, source, sessionId: session.id, externalId: session.externalId },
    ).catch(() => undefined);

    const latest = await this.db.get(
      `SELECT session_id, stop_auto_reply FROM messages
       WHERE tenant_id = ? AND recipient = ? AND COALESCE(is_system, 0) = 0
       ORDER BY created_at DESC, id DESC LIMIT 1`,
      tenantId, phone,
    ).catch(() => null);
    if (!latest || !latest.stop_auto_reply) return;
    const tenant = await this.db.get(
      'SELECT stop_reply_text, start_reply_text, disabled FROM tenants WHERE id = ?',
      tenantId,
    ).catch(() => null);
    if (tenant?.disabled) return;
    const text = keyword === 'stop'
      ? (tenant?.stop_reply_text || DEFAULT_STOP_REPLY)
      : (tenant?.start_reply_text || DEFAULT_START_REPLY);
    // Reply from the session that sent the prompting message when it is
    // still open; otherwise the session that received the STOP/START.
    const replySessionId = latest.session_id
      && this.sessions.get(latest.session_id)?.status === 'open'
      ? latest.session_id : session.id;
    if (this.systemQueue) {
      await this.systemQueue.enqueueSystemMessage(tenantId, replySessionId, phone, text);
    } else {
      // Direct-manager use (tests/tools without app wiring): same wrapped
      // send path, just without queue pacing.
      await this.sendContentViaSession(replySessionId, phone, { text })
        .catch(() => undefined);
    }
  }

  /**
   * One receipt transition. The NULL-stamp UPDATE is the dedupe: only
   * the first delivered/read stamp wins and fires the webhook, repeats
   * (messages.update + message-receipt.update both report) are silent.
   */
  private async handleReceipt(
    tenantId: string, sessionId: string, providerMessageId: string,
    status: 'delivered' | 'read',
  ) {
    const column = status === 'read' ? 'read_at' : 'delivered_at';
    const now = nowIso();
    // A read implies delivered: stamp delivered_at too (no separate
    // delivered webhook — the read event supersedes it).
    const res = await this.db.run(
      `UPDATE messages SET ${column} = ?, updated_at = ?
       ${status === 'read' ? ', delivered_at = COALESCE(delivered_at, ?)' : ''}
       WHERE tenant_id = ? AND session_id = ? AND provider_message_id = ?
         AND ${column} IS NULL`,
      ...(status === 'read' ? [now, now, now] : [now, now]),
      tenantId, sessionId, providerMessageId,
    );
    if (!res.changes) return;
    const row = await this.db.get(
      `SELECT id, recipient FROM messages
       WHERE tenant_id = ? AND session_id = ? AND provider_message_id = ?`,
      tenantId, sessionId, providerMessageId,
    ).catch(() => null);
    if (!row) return;
    void this.webhooks.deliver(tenantId, 'message.status', {
      messageId: row.id, providerMessageId, status,
      to: row.recipient, sessionId,
      externalId: this.sessions.get(sessionId)?.externalId ?? null,
    }).catch(() => undefined);
  }

  // ---- pairing --------------------------------------------------------------

  /** Legacy: pairing code for the tenant's default session. */
  async requestPairingCode(tenantId: string, phone: string) {
    const row = await this.ensureDefaultSession(tenantId);
    return this.requestPairingCodeForSession(row, phone);
  }

  /**
   * Request a WhatsApp pairing code (alternative to QR scan).
   * Baileys timing: requestPairingCode sends a companion-hello query over the
   * socket, so the socket must already be connected to WhatsApp's servers.
   * The first QR event proves that, so we wait for status 'qr' (bounded)
   * before calling it. Never logs the code.
   * Rate limit: 1/30s and 5/hour per session, plus 50/hour per tenant so
   * a platform onboarding many numbers is not blocked by one session's cap
   * but pairing spam across sessions is still bounded.
   */
  async requestPairingCodeForSession(row: SessionRow, phone: string)
    : Promise<{ code: string; phone: string; status: SessionStatus; sessionId: string; id: string }> {
    const tenantId = row.tenant_id;
    const sessionId = row.id;
    const existing = this.sessions.get(sessionId);
    if (existing?.status === 'open') {
      throw new PairingCodeError(409, 'WhatsApp is already connected for this session.');
    }
    // One in-flight pairing request per session: concurrent cold-start
    // requests all used to pass the rate checks (attempts are only
    // recorded once a code is actually requested) and each got a code.
    if (this.pairingInFlight.has(sessionId)) {
      throw new PairingCodeError(429, 'A pairing code request is already in progress for this session. Please wait.');
    }
    this.pairingInFlight.add(sessionId);
    try {
      return await this.requestPairingCodeInner(row, phone);
    } finally {
      this.pairingInFlight.delete(sessionId);
    }
  }

  private async requestPairingCodeInner(row: SessionRow, phone: string)
    : Promise<{ code: string; phone: string; status: SessionStatus; sessionId: string; id: string }> {
    const tenantId = row.tenant_id;
    const sessionId = row.id;
    const existing = this.sessions.get(sessionId);
    if (existing?.status === 'open') {
      throw new PairingCodeError(409, 'WhatsApp is already connected for this session.');
    }
    const now = Date.now();
    const prune = (map: Map<string, number[]>, key: string) => {
      const attempts = (map.get(key) ?? []).filter((ts) => now - ts < 3_600_000);
      map.set(key, attempts); // caller pushes into this array to record
      return attempts;
    };
    const attempts = prune(this.pairingAttempts, sessionId);
    const tenantAttempts = prune(this.pairingAttemptsTenant, tenantId);
    if (attempts.length >= PAIRING_MAX_PER_HOUR || tenantAttempts.length >= PAIRING_MAX_PER_HOUR_TENANT) {
      throw new PairingCodeError(429, 'Too many pairing code requests. Please wait an hour and try again.');
    }
    if (attempts.length && now - attempts[attempts.length - 1] < PAIRING_MIN_INTERVAL_MS) {
      throw new PairingCodeError(429, 'Please wait 30 seconds before requesting another pairing code.');
    }

    const session = await this.startSession(row);
    const deadline = Date.now() + this.pairingWaitMs;
    while (Date.now() < deadline) {
      if (session.status === 'open') {
        throw new PairingCodeError(409, 'WhatsApp is already connected for this session.');
      }
      if (session.status === 'closed' || this.sessions.get(sessionId) !== session) {
        throw new PairingCodeError(503, 'WhatsApp connection closed before a pairing code could be created. Please try again.');
      }
      if (session.registered) {
        throw new PairingCodeError(409, 'This number is already registered on this session. Wait for it to connect, or logout first and then request a pairing code.');
      }
      if (session.status === 'qr') break; // socket is live and ready to pair
      await new Promise((r) => setTimeout(r, 250));
    }
    if (session.status !== 'qr') {
      throw new PairingCodeError(503, 'WhatsApp is not ready for a pairing code yet. Please try again in a few seconds.');
    }
    if (typeof session.sock?.requestPairingCode !== 'function') {
      throw new PairingCodeError(503, 'Pairing code is not available right now. Please use the QR code or try again later.');
    }
    attempts.push(Date.now());
    tenantAttempts.push(Date.now());
    let raw: string;
    try {
      raw = await session.sock.requestPairingCode(phone);
    } catch {
      throw new PairingCodeError(503, 'WhatsApp refused the pairing code request. Check the number (with country code) and try again.');
    }
    if (!raw || typeof raw !== 'string') {
      throw new PairingCodeError(503, 'WhatsApp did not return a pairing code. Please try again.');
    }
    session.phone = phone;
    this.setStatus(row, session.status, phone);
    return { code: formatPairingCode(raw), phone, status: session.status, sessionId, id: sessionId };
  }

  // ---- send -------------------------------------------------------------------

  /** Send text via one specific session (legacy wrapper). */
  async sendTextViaSession(sessionId: string, to: string, text: string): Promise<string | null> {
    return this.sendContentViaSession(sessionId, to, { text });
  }

  /**
   * Send any outgoing payload (text / image+caption / experimental
   * interactive CTA button) via one specific session (queue path).
   * The anti-ban wrapped socket is used for every content type.
   */
  async sendContentViaSession(
    sessionId: string, to: string, payload: OutgoingMessage,
  ): Promise<string | null> {
    const session = this.sessions.get(sessionId);
    if (!session || session.status !== 'open') throw new Error('WhatsApp session is not connected');
    const jid = `${to.replace(/\D/g, '')}@s.whatsapp.net`;
    try {
      // NOTE: the empty options object is required. baileys-antiban 4.10.0's
      // wrapped sendMessage shadows its wrapOptions with the per-call
      // `options` parameter and reads options.circuitBreaker unguarded, so
      // omitting it throws "Cannot read properties of undefined (reading
      // 'circuitBreaker')" on every send.
      const result = await session.sock.sendMessage(jid, buildMessageContent(payload), {});
      return result?.key?.id ?? null;
    } catch (err: any) {
      console.error('sendContent failed', session.tenantId, sessionId, err?.stack ?? err?.message ?? err);
      throw new Error(describeSendError(err));
    }
  }

  /** Legacy: send via the tenant's default session (or an explicit one). */
  async sendText(
    tenantId: string, to: string, text: string, sessionId?: string,
  ): Promise<string | null> {
    const id = sessionId ?? (await this.ensureDefaultSession(tenantId)).id;
    return this.sendTextViaSession(id, to, text);
  }

  // ---- restart / disconnect -----------------------------------------------------

  /** Legacy: restart the tenant's default session, legacy status shape. */
  async restart(tenantId: string) {
    const row = await this.ensureDefaultSession(tenantId);
    await this.restartSession(row);
    return this.status(tenantId);
  }

  /**
   * Restart/Reconnect from stored auth: tear down the current socket
   * (without logout) and reconnect with the database-stored credentials.
   * No QR / pairing code needed when the device is still linked in
   * WhatsApp. Throws 409 when nothing is stored.
   */
  async restartSession(row: SessionRow): Promise<SessionObject> {
    if (!(await this.authStore.hasStoredSession(row.tenant_id, row.id))) {
      throw new RestartSessionError(
        409,
        'No saved WhatsApp session to restart. Connect via QR or pairing code first.',
      );
    }
    const existing = this.sessions.get(row.id);
    if (existing) {
      existing.intentionalClose = true;
      if (existing.reconnectTimer) clearTimeout(existing.reconnectTimer);
      try { existing.sock.end?.(undefined); } catch { /* ignore */ }
      try { existing.sock.ev?.removeAllListeners?.(); } catch { /* ignore */ }
      await existing.auth?.flush().catch(() => undefined);
      if (this.sessions.get(row.id) === existing) this.sessions.delete(row.id);
    }
    await this.startSession(row);
    const fresh = await getSessionRow(this.db, row.tenant_id, row.id).catch(() => null);
    return this.sessionObject(fresh ?? row);
  }

  /** Tear down the live socket for a row (no DB row changes). */
  private async teardownLive(row: SessionRow, opts: { logout: boolean }) {
    // A start may still be in flight (socket not in the map yet):
    // disconnect/delete must wait for it, otherwise the socket comes up
    // after teardown and stays live for a deleted/disconnected session.
    const inFlight = this.starting.get(row.id);
    if (inFlight) await inFlight.catch(() => undefined);
    const session = this.sessions.get(row.id);
    if (!session) return null;
    session.intentionalClose = true; // close handler must not auto-reconnect
    if (session.reconnectTimer) clearTimeout(session.reconnectTimer);
    try {
      if (opts.logout) {
        // Bounded: a dead socket must not hang disconnect/delete forever.
        await Promise.race([
          Promise.resolve().then(() => session.sock.logout()),
          new Promise((r) => setTimeout(r, 5000)),
        ]);
      } else session.sock.end?.(undefined);
    } catch { /* ignore */ }
    try { session.sock.ev?.removeAllListeners?.(); } catch { /* ignore */ }
    await session.auth?.flush().catch(() => undefined);
    if (this.sessions.get(row.id) === session) this.sessions.delete(row.id);
    return session;
  }

  /** Legacy: disconnect the tenant's default session. */
  async disconnect(tenantId: string, logout = false) {
    const row = await this.ensureDefaultSession(tenantId);
    return this.disconnectSession(row, logout);
  }

  async disconnectSession(row: SessionRow, logout = false) {
    this.adminPaused.delete(row.id);
    const wasLive = await this.teardownLive(row, { logout });
    if (wasLive) {
      this.emitSessionStatus(
        row.tenant_id, row.id, row.external_id ?? null,
        wasLive.phone ?? row.phone ?? null, logout ? 'logged_out' : 'disconnected');
    }
    this.setStatus(row, 'closed', logout ? null : undefined);
    if (logout) {
      // Remove stored credentials (DB + files) so the number must scan QR /
      // enter a pairing code again. Other sessions are untouched.
      await this.authStore.clear(row.tenant_id, row.id).catch(() => undefined);
      await fs.rm(this.sessionDir(row.tenant_id, row.id), { recursive: true, force: true })
        .catch(() => undefined);
      if (row.is_default) await this.clearLegacyFiles(row.tenant_id);
      await this.db.run(
        'UPDATE sessions SET phone = NULL WHERE id = ? AND tenant_id = ?',
        row.id, row.tenant_id,
      ).catch(() => undefined);
    }
    return { ok: true as const, status: 'closed' as const, sessionId: row.id, id: row.id };
  }

  /** Graceful shutdown: stop reconnects, close sockets, keep auth for restart. */
  async shutdown() {
    this.shuttingDown = true;
    const all = [...this.sessions.values()];
    this.sessions.clear();
    // Let queued auth writes land so creds/keys are current after restart.
    await Promise.allSettled(all.map((s) => s.auth?.flush()));
    for (const session of all) {
      session.intentionalClose = true;
      if (session.reconnectTimer) clearTimeout(session.reconnectTimer);
      try { session.sock.end?.(undefined); } catch { /* ignore */ }
      try { session.sock.ev?.removeAllListeners?.(); } catch { /* ignore */ }
    }
  }

  /**
   * Auto-restore after server restart: sessions that were active
   * (open/connecting) and whose linked credentials are stored in DB are
   * reconnected automatically — no QR/pairing code. Staggered with bounded
   * concurrency (3) so a boot with many sessions does not stampede
   * WhatsApp. Sessions disconnected manually (status closed) are left
   * alone; they can use Restart. Disabled tenants are skipped.
   * Returns the session ids that were started.
   */
  async restoreAll(concurrency = 3, staggerMs = 500): Promise<string[]> {
    const rows: SessionRow[] = await this.db.all(
      `SELECT s.id, s.tenant_id, s.name, s.external_id, s.is_default,
              s.status, s.phone, s.created_at, s.updated_at, s.last_connected_at
       FROM sessions s JOIN tenants t ON t.id = s.tenant_id
       WHERE s.status IN ('open','connecting') AND COALESCE(t.disabled, 0) = 0
       ORDER BY s.is_default DESC, s.created_at, s.id`,
    ).catch(() => []);
    const restored: string[] = [];
    let index = 0;
    const worker = async () => {
      while (index < rows.length) {
        const row = rows[index++];
        try {
          if (!(await this.authStore.hasStoredSession(row.tenant_id, row.id))) continue;
          await this.startSession(row);
          restored.push(row.id);
        } catch (err: any) {
          console.error('restore failed', row.tenant_id, row.id, err?.message);
        }
        if (staggerMs > 0 && index < rows.length) {
          await new Promise((r) => setTimeout(r, staggerMs));
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.max(1, Math.min(concurrency, rows.length || 1)) }, worker),
    );
    return restored;
  }
}
