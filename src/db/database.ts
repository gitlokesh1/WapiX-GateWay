import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import pg from 'pg';

const require = createRequire(import.meta.url);
// Node's built-in SQLite (Node >= 22). No native dependency to compile.
const { DatabaseSync } = require('node:sqlite');

// COUNT(*) in PostgreSQL is int8, which node-postgres returns as a string.
// Parse it as a JS number so call sites see the same types as SQLite.
pg.types.setTypeParser(20, (v: string) => Number.parseInt(v, 10));

export type DbDialect = 'postgres' | 'sqlite';

export interface DbHandle {
  run(sql: string, ...params: any[]): Promise<{ changes: number }>;
  get(sql: string, ...params: any[]): Promise<any>;
  all(sql: string, ...params: any[]): Promise<any[]>;
  /** Serialize a critical section per key (advisory lock on PG; no-op on SQLite where BEGIN IMMEDIATE already serializes writers). Only valid inside transaction(). */
  lockKey(key: string): Promise<void>;
}

export interface DatabaseOptions {
  /** When set (production / Render), PostgreSQL is used and data survives restarts. */
  databaseUrl?: string;
  /** SQLite file path, used only when databaseUrl is not set (local dev/tests). */
  databasePath: string;
  /** Test seam: inject a pg-compatible pool (e.g. pg-mem adapter) instead of a real connection. */
  pgPool?: any;
}

/** Translate `?` placeholders to PostgreSQL `$1..$n`, skipping string literals. */
export function toPostgresSql(sql: string): string {
  let out = '';
  let n = 0;
  let inString = false;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (ch === "'") {
      if (inString && sql[i + 1] === "'") { out += "''"; i++; continue; }
      inString = !inString;
      out += ch;
    } else if (ch === '?' && !inString) {
      out += `$${++n}`;
    } else {
      out += ch;
    }
  }
  // SQLite LIKE is case-insensitive for ASCII; ILIKE is the PG equivalent.
  return out.replace(/\bLIKE\b/g, 'ILIKE');
}

// Fresh databases are created directly in the multi-session shape.
// Existing (pre-multi-session) databases keep their old sessions /
// whatsapp_auth tables here (CREATE TABLE IF NOT EXISTS is a no-op for
// them) and are rebuilt by migrateMultiSession() below.
const SCHEMA = `
  CREATE TABLE IF NOT EXISTS plans (
    id TEXT PRIMARY KEY, name TEXT NOT NULL,
    monthly_message_limit INTEGER NOT NULL, price_inr INTEGER NOT NULL DEFAULT 0,
    max_sessions INTEGER NOT NULL DEFAULT 1,
    is_custom INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL, created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS tenants (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
    name TEXT NOT NULL, plan_id TEXT NOT NULL DEFAULT 'free' REFERENCES plans(id),
    webhook_url TEXT, webhook_secret TEXT, created_at TEXT NOT NULL,
    custom_message_limit INTEGER, custom_max_sessions INTEGER,
    stop_reply_text TEXT, start_reply_text TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_tenants_user ON tenants(user_id);
  CREATE TABLE IF NOT EXISTS api_keys (
    id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id),
    name TEXT NOT NULL, prefix TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL, last_used_at TEXT, revoked_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_api_keys_tenant ON api_keys(tenant_id, revoked_at);
  CREATE TABLE IF NOT EXISTS sessions (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(id),
    name TEXT NOT NULL DEFAULT 'Default',
    external_id TEXT,
    is_default INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'closed', phone TEXT,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    last_connected_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_sessions_status ON sessions(status);
  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id),
    session_id TEXT,
    recipient TEXT NOT NULL, text TEXT NOT NULL,
    image_url TEXT, button_text TEXT, button_url TEXT, buttons_json TEXT,
    stop_auto_reply INTEGER NOT NULL DEFAULT 1,
    is_system INTEGER NOT NULL DEFAULT 0,
    delivered_at TEXT, read_at TEXT,
    status TEXT NOT NULL DEFAULT 'queued',
    provider_message_id TEXT, error TEXT, attempts INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS whatsapp_auth (
    tenant_id TEXT NOT NULL REFERENCES tenants(id),
    session_id TEXT NOT NULL,
    key_id TEXT NOT NULL, value TEXT NOT NULL, updated_at TEXT NOT NULL,
    PRIMARY KEY (session_id, key_id)
  );
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS opt_outs (
    id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id),
    phone TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'stop',
    created_at TEXT NOT NULL,
    UNIQUE (tenant_id, phone)
  );
  CREATE TABLE IF NOT EXISTS webhook_deliveries (
    id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, url TEXT NOT NULL,
    event TEXT NOT NULL, status TEXT NOT NULL, http_status INTEGER,
    error TEXT, attempts INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
  );
`;

