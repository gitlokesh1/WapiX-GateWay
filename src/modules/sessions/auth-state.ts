import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { BufferJSON, initAuthCreds, proto } from '@whiskeysockets/baileys';
import type { Database } from '../../db/database.js';
import { nowIso } from '../../lib/crypto.js';
import { ensureDefaultSessionRow, getDefaultSessionRow } from './session-store.js';

/**
 * Database-backed Baileys auth state, per WhatsApp session.
 *
 * WhatsApp auth state (creds + signal keys) is the full linked-device
 * session: whoever holds it can impersonate the number. It is therefore
 * stored AES-256-GCM encrypted in the `whatsapp_auth` table (PostgreSQL in
 * production, SQLite locally) so sessions survive server restarts WITHOUT
 * re-scanning QR / re-entering a pairing code, while a database dump alone
 * does not leak usable credentials.
 *
 * Each row belongs to one session (session_id) and the encryption AAD binds
 * tenant + session + key, so a row copied to another session/tenant does
 * not decrypt. Rows written before multi-session used AAD tenant + key;
 * those are still readable (legacy fallback) and are rewritten with the
 * session-bound AAD the first time they are read.
 *
 * Key: SESSION_ENCRYPTION_KEY env. If unset we derive from JWT_SECRET
 * (domain-separated) so existing deployments keep working, but a dedicated
 * key is strongly recommended — rotating either secret makes stored
 * sessions undecryptable and users must pair again.
 */

const CREDS_KEY = 'creds';
const KNOWN_TYPES = [
  'app-state-sync-version', 'app-state-sync-key', 'sender-key-memory',
  'message-secret', 'identity-key', 'device-list', 'lid-mapping',
  'sender-key', 'pre-key', 'tctoken', 'session',
];

/** Derive a 32-byte AES key from the configured secret. */
export function deriveSessionKey(secret: string): Buffer {
  const trimmed = secret.trim();
  // Accept a raw 32-byte key as 64-char hex or base64.
  if (/^[0-9a-fA-F]{64}$/.test(trimmed)) return Buffer.from(trimmed, 'hex');
  if (/^[A-Za-z0-9+/]{43}=$/.test(trimmed)) {
    const buf = Buffer.from(trimmed, 'base64');
    if (buf.length === 32) return buf;
  }
  return crypto.createHash('sha256').update(`wapix-session-encryption:${trimmed}`).digest();
}

function aad(tenantId: string, keyId: string, sessionId?: string): Buffer {
  // New rows: tenant:session:key. Legacy (pre-multi-session) rows were
  // tenant:key — decryptValue without a sessionId reproduces that AAD.
  return Buffer.from(sessionId ? `${tenantId}:${sessionId}:${keyId}` : `${tenantId}:${keyId}`);
}

export function encryptValue(
  key: Buffer, tenantId: string, keyId: string, plaintext: string, sessionId?: string,
): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(aad(tenantId, keyId, sessionId));
  const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ['v1', iv.toString('base64url'), tag.toString('base64url'), body.toString('base64url')].join(':');
}

export function decryptValue(
  key: Buffer, tenantId: string, keyId: string, stored: string, sessionId?: string,
): string {
  const parts = stored.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') throw new Error('Unknown stored auth format');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(parts[1], 'base64url'));
  decipher.setAAD(aad(tenantId, keyId, sessionId));
  decipher.setAuthTag(Buffer.from(parts[2], 'base64url'));
  return Buffer.concat([
    decipher.update(Buffer.from(parts[3], 'base64url')),
    decipher.final(),
  ]).toString('utf8');
}

const rowKey = (type: string, id: string) => `${type}/${id}`;

export interface DbAuthState {
  state: { creds: any; keys: any };
  saveCreds: () => Promise<void>;
  /** True when stored creds exist and are registered (linked device). */
  registered: boolean;
  /** Wait for queued auth writes to land (shutdown / tests). */
  flush: () => Promise<void>;
}

