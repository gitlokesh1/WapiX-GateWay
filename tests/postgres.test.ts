import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
// PGlite is real PostgreSQL compiled to WASM (devDependency only). It lets
// the PostgreSQL code path — including advisory locks and DDL — run in tests
// without a server. It is single-connection, so true multi-connection
// concurrency (pool contention) is not covered here.
import { PGlite } from '@electric-sql/pglite';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config/env.js';
import { toPostgresSql } from '../src/db/database.js';

test('toPostgresSql: placeholders, string literals, LIKE -> ILIKE', () => {
  assert.equal(
    toPostgresSql("SELECT * FROM t WHERE a = ? AND b = 'what?' AND c LIKE ?"),
    "SELECT * FROM t WHERE a = $1 AND b = 'what?' AND c ILIKE $2",
  );
  assert.equal(toPostgresSql("SELECT 'it''s ?' , ?"), "SELECT 'it''s ?' , $1");
});

/** Adapt a single-connection PGlite instance to the pg Pool shape Database expects. */
function pglitePool(pg: PGlite) {
  let chain: Promise<unknown> = Promise.resolve();
  const query = (sql: string, params?: any[]) => {
    const run = async () => {
      await pg.waitReady;
      const res: any = await pg.query(sql, params);
      return { ...res, rowCount: res.affectedRows ?? res.rowCount ?? 0 };
    };
    const chained = chain.then(run, run);
    chain = chained.catch(() => undefined);
    return chained;
  };
  return {
    query,
    connect: async () => ({ query, release: () => undefined }),
    // Do not close the underlying PGlite: the "restart" test boots a second
    // app against the same database, like a real server restart would.
    end: async () => undefined,
    on: () => undefined,
  };
}

async function bootPg(pg: PGlite) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wg-pg-test-'));
  const config = loadConfig({
    NODE_ENV: 'test', JWT_SECRET: 'test-secret-1234567890-abcdefghij',
    DATA_DIR: dir, DATABASE_PATH: path.join(dir, 'unused.db'),
    DATABASE_URL: 'postgres://wapix:wapix@localhost:5432/wapix',
    LOG_LEVEL: 'silent', ADMIN_EMAILS: 'admin@example.com',
  });
  const ctx = createApp(config, { pgPool: pglitePool(pg) });
  assert.equal(ctx.db.dialect, 'postgres');
  await ctx.db.ready;
  const server = ctx.app.listen(0);
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  const close = async () => {
    server.close();
    await ctx.shutdown().catch(() => undefined);
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { ...ctx, base, close };
}

async function register(base: string, email: string) {
  const res = await fetch(`${base}/api/auth/register`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'password123', businessName: 'Biz' }),
  });
  assert.equal(res.status, 201);
  return res.json();
}

