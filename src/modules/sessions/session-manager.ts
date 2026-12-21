import fs from 'node:fs/promises';
import path from 'node:path';
import pino from 'pino';
import QRCode from 'qrcode';
import makeWASocket, { DisconnectReason } from '@whiskeysockets/baileys';
// Ready-made middleware only. We do NOT write our own anti-ban logic.
import { wrapSocket } from 'baileys-antiban';
import type { Config } from '../../config/env.js';
import type { Database } from '../../db/database.js';
import { nowIso } from '../../lib/crypto.js';
import { AuthStateStore, type DbAuthState } from './auth-state.js';
import type { WebhookService } from '../webhooks/webhook-service.js';
import {
  buildWrapArgs, effectiveSettings, loadMiddlewareSettings,
  type MiddlewareSettings,
} from '../middleware/settings.js';

export type SessionStatus = 'connecting' | 'qr' | 'open' | 'closed';
type Session = {
  tenantId: string;
  sock: any;
  status: SessionStatus;
  registered?: boolean;
  qrDataUrl?: string;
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
const PAIRING_MAX_PER_HOUR = 5;

export class PairingCodeError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export class RestartSessionError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export class MiddlewareControlError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

type WrapSocketFn = (sock: any, config: any, warmUpState: any, wrapOptions: any) => any;

export function formatPairingCode(code: string): string {
  const clean = code.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  return clean.length === 8 ? `${clean.slice(0, 4)}-${clean.slice(4)}` : clean;
}

/** Turn cryptic library errors into a clear stored message for the dashboard. */
export function describeSendError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err ?? 'send failed');
  if (/cannot read properties of (undefined|null)/i.test(message)) {
    return `WhatsApp send failed due to an internal error (${message}). Please try again; if it keeps happening, disconnect and reconnect WhatsApp.`;
  }
  return message;
}

export class SessionManager {
  private sessions = new Map<string, Session>();
  private starting = new Map<string, Promise<Session>>();
  private shuttingDown = false;
  private pairingAttempts = new Map<string, number[]>();
  private settingsCache: { value: MiddlewareSettings; at: number } | null = null;
  private adminPaused = new Set<string>();
  private wrapSocketFn: WrapSocketFn;
  private makeSocketFn: (opts: any) => any;
  private authStore: AuthStateStore;