export class AuthStateStore {
  private key: Buffer;
  // Live write adapters per tenant:session. clear() invalidates the
  // current adapter so writes queued before a logout/delete cannot
  // resurrect credentials after they were deleted; load() registers a
  // fresh adapter for the next pairing.
  private adapters = new Map<string, symbol>();
  constructor(private db: Database, encryptionSecret: string) {
    this.key = deriveSessionKey(encryptionSecret);
  }

  /**
   * Decrypt one stored value: session-bound AAD first, legacy tenant AAD
   * as fallback for pre-multi-session rows. Returns the plaintext and
   * whether it came from the legacy AAD (caller rewrites it).
   */
  private decryptStored(
    tenantId: string, sessionId: string, keyId: string, stored: string,
  ): { plaintext: string; legacy: boolean } {
    try {
      return { plaintext: decryptValue(this.key, tenantId, keyId, stored, sessionId), legacy: false };
    } catch {
      return { plaintext: decryptValue(this.key, tenantId, keyId, stored), legacy: true };
    }
  }

  /** Rewrite a legacy-AAD row with the session-bound AAD (best effort). */
  private async rewriteLegacy(
    tenantId: string, sessionId: string, keyId: string, plaintext: string,
  ): Promise<void> {
    const stored = encryptValue(this.key, tenantId, keyId, plaintext, sessionId);
    await this.db.run(
      `UPDATE whatsapp_auth SET value = ?, updated_at = ?
       WHERE tenant_id = ? AND session_id = ? AND key_id = ?`,
      stored, nowIso(), tenantId, sessionId, keyId,
    ).catch(() => undefined);
  }

  private async readRow(tenantId: string, sessionId: string, keyId: string): Promise<any | null> {
    // DB errors propagate: treating them as "no stored session" made
    // load() invent fresh creds that then overwrote the registered ones
    // on the next saveCreds. Only undecryptable rows read as absent.
    const row = await this.db.get(
      'SELECT value FROM whatsapp_auth WHERE tenant_id = ? AND session_id = ? AND key_id = ?',
      tenantId, sessionId, keyId,
    );
    if (!row?.value) return null;
    try {
      const { plaintext, legacy } = this.decryptStored(tenantId, sessionId, keyId, row.value);
      if (legacy) await this.rewriteLegacy(tenantId, sessionId, keyId, plaintext);
      return JSON.parse(plaintext, BufferJSON.reviver);
    } catch {
      // Wrong/rotated key or corrupt row: treat as no stored session.
      // Never log the value itself.
      console.error('stored WhatsApp auth could not be decrypted for tenant', tenantId, 'session', sessionId);
      return null;
    }
  }

  private upsertSql() {
    return `INSERT INTO whatsapp_auth (tenant_id, session_id, key_id, value, updated_at)
            VALUES (?,?,?,?,?)
            ON CONFLICT(session_id, key_id) DO UPDATE
              SET value = excluded.value, updated_at = excluded.updated_at
              WHERE whatsapp_auth.tenant_id = excluded.tenant_id`;
  }

  /**
   * True when a registered (linked) session is stored. With sessionId
   * omitted (legacy callers) the tenant's default session is checked.
   */
  async hasStoredSession(tenantId: string, sessionId?: string): Promise<boolean> {
    const id = sessionId ?? (await getDefaultSessionRow(this.db, tenantId).catch(() => null))?.id;
    if (!id) return false;
    const creds = await this.readRow(tenantId, id, CREDS_KEY);
    return Boolean(creds?.registered);
  }

  /** Bulk hasStoredSession for session lists: one query, decrypt each creds row. */
  async hasStoredSessions(tenantId: string, sessionIds: string[]): Promise<Map<string, boolean>> {
    const result = new Map<string, boolean>(sessionIds.map((id) => [id, false]));
    if (!sessionIds.length) return result;
    const placeholders = sessionIds.map(() => '?').join(',');
    const rows = await this.db.all(
      `SELECT session_id, value FROM whatsapp_auth
       WHERE tenant_id = ? AND key_id = ? AND session_id IN (${placeholders})`,
      tenantId, CREDS_KEY, ...sessionIds,
    );
    for (const row of rows) {
      try {
        const { plaintext, legacy } = this.decryptStored(tenantId, row.session_id, CREDS_KEY, row.value);
        if (legacy) await this.rewriteLegacy(tenantId, row.session_id, CREDS_KEY, plaintext);
        const creds = JSON.parse(plaintext, BufferJSON.reviver);
        result.set(row.session_id, Boolean(creds?.registered));
      } catch {
        console.error('stored WhatsApp auth could not be decrypted for tenant', tenantId, 'session', row.session_id);
      }
    }
    return result;
  }