test('postgres path: full flow + users survive restart', async () => {
  const pg = new PGlite();
  const first = await bootPg(pg);
  let apiKey: string;
  try {
    const { base } = first;
    assert.equal((await fetch(`${base}/ready`)).status, 200);
    const plans = await fetch(`${base}/api/plans`).then((r) => r.json());
    assert.deepEqual(plans.plans.map((p: any) => p.id), ['free', 'basic', 'pro', 'custom']);
    assert.deepEqual(plans.plans.map((p: any) => p.max_sessions), [1, 5, 25, 500]);
    assert.equal(plans.plans[3].is_custom, 1);

    const admin = await register(base, 'admin@example.com');
    const customer = await register(base, 'customer@example.com');
    assert.equal(admin.user.role, 'admin');

    // Duplicate email -> 409 (unique violation mapping on PG)
    const dup = await fetch(`${base}/api/auth/register`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'customer@example.com', password: 'password123' }),
    });
    assert.equal(dup.status, 409);

    // Login + API key + usage (COUNT(*) must come back as a number)
    const login = await fetch(`${base}/api/auth/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'customer@example.com', password: 'password123' }),
    }).then((r) => r.json());
    const keyRes = await fetch(`${base}/api/api-keys`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${login.token}` },
      body: JSON.stringify({ name: 'Main' }),
    });
    assert.equal(keyRes.status, 201);
    apiKey = (await keyRes.json()).apiKey;
    const usage = await fetch(`${base}/api/usage`, { headers: { 'x-api-key': apiKey } }).then((r) => r.json());
    assert.deepEqual([usage.plan, usage.monthlyLimit, usage.usedThisMonth, usage.remaining], ['free', 100, 0, 100]);

    // Send without WhatsApp session -> 409 + idempotent replay, no duplicate
    const sendOpts = {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': apiKey, 'idempotency-key': 'order-pg-1' },
      body: JSON.stringify({ to: '919999999999', text: 'hello', recipientOptIn: true }),
    };
    assert.equal((await fetch(`${base}/api/send-message`, sendOpts)).status, 409);
    const replay = await fetch(`${base}/api/send-message`, sendOpts);
    assert.ok([200, 409].includes(replay.status));
    const list = await fetch(`${base}/api/messages`, { headers: { 'x-api-key': apiKey } }).then((r) => r.json());
    assert.equal(list.pagination.total, 1);

    // Session status + pairing validation on PG path
    const status = await fetch(`${base}/api/sessions/status`, {
      headers: { authorization: `Bearer ${customer.token}` },
    }).then((r) => r.json());
    assert.equal(status.status, 'closed');
    const badPairing = await fetch(`${base}/api/sessions/pairing-code`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${customer.token}` },
      body: JSON.stringify({ phone: '12345' }),
    });
    assert.equal(badPairing.status, 400);

    // Webhook save/delete
    const hook = await fetch(`${base}/api/tenant/webhook`, {
      method: 'PUT',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${customer.token}` },
      body: JSON.stringify({ url: 'https://example.com/hook' }),
    });
    assert.equal(hook.status, 200);
    assert.equal((await fetch(`${base}/api/tenant/webhook`, {
      method: 'DELETE', headers: { authorization: `Bearer ${customer.token}` },
    })).status, 200);

    // Admin: stats, case-insensitive search (ILIKE), plan change, disable
    const stats = await fetch(`${base}/api/admin/stats`, {
      headers: { authorization: `Bearer ${admin.token}` },
    }).then((r) => r.json());
    assert.equal(stats.users, 2);
    assert.equal(stats.tenants, 2);
    const found = await fetch(`${base}/api/admin/tenants?search=CUSTOMER@EXAMPLE`, {
      headers: { authorization: `Bearer ${admin.token}` },
    }).then((r) => r.json());
    assert.equal(found.pagination.total, 1);
    const cust = found.tenants[0];
    assert.equal(cust.disabled, false);
    assert.equal(typeof cust.used_this_month, 'number');
    const planRes = await fetch(`${base}/api/admin/tenants/${cust.id}/plan`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${admin.token}` },
      body: JSON.stringify({ plan: 'pro' }),
    });
    assert.equal(planRes.status, 200);
    const disableRes = await fetch(`${base}/api/admin/tenants/${cust.id}/disabled`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${admin.token}` },
      body: JSON.stringify({ disabled: true }),
    });
    assert.equal(disableRes.status, 200);
    const blocked = await fetch(`${base}/api/send-message`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': apiKey },
      body: JSON.stringify({ to: '919999999999', text: 'hi', recipientOptIn: true }),
    });
    assert.equal(blocked.status, 403);
    await fetch(`${base}/api/admin/tenants/${cust.id}/disabled`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${admin.token}` },
      body: JSON.stringify({ disabled: false }),
    });
  } finally {
    await first.close(); // simulate server restart: app + pool shut down
  }

  // "Restart": brand-new app/pool against the same PostgreSQL database.
  // The user, plan and API key must still be there (the whole point).
  const second = await bootPg(pg);
  try {
    const login = await fetch(`${second.base}/api/auth/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'customer@example.com', password: 'password123' }),
    });
    assert.equal(login.status, 200);
    const body = await login.json();
    assert.equal(body.tenant.plan, 'pro');
    const usage = await fetch(`${second.base}/api/usage`, { headers: { 'x-api-key': apiKey! } }).then((r) => r.json());
    assert.equal(usage.plan, 'pro');
    assert.equal(usage.monthlyLimit, 50000);
  } finally {
    await second.close();
    await pg.close().catch(() => undefined);
  }
});

