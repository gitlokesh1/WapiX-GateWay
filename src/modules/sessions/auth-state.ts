import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { BufferJSON, initAuthCreds, proto } from '@whiskeysockets/baileys';
import type { Database } from '../../db/database.js';
import { nowIso } from '../../lib/crypto.js';

/**
 * Database-backed Baileys auth state.
 *
 * WhatsApp auth state (creds + signal keys) is the full linked-device
 * session: whoever holds it can impersonate the number. It is therefore
 * stored AES-256-GCM encrypted in the `whatsapp_auth` table (PostgreSQL in
 * production, SQLite locally) so the session survives server restarts
 * WITHOUT re-scanning QR / re-entering a pairing code, while a database
 * dump alone does not leak usable credentials.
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

export function encryptValue(key: Buffer, tenantId: string, keyId: string, plaintext: string): string {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(Buffer.from(`${tenantId}:${keyId}`));
  const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return ['v1', iv.toString('base64url'), tag.toString('base64url'), body.toString('base64url')].join(':');
}

export function decryptValue(key: Buffer, tenantId: string, keyId: string, stored: string): string {
  const parts = stored.split(':');
  if (parts.length !== 4 || parts[0] !== 'v1') throw new Error('Unknown stored auth format');
  const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(parts[1], 'base64url'));
  decipher.setAAD(Buffer.from(`${tenantId}:${keyId}`));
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
  constructor(private db: Database, encryptionSecret: string) {
    this.key = deriveSessionKey(encryptionSecret);
  }

  private async readRow(tenantId: string, keyId: string): Promise<any | null> {
    const row = await this.db.get(
      'SELECT value FROM whatsapp_auth WHERE tenant_id = ? AND key_id = ?', tenantId, keyId,
    ).catch(() => null);
    if (!row?.value) return null;
    try {
      return JSON.parse(decryptValue(this.key, tenantId, keyId, row.value), BufferJSON.reviver);
    } catch {
      // Wrong/rotated key or corrupt row: treat as no stored session.
      // Never log the value itself.
      console.error('stored WhatsApp auth could not be decrypted for tenant', tenantId);
      return null;
    }
  }

  private upsertSql() {
    return `INSERT INTO whatsapp_auth (tenant_id, key_id, value, updated_at) VALUES (?,?,?,?)
            ON CONFLICT(tenant_id, key_id) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`;
  }

  /** True when a registered (linked) session is stored for this tenant. */
  async hasStoredSession(tenantId: string): Promise<boolean> {
    const creds = await this.readRow(tenantId, CREDS_KEY);
    return Boolean(creds?.registered);
  }

  async clear(tenantId: string): Promise<void> {
    await this.db.run('DELETE FROM whatsapp_auth WHERE tenant_id = ?', tenantId).catch(() => undefined);
  }

  /**
   * One-time import of a legacy useMultiFileAuthState folder (local dev /
   * pre-DB deployments) when the DB has no creds for this tenant yet.
   */
  private async importFileAuth(tenantId: string, authDir: string): Promise<boolean> {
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
          this.key, tenantId, keyId, JSON.stringify(value, BufferJSON.replacer),
        );
        await tx.run(this.upsertSql(), tenantId, keyId, stored, nowIso());
        imported++;
      }
    });
    return imported > 0;
  }

  /**
   * Build a Baileys-compatible auth state backed by the database.
   * Shape matches useMultiFileAuthState: { state: { creds, keys }, saveCreds }.
   */
  async load(tenantId: string, legacyAuthDir?: string): Promise<DbAuthState> {
    let creds = await this.readRow(tenantId, CREDS_KEY);
    if (!creds && legacyAuthDir) {
      const imported = await this.importFileAuth(tenantId, legacyAuthDir).catch(() => false);
      if (imported) creds = await this.readRow(tenantId, CREDS_KEY);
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
      const stored = encryptValue(
        this.key, tenantId, keyId, JSON.stringify(value, BufferJSON.replacer),
      );
      await this.db.run(this.upsertSql(), tenantId, keyId, stored, nowIso());
    });

    const dbRef = this.db;
    const keys = {
      get: async (type: string, ids: string[]) => {
        const data: Record<string, any> = {};
        if (!ids.length) return data;
        const keyIds = ids.map((id) => rowKey(type, id));
        const placeholders = keyIds.map(() => '?').join(',');
        const rows = await this.db.all(
          `SELECT key_id, value FROM whatsapp_auth WHERE tenant_id = ? AND key_id IN (${placeholders})`,
          tenantId, ...keyIds,
        ).catch(() => []);
        for (const row of rows) {
          const id = String(row.key_id).slice(type.length + 1);
          try {
            let value = JSON.parse(
              decryptValue(this.key, tenantId, row.key_id, row.value), BufferJSON.reviver,
            );
            if (type === 'app-state-sync-key' && value) {
              value = proto.Message.AppStateSyncKeyData.fromObject(value);
            }
            if (value !== null && value !== undefined) data[id] = value;
          } catch {
            console.error('stored WhatsApp key could not be decrypted for tenant', tenantId);
          }
        }
        return data;
      },
      set: async (data: Record<string, Record<string, any>>) => enqueue(async () => {
        await this.db.transaction(async (tx) => {
          for (const type of Object.keys(data)) {
            for (const id of Object.keys(data[type] ?? {})) {
              const value = data[type][id];
              const keyId = rowKey(type, id);
              if (value) {
                const stored = encryptValue(
                  this.key, tenantId, keyId, JSON.stringify(value, BufferJSON.replacer),
                );
                await tx.run(this.upsertSql(), tenantId, keyId, stored, nowIso());
              } else {
                await tx.run(
                  'DELETE FROM whatsapp_auth WHERE tenant_id = ? AND key_id = ?', tenantId, keyId,
                );
              }
            }
          }
        });
      }),
      clear: async () => enqueue(async () => {
        // Match useMultiFileAuthState: clear signal keys, keep creds.
        await this.db.run(
          'DELETE FROM whatsapp_auth WHERE tenant_id = ? AND key_id <> ?', tenantId, CREDS_KEY,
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
        const rows = await dbAllPrefix(dbRef, tenantId, type);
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

async function dbAllPrefix(db: Database, tenantId: string, type: string) {
  return db.all(
    'SELECT key_id FROM whatsapp_auth WHERE tenant_id = ? AND key_id LIKE ?',
    tenantId, `${type}/%`,
  ).catch(() => []);
}