  /**
   * Delete stored credentials. With sessionId: only that session's rows.
   * Without (legacy callers): all of the tenant's rows, as before.
   */
  async clear(tenantId: string, sessionId?: string): Promise<void> {
    // Invalidate first: queued writes from the current adapter must not
    // land after the delete below and resurrect cleared credentials.
    if (sessionId) {
      this.adapters.delete(`${tenantId}:${sessionId}`);
    } else {
      for (const key of [...this.adapters.keys()]) {
        if (key.startsWith(`${tenantId}:`)) this.adapters.delete(key);
      }
    }
    if (sessionId) {
      await this.db.run(
        'DELETE FROM whatsapp_auth WHERE tenant_id = ? AND session_id = ?', tenantId, sessionId,
      ).catch(() => undefined);
    } else {
      await this.db.run('DELETE FROM whatsapp_auth WHERE tenant_id = ?', tenantId)
        .catch(() => undefined);
    }
  }

  /**
   * One-time import of a legacy useMultiFileAuthState folder (local dev /
   * pre-DB deployments) when the DB has no creds for this session yet.
   * Only ever called for the tenant's default session.
   */
  private async importFileAuth(tenantId: string, sessionId: string, authDir: string): Promise<boolean> {
    let files: string[];
    try { files = await fs.readdir(authDir); } catch { return false; }
    const jsonFiles = files.filter((f) => f.endsWith('.json') && f !== 'antiban-state.json');
    if (!jsonFiles.length) return false;
    let imported = 0;
    await this.db.transaction(async (tx) => {
      for (const file of jsonFiles) {
        let raw: string;
        try { raw = await fs.readFile(path.join(authDir, file), 'utf8'); } catch { continue; }
        let value: any;
        try { value = JSON.parse(raw, BufferJSON.reviver); } catch { continue; }
        const base = file.slice(0, -'.json'.length);
        let keyId: string;
        if (base === 'creds') {
          keyId = CREDS_KEY;
        } else {
          const type = KNOWN_TYPES.find((t) => base.startsWith(`${t}-`));
          if (!type) continue;
          let id = base.slice(type.length + 1);
          // Undo useMultiFileAuthState filename mangling for the two
          // id spaces that use the escaped characters.
          if (type === 'sender-key') id = id.replace(/--/g, '::');
          if (type === 'app-state-sync-key') id = id.replace(/__/g, '/');
          keyId = rowKey(type, id);
        }
        const stored = encryptValue(
          this.key, tenantId, keyId, JSON.stringify(value, BufferJSON.replacer), sessionId,
        );
        await tx.run(this.upsertSql(), tenantId, sessionId, keyId, stored, nowIso());
        imported++;
      }
    });
    return imported > 0;
  }