// NOTE: these tests intentionally do not pg.close() their PGlite
// instances: closing one and creating another in the same process crashes
// the WASM runtime in this environment. Process exit cleans up.
test('postgres multi-session + custom plan overrides', async () => {
  const pg = new PGlite();
  const ctx = await bootPg(pg);
  try {
    const { base } = ctx;
    const admin = await register(base, 'admin@example.com');
    const customer = await register(base, 'ms-customer@example.com');
    const other = await register(base, 'ms-other@example.com');
    const auth = (token: string) => ({
      'content-type': 'application/json', authorization: `Bearer ${token}`,
    });

    // Free: default session counts, creating another -> 403 limit.
    let res = await fetch(`${base}/api/sessions`, { headers: auth(customer.token) });
    let body = await res.json();
    assert.equal(body.sessions.length, 1);
    assert.deepEqual(body.usage, { used: 1, limit: 1 });
    const def = body.sessions[0];
    res = await fetch(`${base}/api/sessions`, {
      method: 'POST', headers: auth(customer.token), body: JSON.stringify({ externalId: 'user_123' }),
    });
    assert.equal(res.status, 403);

    // Basic: create + duplicate externalId 409 + cross-tenant 404.
    await fetch(`${base}/api/admin/tenants/${customer.tenant.id}/plan`, {
      method: 'PATCH', headers: auth(admin.token), body: JSON.stringify({ plan: 'basic' }),
    });
    res = await fetch(`${base}/api/sessions`, {
      method: 'POST', headers: auth(customer.token),
      body: JSON.stringify({ name: 'User 123', externalId: 'user_123' }),
    });
    assert.equal(res.status, 201);
    const s2 = (await res.json()).session;
    res = await fetch(`${base}/api/sessions`, {
      method: 'POST', headers: auth(customer.token), body: JSON.stringify({ externalId: 'user_123' }),
    });
    assert.equal(res.status, 409);
    res = await fetch(`${base}/api/sessions/${s2.id}`, { headers: auth(other.token) });
    assert.equal(res.status, 404);
    body = await fetch(`${base}/api/sessions`, { headers: auth(customer.token) }).then((r) => r.json());
    assert.deepEqual(body.sessions.map((s: any) => s.id), [def.id, s2.id]);
    assert.deepEqual(body.usage, { used: 2, limit: 5 });

    // Send via externalId to a not-connected session -> 409, failed
    // message recorded with session_id + joined session fields.
    res = await fetch(`${base}/api/send-message`, {
      method: 'POST', headers: auth(customer.token),
      body: JSON.stringify({
        to: '919999999999', text: 'hi', recipientOptIn: true, externalId: 'user_123',
      }),
    });
    assert.equal(res.status, 409);
    const errBody = await res.json();
    assert.equal(errBody.details.sessionId, s2.id);
    const msg = await fetch(`${base}/api/messages/${errBody.details.messageId}`,
      { headers: auth(customer.token) }).then((r) => r.json());
    assert.deepEqual(
      [msg.message.status, msg.message.session_id, msg.message.session_external_id],
      ['failed', s2.id, 'user_123'],
    );
    // Mismatch / unknown selectors.
    res = await fetch(`${base}/api/send-message`, {
      method: 'POST', headers: auth(customer.token),
      body: JSON.stringify({
        to: '919999999999', text: 'hi', recipientOptIn: true,
        sessionId: def.id, externalId: 'user_123',
      }),
    });
    assert.equal(res.status, 400);
    res = await fetch(`${base}/api/send-message`, {
      method: 'POST', headers: auth(customer.token),
      body: JSON.stringify({
        to: '919999999999', text: 'hi', recipientOptIn: true, sessionId: 'nope',
      }),
    });
    assert.equal(res.status, 404);

    // Custom plan + overrides on PG.
    await fetch(`${base}/api/admin/tenants/${customer.tenant.id}/plan`, {
      method: 'PATCH', headers: auth(admin.token), body: JSON.stringify({ plan: 'custom' }),
    });
    res = await fetch(`${base}/api/admin/tenants/${customer.tenant.id}/custom-limits`, {
      method: 'PATCH', headers: auth(admin.token),
      body: JSON.stringify({ customMaxSessions: 2, customMessageLimit: 1000 }),
    });
    assert.equal(res.status, 200);
    const usage = await fetch(`${base}/api/usage`, { headers: auth(customer.token) })
      .then((r) => r.json());
    assert.deepEqual(
      [usage.plan, usage.monthlyLimit, usage.maxSessions, usage.sessions],
      ['custom', 1000, 2, { used: 2, limit: 2 }],
    );
    res = await fetch(`${base}/api/sessions`, {
      method: 'POST', headers: auth(customer.token), body: JSON.stringify({ externalId: 'user_456' }),
    });
    assert.equal(res.status, 403, 'custom session override enforced on PG');

    // Admin list counts + health sessions array.
    const tenants = await fetch(`${base}/api/admin/tenants`, { headers: auth(admin.token) })
      .then((r) => r.json());
    const row = tenants.tenants.find((t: any) => t.id === customer.tenant.id);
    assert.deepEqual([row.session_count, row.custom_max_sessions], [2, 2]);
    const health = await fetch(`${base}/api/admin/middleware/health`, { headers: auth(admin.token) })
      .then((r) => r.json());
    const cust = health.customers.find((c: any) => c.tenantId === customer.tenant.id);
    assert.equal(cust.sessions.length, 2);
    assert.equal(cust.sessions[1].externalId, 'user_123');

    // Delete default promotes s2; deleting s2 recreates a fresh default.
    res = await fetch(`${base}/api/sessions/${def.id}`,
      { method: 'DELETE', headers: auth(customer.token) });
    assert.equal((await res.json()).defaultSessionId, s2.id);
    res = await fetch(`${base}/api/sessions/${s2.id}`,
      { method: 'DELETE', headers: auth(customer.token) });
    const recreated = (await res.json()).defaultSessionId;
    assert.ok(recreated && recreated !== s2.id);
    body = await fetch(`${base}/api/sessions`, { headers: auth(customer.token) }).then((r) => r.json());
    assert.equal(body.sessions.length, 1);
    assert.equal(body.sessions[0].isDefault, true);
  } finally {
    await ctx.close(); // PGlite instance left for process exit (see note below)
  }
});

