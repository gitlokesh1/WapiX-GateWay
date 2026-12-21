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
    assert.deepEqual(plans.plans.map((p: any) => p.id), ['free', 'basic', 'pro']);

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