  /**
   * Build a Baileys-compatible auth state backed by the database.
   * Shape matches useMultiFileAuthState: { state: { creds, keys }, saveCreds }.
   * sessionId omitted (legacy callers) = the tenant's default session,
   * created on demand so writes always have a session to belong to.
   */
  async load(tenantId: string, sessionId?: string, legacyAuthDir?: string): Promise<DbAuthState> {
    const sid = sessionId ?? (await ensureDefaultSessionRow(this.db, tenantId)).id;
    const adapter = Symbol('auth-adapter');
    this.adapters.set(`${tenantId}:${sid}`, adapter);
    const isActive = () => this.adapters.get(`${tenantId}:${sid}`) === adapter;
    let creds = await this.readRow(tenantId, sid, CREDS_KEY);
    if (!creds && legacyAuthDir) {
      const imported = await this.importFileAuth(tenantId, sid, legacyAuthDir).catch(() => false);
      if (imported) creds = await this.readRow(tenantId, sid, CREDS_KEY);
    }
    if (!creds) creds = initAuthCreds();

    // Serialize writes per adapter so concurrent key updates cannot
    // interleave transactions.
    let chain: Promise<unknown> = Promise.resolve();
    const enqueue = <T>(fn: () => Promise<T>): Promise<T> => {
      const run = chain.then(fn, fn);
      chain = run.catch(() => undefined);
      return run;
    };

    const writeRow = (keyId: string, value: any) => enqueue(async () => {
      if (!isActive()) return; // cleared/replaced since this write queued
      const stored = encryptValue(
        this.key, tenantId, keyId, JSON.stringify(value, BufferJSON.replacer), sid,
      );
      await this.db.run(this.upsertSql(), tenantId, sid, keyId, stored, nowIso());
    });

    const dbRef = this.db;
    const store = this;
    const keys = {
      get: async (type: string, ids: string[]) => {
        const data: Record<string, any> = {};
        if (!ids.length) return data;
        const keyIds = ids.map((id) => rowKey(type, id));
        const placeholders = keyIds.map(() => '?').join(',');
        const rows = await this.db.all(
          `SELECT key_id, value FROM whatsapp_auth
           WHERE tenant_id = ? AND session_id = ? AND key_id IN (${placeholders})`,
          tenantId, sid, ...keyIds,
        );
        for (const row of rows) {
          const id = String(row.key_id).slice(type.length + 1);
          try {
            const { plaintext, legacy } = store.decryptStored(tenantId, sid, row.key_id, row.value);
            if (legacy) await store.rewriteLegacy(tenantId, sid, row.key_id, plaintext);
            let value = JSON.parse(plaintext, BufferJSON.reviver);
            if (type === 'app-state-sync-key' && value) {
              value = proto.Message.AppStateSyncKeyData.fromObject(value);
            }
            if (value !== null && value !== undefined) data[id] = value;
          } catch {
            console.error('stored WhatsApp key could not be decrypted for tenant', tenantId, 'session', sid);
          }
        }
        return data;
      },
      set: async (data: Record<string, Record<string, any>>) => enqueue(async () => {
        if (!isActive()) return;
        await this.db.transaction(async (tx) => {
          for (const type of Object.keys(data)) {
            for (const id of Object.keys(data[type] ?? {})) {
              const value = data[type][id];
              const keyId = rowKey(type, id);
              if (value) {
                const stored = encryptValue(
                  this.key, tenantId, keyId, JSON.stringify(value, BufferJSON.replacer), sid,
                );
                await tx.run(this.upsertSql(), tenantId, sid, keyId, stored, nowIso());
              } else {
                await tx.run(
                  'DELETE FROM whatsapp_auth WHERE tenant_id = ? AND session_id = ? AND key_id = ?',
                  tenantId, sid, keyId,
                );
              }
            }
          }
        });
      }),
      clear: async () => enqueue(async () => {
        if (!isActive()) return;
        // Match useMultiFileAuthState: clear signal keys, keep creds.
        await this.db.run(
          'DELETE FROM whatsapp_auth WHERE tenant_id = ? AND session_id = ? AND key_id <> ?',
          tenantId, sid, CREDS_KEY,
        );
      }),
      list: async function* (this: any, type: string) {
        const ids: string[] = [];
        for await (const id of keys.listIds(type)) ids.push(id);
        const values = await keys.get(type, ids);
        for (const id of ids) {
          if (values[id] !== undefined) yield [id, values[id]] as const;
        }
      },
      listIds: async function* (type: string) {
        const rows = await dbAllPrefix(dbRef, tenantId, sid, type);
        for (const row of rows) yield String(row.key_id).slice(type.length + 1);
      },
    };

    return {
      state: { creds, keys },
      saveCreds: () => writeRow(CREDS_KEY, creds),
      registered: Boolean(creds?.registered),
      flush: async () => { await chain.catch(() => undefined); },
    };
  }
}

async function dbAllPrefix(db: Database, tenantId: string, sessionId: string, type: string) {
  return db.all(
    'SELECT key_id FROM whatsapp_auth WHERE tenant_id = ? AND session_id = ? AND key_id LIKE ?',
    tenantId, sessionId, `${type}/%`,
  );
}