test('postgres migration: old single-session schema -> multi-session', async () => {
  const { hashPassword } = await import('../src/lib/crypto.js');
  const { deriveSessionKey, encryptValue } =
    await import('../src/modules/sessions/auth-state.js');
  // Legacy-AAD encrypted creds, as the old single-session code wrote them.
  // bootPg's JWT secret doubles as the session encryption key in tests.
  const legacyCreds = encryptValue(
    deriveSessionKey('test-secret-1234567890-abcdefghij'), 'tenant-old', 'creds',
    JSON.stringify({ registered: true, me: { id: '919999999999:1@s.whatsapp.net' } }),
  );
  const pg = new PGlite();
  await pg.waitReady;
  const now = '2026-12-20T00:00:00.000Z';
  // Pre-multi-session production shape.
  await pg.exec(`
    CREATE TABLE plans (id TEXT PRIMARY KEY, name TEXT NOT NULL,
      monthly_message_limit INTEGER NOT NULL, price_inr INTEGER NOT NULL DEFAULT 0);
    CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE,
      password_hash TEXT NOT NULL, created_at TEXT NOT NULL,
      role TEXT NOT NULL DEFAULT 'customer');
    CREATE TABLE tenants (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
      name TEXT NOT NULL, plan_id TEXT NOT NULL DEFAULT 'free' REFERENCES plans(id),
      webhook_url TEXT, webhook_secret TEXT, created_at TEXT NOT NULL,
      disabled INTEGER NOT NULL DEFAULT 0, middleware_preset TEXT);
    CREATE TABLE api_keys (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id),
      name TEXT NOT NULL, prefix TEXT NOT NULL, key_hash TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL, last_used_at TEXT, revoked_at TEXT);
    CREATE TABLE sessions (tenant_id TEXT PRIMARY KEY REFERENCES tenants(id),
      status TEXT NOT NULL DEFAULT 'closed', phone TEXT,
      updated_at TEXT NOT NULL, last_connected_at TEXT);
    CREATE TABLE messages (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL REFERENCES tenants(id),
      recipient TEXT NOT NULL, text TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'queued',
      provider_message_id TEXT, error TEXT, attempts INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
      idempotency_key TEXT, request_hash TEXT);
    CREATE TABLE whatsapp_auth (tenant_id TEXT NOT NULL REFERENCES tenants(id),
      key_id TEXT NOT NULL, value TEXT NOT NULL, updated_at TEXT NOT NULL,
      PRIMARY KEY (tenant_id, key_id));
    CREATE TABLE settings (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE webhook_deliveries (id TEXT PRIMARY KEY, tenant_id TEXT NOT NULL, url TEXT NOT NULL,
      event TEXT NOT NULL, status TEXT NOT NULL, http_status INTEGER,
      error TEXT, attempts INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
    INSERT INTO plans VALUES ('free','Free',100,0),('basic','Basic',5000,599),('pro','Pro',50000,1999);
  `);
  await pg.query('INSERT INTO users VALUES ($1,$2,$3,$4,$5)',
    ['user-old', 'old@example.com', hashPassword('password123'), now, 'customer']);
  await pg.query(
    "INSERT INTO tenants (id,user_id,name,plan_id,created_at) VALUES ($1,$2,$3,'basic',$4)",
    ['tenant-old', 'user-old', 'Old Biz', now],
  );
  await pg.query('INSERT INTO sessions VALUES ($1,$2,$3,$4,$5)',
    ['tenant-old', 'open', '919999999999', now, now]);
  await pg.query('INSERT INTO whatsapp_auth VALUES ($1,$2,$3,$4)',
    ['tenant-old', 'creds', legacyCreds, now]);
  await pg.query(
    `INSERT INTO messages (id,tenant_id,recipient,text,status,created_at,updated_at)
     VALUES ($1,$2,$3,$4,'sent',$5,$5)`,
    ['msg-old', 'tenant-old', '918888888888', 'hello', now],
  );

  const ctx = await bootPg(pg); // runs the migration
  try {
    const session = await ctx.db.get('SELECT * FROM sessions WHERE tenant_id = ?', 'tenant-old');
    assert.ok(session.id);
    assert.deepEqual(
      [session.name, session.is_default, session.status, session.phone],
      ['Default', 1, 'open', '919999999999'],
    );
    const authRow = await ctx.db.get(
      'SELECT session_id, value FROM whatsapp_auth WHERE tenant_id = ?', 'tenant-old',
    );
    assert.equal(authRow.session_id, session.id);
    assert.equal(authRow.value, legacyCreds, 'encrypted value untouched by migration');
    const msg = await ctx.db.get('SELECT session_id FROM messages WHERE id = ?', 'msg-old');
    assert.equal(msg.session_id, null);
    const plans = await ctx.db.all('SELECT id, max_sessions, is_custom, price_inr FROM plans ORDER BY is_custom, price_inr');
    assert.deepEqual(plans.map((p: any) => [p.id, p.max_sessions, p.is_custom]),
      [['free', 1, 0], ['basic', 5, 0], ['pro', 25, 0], ['custom', 500, 1]]);
    assert.equal(plans.find((p: any) => p.id === 'basic').price_inr, 599);

    // The migrated user can still log in and sees the default session.
    const login = await fetch(`${ctx.base}/api/auth/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'old@example.com', password: 'password123' }),
    });
    assert.equal(login.status, 200);
    const { token } = await login.json();
    const list = await fetch(`${ctx.base}/api/sessions`, {
      headers: { authorization: `Bearer ${token}` },
    }).then((r) => r.json());
    assert.equal(list.sessions.length, 1);
    assert.equal(list.sessions[0].id, session.id);
    assert.equal(list.sessions[0].phone, '919999999999');
    assert.equal(list.sessions[0].hasStoredSession, true, 'legacy creds readable post-migration');
    assert.deepEqual(list.usage, { used: 1, limit: 5 });
  } finally {
    await ctx.close();
  }

  // Second boot against the migrated DB: migration is a no-op.
  const again = await bootPg(pg);
  try {
    const count = await again.db.get('SELECT COUNT(*) AS c FROM sessions');
    assert.equal(count.c, 1);
  } finally {
    await again.close();
  }
});
