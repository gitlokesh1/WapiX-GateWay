import fs from 'node:fs/promises';
import path from 'node:path';
import pino from 'pino';
import QRCode from 'qrcode';
import makeWASocket, { DisconnectReason, useMultiFileAuthState } from '@whiskeysockets/baileys';
// Ready-made middleware only. We do NOT write our own anti-ban logic.
import { wrapSocket } from 'baileys-antiban';
import type { Config } from '../../config/env.js';
import type { Database } from '../../db/database.js';
import { nowIso } from '../../lib/crypto.js';
import type { WebhookService } from '../webhooks/webhook-service.js';

export type SessionStatus = 'connecting' | 'qr' | 'open' | 'closed';
type Session = {
  tenantId: string;
  sock: any;
  status: SessionStatus;
  qrDataUrl?: string;
  qrExpiresAt?: number;
  intentionalClose: boolean;
  reconnectAttempts: number;
  reconnectTimer?: ReturnType<typeof setTimeout>;
};

const QR_TTL_MS = 60_000;
const MAX_RECONNECT_ATTEMPTS = 10;

export class SessionManager {
  private sessions = new Map<string, Session>();
  private starting = new Map<string, Promise<Session>>();
  private shuttingDown = false;

  constructor(
    private config: Config,
    private db: Database,
    private webhooks: WebhookService,
  ) {}

  private authDir(tenantId: string) {
    // tenantId is a server-generated UUID; still, never trust it as a raw path.
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(tenantId)) throw new Error('Invalid tenant id');
    return path.join(this.config.DATA_DIR, 'sessions', tenantId);
  }

  private setStatus(tenantId: string, status: SessionStatus, phone?: string | null) {
    try {
      this.db.run(
        `INSERT INTO sessions (tenant_id, status, phone, updated_at) VALUES (?,?,?,?)
         ON CONFLICT(tenant_id) DO UPDATE SET status=excluded.status,
           phone=CASE WHEN excluded.status='closed' AND excluded.phone IS NULL THEN sessions.phone
                      ELSE COALESCE(excluded.phone, sessions.phone) END,
           updated_at=excluded.updated_at`,
        tenantId, status, phone ?? null, nowIso(),
      );
    } catch { /* DB may be closing during shutdown */ }
  }

  get(tenantId: string) { return this.sessions.get(tenantId); }
  isOpen(tenantId: string) { return this.sessions.get(tenantId)?.status === 'open'; }

  status(tenantId: string) {
    const live = this.sessions.get(tenantId);
    const row = this.db.get('SELECT status, phone, updated_at FROM sessions WHERE tenant_id = ?', tenantId);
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
    const { state, saveCreds } = await useMultiFileAuthState(authDir);

    const rawSock = makeWASocket({
      auth: state,
      logger: pino({ level: 'silent' }) as any,
      printQRInTerminal: false,
    });

    // All anti-ban behaviour (rate limit, warm-up, health, timelock)
    // is inside this ready-made middleware.
    const sock: any = wrapSocket(rawSock as any, {
      preset: 'moderate',
      maxPerMinute: 8,
      maxPerHour: 200,
      maxPerDay: 1000,
      autoPauseAt: 'high',
      persist: path.join(authDir, 'antiban-state.json'),
      logging: this.config.NODE_ENV !== 'test',
    } as any);

    const previous = this.sessions.get(tenantId);
    const session: Session = {
      tenantId, sock, status: 'connecting',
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

  async sendText(tenantId: string, to: string, text: string): Promise<string | null> {
    const session = this.sessions.get(tenantId);
    if (!session || session.status !== 'open') throw new Error('WhatsApp session is not connected');
    const jid = `${to.replace(/\D/g, '')}@s.whatsapp.net`;
    const result = await session.sock.sendMessage(jid, { text });
    return result?.key?.id ?? null;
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
      // Remove stored credentials so the number must scan QR again.
      await fs.rm(this.authDir(tenantId), { recursive: true, force: true }).catch(() => undefined);
      try { this.db.run('UPDATE sessions SET phone = NULL WHERE tenant_id = ?', tenantId); } catch { /* ignore */ }
    }
  }

  /** Graceful shutdown: stop reconnects, close sockets, keep auth for restart. */
  async shutdown() {
    this.shuttingDown = true;
    const all = [...this.sessions.values()];
    this.sessions.clear();
    for (const session of all) {
      session.intentionalClose = true;
      if (session.reconnectTimer) clearTimeout(session.reconnectTimer);
      try { session.sock.end?.(undefined); } catch { /* ignore */ }
      try { session.sock.ev?.removeAllListeners?.(); } catch { /* ignore */ }
    }
  }

  /** Best-effort reconnect after restart for previously active sessions. */
  async restoreAll() {
    const rows = this.db.all("SELECT tenant_id FROM sessions WHERE status IN ('open','connecting','qr')");
    for (const row of rows) {
      this.start(row.tenant_id).catch((err) => console.error('restore failed', row.tenant_id, err?.message));
    }
  }
}
