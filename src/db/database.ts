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

const SCHEMA = `
  CREATE TABLE IF NOT EXISTS plans (
    id TEXT PRIMARY KEY, name TEXT NOT NULL,
    monthly_message_limit INTEGER NOT NULL, price_inr INTEGER NOT NULL DEFAULT 0
  );
  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL, created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS tenants (
    id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
    name TEXT NOT NULL, plan_id TEXT NOT NULL DEFAULT 'free' REFERENCES plans(id),
    webhook_url TEXT, webhook_secret TEXT, created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_tenants_user ON tenants(user_id);
  CREATE TABLE IF NOT EXISTS api_keys (
    id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id),
    name TEXT NOT NULL, prefix TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL, last_used_at TEXT, revoked_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_api_keys_tenant ON api_keys(tenant_id, revoked_at);
  CREATE TABLE IF NOT EXISTS sessions (
    tenant_id TEXT PRIMARY KEY REFERENCES tenants(id),
    status TEXT NOT NULL DEFAULT 'closed', phone TEXT,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_sessions_status ON sessions(status);
  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id),
    recipient TEXT NOT NULL, text TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'queued',
    provider_message_id TEXT, error TEXT, attempts INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS whatsapp_auth (
    tenant_id TEXT NOT NULL REFERENCES tenants(id),
    key_id TEXT NOT NULL, value TEXT NOT NULL, updated_at TEXT NOT NULL,
    PRIMARY KEY (tenant_id, key_id)
  );
  CREATE TABLE IF NOT EXISTS settings (
    key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL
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
  CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_tenant_created
    ON webhook_deliveries(tenant_id, created_at DESC);
`;

// Columns added after v0.1; applied idempotently on existing databases.
const ADDED_COLUMNS: Array<[string, string, string]> = [
  ['messages', 'idempotency_key', 'idempotency_key TEXT'],
  ['messages', 'request_hash', 'request_hash TEXT'],
  ['users', 'role', "role TEXT NOT NULL DEFAULT 'customer'"],
  ['tenants', 'disabled', 'disabled INTEGER NOT NULL DEFAULT 0'],
  // Per-tenant middleware preset override (NULL = global settings).
  ['tenants', 'middleware_preset', 'middleware_preset TEXT'],
  ['sessions', 'last_connected_at', 'last_connected_at TEXT'],
];

const PLAN_SEED: Array<[string, string, number, number]> = [
  ['free', 'Free', 100, 0],
  ['basic', 'Basic', 5000, 499],
  ['pro', 'Pro', 50000, 1999],
];

/**
 * Async data layer with two backends behind one interface:
 * - PostgreSQL when DATABASE_URL is set (Render production): users, tenants,
 *   API keys, messages etc. live outside the web service, so they survive
 *   restarts/redeploys. WhatsApp auth state is stored encrypted in the
 *   whatsapp_auth table, so linked sessions also survive restarts and
 *   reconnect without QR/pairing code.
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
    this.sqlite.exec(SCHEMA);
    for (const [table, column, ddl] of ADDED_COLUMNS) {
      const cols = this.sqlite.prepare(`PRAGMA table_info(${table})`).all();
      if (!cols.some((c: any) => c.name === column)) {
        this.sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
      }
    }
    this.sqlite.exec(INDEXES);
    const seed = this.sqlite.prepare(
      'INSERT OR IGNORE INTO plans (id, name, monthly_message_limit, price_inr) VALUES (?, ?, ?, ?)',
    );
    for (const plan of PLAN_SEED) seed.run(...plan);
  }

  private async migratePostgres() {
    const client = await this.pool.connect();
    try {
      // Serialize concurrent boots (e.g. deploy overlap) doing DDL.
      await client.query('SELECT pg_advisory_lock(hashtext($1))', ['wapix-migrate']);
      try {
        // One statement at a time: extended-protocol drivers reject batches.
        for (const stmt of SCHEMA.split(';')) {
          if (stmt.trim()) await client.query(stmt);
        }
        for (const [table, , ddl] of ADDED_COLUMNS) {
          await client.query(`ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ${ddl}`);
        }
        for (const stmt of INDEXES.split(';')) {
          if (stmt.trim()) await client.query(stmt);
        }
        for (const plan of PLAN_SEED) {
          await client.query(
            'INSERT INTO plans (id, name, monthly_message_limit, price_inr) VALUES ($1,$2,$3,$4) ON CONFLICT (id) DO NOTHING',
            plan,
          );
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
