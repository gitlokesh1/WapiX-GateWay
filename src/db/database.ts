import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
// Node's built-in SQLite (Node >= 22). No native dependency to compile.
// For production scale, migrate this layer to PostgreSQL (see README).
const { DatabaseSync } = require('node:sqlite');

export class Database {
  db: any;
  constructor(databasePath: string) {
    if (databasePath !== ':memory:') {
      const dir = path.dirname(databasePath);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      try { fs.chmodSync(dir, 0o700); } catch { /* best effort */ }
    }
    this.db = new DatabaseSync(databasePath);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
      PRAGMA synchronous = NORMAL;
    `);
    this.migrate();
    if (databasePath !== ':memory:') {
      try { fs.chmodSync(databasePath, 0o600); } catch { /* best effort */ }
    }
  }

  private addColumnIfMissing(table: string, column: string, ddl: string) {
    const cols = this.db.prepare(`PRAGMA table_info(${table})`).all();
    if (!cols.some((c: any) => c.name === column)) {
      this.db.exec(`ALTER TABLE ${table} ADD COLUMN ${ddl}`);
    }
  }

  migrate() {
    this.db.exec(`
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
      CREATE TABLE IF NOT EXISTS webhook_deliveries (
        id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, url TEXT NOT NULL,
        event TEXT NOT NULL, status TEXT NOT NULL, http_status INTEGER,
        error TEXT, attempts INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL
      );
    `);
    // v0.3 additions (safe on existing DBs)
    this.addColumnIfMissing('messages', 'idempotency_key', 'idempotency_key TEXT');
    this.addColumnIfMissing('messages', 'request_hash', 'request_hash TEXT');
    // v0.4: admin role + tenant disable flag (safe on existing DBs)
    this.addColumnIfMissing('users', 'role', "role TEXT NOT NULL DEFAULT 'customer'");
    this.addColumnIfMissing('tenants', 'disabled', 'disabled INTEGER NOT NULL DEFAULT 0');
    this.db.exec(`
      CREATE INDEX IF NOT EXISTS idx_messages_tenant_created ON messages(tenant_id, created_at DESC);
      CREATE INDEX IF NOT EXISTS idx_messages_tenant_status ON messages(tenant_id, status, created_at);
      CREATE UNIQUE INDEX IF NOT EXISTS idx_messages_tenant_idempotency
        ON messages(tenant_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_webhook_deliveries_tenant_created
        ON webhook_deliveries(tenant_id, created_at DESC);
    `);
    const seed = this.db.prepare(
      'INSERT OR IGNORE INTO plans (id, name, monthly_message_limit, price_inr) VALUES (?, ?, ?, ?)',
    );
    seed.run('free', 'Free', 100, 0);
    seed.run('basic', 'Basic', 5000, 499);
    seed.run('pro', 'Pro', 50000, 1999);
  }

  /** Run fn inside BEGIN IMMEDIATE ... COMMIT; rolls back on throw. */
  transaction<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      try { this.db.exec('ROLLBACK'); } catch { /* ignore */ }
      throw err;
    }
  }

  run(sql: string, ...params: any[]) { return this.db.prepare(sql).run(...params); }
  get(sql: string, ...params: any[]): any { return this.db.prepare(sql).get(...params); }
  all(sql: string, ...params: any[]): any[] { return this.db.prepare(sql).all(...params); }
  close() { try { this.db.close(); } catch { /* ignore */ } }
}