  constructor(
    private config: Config,
    private db: Database,
    private webhooks: WebhookService,
    private pairingWaitMs = PAIRING_WAIT_MS,
    deps: { wrapSocketFn?: WrapSocketFn; makeSocketFn?: (opts: any) => any } = {},
  ) {
    this.wrapSocketFn = deps.wrapSocketFn ?? (wrapSocket as unknown as WrapSocketFn);
    this.makeSocketFn = deps.makeSocketFn ?? ((opts: any) => makeWASocket(opts));
    this.authStore = new AuthStateStore(db, config.sessionEncryptionKey);
    if (config.sessionKeyIsFallback && config.NODE_ENV === 'production') {
      console.warn('SESSION_ENCRYPTION_KEY is not set: stored WhatsApp sessions are encrypted with a JWT_SECRET-derived key. Set a dedicated SESSION_ENCRYPTION_KEY.');
    }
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

  /** Live antiban health for the admin panel (null stats when not live). */
  antibanHealth(tenantId: string) {
    const live = this.sessions.get(tenantId);
    let stats: any = null;
    try { stats = live?.sock?.antiban?.getStats?.() ?? null; } catch { /* ignore */ }
    let appliedConfig: any = null;
    try { appliedConfig = live?.sock?.antiban?.getConfig?.() ?? null; } catch { /* ignore */ }
    return {
      live: Boolean(live && live.status !== 'closed'),
      status: live?.status ?? 'closed',
      paused: this.adminPaused.has(tenantId),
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

  /** Runtime pause/resume via the middleware's own API (live sessions only). */
  setAntibanPaused(tenantId: string, paused: boolean) {
    const live = this.sessions.get(tenantId);
    if (!live || live.status === 'closed' || typeof live.sock?.antiban?.pause !== 'function') {
      throw new MiddlewareControlError(
        409, 'Customer ka WhatsApp session abhi live nahi hai, isliye pause/resume nahi ho sakta.',
      );
    }
    if (paused) { live.sock.antiban.pause(); this.adminPaused.add(tenantId); }
    else { live.sock.antiban.resume(); this.adminPaused.delete(tenantId); }
    return { tenantId, paused };
  }

  private authDir(tenantId: string) {
    // tenantId is a server-generated UUID; still, never trust it as a raw path.
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(tenantId)) throw new Error('Invalid tenant id');
    return path.join(this.config.DATA_DIR, 'sessions', tenantId);
  }

  private setStatus(tenantId: string, status: SessionStatus, phone?: string | null) {
    // Fire-and-forget persistence; live in-memory state is the source of truth.
    const now = nowIso();
    void this.db.run(
        `INSERT INTO sessions (tenant_id, status, phone, updated_at, last_connected_at) VALUES (?,?,?,?,?)
         ON CONFLICT(tenant_id) DO UPDATE SET status=excluded.status,
           phone=CASE WHEN excluded.status='closed' AND excluded.phone IS NULL THEN sessions.phone
                      ELSE COALESCE(excluded.phone, sessions.phone) END,
           last_connected_at=CASE WHEN excluded.status='open' THEN excluded.last_connected_at
                                  ELSE sessions.last_connected_at END,
           updated_at=excluded.updated_at`,
        tenantId, status, phone ?? null, now, status === 'open' ? now : null,
      ).catch(() => undefined); /* DB may be closing during shutdown */
  }

  /** True when a registered session is stored in DB (survives restart). */
  async hasStoredSession(tenantId: string): Promise<boolean> {
    return this.authStore.hasStoredSession(tenantId);
  }

  get(tenantId: string) { return this.sessions.get(tenantId); }
  isOpen(tenantId: string) { return this.sessions.get(tenantId)?.status === 'open'; }

  async status(tenantId: string) {
    const live = this.sessions.get(tenantId);
    const row = await this.db.get('SELECT status, phone, updated_at, last_connected_at FROM sessions WHERE tenant_id = ?', tenantId).catch(() => null);
    const hasStoredSession = await this.authStore.hasStoredSession(tenantId).catch(() => false);
    const qrValid = live?.qrDataUrl && live.qrExpiresAt && live.qrExpiresAt > Date.now();
    let antibanStats: unknown = null;
    try { antibanStats = live?.sock?.antiban?.getStats?.() ?? null; } catch { /* ignore */ }
    return {
      tenantId,
      // Live state wins; a stale DB 'open' after a crash must not look connected.
      status: live?.status ?? 'closed',
      phone: row?.phone ?? null,
      qrDataUrl: qrValid ? live!.qrDataUrl : null,
      qrExpiresAt: qrValid ? new Date(live!.qrExpiresAt!).toISOString() : null,
      antibanStats,
      updatedAt: row?.updated_at ?? null,
      // Stored (linked) session exists in DB: Restart can bring it back
      // without QR/pairing code, even after a server restart.
      hasStoredSession,
      canRestart: hasStoredSession,
      lastConnectedAt: row?.last_connected_at ?? null,
    };
  }

  async start(tenantId: string): Promise<Session> {
    const existing = this.sessions.get(tenantId);
    if (existing && existing.status !== 'closed') return existing;
    const inFlight = this.starting.get(tenantId);
    if (inFlight) return inFlight; // concurrent connect calls share one socket
    const promise = this.startInternal(tenantId).finally(() => this.starting.delete(tenantId));
    this.starting.set(tenantId, promise);
    return promise;
  }

  private async startInternal(tenantId: string): Promise<Session> {
    const authDir = this.authDir(tenantId);
    await fs.mkdir(authDir, { recursive: true, mode: 0o700 });
    try { await fs.chmod(authDir, 0o700); } catch { /* best effort */ }
    // Auth state lives encrypted in the database (Postgres in production),
    // so a linked session survives server restart without re-pairing.
    // A legacy file-auth folder, if present, is imported once.
    const auth = await this.authStore.load(tenantId, authDir);
    const { state, saveCreds } = auth;

    const rawSock = this.makeSocketFn({
      auth: state,
      logger: pino({ level: 'silent' }) as any,
      printQRInTerminal: false,
    });

    // All anti-ban behaviour (rate limit, warm-up, health, timelock)
    // is inside this ready-made middleware. Middleware code/defaults are
    // untouched; the admin panel only supplies supported config here.
    // Settings are read at session start, so admin changes apply on the
    // customer's next reconnect.
    const settings = await this.middlewareSettings(tenantId);
    const { config: wrapConfig, wrapOptions } = buildWrapArgs(
      settings, path.join(authDir, 'antiban-state.json'), this.config.NODE_ENV !== 'test',
    );
    const sock: any = this.wrapSocketFn(rawSock as any, wrapConfig, undefined, wrapOptions);

    const previous = this.sessions.get(tenantId);
    const session: Session = {
      tenantId, sock, status: 'connecting',
      registered: auth.registered,
      auth,
      intentionalClose: false,
      reconnectAttempts: previous?.reconnectAttempts ?? 0,
    };
    this.sessions.set(tenantId, session);
    this.setStatus(tenantId, 'connecting');

    sock.ev.on('creds.update', saveCreds);
    sock.ev.on('connection.update', async (update: any) => {
      if (this.sessions.get(tenantId) !== session) return; // stale socket event
      const { connection, lastDisconnect, qr } = update;
      if (qr) {
        session.status = 'qr';
        session.qrDataUrl = await QRCode.toDataURL(qr);
        session.qrExpiresAt = Date.now() + QR_TTL_MS;
        this.setStatus(tenantId, 'qr');
      }
      if (connection === 'open') {
        session.status = 'open';
        session.qrDataUrl = undefined;
        session.qrExpiresAt = undefined;
        session.reconnectAttempts = 0;
        const phone = sock.user?.id?.split(':')[0]?.split('@')[0] ?? null;
        this.setStatus(tenantId, 'open', phone);
      }
      if (connection === 'close') {
        session.status = 'closed';
        session.qrDataUrl = undefined;
        session.qrExpiresAt = undefined;
        this.setStatus(tenantId, 'closed');
        const loggedOut = lastDisconnect?.error?.output?.statusCode === DisconnectReason.loggedOut;
        if (loggedOut) {
          // WhatsApp unlinked this device: stored creds are dead. Clear them
          // so status/canRestart are honest and the user pairs fresh.
          void this.authStore.clear(tenantId).catch(() => undefined);
          void this.db.run('UPDATE sessions SET phone = NULL WHERE tenant_id = ?', tenantId).catch(() => undefined);
        }
        const shouldReconnect = !loggedOut && !session.intentionalClose && !this.shuttingDown;
        if (!shouldReconnect) {
          if (this.sessions.get(tenantId) === session) this.sessions.delete(tenantId);
          return;
        }
        // Exponential backoff with cap + max attempts (no infinite 3s loop).
        session.reconnectAttempts += 1;
        if (session.reconnectAttempts > MAX_RECONNECT_ATTEMPTS) {
          if (this.sessions.get(tenantId) === session) this.sessions.delete(tenantId);
          return;
        }
        const delay = Math.min(60_000, 3000 * 2 ** (session.reconnectAttempts - 1));
        session.reconnectTimer = setTimeout(() => {
          if (session.intentionalClose || this.shuttingDown) return;
          if (this.sessions.get(tenantId) === session) this.sessions.delete(tenantId);
          this.start(tenantId)
            .then((s) => { s.reconnectAttempts = session.reconnectAttempts; })
            .catch((err) => console.error('reconnect failed', tenantId, err?.message));
        }, delay);
        session.reconnectTimer.unref?.();
      }
    });

    sock.ev.on('messages.upsert', ({ messages }: any) => {
      for (const msg of messages) {
        if (!msg.message || msg.key.fromMe) continue;
        // Do not block message processing on a slow customer webhook.
        void this.webhooks.deliver(tenantId, 'message.received', {
          from: msg.key.remoteJid,
          messageId: msg.key.id,
          text: msg.message.conversation ?? msg.message.extendedTextMessage?.text ?? null,
        }).catch(() => undefined);
      }
    });

    return session;
  }

  /**
   * Request a WhatsApp pairing code (alternative to QR scan).
   * Baileys timing: requestPairingCode sends a companion-hello query over the
   * socket, so the socket must already be connected to WhatsApp's servers.
   * The first QR event proves that, so we wait for status 'qr' (bounded)
   * before calling it. Never logs the code.
   */
  async requestPairingCode(tenantId: string, phone: string): Promise<{ code: string; phone: string; status: SessionStatus }> {
    const existing = this.sessions.get(tenantId);
    if (existing?.status === 'open') {
      throw new PairingCodeError(409, 'WhatsApp is already connected for this account.');
    }
    // Rate limit: pairing-code spam can get the number flagged.
    const now = Date.now();
    const attempts = (this.pairingAttempts.get(tenantId) ?? []).filter((ts) => now - ts < 3_600_000);
    this.pairingAttempts.set(tenantId, attempts);
    if (attempts.length >= PAIRING_MAX_PER_HOUR) {
      throw new PairingCodeError(429, 'Too many pairing code requests. Please wait an hour and try again.');
    }
    if (attempts.length && now - attempts[attempts.length - 1] < PAIRING_MIN_INTERVAL_MS) {
      throw new PairingCodeError(429, 'Please wait 30 seconds before requesting another pairing code.');
    }

    const session = await this.start(tenantId);
    const deadline = Date.now() + this.pairingWaitMs;
    while (Date.now() < deadline) {
      if (session.status === 'open') {
        throw new PairingCodeError(409, 'WhatsApp is already connected for this account.');
      }
      if (session.status === 'closed' || this.sessions.get(tenantId) !== session) {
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
    let raw: string;
    try {
      raw = await session.sock.requestPairingCode(phone);
    } catch {
      throw new PairingCodeError(503, 'WhatsApp refused the pairing code request. Check the number (with country code) and try again.');
    }
    if (!raw || typeof raw !== 'string') {
      throw new PairingCodeError(503, 'WhatsApp did not return a pairing code. Please try again.');
    }
    this.setStatus(tenantId, session.status, phone);
    return { code: formatPairingCode(raw), phone, status: session.status };
  }

  async sendText(tenantId: string, to: string, text: string): Promise<string | null> {
    const session = this.sessions.get(tenantId);
    if (!session || session.status !== 'open') throw new Error('WhatsApp session is not connected');
    const jid = `${to.replace(/\D/g, '')}@s.whatsapp.net`;
    try {
      // NOTE: the empty options object is required. baileys-antiban 4.10.0's
      // wrapped sendMessage shadows its wrapOptions with the per-call
      // `options` parameter and reads options.circuitBreaker unguarded, so
      // omitting it throws "Cannot read properties of undefined (reading
      // 'circuitBreaker')" on every send.
      const result = await session.sock.sendMessage(jid, { text }, {});
      return result?.key?.id ?? null;
    } catch (err: any) {
      console.error('sendText failed', tenantId, err?.stack ?? err?.message ?? err);
      throw new Error(describeSendError(err));
    }
  }

  /**
   * Restart/Reconnect from stored auth: tear down the current socket
   * (without logout) and reconnect with the database-stored credentials.
   * No QR / pairing code needed when the device is still linked in
   * WhatsApp. Throws 409 when nothing is stored.
   */
  async restart(tenantId: string) {
    if (!(await this.authStore.hasStoredSession(tenantId))) {
      throw new RestartSessionError(
        409,
        'No saved WhatsApp session to restart. Connect via QR or pairing code first.',
      );
    }
    const existing = this.sessions.get(tenantId);
    if (existing) {
      existing.intentionalClose = true;
      if (existing.reconnectTimer) clearTimeout(existing.reconnectTimer);
      try { existing.sock.end?.(undefined); } catch { /* ignore */ }
      try { existing.sock.ev?.removeAllListeners?.(); } catch { /* ignore */ }
      await existing.auth?.flush().catch(() => undefined);
      if (this.sessions.get(tenantId) === existing) this.sessions.delete(tenantId);
    }
    await this.start(tenantId);
    return this.status(tenantId);
  }

  async disconnect(tenantId: string, logout = false) {
    const session = this.sessions.get(tenantId);
    if (session) {
      session.intentionalClose = true; // close handler must not auto-reconnect
      if (session.reconnectTimer) clearTimeout(session.reconnectTimer);
      try {
        if (logout) await session.sock.logout();
        else session.sock.end?.(undefined);
      } catch { /* ignore */ }
      try { session.sock.ev?.removeAllListeners?.(); } catch { /* ignore */ }
      if (this.sessions.get(tenantId) === session) this.sessions.delete(tenantId);
    }
    this.setStatus(tenantId, 'closed', logout ? null : undefined);
    if (logout) {
      // Remove stored credentials (DB + legacy files) so the number must
      // scan QR / enter a pairing code again.
      await this.authStore.clear(tenantId).catch(() => undefined);
      await fs.rm(this.authDir(tenantId), { recursive: true, force: true }).catch(() => undefined);
      await this.db.run('UPDATE sessions SET phone = NULL WHERE tenant_id = ?', tenantId).catch(() => undefined);
    }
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
   * Auto-restore after server restart: tenants whose session was active
   * (open/connecting) and whose linked credentials are stored in DB are
   * reconnected automatically — no QR/pairing code. Staggered with bounded
   * concurrency so a boot with many tenants does not stampede WhatsApp.
   * Tenants who disconnected manually (status closed) are left alone;
   * they can use Restart. Disabled tenants are skipped.
   */
  async restoreAll(concurrency = 3, staggerMs = 500): Promise<string[]> {
    const rows = await this.db.all(
      `SELECT s.tenant_id FROM sessions s JOIN tenants t ON t.id = s.tenant_id
       WHERE s.status IN ('open','connecting') AND COALESCE(t.disabled, 0) = 0`,
    ).catch(() => []);
    const restored: string[] = [];
    let index = 0;
    const worker = async () => {
      while (index < rows.length) {
        const row = rows[index++];
        try {
          if (!(await this.authStore.hasStoredSession(row.tenant_id))) continue;
          await this.start(row.tenant_id);
          restored.push(row.tenant_id);
        } catch (err: any) {
          console.error('restore failed', row.tenant_id, err?.message);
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