const INDEXES = `
  CREATE INDEX IF NOT EXISTS idx_messages_tenant_created ON messages(tenant_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_messages_tenant_status ON messages(tenant_id, status, created_at);
  CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_tenant_idempotency
    ON messages(tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_messages_provider ON messages(provider_message_id);
  CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_tenant_created
    ON webhook_deliveries(tenant_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_sessions_tenant_created ON sessions(tenant_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_whatsapp_auth_tenant ON whatsapp_auth(tenant_id);
`;

// Partial unique indexes: one default session per tenant, and one session
// per (tenant, external_id). Created separately because the external_id
// index is skipped (with a loud log) if legacy duplicate data would make
// it fail — bricking boot over that would be worse; the API layer still
// enforces uniqueness on create.
const SESSION_UNIQUE_INDEXES = [
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_one_default
     ON sessions(tenant_id) WHERE is_default = 1`,
  `CREATE UNIQUE INDEX IF NOT EXISTS idx_sessions_tenant_external
     ON sessions(tenant_id, external_id) WHERE external_id IS NOT NULL`,
];

// Columns added after v0.1; applied idempotently on existing databases.
// NOTE plans.max_sessions is added NULLABLE on old databases on purpose:
// NULL means "not backfilled yet", so the seed defaults below only fill
// rows that have never been given a value and never stomp an admin edit
// on later boots. Fresh databases get NOT NULL DEFAULT 1 from SCHEMA.
const ADDED_COLUMNS: Array<[string, string, string]> = [
  ['messages', 'idempotency_key', 'idempotency_key TEXT'],
  ['messages', 'request_hash', 'request_hash TEXT'],
  ['messages', 'session_id', 'session_id TEXT'],
  // Image/button sends: caption stays in text, extras in own columns.
  ['messages', 'image_url', 'image_url TEXT'],
  ['messages', 'button_text', 'button_text TEXT'],
  ['messages', 'button_url', 'button_url TEXT'],
  ['messages', 'buttons_json', 'buttons_json TEXT'],
  // STOP/START auto-reply: per-send opt-in flag (default on), system
  // confirmation rows (not plan-charged), delivery/read receipt stamps.
  ['messages', 'stop_auto_reply', 'stop_auto_reply INTEGER NOT NULL DEFAULT 1'],
  ['messages', 'is_system', 'is_system INTEGER NOT NULL DEFAULT 0'],
  ['messages', 'delivered_at', 'delivered_at TEXT'],
  ['messages', 'read_at', 'read_at TEXT'],
  ['tenants', 'stop_reply_text', 'stop_reply_text TEXT'],
  ['tenants', 'start_reply_text', 'start_reply_text TEXT'],
  ['users', 'role', "role TEXT NOT NULL DEFAULT 'customer'"],
  ['tenants', 'disabled', 'disabled INTEGER NOT NULL DEFAULT 0'],
  // Per-tenant middleware preset override (NULL = global settings).
  ['tenants', 'middleware_preset', 'middleware_preset TEXT'],
  // Custom-plan per-tenant limit overrides (NULL = use plan values).
  ['tenants', 'custom_message_limit', 'custom_message_limit INTEGER'],
  ['tenants', 'custom_max_sessions', 'custom_max_sessions INTEGER'],
  ['plans', 'max_sessions', 'max_sessions INTEGER'],
  ['plans', 'is_custom', 'is_custom INTEGER NOT NULL DEFAULT 0'],
  ['sessions', 'last_connected_at', 'last_connected_at TEXT'],
];

// [id, name, monthly_message_limit, price_inr, max_sessions, is_custom]
// 'custom' is contact-sales: price_inr 0 is a sentinel, is_custom=1 tells
// the frontend to display "Custom" instead of a price. Its base limits are
// generous; per-tenant overrides (tenants.custom_*) normally replace them.
const PLAN_SEED: Array<[string, string, number, number, number, number]> = [
  ['free', 'Free', 100, 0, 1, 0],
  ['basic', 'Basic', 5000, 499, 5, 0],
  ['pro', 'Pro', 50000, 1999, 25, 0],
  ['custom', 'Custom', 500000, 0, 500, 1],
];

// Backfill only rows whose max_sessions is still NULL (newly added column
// on an old database). Runs every boot but is a no-op once filled, so an
// admin-edited value is never overwritten.
const PLAN_MAX_SESSIONS_BACKFILL = `
  UPDATE plans SET max_sessions = CASE id
    WHEN 'free' THEN 1 WHEN 'basic' THEN 5
    WHEN 'pro' THEN 25 WHEN 'custom' THEN 500 ELSE 1 END
  WHERE max_sessions IS NULL
`;

// The custom plan is contact-sales by definition: if a 'custom' row somehow
// predates the is_custom column, flag it (its limits/price stay untouched).
const CUSTOM_PLAN_FLAG = "UPDATE plans SET is_custom = 1 WHERE id = 'custom' AND COALESCE(is_custom, 0) = 0";

const NEW_SESSIONS_TABLE = `
  CREATE TABLE sessions_new (
    id TEXT PRIMARY KEY,
    tenant_id TEXT NOT NULL REFERENCES tenants(id),
    name TEXT NOT NULL DEFAULT 'Default',
    external_id TEXT,
    is_default INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'closed', phone TEXT,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    last_connected_at TEXT
  )
`;

const NEW_WHATSAPP_AUTH_TABLE = `
  CREATE TABLE whatsapp_auth_new (
    tenant_id TEXT NOT NULL REFERENCES tenants(id),
    session_id TEXT NOT NULL,
    key_id TEXT NOT NULL, value TEXT NOT NULL, updated_at TEXT NOT NULL,
    PRIMARY KEY (session_id, key_id)
  )
`;

/** Minimal executor the migration steps run against (either dialect). */
interface MigrationExec {
  run(sql: string, ...params: any[]): Promise<void>;
  all(sql: string, ...params: any[]): Promise<any[]>;
  columns(table: string): Promise<string[]>;
}

/**
 * Multi-session migration for pre-existing databases. Idempotent and run
 * inside a transaction by both dialect paths:
 * - sessions(tenant_id PK) -> sessions(id PK, tenant_id, name, external_id,
 *   is_default, ...): each existing row becomes that tenant's default
 *   session named 'Default' with a freshly generated id.
 * - whatsapp_auth(tenant_id, key_id PK) -> (session_id, key_id PK): rows
 *   are pointed at the tenant's default session. Tenants that have auth
 *   rows but no session row get a fresh default session row so no stored
 *   credential is orphaned. Encrypted values are NOT touched here (this
 *   layer has no key); AuthStateStore falls back to the legacy AAD on
 *   read and rewrites rows bound to the session.
 * - Default flags are normalized (exactly one default per tenant that has
 *   sessions) so the partial unique index can always be created.
 */
async function migrateMultiSession(exec: MigrationExec): Promise<void> {
  const sessionCols = await exec.columns('sessions');
  const authCols = await exec.columns('whatsapp_auth');
  const sessionsOld = sessionCols.length > 0 && !sessionCols.includes('id');
  const authOld = authCols.length > 0 && !authCols.includes('session_id');
  const now = new Date().toISOString();

  if (sessionsOld || authOld) {
    // tenant_id -> default session id, built from whichever side exists.
    const defaultByTenant = new Map<string, string>();
    // Orphan rows (tenant deleted before FKs existed) must not FK-fail
    // the whole migration and brick boot; skip them with a loud log.
    const knownTenants = new Set(
      (await exec.all('SELECT id FROM tenants')).map((r: any) => r.id),
    );

    if (sessionsOld) {
      const oldRows = (await exec.all(
        'SELECT tenant_id, status, phone, updated_at, last_connected_at FROM sessions',
      )).filter((row: any) => {
        if (knownTenants.has(row.tenant_id)) return true;
        console.error('migration: skipping session row for unknown tenant', row.tenant_id);
        return false;
      });
      await exec.run(NEW_SESSIONS_TABLE);
      for (const row of oldRows) {
        const id = crypto.randomUUID();
        defaultByTenant.set(row.tenant_id, id);
        await exec.run(
          `INSERT INTO sessions_new
             (id, tenant_id, name, external_id, is_default, status, phone,
              created_at, updated_at, last_connected_at)
           VALUES (?,?, 'Default', NULL, 1, ?, ?, ?, ?, ?)`,
          id, row.tenant_id, row.status ?? 'closed', row.phone ?? null,
          row.updated_at ?? now, row.updated_at ?? now,
          row.last_connected_at ?? null,
        );
      }
      await exec.run('DROP TABLE sessions');
      await exec.run('ALTER TABLE sessions_new RENAME TO sessions');
      await exec.run('CREATE INDEX IF NOT EXISTS idx_sessions_status ON sessions(status)');
    } else {
      const defaults = await exec.all(
        'SELECT id, tenant_id FROM sessions WHERE is_default = 1',
      );
      for (const row of defaults) defaultByTenant.set(row.tenant_id, row.id);
    }

    if (authOld) {
      const authTenants = (await exec.all(
        'SELECT DISTINCT tenant_id FROM whatsapp_auth',
      )).filter(({ tenant_id: tenantId }: any) => {
        if (knownTenants.has(tenantId)) return true;
        console.error('migration: skipping auth rows for unknown tenant', tenantId);
        return false;
      });
      // Tenants with stored credentials but no session row: create their
      // default session so the credentials stay reachable after migration.
      for (const { tenant_id: tenantId } of authTenants) {
        if (defaultByTenant.has(tenantId)) continue;
        const existing = await exec.all(
          'SELECT id FROM sessions WHERE tenant_id = ? ORDER BY created_at, id LIMIT 1',
          tenantId,
        );
        if (existing.length) {
          defaultByTenant.set(tenantId, existing[0].id);
          await exec.run('UPDATE sessions SET is_default = 1 WHERE id = ?', existing[0].id);
        } else {
          const id = crypto.randomUUID();
          defaultByTenant.set(tenantId, id);
          await exec.run(
            `INSERT INTO sessions
               (id, tenant_id, name, external_id, is_default, status, phone,
                created_at, updated_at, last_connected_at)
             VALUES (?,?, 'Default', NULL, 1, 'closed', NULL, ?, ?, NULL)`,
            id, tenantId, now, now,
          );
        }
      }
      await exec.run(NEW_WHATSAPP_AUTH_TABLE);
      // Copy row-by-row through the tenant->session map. Auth row counts
      // are bounded by linked devices (creds + signal keys), and doing it
      // in JS keeps one code path for SQLite + PostgreSQL.
      const authRows = await exec.all(
        'SELECT tenant_id, key_id, value, updated_at FROM whatsapp_auth',
      );
      for (const row of authRows) {
        const sessionId = defaultByTenant.get(row.tenant_id);
        if (!sessionId) continue; // cannot happen: map built from auth tenants
        await exec.run(
          `INSERT INTO whatsapp_auth_new (tenant_id, session_id, key_id, value, updated_at)
           VALUES (?,?,?,?,?)
           ON CONFLICT(session_id, key_id) DO UPDATE
             SET value = excluded.value, updated_at = excluded.updated_at`,
          row.tenant_id, sessionId, row.key_id, row.value, row.updated_at,
        );
      }
      await exec.run('DROP TABLE whatsapp_auth');
      await exec.run('ALTER TABLE whatsapp_auth_new RENAME TO whatsapp_auth');
    }
  }

  // Normalize defaults: a tenant with sessions must have exactly one
  // default (oldest wins). No-op on healthy databases.
  const multiDefault = await exec.all(
    `SELECT tenant_id FROM sessions WHERE is_default = 1
     GROUP BY tenant_id HAVING COUNT(*) > 1`,
  );
  for (const { tenant_id: tenantId } of multiDefault) {
    const rows = await exec.all(
      `SELECT id FROM sessions WHERE tenant_id = ? AND is_default = 1
       ORDER BY created_at, id`,
      tenantId,
    );
    for (const row of rows.slice(1)) {
      await exec.run('UPDATE sessions SET is_default = 0 WHERE id = ?', row.id);
    }
  }
  const noDefault = await exec.all(
    `SELECT tenant_id, MIN(created_at) AS first_created FROM sessions
     GROUP BY tenant_id HAVING SUM(is_default) = 0`,
  );
  for (const { tenant_id: tenantId } of noDefault) {
    const rows = await exec.all(
      'SELECT id FROM sessions WHERE tenant_id = ? ORDER BY created_at, id LIMIT 1',
      tenantId,
    );
    if (rows.length) {
      await exec.run('UPDATE sessions SET is_default = 1 WHERE id = ?', rows[0].id);
    }
  }
}

/**
 * Async data layer with two backends behind one interface:
 * - PostgreSQL when DATABASE_URL is set (Render production): users, tenants,
 *   API keys, messages etc. live outside the web service, so they survive
 *   restarts/redeploys. WhatsApp auth state is stored encrypted in the
 *   whatsapp_auth table (per session), so linked sessions also survive
 *   restarts and reconnect without QR/pairing code.
 * - SQLite file otherwise (local dev + tests): zero setup, same SQL.
 */
export class Database implements DbHandle {
  readonly dialect: DbDialect;
  /** Resolves once schema migration + plan seed are done. Every method awaits it. */
  readonly ready: Promise<void>;
  private sqlite: any = null;
  private pool: any = null;
  private txChain: Promise<unknown> = Promise.resolve();

  constructor(opts: DatabaseOptions) {
    if (opts.databaseUrl || opts.pgPool) {
      this.dialect = 'postgres';
      this.pool = opts.pgPool ?? new pg.Pool({
        connectionString: opts.databaseUrl,
        max: 5, // Render free Postgres has a low connection limit
        idleTimeoutMillis: 30_000,
        connectionTimeoutMillis: 10_000,
        // Render internal URLs need no SSL; external ones ask for it via sslmode.
        ssl: /sslmode=(require|verify-ca|verify-full)/.test(opts.databaseUrl ?? '')
          ? { rejectUnauthorized: false }
          : undefined,
      });
      this.pool.on?.('error', (err: Error) => {
        console.error('postgres pool error', err.message);
      });
      this.ready = this.migratePostgres();
    } else {
      this.dialect = 'sqlite';
      const databasePath = opts.databasePath;
      if (databasePath !== ':memory:') {
        const dir = path.dirname(databasePath);
        fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
        try { fs.chmodSync(dir, 0o700); } catch { /* best effort */ }
      }
      this.sqlite = new DatabaseSync(databasePath);
      this.sqlite.exec(`
        PRAGMA journal_mode = WAL;
        PRAGMA foreign_keys = ON;
        PRAGMA busy_timeout = 5000;
        PRAGMA synchronous = NORMAL;
      `);
      this.migrateSqlite();
      if (databasePath !== ':memory:') {
        try { fs.chmodSync(databasePath, 0o600); } catch { /* best effort */ }
      }
      this.ready = Promise.resolve();
    }
    // Avoid unhandled rejection if nobody awaits ready before first query;
    // methods still surface the failure by awaiting this.ready themselves.
    this.ready.catch(() => undefined);
  }

  private migrateSqlite() {
    const db = this.sqlite;
    // Whole migration in one transaction: a crash mid-rebuild leaves the
    // old schema untouched and the next boot retries cleanly.
    // foreign_keys must be off while tables are dropped/renamed.
    db.exec('PRAGMA foreign_keys = OFF');
    try {
      db.exec('BEGIN IMMEDIATE');
      try {
        db.exec(SCHEMA);
        for (const [table, column, ddl] of ADDED_COLUMNS) {
          const cols = db.prepare(`PRAGMA table_info(${table})`).all();
          if (!cols.some((c: any) => c.name === column)) {
            db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
          }
        }
        // SQLite migration runs synchronously in the constructor, so it
        // uses the synchronous twin of migrateMultiSession.
        migrateMultiSessionSync(db);
        db.exec(INDEXES);
        this.createSessionUniqueIndexesSync(db);
        const seed = db.prepare(
          `INSERT OR IGNORE INTO plans
             (id, name, monthly_message_limit, price_inr, max_sessions, is_custom)
           VALUES (?, ?, ?, ?, ?, ?)`,
        );
        for (const plan of PLAN_SEED) seed.run(...plan);
        db.exec(PLAN_MAX_SESSIONS_BACKFILL);
        db.exec(CUSTOM_PLAN_FLAG);
        db.exec('COMMIT');
      } catch (err) {
        try { db.exec('ROLLBACK'); } catch { /* ignore */ }
        throw err;
      }
    } finally {
      db.exec('PRAGMA foreign_keys = ON');
    }
  }

  private createSessionUniqueIndexesSync(db: any) {
    db.exec(SESSION_UNIQUE_INDEXES[0]);
    const dup = db.prepare(
      `SELECT tenant_id, external_id FROM sessions
       WHERE external_id IS NOT NULL
       GROUP BY tenant_id, external_id HAVING COUNT(*) > 1 LIMIT 1`,
    ).get();
    if (dup) {
      console.error(
        'WARNING: duplicate (tenant_id, external_id) sessions exist; ' +
        'skipping unique index idx_sessions_tenant_external. ' +
        'API-level uniqueness still applies; clean duplicates and restart.',
      );
      return;
    }
    db.exec(SESSION_UNIQUE_INDEXES[1]);
  }

  private async migratePostgres() {
    const client = await this.pool.connect();
    try {
      // Serialize concurrent boots (e.g. deploy overlap) doing DDL.
      await client.query('SELECT pg_advisory_lock(hashtext($1))', ['wapix-migrate']);
      try {
        // One transaction for the whole migration: PostgreSQL DDL is
        // transactional, so a failure leaves the old schema intact.
        await client.query('BEGIN');
        try {
          // One statement at a time: extended-protocol drivers reject batches.
          for (const stmt of SCHEMA.split(';')) {
            if (stmt.trim()) await client.query(stmt);
          }
          for (const [table, , ddl] of ADDED_COLUMNS) {
            await client.query(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ${ddl}`);
          }
          const exec: MigrationExec = {
            run: async (sql, ...params) => {
              await client.query(toPostgresSql(sql), params);
            },
            all: async (sql, ...params) =>
              (await client.query(toPostgresSql(sql), params)).rows,
            columns: async (table) => {
              const res = await client.query(
                `SELECT column_name FROM information_schema.columns
                 WHERE table_schema = current_schema() AND table_name = $1`,
                [table],
              );
              return res.rows.map((r: any) => r.column_name);
            },
          };
          await migrateMultiSession(exec);
          for (const stmt of INDEXES.split(';')) {
            if (stmt.trim()) await client.query(stmt);
          }
          await client.query(SESSION_UNIQUE_INDEXES[0]);
          const dup = await client.query(
            `SELECT tenant_id, external_id FROM sessions
             WHERE external_id IS NOT NULL
             GROUP BY tenant_id, external_id HAVING COUNT(*) > 1 LIMIT 1`,
          );
          if (dup.rows.length) {
            console.error(
              'WARNING: duplicate (tenant_id, external_id) sessions exist; ' +
              'skipping unique index idx_sessions_tenant_external. ' +
              'API-level uniqueness still applies; clean duplicates and restart.',
            );
          } else {
            await client.query(SESSION_UNIQUE_INDEXES[1]);
          }
          for (const plan of PLAN_SEED) {
            await client.query(
              `INSERT INTO plans
                 (id, name, monthly_message_limit, price_inr, max_sessions, is_custom)
               VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (id) DO NOTHING`,
              plan,
            );
          }
          await client.query(PLAN_MAX_SESSIONS_BACKFILL);
          await client.query(CUSTOM_PLAN_FLAG);
          await client.query('COMMIT');
        } catch (err) {
          await client.query('ROLLBACK').catch(() => undefined);
          throw err;
        }
      } finally {
        await client.query('SELECT pg_advisory_unlock(hashtext($1))', ['wapix-migrate']).catch(() => undefined);
      }
    } finally {
      client.release();
    }
  }

  private pgHandle(executor: any): DbHandle {
    return {
      run: async (sql, ...params) => {
        const res = await executor.query(toPostgresSql(sql), params);
        return { changes: res.rowCount ?? 0 };
      },
      get: async (sql, ...params) => {
        const res = await executor.query(toPostgresSql(sql), params);
        return res.rows[0];
      },
      all: async (sql, ...params) => {
        const res = await executor.query(toPostgresSql(sql), params);
        return res.rows;
      },
      lockKey: async (key) => {
        await executor.query('SELECT pg_advisory_xact_lock(hashtext($1))', [key]);
      },
    };
  }

  private sqliteHandle(): DbHandle {
    const db = this.sqlite;
    return {
      run: async (sql, ...params) => {
        const res = db.prepare(sql).run(...params);
        return { changes: Number(res.changes ?? 0) };
      },
      get: async (sql, ...params) => db.prepare(sql).get(...params),
      all: async (sql, ...params) => db.prepare(sql).all(...params),
      // BEGIN IMMEDIATE already serializes writers on the single connection.
      lockKey: async () => undefined,
    };
  }

  private async handle(): Promise<DbHandle> {
    await this.ready;
    return this.dialect === 'postgres' ? this.pgHandle(this.pool) : this.sqliteHandle();
  }

  async run(sql: string, ...params: any[]) { return (await this.handle()).run(sql, ...params); }
  async get(sql: string, ...params: any[]): Promise<any> { return (await this.handle()).get(sql, ...params); }
  async all(sql: string, ...params: any[]): Promise<any[]> { return (await this.handle()).all(sql, ...params); }
  async lockKey(_key: string): Promise<void> {
    throw new Error('lockKey is only valid inside transaction()');
  }

  /**
   * Run fn(tx) atomically. On PostgreSQL this is a real transaction on one
   * pooled client (use tx.lockKey(tenantId) to serialize per-tenant critical
   * sections like the plan-limit check+insert). On SQLite it is
   * BEGIN IMMEDIATE, additionally serialized through a promise chain so
   * concurrent async callers cannot interleave inside the transaction.
   */
  async transaction<T>(fn: (tx: DbHandle) => Promise<T>): Promise<T> {
    await this.ready;
    if (this.dialect === 'postgres') {
      const client = await this.pool.connect();
      try {
        await client.query('BEGIN');
        const result = await fn(this.pgHandle(client));
        await client.query('COMMIT');
        return result;
      } catch (err) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw err;
      } finally {
        client.release();
      }
    }
    const run = async (): Promise<T> => {
      this.sqlite.exec('BEGIN IMMEDIATE');
      try {
        const result = await fn(this.sqliteHandle());
        this.sqlite.exec('COMMIT');
        return result;
      } catch (err) {
        try { this.sqlite.exec('ROLLBACK'); } catch { /* ignore */ }
        throw err;
      }
    };
    const chained = this.txChain.then(run, run);
    this.txChain = chained.catch(() => undefined);
    return chained;
  }

  async close(): Promise<void> {
    if (this.pool) await this.pool.end().catch(() => undefined);
    if (this.sqlite) { try { this.sqlite.close(); } catch { /* ignore */ } }
  }
}

/**
 * Synchronous twin of migrateMultiSession for SQLite, whose migration runs
 * in the constructor. Keep the two implementations in step — they encode
 * exactly the same steps (see migrateMultiSession for the rationale).
 */
function migrateMultiSessionSync(db: any): void {
  const columns = (table: string): string[] =>
    db.prepare(`PRAGMA table_info(${table})`).all().map((c: any) => c.name);
  const sessionCols = columns('sessions');
  const authCols = columns('whatsapp_auth');
  const sessionsOld = sessionCols.length > 0 && !sessionCols.includes('id');
  const authOld = authCols.length > 0 && !authCols.includes('session_id');
  const now = new Date().toISOString();

  if (sessionsOld || authOld) {
    const defaultByTenant = new Map<string, string>();
    const knownTenants = new Set(
      db.prepare('SELECT id FROM tenants').all().map((r: any) => r.id),
    );
    if (sessionsOld) {
      const oldRows = db.prepare(
        'SELECT tenant_id, status, phone, updated_at, last_connected_at FROM sessions',
      ).all().filter((row: any) => {
        if (knownTenants.has(row.tenant_id)) return true;
        console.error('migration: skipping session row for unknown tenant', row.tenant_id);
        return false;
      });
      db.exec(NEW_SESSIONS_TABLE);
      const insert = db.prepare(
        `INSERT INTO sessions_new
           (id, tenant_id, name, external_id, is_default, status, phone,
            created_at, updated_at, last_connected_at)
         VALUES (?,?, 'Default', NULL, 1, ?, ?, ?, ?, ?)`,
      );
      for (const row of oldRows) {
        const id = crypto.randomUUID();
        defaultByTenant.set(row.tenant_id, id);
        insert.run(
          id, row.tenant_id, row.status ?? 'closed', row.phone ?? null,
          row.updated_at ?? now, row.updated_at ?? now,
          row.last_connected_at ?? null,
        );
      }
      db.exec('DROP TABLE sessions');
      db.exec('ALTER TABLE sessions_new RENAME TO sessions');
      db.exec('CREATE INDEX IF NOT EXISTS idx_sessions_status ON sessions(status)');
    } else {
      const defaults = db.prepare(
        'SELECT id, tenant_id FROM sessions WHERE is_default = 1',
      ).all();
      for (const row of defaults) defaultByTenant.set(row.tenant_id, row.id);
    }

    if (authOld) {
      const authTenants = db.prepare(
        'SELECT DISTINCT tenant_id FROM whatsapp_auth',
      ).all().filter(({ tenant_id: tenantId }: any) => {
        if (knownTenants.has(tenantId)) return true;
        console.error('migration: skipping auth rows for unknown tenant', tenantId);
        return false;
      });
      for (const { tenant_id: tenantId } of authTenants) {
        if (defaultByTenant.has(tenantId)) continue;
        const existing = db.prepare(
          'SELECT id FROM sessions WHERE tenant_id = ? ORDER BY created_at, id LIMIT 1',
        ).all(tenantId);
        if (existing.length) {
          defaultByTenant.set(tenantId, existing[0].id);
          db.prepare('UPDATE sessions SET is_default = 1 WHERE id = ?').run(existing[0].id);
        } else {
          const id = crypto.randomUUID();
          defaultByTenant.set(tenantId, id);
          db.prepare(
            `INSERT INTO sessions
               (id, tenant_id, name, external_id, is_default, status, phone,
                created_at, updated_at, last_connected_at)
             VALUES (?,?, 'Default', NULL, 1, 'closed', NULL, ?, ?, NULL)`,
          ).run(id, tenantId, now, now);
        }
      }
      db.exec(NEW_WHATSAPP_AUTH_TABLE);
      const authRows = db.prepare(
        'SELECT tenant_id, key_id, value, updated_at FROM whatsapp_auth',
      ).all();
      const insertAuth = db.prepare(
        `INSERT INTO whatsapp_auth_new (tenant_id, session_id, key_id, value, updated_at)
         VALUES (?,?,?,?,?)
         ON CONFLICT(session_id, key_id) DO UPDATE
           SET value = excluded.value, updated_at = excluded.updated_at`,
      );
      for (const row of authRows) {
        const sessionId = defaultByTenant.get(row.tenant_id);
        if (!sessionId) continue;
        insertAuth.run(row.tenant_id, sessionId, row.key_id, row.value, row.updated_at);
      }
      db.exec('DROP TABLE whatsapp_auth');
      db.exec('ALTER TABLE whatsapp_auth_new RENAME TO whatsapp_auth');
    }
  }

  const multiDefault = db.prepare(
    `SELECT tenant_id FROM sessions WHERE is_default = 1
     GROUP BY tenant_id HAVING COUNT(*) > 1`,
  ).all();
  for (const { tenant_id: tenantId } of multiDefault) {
    const rows = db.prepare(
      `SELECT id FROM sessions WHERE tenant_id = ? AND is_default = 1
       ORDER BY created_at, id`,
    ).all(tenantId);
    for (const row of rows.slice(1)) {
      db.prepare('UPDATE sessions SET is_default = 0 WHERE id = ?').run(row.id);
    }
  }
  const noDefault = db.prepare(
    `SELECT tenant_id FROM sessions
     GROUP BY tenant_id HAVING SUM(is_default) = 0`,
  ).all();
  for (const { tenant_id: tenantId } of noDefault) {
    const rows = db.prepare(
      'SELECT id FROM sessions WHERE tenant_id = ? ORDER BY created_at, id LIMIT 1',
    ).all(tenantId);
    if (rows.length) {
      db.prepare('UPDATE sessions SET is_default = 1 WHERE id = ?').run(rows[0].id);
    }
  }
}
