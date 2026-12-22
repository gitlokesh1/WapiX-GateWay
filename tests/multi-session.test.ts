import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config/env.js';
import { Database } from '../src/db/database.js';
import { hashPassword } from '../src/lib/crypto.js';
import {
  AuthStateStore, decryptValue, deriveSessionKey, encryptValue,
} from '../src/modules/sessions/auth-state.js';

const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite');

/**
 * Mock WhatsApp sockets: auto-emit 'qr' for unregistered creds and 'open'
 * for registered creds (like a real linked device reconnecting), record
 * sends, and expose a fake antiban API. No real WhatsApp involved.
 */
function mockSockets() {
  const sockets: any[] = [];
  let counter = 0;
  const makeSocketFn = (opts: any) => {
    counter += 1;
    const phone = `9190000000${String(counter).padStart(2, '0')}`;
    const ev: any = new EventEmitter();
    const sock: any = {
      ev,
      user: { id: `${phone}:1@s.whatsapp.net` },
      phone,
      sent: [] as any[],
      paused: false,
      loggedOut: false,
      sendMessage: async (jid: string, content: any, options: any) => {
        sock.sent.push({ jid, content, options });
        return { key: { id: `MID-${phone}-${sock.sent.length}` } };
      },
      requestPairingCode: async () => 'ABCD1234',
      end: () => undefined,
      logout: async () => { sock.loggedOut = true; },
      antiban: {
        pause: () => { sock.paused = true; },
        resume: () => { sock.paused = false; },
        getStats: () => ({
          messagesAllowed: 1, messagesBlocked: 0,
          health: { risk: 'low', score: 1, reasons: [], recommendation: 'ok' },
          warmUp: null, rateLimiter: null,
        }),
        getConfig: () => ({ maxPerMinute: 8, maxPerHour: 200, maxPerDay: 1000, autoPauseAt: 'high' }),
      },
    };
    sockets.push(sock);
    const registered = Boolean(opts?.auth?.creds?.registered);
    setTimeout(() => {
      ev.emit('connection.update', registered ? { connection: 'open' } : { qr: `qr-${phone}` });
    }, 10);
    return sock;
  };
  return { sockets, sessionDeps: { makeSocketFn, wrapSocketFn: (sock: any) => sock } };
}

async function boot(opts: { adminEmails?: string } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wg-ms-test-'));
  const config = loadConfig({
    NODE_ENV: 'test', JWT_SECRET: 'test-secret-1234567890-abcdefghij',
    DATA_DIR: dir, DATABASE_PATH: path.join(dir, 'test.db'), DATABASE_URL: '',
    LOG_LEVEL: 'silent', ADMIN_EMAILS: opts.adminEmails ?? '',
  });
  const mocks = mockSockets();
  const ctx = createApp(config, { sessionDeps: mocks.sessionDeps });
  const server = ctx.app.listen(0);
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  const close = async () => {
    server.close();
    await ctx.shutdown().catch(() => undefined);
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { ...ctx, base, dir, close, sockets: mocks.sockets, config };
}

async function register(base: string, email: string) {
  const res = await fetch(`${base}/api/auth/register`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'password123', businessName: 'Biz' }),
  });
  assert.equal(res.status, 201);
  return res.json();
}

const auth = (token: string) => ({
  'content-type': 'application/json', authorization: `Bearer ${token}`,
});

async function waitFor<T>(fn: () => Promise<T | null | false>, label = 'condition'): Promise<T> {
  const deadline = Date.now() + 5000;
  for (;;) {
    const value = await fn();
    if (value) return value;
    if (Date.now() > deadline) assert.fail(`timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 50));
  }
}

async function connectAndOpen(base: string, token: string, sessionId: string, sockets: any[]) {
  const before = sockets.length;
  const res = await fetch(`${base}/api/sessions/${sessionId}/connect`, {
    method: 'POST', headers: auth(token), body: '{}',
  });
  assert.equal(res.status, 200);
  const session = await res.json();
  assert.equal(session.id, sessionId);
  const sock = sockets[before] ?? sockets[sockets.length - 1];
  sock.ev.emit('connection.update', { connection: 'open' });
  await waitFor(async () => {
    const list = await fetch(`${base}/api/sessions`, { headers: auth(token) }).then((r) => r.json());
    const found = list.sessions.find((s: any) => s.id === sessionId);
    return found?.status === 'open' ? found : null;
  }, `session ${sessionId} open`);
  return sock;
}

async function sendAndWaitSent(base: string, token: string, body: any, headers: any = {}) {
  const res = await fetch(`${base}/api/send-message`, {
    method: 'POST', headers: { ...auth(token), ...headers }, body: JSON.stringify(body),
  });
  assert.equal(res.status, 202, await res.clone().text().catch(() => ''));
  const result = await res.json();
  const message = await waitFor(async () => {
    const m = await fetch(`${base}/api/messages/${result.messageId}`, { headers: auth(token) })
      .then((r) => r.json());
    return m.message?.status === 'sent' ? m.message : null;
  }, 'message sent');
  return { result, message };
}

// ---------------------------------------------------------------------------

test('migration: old single-session SQLite DB -> multi-session, data + auth preserved', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wg-migrate-'));
  const dbPath = path.join(dir, 'old.db');
  const secret = 'migration-test-secret';
  const key = deriveSessionKey(secret);
  try {
    // Build a pre-multi-session database exactly as production had it.
    const old = new DatabaseSync(dbPath);
    old.exec(`
      CREATE TABLE plans (id TEXT PRIMARY KEY, name TEXT NOT NULL,
        monthly_message_limit INTEGER NOT NULL, price_inr INTEGER NOT NULL DEFAULT 0);
      CREATE TABLE users (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL, created_at TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'customer');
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
    `);
    const now = '2026-12-20T00:00:00.000Z';
    // Admin had edited basic's price before the upgrade: must survive.
    old.prepare('INSERT INTO plans VALUES (?,?,?,?)').run('free', 'Free', 100, 0);
    old.prepare('INSERT INTO plans VALUES (?,?,?,?)').run('basic', 'Basic', 5000, 599);
    old.prepare('INSERT INTO plans VALUES (?,?,?,?)').run('pro', 'Pro', 50000, 1999);
    // A manually-created 'custom' row predating is_custom: flag gets set,
    // its negotiated limits/price are preserved.
    old.prepare('INSERT INTO plans VALUES (?,?,?,?)').run('custom', 'Custom', 123456, 9999);
    for (const n of [1, 2, 3]) {
      old.prepare('INSERT INTO users VALUES (?,?,?,?,?)')
        .run(`user-${n}`, `u${n}@test.com`, hashPassword('password123'), now, 'customer');
      old.prepare("INSERT INTO tenants (id,user_id,name,plan_id,created_at) VALUES (?,?,?,'basic',?)")
        .run(`tenant-${n}`, `user-${n}`, `Biz ${n}`, now);
    }
    // Tenant 1: connected session + stored creds (legacy AAD) + a message.
    old.prepare('INSERT INTO sessions VALUES (?,?,?,?,?)')
      .run('tenant-1', 'open', '919999999999', now, now);
    const credsJson = JSON.stringify({ registered: true, me: { id: '919999999999:1@s.whatsapp.net' } });
    old.prepare('INSERT INTO whatsapp_auth VALUES (?,?,?,?)')
      .run('tenant-1', 'creds', encryptValue(key, 'tenant-1', 'creds', credsJson), now);
    old.prepare('INSERT INTO whatsapp_auth VALUES (?,?,?,?)')
      .run('tenant-1', 'pre-key/1', encryptValue(key, 'tenant-1', 'pre-key/1', '{"x":1}'), now);
    old.prepare(`INSERT INTO messages (id,tenant_id,recipient,text,status,created_at,updated_at)
                 VALUES (?,?,?,?,?,?,?)`)
      .run('msg-old', 'tenant-1', '918888888888', 'hello', 'sent', now, now);
    // Tenant 2: stored creds but NO session row (must not be orphaned).
    old.prepare('INSERT INTO whatsapp_auth VALUES (?,?,?,?)')
      .run('tenant-2', 'creds', encryptValue(key, 'tenant-2', 'creds', credsJson), now);
    old.close();

    let migratedSessionId = '';
    const db = new Database({ databasePath: dbPath });
    await db.ready;
    try {
      const s1 = await db.get('SELECT * FROM sessions WHERE tenant_id = ?', 'tenant-1');
      assert.ok(s1.id, 'migrated session gets an id');
      assert.deepEqual(
        [s1.name, s1.external_id, s1.is_default, s1.status, s1.phone],
        ['Default', null, 1, 'open', '919999999999'],
      );
      const authRows = await db.all(
        'SELECT session_id, key_id FROM whatsapp_auth WHERE tenant_id = ? ORDER BY key_id', 'tenant-1',
      );
      assert.equal(authRows.length, 2);
      assert.ok(authRows.every((r: any) => r.session_id === s1.id));

      const s2 = await db.get('SELECT * FROM sessions WHERE tenant_id = ?', 'tenant-2');
      assert.ok(s2?.id && s2.is_default === 1, 'auth-only tenant gets a default session');
      const auth2 = await db.get('SELECT session_id FROM whatsapp_auth WHERE tenant_id = ?', 'tenant-2');
      assert.equal(auth2.session_id, s2.id);
      // Tenant 3 had nothing: no row yet (lazy default on first use).
      assert.equal(await db.get('SELECT * FROM sessions WHERE tenant_id = ?', 'tenant-3'), undefined);

      const msg = await db.get('SELECT session_id, text FROM messages WHERE id = ?', 'msg-old');
      assert.deepEqual([msg.session_id, msg.text], [null, 'hello']);

      const plans = await db.all('SELECT * FROM plans ORDER BY is_custom, price_inr');
      assert.deepEqual(plans.map((p: any) => [p.id, p.max_sessions, p.is_custom]),
        [['free', 1, 0], ['basic', 5, 0], ['pro', 25, 0], ['custom', 500, 1]]);
      assert.equal(plans.find((p: any) => p.id === 'basic').price_inr, 599, 'admin price edit preserved');
      assert.equal(plans.find((p: any) => p.id === 'custom').monthly_message_limit, 123456);
      assert.equal(plans.find((p: any) => p.id === 'custom').price_inr, 9999);

      // Legacy-AAD creds still decrypt, and the row is rewritten bound to
      // the session (legacy AAD no longer works afterwards).
      const store = new AuthStateStore(db, secret);
      assert.equal(await store.hasStoredSession('tenant-1', s1.id), true);
      const stored = (await db.get(
        "SELECT value FROM whatsapp_auth WHERE tenant_id = 'tenant-1' AND key_id = 'creds'",
      )).value;
      assert.equal(JSON.parse(decryptValue(key, 'tenant-1', 'creds', stored, s1.id)).registered, true);
      assert.throws(() => decryptValue(key, 'tenant-1', 'creds', stored));
      assert.throws(() => decryptValue(key, 'tenant-1', 'creds', stored, 'other-session'));

      // Unique indexes exist.
      const indexes = (await db.all(
        "SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'sessions'",
      )).map((r: any) => r.name);
      assert.ok(indexes.includes('idx_sessions_one_default'));
      assert.ok(indexes.includes('idx_sessions_tenant_external'));

      // Admin edits after migration must not be stomped on the next boot.
      await db.run('UPDATE plans SET max_sessions = 7 WHERE id = ?', 'basic');
      await db.run('UPDATE plans SET price_inr = 12345 WHERE id = ?', 'custom');
      migratedSessionId = s1.id;
    } finally { await db.close(); }

    const db2 = new Database({ databasePath: dbPath });
    await db2.ready;
    try {
      const s1 = await db2.get('SELECT id FROM sessions WHERE tenant_id = ?', 'tenant-1');
      assert.equal(s1.id, migratedSessionId, 'second boot is a no-op migration');
      assert.equal((await db2.get("SELECT max_sessions FROM plans WHERE id = 'basic'")).max_sessions, 7);
      assert.equal((await db2.get("SELECT price_inr FROM plans WHERE id = 'custom'")).price_inr, 12345);
      assert.equal((await db2.get('SELECT COUNT(*) AS c FROM sessions')).c, 2);
    } finally { await db2.close(); }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('sessions CRUD: plan limit, duplicate externalId, cross-tenant 404, delete promote/recreate', async () => {
  const { base, close, db, config } = await boot();
  try {
    const a = await register(base, 'crud-a@test.com');
    const b = await register(base, 'crud-b@test.com');

    // Free plan: default session exists, usage 1/1, second create -> 403.
    let res = await fetch(`${base}/api/sessions`, { headers: auth(a.token) });
    assert.equal(res.status, 200);
    let body = await res.json();
    assert.equal(body.sessions.length, 1);
    assert.deepEqual(body.usage, { used: 1, limit: 1 });
    const def = body.sessions[0];
    assert.deepEqual(
      [def.name, def.externalId, def.isDefault, def.status, def.tenantId],
      ['Default', null, true, 'closed', a.tenant.id],
    );
    for (const field of ['id', 'phone', 'qrDataUrl', 'qrExpiresAt', 'hasStoredSession',
      'canRestart', 'lastConnectedAt', 'createdAt', 'updatedAt']) {
      assert.ok(field in def, `session object has ${field}`);
    }
    res = await fetch(`${base}/api/sessions`, {
      method: 'POST', headers: auth(a.token), body: JSON.stringify({ name: 'Second' }),
    });
    assert.equal(res.status, 403);
    assert.match((await res.json()).error, /limit.*upgrade|upgrade/i);

    // Validation.
    await db.run("UPDATE tenants SET plan_id = 'basic' WHERE id = ?", a.tenant.id);
    for (const bad of [{ externalId: 'has space' }, { name: '' }, { name: 'x'.repeat(81) }, { nope: 1 }]) {
      res = await fetch(`${base}/api/sessions`, {
        method: 'POST', headers: auth(a.token), body: JSON.stringify(bad),
      });
      assert.equal(res.status, 400, JSON.stringify(bad));
    }

    // Create with externalId -> 201; duplicate -> 409; unnamed gets a name.
    res = await fetch(`${base}/api/sessions`, {
      method: 'POST', headers: auth(a.token),
      body: JSON.stringify({ name: 'User 123', externalId: 'user_123' }),
    });
    assert.equal(res.status, 201);
    const s2 = (await res.json()).session;
    assert.deepEqual([s2.name, s2.externalId, s2.isDefault], ['User 123', 'user_123', false]);
    res = await fetch(`${base}/api/sessions`, {
      method: 'POST', headers: auth(a.token), body: JSON.stringify({ externalId: 'user_123' }),
    });
    assert.equal(res.status, 409);
    res = await fetch(`${base}/api/sessions`, {
      method: 'POST', headers: auth(a.token), body: JSON.stringify({}),
    });
    assert.equal(res.status, 201);
    const s3 = (await res.json()).session;
    assert.equal(s3.name, 'Session 3');

    // List: default first, usage counts all.
    body = await fetch(`${base}/api/sessions`, { headers: auth(a.token) }).then((r) => r.json());
    assert.deepEqual(body.sessions.map((s: any) => s.id), [def.id, s2.id, s3.id]);
    assert.deepEqual(body.usage, { used: 3, limit: 5 });

    // Get one + cross-tenant isolation on every per-session route.
    res = await fetch(`${base}/api/sessions/${s2.id}`, { headers: auth(a.token) });
    assert.equal((await res.json()).session.externalId, 'user_123');
    for (const [method, suffix, payload] of [
      ['GET', '', undefined], ['DELETE', '', undefined],
      ['POST', '/connect', {}], ['POST', '/pairing-code', { phone: '919999999999' }],
      ['POST', '/restart', {}], ['POST', '/disconnect', {}],
    ] as const) {
      res = await fetch(`${base}/api/sessions/${s2.id}${suffix}`, {
        method, headers: auth(b.token),
        body: payload ? JSON.stringify(payload) : undefined,
      });
      assert.equal(res.status, 404, `${method} ${suffix} cross-tenant`);
    }
    res = await fetch(`${base}/api/sessions/does-not-exist`, { headers: auth(a.token) });
    assert.equal(res.status, 404);

    // Delete clears stored auth rows for that session only.
    const now = new Date().toISOString();
    const dummyCreds = (sessionId: string) => encryptValue(
      deriveSessionKey(config.sessionEncryptionKey), a.tenant.id, 'creds',
      JSON.stringify({ registered: false }), sessionId,
    );
    await db.run(
      'INSERT INTO whatsapp_auth (tenant_id, session_id, key_id, value, updated_at) VALUES (?,?,?,?,?)',
      a.tenant.id, s3.id, 'creds', dummyCreds(s3.id), now,
    );
    await db.run(
      'INSERT INTO whatsapp_auth (tenant_id, session_id, key_id, value, updated_at) VALUES (?,?,?,?,?)',
      a.tenant.id, s2.id, 'creds', dummyCreds(s2.id), now,
    );
    res = await fetch(`${base}/api/sessions/${s3.id}`, { method: 'DELETE', headers: auth(a.token) });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).ok, true);
    assert.equal((await db.get(
      'SELECT COUNT(*) AS c FROM whatsapp_auth WHERE session_id = ?', s3.id,
    )).c, 0);
    assert.equal((await db.get(
      'SELECT COUNT(*) AS c FROM whatsapp_auth WHERE session_id = ?', s2.id,
    )).c, 1);

    // Deleting the default promotes the oldest remaining (s2).
    res = await fetch(`${base}/api/sessions/${def.id}`, { method: 'DELETE', headers: auth(a.token) });
    body = await res.json();
    assert.equal(body.defaultSessionId, s2.id);
    body = await fetch(`${base}/api/sessions`, { headers: auth(a.token) }).then((r) => r.json());
    assert.equal(body.sessions.length, 1);
    assert.equal(body.sessions[0].isDefault, true);
    // Legacy status now targets the promoted session.
    const status = await fetch(`${base}/api/sessions/status`, { headers: auth(a.token) }).then((r) => r.json());
    assert.equal(status.id, s2.id);
    assert.equal(status.sessionId, s2.id);

    // Deleting the only session recreates a fresh empty default.
    res = await fetch(`${base}/api/sessions/${s2.id}`, { method: 'DELETE', headers: auth(a.token) });
    body = await res.json();
    assert.ok(body.defaultSessionId && body.defaultSessionId !== s2.id);
    body = await fetch(`${base}/api/sessions`, { headers: auth(a.token) }).then((r) => r.json());
    assert.equal(body.sessions.length, 1);
    assert.deepEqual(
      [body.sessions[0].name, body.sessions[0].isDefault, body.sessions[0].externalId],
      ['Default', true, null],
    );

    // Disabled tenant: create/connect/pair/restart/send 403; list/status OK.
    await db.run('UPDATE tenants SET disabled = 1 WHERE id = ?', a.tenant.id);
    const onlyId = body.sessions[0].id;
    for (const [method, url, payload] of [
      ['POST', '/api/sessions', {}],
      ['POST', `/api/sessions/${onlyId}/connect`, {}],
      ['POST', `/api/sessions/${onlyId}/pairing-code`, { phone: '919999999999' }],
      ['POST', `/api/sessions/${onlyId}/restart`, {}],
      ['POST', '/api/sessions/connect', {}],
      ['POST', '/api/send-message', { to: '919999999999', text: 'hi', recipientOptIn: true }],
    ] as const) {
      res = await fetch(`${base}${url}`, {
        method, headers: auth(a.token), body: JSON.stringify(payload),
      });
      assert.equal(res.status, 403, url);
    }
    assert.equal((await fetch(`${base}/api/sessions`, { headers: auth(a.token) })).status, 200);
    assert.equal((await fetch(`${base}/api/sessions/status`, { headers: auth(a.token) })).status, 200);
    assert.equal((await fetch(`${base}/api/sessions/${onlyId}`, { headers: auth(a.token) })).status, 200);
  } finally { await close(); }
});

test('send routing: default/sessionId/externalId, mismatch 400, unknown 404, not-connected 409', async () => {
  const { base, close, db, sockets } = await boot();
  try {
    const a = await register(base, 'send-a@test.com');
    const b = await register(base, 'send-b@test.com');
    await db.run("UPDATE tenants SET plan_id = 'basic' WHERE id = ?", a.tenant.id);
    const list = await fetch(`${base}/api/sessions`, { headers: auth(a.token) }).then((r) => r.json());
    const def = list.sessions[0];
    const s2 = (await fetch(`${base}/api/sessions`, {
      method: 'POST', headers: auth(a.token),
      body: JSON.stringify({ name: 'User 123', externalId: 'user_123' }),
    }).then((r) => r.json())).session;
    const bList = await fetch(`${base}/api/sessions`, { headers: auth(b.token) }).then((r) => r.json());

    const sockDefault = await connectAndOpen(base, a.token, def.id, sockets);
    const sock2 = await connectAndOpen(base, a.token, s2.id, sockets);
    assert.notEqual(sockDefault, sock2);

    // Default send goes through the default socket only.
    let { result, message } = await sendAndWaitSent(base, a.token,
      { to: '918888888888', text: 'via default', recipientOptIn: true });
    assert.equal(result.sessionId, def.id);
    assert.deepEqual([message.session_id, message.session_name, message.session_external_id],
      [def.id, 'Default', null]);
    assert.equal(sockDefault.sent.length, 1);
    assert.equal(sock2.sent.length, 0);
    assert.deepEqual(sockDefault.sent[0].options, {}); // antiban options regression

    // externalId and sessionId sends go through session 2's socket.
    ({ result, message } = await sendAndWaitSent(base, a.token,
      { to: '918888888888', text: 'via external', recipientOptIn: true, externalId: 'user_123' }));
    assert.equal(result.sessionId, s2.id);
    assert.deepEqual([message.session_name, message.session_external_id], ['User 123', 'user_123']);
    ({ result } = await sendAndWaitSent(base, a.token,
      { to: '918888888888', text: 'via id', recipientOptIn: true, sessionId: s2.id }));
    assert.equal(result.sessionId, s2.id);
    assert.equal(sock2.sent.length, 2);
    assert.equal(sockDefault.sent.length, 1);

    // Both selectors agreeing is fine; disagreeing is 400.
    ({ result } = await sendAndWaitSent(base, a.token, {
      to: '918888888888', text: 'both ok', recipientOptIn: true,
      sessionId: s2.id, externalId: 'user_123',
    }));
    assert.equal(result.sessionId, s2.id);
    let res = await fetch(`${base}/api/send-message`, {
      method: 'POST', headers: auth(a.token),
      body: JSON.stringify({
        to: '918888888888', text: 'mismatch', recipientOptIn: true,
        sessionId: def.id, externalId: 'user_123',
      }),
    });
    assert.equal(res.status, 400);

    // Unknown / cross-tenant selectors -> 404, nothing recorded as sent.
    for (const selector of [
      { sessionId: 'nope' }, { externalId: 'nope' },
      { sessionId: bList.sessions[0].id },
    ]) {
      res = await fetch(`${base}/api/send-message`, {
        method: 'POST', headers: auth(a.token),
        body: JSON.stringify({ to: '918888888888', text: 'x', recipientOptIn: true, ...selector }),
      });
      assert.equal(res.status, 404, JSON.stringify(selector));
    }

    // Not-connected chosen session -> 409 + failed message with session_id.
    const s3 = (await fetch(`${base}/api/sessions`, {
      method: 'POST', headers: auth(a.token),
      body: JSON.stringify({ name: 'Offline', externalId: 'user_offline' }),
    }).then((r) => r.json())).session;
    res = await fetch(`${base}/api/send-message`, {
      method: 'POST', headers: auth(a.token),
      body: JSON.stringify({
        to: '918888888888', text: 'offline', recipientOptIn: true, externalId: 'user_offline',
      }),
    });
    assert.equal(res.status, 409);
    const errBody = await res.json();
    assert.equal(errBody.details.sessionId, s3.id);
    const failed = await fetch(`${base}/api/messages/${errBody.details.messageId}`,
      { headers: auth(a.token) }).then((r) => r.json());
    assert.deepEqual(
      [failed.message.status, failed.message.session_id, failed.message.session_name],
      ['failed', s3.id, 'Offline'],
    );

    // Idempotency binds the resolved session: replay via the other
    // selector of the same session replays; via another session conflicts.
    const idem = { 'idempotency-key': 'order-ms-1' };
    const first = await sendAndWaitSent(base, a.token,
      { to: '918888888888', text: 'idem', recipientOptIn: true, externalId: 'user_123' }, idem);
    res = await fetch(`${base}/api/send-message`, {
      method: 'POST', headers: { ...auth(a.token), ...idem },
      body: JSON.stringify({ to: '918888888888', text: 'idem', recipientOptIn: true, sessionId: s2.id }),
    });
    assert.equal(res.status, 200);
    const replay = await res.json();
    assert.equal(replay.messageId, first.result.messageId);
    assert.equal(replay.sessionId, s2.id);
    res = await fetch(`${base}/api/send-message`, {
      method: 'POST', headers: { ...auth(a.token), ...idem },
      body: JSON.stringify({ to: '918888888888', text: 'idem', recipientOptIn: true }),
    });
    assert.equal(res.status, 409, 'same key via default session is a different payload');

    // Message list carries session fields.
    const messages = await fetch(`${base}/api/messages?limit=50`, { headers: auth(a.token) })
      .then((r) => r.json());
    assert.ok(messages.messages.every((m: any) => 'session_id' in m && 'session_name' in m));
    assert.ok(messages.messages.some((m: any) => m.session_external_id === 'user_123'));
  } finally { await close(); }
});

test('pairing/restart/disconnect per session; legacy endpoints hit default', async () => {
  const { base, close, db, sockets, config } = await boot();
  try {
    const a = await register(base, 'pair-ms@test.com');
    await db.run("UPDATE tenants SET plan_id = 'basic' WHERE id = ?", a.tenant.id);
    const def = (await fetch(`${base}/api/sessions`, { headers: auth(a.token) })
      .then((r) => r.json())).sessions[0];
    const s2 = (await fetch(`${base}/api/sessions`, {
      method: 'POST', headers: auth(a.token), body: JSON.stringify({ externalId: 'user_123' }),
    }).then((r) => r.json())).session;

    // Pairing for s2 (mock socket auto-emits QR).
    let res = await fetch(`${base}/api/sessions/${s2.id}/pairing-code`, {
      method: 'POST', headers: auth(a.token), body: JSON.stringify({ phone: '+91 99999 99999' }),
    });
    assert.equal(res.status, 200);
    let body = await res.json();
    assert.deepEqual([body.code, body.phone, body.sessionId], ['ABCD-1234', '919999999999', s2.id]);
    // Immediate repeat on the SAME session -> 429...
    res = await fetch(`${base}/api/sessions/${s2.id}/pairing-code`, {
      method: 'POST', headers: auth(a.token), body: JSON.stringify({ phone: '919999999999' }),
    });
    assert.equal(res.status, 429);
    // ...but legacy pairing (default session) is a different session: OK,
    // and proves legacy targets the default.
    res = await fetch(`${base}/api/sessions/pairing-code`, {
      method: 'POST', headers: auth(a.token), body: JSON.stringify({ phone: '918888888888' }),
    });
    assert.equal(res.status, 200);
    body = await res.json();
    assert.equal(body.sessionId, def.id);

    // Restart: no stored auth -> 409; with stored auth -> reconnects that session.
    const s3 = (await fetch(`${base}/api/sessions`, {
      method: 'POST', headers: auth(a.token), body: JSON.stringify({ name: 'Third' }),
    }).then((r) => r.json())).session;
    res = await fetch(`${base}/api/sessions/${s3.id}/restart`, {
      method: 'POST', headers: auth(a.token), body: '{}',
    });
    assert.equal(res.status, 409);

    const store = new AuthStateStore(db, config.sessionEncryptionKey);
    const seeded = await store.load(a.tenant.id, s2.id);
    seeded.state.creds.registered = true;
    seeded.state.creds.me = { id: '919999999999:1@s.whatsapp.net' };
    await seeded.saveCreds();
    // Dummy auth row on the default session to prove disconnect isolation.
    await db.run(
      'INSERT INTO whatsapp_auth (tenant_id, session_id, key_id, value, updated_at) VALUES (?,?,?,?,?)',
      a.tenant.id, def.id, 'creds',
      encryptValue(deriveSessionKey(config.sessionEncryptionKey), a.tenant.id, 'creds',
        JSON.stringify({ registered: false }), def.id),
      new Date().toISOString(),
    );

    res = await fetch(`${base}/api/sessions/${s2.id}/disconnect`, {
      method: 'POST', headers: auth(a.token), body: JSON.stringify({}),
    });
    assert.deepEqual(await res.json(),
      { ok: true, status: 'closed', sessionId: s2.id, id: s2.id });
    const socketsBefore = sockets.length;
    res = await fetch(`${base}/api/sessions/${s2.id}/restart`, {
      method: 'POST', headers: auth(a.token), body: '{}',
    });
    assert.equal(res.status, 200);
    body = await res.json();
    assert.equal(body.id, s2.id);
    assert.equal(body.hasStoredSession, true);
    assert.equal(body.canRestart, true);
    assert.ok(sockets.length > socketsBefore, 'restart created a new socket');
    await waitFor(async () => {
      const s = await fetch(`${base}/api/sessions/${s2.id}`, { headers: auth(a.token) })
        .then((r) => r.json());
      return s.session.status === 'open' ? s.session : null;
    }, 'restarted session open');

    // Logout disconnect clears only s2's auth.
    res = await fetch(`${base}/api/sessions/${s2.id}/disconnect`, {
      method: 'POST', headers: auth(a.token), body: JSON.stringify({ logout: true }),
    });
    assert.equal(res.status, 200);
    assert.equal((await db.get(
      'SELECT COUNT(*) AS c FROM whatsapp_auth WHERE session_id = ?', s2.id,
    )).c, 0);
    assert.equal((await db.get(
      'SELECT COUNT(*) AS c FROM whatsapp_auth WHERE session_id = ?', def.id,
    )).c, 1);

    // Legacy disconnect targets default; per-session connect returns the
    // bare Session object with QR.
    res = await fetch(`${base}/api/sessions/disconnect`, {
      method: 'POST', headers: auth(a.token), body: '{}',
    });
    assert.equal((await res.json()).sessionId, def.id);
    res = await fetch(`${base}/api/sessions/${s3.id}/connect`, {
      method: 'POST', headers: auth(a.token), body: '{}',
    });
    assert.equal(res.status, 200);
    body = await res.json();
    assert.equal(body.id, s3.id);
    assert.equal(body.status, 'qr');
    assert.ok(body.qrDataUrl?.startsWith('data:image/'));
    assert.ok(body.qrExpiresAt);
  } finally { await close(); }
});

test('webhook message.received payload carries session fields', async () => {
  const { base, close, db, dir, config } = await boot();
  const { SessionManager } = await import('../src/modules/sessions/session-manager.js');
  try {
    const a = await register(base, 'hook-ms@test.com');
    await db.run("UPDATE tenants SET plan_id = 'basic' WHERE id = ?", a.tenant.id);
    const delivered: any[] = [];
    const mocks = mockSockets();
    const manager = new SessionManager(
      config, db,
      { deliver: async (tenantId: string, event: string, payload: any) => {
        delivered.push({ tenantId, event, payload });
      } } as any,
      1000, mocks.sessionDeps,
    );
    try {
      const row = await manager.createSession(a.tenant.id, { name: 'User 123', externalId: 'user_123' });
      await manager.startSession(row);
      const sock = mocks.sockets[0];
      sock.ev.emit('connection.update', { connection: 'open' });
      await new Promise((r) => setTimeout(r, 50));
      sock.ev.emit('messages.upsert', {
        messages: [{
          key: { remoteJid: '918888888888@s.whatsapp.net', id: 'IN1', fromMe: false },
          message: { conversation: 'hello there' },
        }],
      });
      const received = await waitFor(async () =>
        delivered.find((d) => d.event === 'message.received') ?? null, 'webhook delivered');
      assert.deepEqual(received.payload, {
        from: '918888888888@s.whatsapp.net',
        participant: null,
        messageId: 'IN1',
        text: 'hello there',
        buttonReply: null,
        listReply: null,
        sessionId: row.id,
        externalId: 'user_123',
        sessionPhone: sock.phone,
      });
      void dir;
    } finally { await manager.shutdown(); }
  } finally { await close(); }
});

test('custom plan: overrides enforced for sessions + messages, admin API, usage/plans', async () => {
  const { base, close, sockets } = await boot({ adminEmails: 'admin@example.com' });
  try {
    const admin = await register(base, 'admin@example.com');
    const cust = await register(base, 'custom-cust@test.com');

    // Plans expose custom as contact-sales.
    const plans = await fetch(`${base}/api/plans`).then((r) => r.json());
    const custom = plans.plans.find((p: any) => p.id === 'custom');
    assert.deepEqual(
      [custom.name, custom.price_inr, custom.is_custom, custom.max_sessions, custom.monthly_message_limit],
      ['Custom', 0, 1, 500, 500000],
    );
    assert.deepEqual(plans.plans.map((p: any) => p.max_sessions), [1, 5, 25, 500]);

    // Move customer to custom (existing plan endpoint accepts it).
    let res = await fetch(`${base}/api/admin/tenants/${cust.tenant.id}/plan`, {
      method: 'PATCH', headers: auth(admin.token), body: JSON.stringify({ plan: 'custom' }),
    });
    assert.equal(res.status, 200);

    // Non-admin cannot set overrides; validation rejects bad values.
    res = await fetch(`${base}/api/admin/tenants/${cust.tenant.id}/custom-limits`, {
      method: 'PATCH', headers: auth(cust.token), body: JSON.stringify({ customMaxSessions: 2 }),
    });
    assert.equal(res.status, 403);
    for (const bad of [
      { customMaxSessions: 0 }, { customMaxSessions: -1 }, { customMaxSessions: 1.5 },
      { customMessageLimit: '10' }, { customMessageLimit: 0 }, {}, { nope: 1 },
    ]) {
      res = await fetch(`${base}/api/admin/tenants/${cust.tenant.id}/custom-limits`, {
        method: 'PATCH', headers: auth(admin.token), body: JSON.stringify(bad),
      });
      assert.equal(res.status, 400, JSON.stringify(bad));
    }
    res = await fetch(`${base}/api/admin/tenants/nope/custom-limits`, {
      method: 'PATCH', headers: auth(admin.token), body: JSON.stringify({ customMaxSessions: 2 }),
    });
    assert.equal(res.status, 404);

    res = await fetch(`${base}/api/admin/tenants/${cust.tenant.id}/custom-limits`, {
      method: 'PATCH', headers: auth(admin.token),
      body: JSON.stringify({ customMaxSessions: 2, customMessageLimit: 2 }),
    });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(), {
      ok: true, tenantId: cust.tenant.id, customMessageLimit: 2, customMaxSessions: 2,
      disconnectedSessions: 0,
    });

    // Usage reports effective limits + overrides.
    let usage = await fetch(`${base}/api/usage`, { headers: auth(cust.token) }).then((r) => r.json());
    assert.deepEqual(
      [usage.plan, usage.monthlyLimit, usage.maxSessions, usage.sessions,
        usage.isCustom, usage.customMessageLimit, usage.customMaxSessions],
      ['custom', 2, 2, { used: 1, limit: 2 }, true, 2, 2],
    );

    // Session override enforced: 2nd ok, 3rd 403.
    const def = (await fetch(`${base}/api/sessions`, { headers: auth(cust.token) })
      .then((r) => r.json())).sessions[0];
    res = await fetch(`${base}/api/sessions`, {
      method: 'POST', headers: auth(cust.token), body: JSON.stringify({ externalId: 'user_123' }),
    });
    assert.equal(res.status, 201);
    const s2 = (await res.json()).session;
    res = await fetch(`${base}/api/sessions`, {
      method: 'POST', headers: auth(cust.token), body: JSON.stringify({ externalId: 'user_456' }),
    });
    assert.equal(res.status, 403);
    assert.match((await res.json()).error, /limit/i);

    // Message override enforced: 2 sends ok, 3rd 429.
    await connectAndOpen(base, cust.token, def.id, sockets);
    await connectAndOpen(base, cust.token, s2.id, sockets);
    await sendAndWaitSent(base, cust.token, { to: '918888888888', text: 'one', recipientOptIn: true });
    await sendAndWaitSent(base, cust.token,
      { to: '918888888888', text: 'two', recipientOptIn: true, externalId: 'user_123' });
    res = await fetch(`${base}/api/send-message`, {
      method: 'POST', headers: auth(cust.token),
      body: JSON.stringify({ to: '918888888888', text: 'three', recipientOptIn: true }),
    });
    assert.equal(res.status, 429);

    // Admin tenants list + health expose counts, overrides, per-session health.
    const tenants = await fetch(`${base}/api/admin/tenants`, { headers: auth(admin.token) })
      .then((r) => r.json());
    const row = tenants.tenants.find((t: any) => t.id === cust.tenant.id);
    assert.deepEqual(
      [row.session_count, row.connected_sessions, row.custom_message_limit,
        row.custom_max_sessions, row.is_custom, row.plan],
      [2, 2, 2, 2, true, 'custom'],
    );
    assert.ok('session_status' in row && 'session_phone' in row);
    const health = await fetch(`${base}/api/admin/middleware/health`, { headers: auth(admin.token) })
      .then((r) => r.json());
    const custHealth = health.customers.find((c: any) => c.tenantId === cust.tenant.id);
    assert.equal(custHealth.sessions.length, 2);
    assert.equal(custHealth.sessions[0].isDefault, true);
    assert.deepEqual(
      custHealth.sessions.map((s: any) => [s.sessionId, s.externalId, s.live]),
      [[def.id, null, true], [s2.id, 'user_123', true]],
    );
    assert.equal(custHealth.storedStatus, custHealth.sessions[0].storedStatus);

    // Per-session pause/resume; tenant pause hits all live sessions.
    res = await fetch(`${base}/api/admin/middleware/sessions/${s2.id}/pause`, {
      method: 'POST', headers: auth(admin.token), body: '{}',
    });
    assert.equal(res.status, 200);
    assert.deepEqual(await res.json(),
      { ok: true, sessionId: s2.id, tenantId: cust.tenant.id, paused: true });
    let health2 = await fetch(`${base}/api/admin/middleware/health`, { headers: auth(admin.token) })
      .then((r) => r.json());
    let sessionsHealth = health2.customers.find((c: any) => c.tenantId === cust.tenant.id).sessions;
    assert.deepEqual(sessionsHealth.map((s: any) => s.paused), [false, true]);
    res = await fetch(`${base}/api/admin/middleware/sessions/nope/pause`, {
      method: 'POST', headers: auth(admin.token), body: '{}',
    });
    assert.equal(res.status, 404);
    res = await fetch(`${base}/api/admin/middleware/tenants/${cust.tenant.id}/pause`, {
      method: 'POST', headers: auth(admin.token), body: '{}',
    });
    const pauseBody = await res.json();
    assert.equal(pauseBody.count, 2);
    assert.deepEqual(new Set(pauseBody.sessionIds), new Set([def.id, s2.id]));
    res = await fetch(`${base}/api/admin/middleware/tenants/${cust.tenant.id}/resume`, {
      method: 'POST', headers: auth(admin.token), body: '{}',
    });
    assert.equal((await res.json()).count, 2);
    health2 = await fetch(`${base}/api/admin/middleware/health`, { headers: auth(admin.token) })
      .then((r) => r.json());
    sessionsHealth = health2.customers.find((c: any) => c.tenantId === cust.tenant.id).sessions;
    assert.deepEqual(sessionsHealth.map((s: any) => s.paused), [false, false]);

    // Clearing overrides falls back to custom base limits.
    res = await fetch(`${base}/api/admin/tenants/${cust.tenant.id}/custom-limits`, {
      method: 'PATCH', headers: auth(admin.token),
      body: JSON.stringify({ customMaxSessions: null, customMessageLimit: null }),
    });
    assert.equal(res.status, 200);
    usage = await fetch(`${base}/api/usage`, { headers: auth(cust.token) }).then((r) => r.json());
    assert.deepEqual([usage.monthlyLimit, usage.maxSessions], [500000, 500]);

    // Overrides are ignored while not on the custom plan.
    await fetch(`${base}/api/admin/tenants/${cust.tenant.id}/custom-limits`, {
      method: 'PATCH', headers: auth(admin.token),
      body: JSON.stringify({ customMaxSessions: 1, customMessageLimit: 1 }),
    });
    await fetch(`${base}/api/admin/tenants/${cust.tenant.id}/plan`, {
      method: 'PATCH', headers: auth(admin.token), body: JSON.stringify({ plan: 'basic' }),
    });
    usage = await fetch(`${base}/api/usage`, { headers: auth(cust.token) }).then((r) => r.json());
    assert.deepEqual([usage.monthlyLimit, usage.maxSessions, usage.isCustom], [5000, 5, false]);
    res = await fetch(`${base}/api/sessions`, {
      method: 'POST', headers: auth(cust.token), body: JSON.stringify({ externalId: 'user_789' }),
    });
    assert.equal(res.status, 201, 'stale override does not block on basic');
  } finally { await close(); }
});

test('openapi: multi-session paths, selectors, custom plan, webhook fields; no admin', async () => {
  const { base, close } = await boot();
  try {
    const spec = await fetch(`${base}/openapi.json`).then((r) => r.json());
    assert.ok(spec.paths['/api/sessions']?.post && spec.paths['/api/sessions']?.get);
    assert.ok(spec.paths['/api/sessions/{id}']?.get && spec.paths['/api/sessions/{id}']?.delete);
    for (const action of ['connect', 'pairing-code', 'restart', 'disconnect']) {
      assert.ok(spec.paths[`/api/sessions/{id}/${action}`]?.post, action);
      assert.ok(spec.paths[`/api/sessions/${action}`]?.post, `legacy ${action}`);
    }
    assert.ok(spec.paths['/api/sessions/status']?.get);
    const sendProps = spec.paths['/api/send-message'].post.requestBody
      .content['application/json'].schema.properties;
    assert.ok(sendProps.sessionId && sendProps.externalId);
    assert.ok(spec.components.schemas.Session);
    assert.ok(spec.components.schemas.Plan.properties.max_sessions);
    assert.ok(spec.components.schemas.Plan.properties.is_custom);
    assert.ok(spec.components.schemas.Usage.properties.sessions);
    assert.ok(spec.components.schemas.Message.properties.session_external_id);
    const webhookData = spec.webhooks.messageReceived.post.requestBody
      .content['application/json'].schema.properties.data.properties;
    for (const field of ['from', 'messageId', 'text', 'sessionId', 'externalId', 'sessionPhone']) {
      assert.ok(webhookData[field], `webhook ${field}`);
    }
    assert.match(spec.info.description, /user_123/);
    assert.match(spec.info.description, /Custom/);
    for (const p of Object.keys(spec.paths)) {
      assert.equal(p.startsWith('/api/admin'), false, p);
    }
  } finally { await close(); }
});

test('hardening: plan downgrade disconnects excess sessions and blocks their send/connect', async () => {
  const { base, close, sockets } = await boot({ adminEmails: 'admin@example.com' });
  try {
    const admin = await register(base, 'admin@example.com');
    const cust = await register(base, 'downgrade@test.com');
    await fetch(`${base}/api/admin/tenants/${cust.tenant.id}/plan`, {
      method: 'PATCH', headers: auth(admin.token), body: JSON.stringify({ plan: 'basic' }),
    });
    const def = (await fetch(`${base}/api/sessions`, { headers: auth(cust.token) })
      .then((r) => r.json())).sessions[0];
    const s2 = (await fetch(`${base}/api/sessions`, {
      method: 'POST', headers: auth(cust.token), body: JSON.stringify({ externalId: 'user_2' }),
    }).then((r) => r.json())).session;
    await connectAndOpen(base, cust.token, def.id, sockets);
    const sock2 = await connectAndOpen(base, cust.token, s2.id, sockets);

    // Downgrade to free (1 session): excess live session comes down now.
    const res = await fetch(`${base}/api/admin/tenants/${cust.tenant.id}/plan`, {
      method: 'PATCH', headers: auth(admin.token), body: JSON.stringify({ plan: 'free' }),
    });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).disconnectedSessions, 1);
    const list = await fetch(`${base}/api/sessions`, { headers: auth(cust.token) }).then((r) => r.json());
    assert.deepEqual(list.sessions.map((s: any) => s.status), ['open', 'closed']);

    // Excess session cannot send or reconnect while over the limit.
    let send = await fetch(`${base}/api/send-message`, {
      method: 'POST', headers: auth(cust.token),
      body: JSON.stringify({
        to: '918888888888', text: 'via excess', recipientOptIn: true, sessionId: s2.id,
      }),
    });
    assert.equal(send.status, 403);
    assert.equal(sock2.sent.length, 0);
    send = await fetch(`${base}/api/sessions/${s2.id}/connect`, {
      method: 'POST', headers: auth(cust.token), body: '{}',
    });
    assert.equal(send.status, 403, 'excess connect is 403, not 200/500');

    // Default session still sends fine.
    await sendAndWaitSent(base, cust.token,
      { to: '918888888888', text: 'via default', recipientOptIn: true });
  } finally { await close(); }
});

test('hardening: disabling tenant disconnects live sessions and stops queued sends', async () => {
  const { base, close, sockets, db } = await boot({ adminEmails: 'admin@example.com' });
  try {
    const admin = await register(base, 'admin@example.com');
    const cust = await register(base, 'disable-live@test.com');
    const def = (await fetch(`${base}/api/sessions`, { headers: auth(cust.token) })
      .then((r) => r.json())).sessions[0];
    const sock = await connectAndOpen(base, cust.token, def.id, sockets);
    // Slow first send so the second is still queued when disabling.
    const origSend = sock.sendMessage;
    sock.sendMessage = async (...args: any[]) => {
      await new Promise((r) => setTimeout(r, 500));
      return origSend(...args);
    };
    for (const text of ['first', 'second queued']) {
      const res = await fetch(`${base}/api/send-message`, {
        method: 'POST', headers: auth(cust.token),
        body: JSON.stringify({ to: '918888888888', text, recipientOptIn: true }),
      });
      assert.equal(res.status, 202);
    }
    const res = await fetch(`${base}/api/admin/tenants/${cust.tenant.id}/disabled`, {
      method: 'PATCH', headers: auth(admin.token), body: JSON.stringify({ disabled: true }),
    });
    assert.equal((await res.json()).disconnectedSessions, 1);
    const list = await fetch(`${base}/api/sessions`, { headers: auth(cust.token) }).then((r) => r.json());
    assert.equal(list.sessions[0].status, 'closed');
    // Webhook set while disabled is blocked; delete (cleanup) still works.
    assert.equal((await fetch(`${base}/api/tenant/webhook`, {
      method: 'PUT', headers: auth(cust.token),
      body: JSON.stringify({ url: 'https://example.com/hook' }),
    })).status, 403);
    await waitFor(async () => {
      const rows = await db.all(
        'SELECT status FROM messages WHERE tenant_id = ? ORDER BY created_at, id', cust.tenant.id,
      );
      return rows.length === 2 && rows.every((r: any) => r.status !== 'queued' && r.status !== 'sending')
        ? rows : null;
    }, 'queued message settled');
    assert.deepEqual(sock.sent.map((s: any) => s.content.text), ['first'],
      'queued message must not deliver after disable');
  } finally { await close(); }
});

test('hardening: concurrent cold-start pairing requests yield one code', async () => {
  const { base, close } = await boot();
  try {
    const a = await register(base, 'cold-pair@test.com');
    const def = (await fetch(`${base}/api/sessions`, { headers: auth(a.token) })
      .then((r) => r.json())).sessions[0];
    const post = () => fetch(`${base}/api/sessions/${def.id}/pairing-code`, {
      method: 'POST', headers: auth(a.token), body: JSON.stringify({ phone: '919999999999' }),
    });
    const results = await Promise.all([post(), post(), post()]);
    const statuses = results.map((r) => r.status).sort();
    assert.deepEqual(statuses, [200, 429, 429]);
  } finally { await close(); }
});

test('hardening: concurrent idempotent sends replay, never 500 or duplicate', async () => {
  const { base, close, sockets, db } = await boot();
  try {
    const a = await register(base, 'idem-race@test.com');
    const def = (await fetch(`${base}/api/sessions`, { headers: auth(a.token) })
      .then((r) => r.json())).sessions[0];
    const sock = await connectAndOpen(base, a.token, def.id, sockets);
    const send = () => fetch(`${base}/api/send-message`, {
      method: 'POST',
      headers: { ...auth(a.token), 'idempotency-key': 'race-key-1' },
      body: JSON.stringify({ to: '918888888888', text: 'hello', recipientOptIn: true }),
    });
    const results = await Promise.all([send(), send(), send(), send(), send()]);
    const bodies = await Promise.all(results.map((r) => r.json()));
    assert.ok(results.every((r) => r.status === 200 || r.status === 202),
      `statuses ${results.map((r) => r.status).join(',')}`);
    assert.equal(new Set(bodies.map((b: any) => b.messageId)).size, 1);
    await waitFor(async () => (sock.sent.length >= 1 ? true : null), 'sent once');
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(sock.sent.length, 1);
    const rows = await db.all(
      'SELECT id FROM messages WHERE tenant_id = ? AND idempotency_key = ?',
      a.tenant.id, 'race-key-1',
    );
    assert.equal(rows.length, 1);
  } finally { await close(); }
});

test('hardening: queue recovers queued messages after restart, dedupes enqueue', async () => {
  const { base, close, sockets, db, queue } = await boot();
  try {
    const a = await register(base, 'recover@test.com');
    const def = (await fetch(`${base}/api/sessions`, { headers: auth(a.token) })
      .then((r) => r.json())).sessions[0];
    const sock = await connectAndOpen(base, a.token, def.id, sockets);
    // Simulate a previous process dying with a message still queued.
    const now = new Date().toISOString();
    await db.run(
      `INSERT INTO messages (id, tenant_id, session_id, recipient, text, status, created_at, updated_at)
       VALUES ('msg-recover-1', ?, ?, '918888888888', 'from before restart', 'queued', ?, ?)`,
      a.tenant.id, def.id, now, now,
    );
    assert.equal(await queue.recoverQueued(), 1);
    await queue.recoverQueued(); // dedupe: still one send below
    await waitFor(async () => {
      const row = await db.get('SELECT status FROM messages WHERE id = ?', 'msg-recover-1');
      return row?.status === 'sent' ? row : null;
    }, 'recovered message sent');
    assert.equal(sock.sent.length, 1);
  } finally { await close(); }
});

test('hardening: auth-state DB errors propagate; clear invalidates queued writes', async () => {
  const { base, close, db } = await boot();
  try {
    const a = await register(base, 'authstate@test.com');
    const def = (await fetch(`${base}/api/sessions`, { headers: auth(a.token) })
      .then((r) => r.json())).sessions[0];
    const store = new AuthStateStore(db as any, 'test-secret-1234567890-abcdefghij');
    const loaded = await store.load(a.tenant.id, def.id);
    loaded.state.creds.registered = true;
    await loaded.saveCreds();
    await loaded.flush();
    assert.equal(await store.hasStoredSession(a.tenant.id, def.id), true);

    // A DB outage must not read as "no session" (load would invent fresh
    // creds and overwrite the registered ones on save).
    const brokenDb: any = {
      get: async () => { throw new Error('db down'); },
      all: async () => { throw new Error('db down'); },
      run: async () => { throw new Error('db down'); },
      transaction: async () => { throw new Error('db down'); },
    };
    const broken = new AuthStateStore(brokenDb, 'test-secret-1234567890-abcdefghij');
    await assert.rejects(() => broken.hasStoredSession(a.tenant.id, def.id), /db down/);
    await assert.rejects(() => broken.load(a.tenant.id, def.id), /db down/);

    // Writes queued before clear() must not resurrect cleared creds.
    const pending = loaded.saveCreds();
    await store.clear(a.tenant.id, def.id);
    await pending;
    await loaded.flush();
    assert.equal(await store.hasStoredSession(a.tenant.id, def.id), false);
    const rows = await db.all(
      'SELECT key_id FROM whatsapp_auth WHERE tenant_id = ? AND session_id = ?',
      a.tenant.id, def.id,
    );
    assert.equal(rows.length, 0);
  } finally { await close(); }
});

test('disconnect 440 replaced / 403 forbidden: no auto-reconnect fight', async () => {
  const { base, close, sockets } = await boot();
  try {
    const a = await register(base, 'conflict@test.com');
    const def = (await fetch(`${base}/api/sessions`, { headers: auth(a.token) })
      .then((r) => r.json())).sessions[0];
    const sock = await connectAndOpen(base, a.token, def.id, sockets);
    const before = sockets.length;
    // Another instance opened the same session (deploy overlap).
    sock.ev.emit('connection.update', {
      connection: 'close',
      lastDisconnect: { error: { output: { statusCode: 440 } } },
    });
    // First reconnect backoff is 3s; wait past it and assert no new socket.
    await new Promise((r) => setTimeout(r, 3600));
    assert.equal(sockets.length, before, '440 must not auto-reconnect');
    const list = await fetch(`${base}/api/sessions`, { headers: auth(a.token) }).then((r) => r.json());
    assert.equal(list.sessions[0].status, 'closed');
  } finally { await close(); }
});

test('qrLink: same-phone wa.me link exposed only while QR valid, cleared, never logged', async () => {
  const { qrLinkFromQr } = await import('../src/modules/sessions/session-manager.js');
  const fakeLink = 'https://wa.me/settings/linked_devices#2@FAKEtestPayload,FAKE,FAKE,FAKE,1';
  assert.equal(qrLinkFromQr(fakeLink), fakeLink);
  assert.equal(qrLinkFromQr('qr-919000000001'), null);
  assert.equal(qrLinkFromQr('https://wa.me/settings/linked_devices'), null);
  assert.equal(qrLinkFromQr('https://evil.example/settings/linked_devices#x'), null);
  assert.equal(qrLinkFromQr(undefined), null);

  const { base, close, sockets } = await boot();
  const logged: string[] = [];
  const origWarn = console.warn; const origLog = console.log; const origError = console.error;
  console.warn = (...a: any[]) => { logged.push(a.map(String).join(' ')); };
  console.log = (...a: any[]) => { logged.push(a.map(String).join(' ')); };
  console.error = (...a: any[]) => { logged.push(a.map(String).join(' ')); };
  const realNow = Date.now;
  try {
    const a = await register(base, 'qrlink@test.com');
    let res = await fetch(`${base}/api/sessions/connect`, {
      method: 'POST', headers: auth(a.token), body: '{}',
    });
    assert.equal(res.status, 200);
    const sock = sockets[sockets.length - 1];
    // Mock emits a non-URL qr payload: qrLink must stay null.
    const qrSession = await waitFor(async () => {
      const s = await fetch(`${base}/api/sessions/status`, { headers: auth(a.token) })
        .then((r) => r.json());
      return s.status === 'qr' && s.qrDataUrl ? s : null;
    }, 'qr status');
    assert.equal(qrSession.qrLink, null);

    // Real Baileys payload shape: full wa.me linked-devices URL.
    sock.ev.emit('connection.update', { qr: fakeLink });
    const linked = await waitFor(async () => {
      const s = await fetch(`${base}/api/sessions/status`, { headers: auth(a.token) })
        .then((r) => r.json());
      return s.qrLink === fakeLink ? s : null;
    }, 'qrLink in legacy status');
    assert.ok(linked.qrDataUrl?.startsWith('data:image/'));
    const list = await fetch(`${base}/api/sessions`, { headers: auth(a.token) }).then((r) => r.json());
    assert.equal(list.sessions.find((s: any) => s.id === linked.id)?.qrLink, fakeLink);

    // Expiry: past qrExpiresAt the link must disappear with the QR.
    Date.now = () => realNow() + 61_000;
    const expired = await fetch(`${base}/api/sessions/status`, { headers: auth(a.token) })
      .then((r) => r.json());
    assert.equal(expired.qrLink, null);
    assert.equal(expired.qrDataUrl, null);
    Date.now = realNow;

    // Open clears it immediately.
    sock.ev.emit('connection.update', { qr: fakeLink });
    await waitFor(async () => {
      const s = await fetch(`${base}/api/sessions/status`, { headers: auth(a.token) })
        .then((r) => r.json());
      return s.qrLink === fakeLink ? s : null;
    }, 'qrLink again');
    sock.ev.emit('connection.update', { connection: 'open' });
    const opened = await waitFor(async () => {
      const s = await fetch(`${base}/api/sessions/status`, { headers: auth(a.token) })
        .then((r) => r.json());
      return s.status === 'open' ? s : null;
    }, 'open status');
    assert.equal(opened.qrLink, null);
    assert.equal(opened.qrDataUrl, null);

    assert.ok(!logged.join('\n').includes(fakeLink), 'qrLink must never be logged');
    void res;
  } finally {
    Date.now = realNow;
    console.warn = origWarn; console.log = origLog; console.error = origError;
    await close();
  }
});

test('image+caption and experimental CTA button sends; validation + idempotency', async () => {
  const { base, close, sockets } = await boot();
  try {
    const cust = await register(base, 'button@test.com');
    const def = (await fetch(`${base}/api/sessions`, { headers: auth(cust.token) })
      .then((r) => r.json())).sessions[0];
    const sock = await connectAndOpen(base, cust.token, def.id, sockets);
    const send = (body: any, key?: string) => fetch(`${base}/api/send-message`, {
      method: 'POST',
      headers: { ...auth(cust.token), ...(key ? { 'idempotency-key': key } : {}) },
      body: JSON.stringify(body),
    });
    const payload = {
      to: '919999999999', text: 'Offer caption', recipientOptIn: true,
      imageUrl: 'https://8.8.8.8/offer.jpg',
      button: { text: 'Open offer', url: 'https://example.com/offer' },
    };
    let res = await send(payload, 'button-key-1');
    assert.equal(res.status, 202);
    const sentMsg = await res.json();
    await waitFor(async () => sock.sent.length >= 1, 'button send reaches socket');
    // Interactive native-flow CTA content; Baileys builds the proto +
    // <biz><interactive type="native_flow"> node from this shape.
    assert.deepEqual(sock.sent[0].content, {
      interactive: {
        body: 'Offer caption',
        header: { image: { url: 'https://8.8.8.8/offer.jpg' } },
        nativeFlow: {
          buttons: [{ type: 'cta_url', text: 'Open offer', url: 'https://example.com/offer' }],
        },
      },
    });
    assert.deepEqual(sock.sent[0].options, {}, 'options object always passed (antiban bug)');
    // Stored + exposed in messages list/detail.
    const detail = await fetch(`${base}/api/messages/${sentMsg.messageId}`, { headers: auth(cust.token) })
      .then((r) => r.json());
    assert.equal(detail.message.image_url, 'https://8.8.8.8/offer.jpg');
    assert.equal(detail.message.button_text, 'Open offer');
    assert.equal(detail.message.button_url, 'https://example.com/offer');
    // Idempotent replay same payload; different button = 409.
    res = await send(payload, 'button-key-1');
    assert.equal(res.status, 200);
    res = await send({ ...payload, button: { text: 'Other', url: 'https://example.com/offer' } }, 'button-key-1');
    assert.equal(res.status, 409);
    // Image+caption without button.
    res = await send({
      to: '919999999999', text: 'Just image', recipientOptIn: true,
      imageUrl: 'https://8.8.8.8/pic.jpg',
    });
    assert.equal(res.status, 202);
    await waitFor(async () => sock.sent.length >= 2, 'image send reaches socket');
    assert.deepEqual(sock.sent[1].content, { image: { url: 'https://8.8.8.8/pic.jpg' }, caption: 'Just image' });
    // Plain text path unchanged.
    res = await send({ to: '919999999999', text: 'plain', recipientOptIn: true });
    assert.equal(res.status, 202);
    await waitFor(async () => sock.sent.length >= 3, 'text send reaches socket');
    assert.deepEqual(sock.sent[2].content, { text: 'plain' });
    // Validation: button without url, http button url, long button text,
    // private-IP image (SSRF), http image.
    for (const bad of [
      { ...payload, button: { text: 'Open' } },
      { ...payload, button: { text: 'Open', url: 'http://example.com' } },
      { ...payload, button: { text: 'x'.repeat(21), url: 'https://example.com' } },
      { ...payload, imageUrl: 'https://127.0.0.1/secret.jpg' },
      { ...payload, imageUrl: 'https://192.168.1.1/pic.jpg' },
      { ...payload, imageUrl: 'http://8.8.8.8/pic.jpg' },
      { ...payload, imageUrl: 'not-a-url' },
    ]) {
      res = await send(bad);
      assert.equal(res.status, 400, JSON.stringify(bad));
    }
    assert.equal(sock.sent.length, 3, 'invalid sends never reach socket');
  } finally { await close(); }
});


test('all buttons + list, reply parse, STOP opt-out, START removes', async () => {
  const { base, close, sockets, db } = await boot();
  try {
    const cust = await register(base, 'allbtn@test.com');
    const other = await register(base, 'allbtn2@test.com');
    const def = (await fetch(`${base}/api/sessions`, { headers: auth(cust.token) })
      .then((r) => r.json())).sessions[0];
    const sock = await connectAndOpen(base, cust.token, def.id, sockets);
    const send = (body: any, token = cust.token) => fetch(`${base}/api/send-message`, {
      method: 'POST', headers: auth(token), body: JSON.stringify(body),
    });
    const to = '919999999999';

    // Mixed CTA trio: url + copy + call.
    let res = await send({
      to, text: 'Pick one', recipientOptIn: true, stopAutoReply: false,
      buttons: [
        { type: 'url', text: 'Open', url: 'https://example.com' },
        { type: 'copy', text: 'Copy code', copyCode: 'SAVE10' },
        { type: 'call', text: 'Call us', phone: '919888888888' },
      ],
    });
    assert.equal(res.status, 202, await res.clone().text());
    const trio = await res.json();
    await waitFor(async () => sock.sent.length >= 1, 'cta trio sent');
    assert.deepEqual(sock.sent[0].content.interactive.nativeFlow.buttons, [
      { type: 'cta_url', text: 'Open', url: 'https://example.com' },
      { type: 'cta_copy', text: 'Copy code', code: 'SAVE10' },
      { type: 'cta_call', text: 'Call us', phoneNumber: '919888888888' },
    ]);
    const trioDetail = await fetch(`${base}/api/messages/${trio.messageId}`,
      { headers: auth(cust.token) }).then((r) => r.json());
    assert.equal(trioDetail.message.buttons.length, 3);
    assert.equal(trioDetail.message.list, null);

    // Reply buttons Yes + Stop.
    res = await send({
      to, text: 'Continue?', recipientOptIn: true, stopAutoReply: false,
      buttons: [
        { type: 'reply', text: 'Yes', id: 'YES' },
        { type: 'reply', text: 'Stop', id: 'STOP' },
      ],
    });
    assert.equal(res.status, 202);
    await waitFor(async () => sock.sent.length >= 2, 'reply buttons sent');
    assert.deepEqual(sock.sent[1].content.interactive.nativeFlow.buttons, [
      { type: 'quick_reply', id: 'YES', text: 'Yes' },
      { type: 'quick_reply', id: 'STOP', text: 'Stop' },
    ]);

    // List message.
    res = await send({
      to, text: 'Choose size', recipientOptIn: true, stopAutoReply: false,
      list: {
        buttonText: 'Choose',
        sections: [{ title: 'Sizes', rows: [
          { id: 'size_s', title: 'Small', description: 'One person' },
          { id: 'size_l', title: 'Large' },
        ] }],
      },
    });
    assert.equal(res.status, 202, await res.clone().text());
    await waitFor(async () => sock.sent.length >= 3, 'list sent');
    assert.equal(sock.sent[2].content.interactive.nativeFlow.buttons[0].type, 'single_select');
    assert.equal(
      sock.sent[2].content.interactive.nativeFlow.buttons[0].sections[0].rows[0].id, 'size_s');

    // Validation: mix reply+cta, >3, button+buttons, list+buttons,
    // dup reply ids, bad call phone, http url in buttons.
    for (const bad of [
      { buttons: [{ type: 'reply', text: 'Yes', id: 'YES' },
                  { type: 'url', text: 'Open', url: 'https://example.com' }] },
      { buttons: [1, 2, 3, 4].map((n) => ({ type: 'reply', text: `B${n}`, id: `b${n}` })) },
      { button: { text: 'Open', url: 'https://example.com' },
        buttons: [{ type: 'reply', text: 'Yes', id: 'YES' }] },
      { list: { buttonText: 'Choose', sections: [{ rows: [{ id: 'a', title: 'A' }] }] },
        buttons: [{ type: 'reply', text: 'Yes', id: 'YES' }] },
      { buttons: [{ type: 'reply', text: 'Yes', id: 'YES' },
                  { type: 'reply', text: 'Again', id: 'YES' }] },
      { buttons: [{ type: 'call', text: 'Call', phone: '123' }] },
      { buttons: [{ type: 'url', text: 'Open', url: 'http://example.com' }] },
      { buttons: [{ type: 'copy', text: 'Copy' }] },
    ]) {
      res = await send({ to, text: 'x', recipientOptIn: true, ...bad });
      assert.equal(res.status, 400, JSON.stringify(bad));
    }
    assert.equal(sock.sent.length, 3, 'invalid button sends never reach socket');

    // Incoming STOP button tap -> opt-out; webhook parse covered by
    // payload shape via db + blocked send.
    sock.ev.emit('messages.upsert', {
      messages: [{
        key: { remoteJid: `${to}@s.whatsapp.net`, id: 'IN-STOP', fromMe: false },
        message: {
          interactiveResponseMessage: {
            body: { text: 'Stop' },
            nativeFlowResponseMessage: {
              name: 'quick_reply', paramsJson: JSON.stringify({ id: 'STOP', display_text: 'Stop' }),
            },
          },
        },
      }],
    });
    await waitFor(async () => {
      const rows = await db.all('SELECT * FROM opt_outs WHERE tenant_id = ?', cust.tenant.id);
      return rows.length ? rows : null;
    }, 'opt-out recorded');
    res = await send({ to, text: 'again', recipientOptIn: true });
    assert.equal(res.status, 403, 'send to opted-out blocked');
    assert.equal(sock.sent.length, 3);

    // Opt-out API + tenant isolation.
    let list = await fetch(`${base}/api/opt-outs`, { headers: auth(cust.token) }).then((r) => r.json());
    assert.equal(list.optOuts.length, 1);
    assert.equal(list.optOuts[0].phone, to);
    assert.equal(list.optOuts[0].source, 'button');
    list = await fetch(`${base}/api/opt-outs`, { headers: auth(other.token) }).then((r) => r.json());
    assert.equal(list.optOuts.length, 0, 'other tenant sees no opt-outs');
    res = await fetch(`${base}/api/opt-outs/${to}`, { method: 'DELETE', headers: auth(other.token) });
    assert.equal(res.status, 404, 'other tenant cannot delete');

    // Plain-text START removes opt-out; send works again.
    sock.ev.emit('messages.upsert', {
      messages: [{
        key: { remoteJid: `${to}@s.whatsapp.net`, id: 'IN-START', fromMe: false },
        message: { conversation: 'START' },
      }],
    });
    await waitFor(async () => {
      const rows = await db.all('SELECT * FROM opt_outs WHERE tenant_id = ?', cust.tenant.id);
      return rows.length === 0 ? true : null;
    }, 'opt-out removed by START');
    res = await send({ to, text: 'welcome back', recipientOptIn: true, stopAutoReply: false });
    assert.equal(res.status, 202);

    // Plain-text STOP + dashboard DELETE removal.
    sock.ev.emit('messages.upsert', {
      messages: [{
        key: { remoteJid: `${to}@s.whatsapp.net`, id: 'IN-STOP2', fromMe: false },
        message: { conversation: 'stop' },
      }],
    });
    await waitFor(async () => {
      const rows = await db.all('SELECT * FROM opt_outs WHERE tenant_id = ?', cust.tenant.id);
      return rows.length ? rows : null;
    }, 'text STOP opt-out');
    res = await fetch(`${base}/api/opt-outs/${to}`, { method: 'DELETE', headers: auth(cust.token) });
    assert.equal(res.status, 200);
  } finally { await close(); }
});

test('incoming reply parsing: all response shapes', async () => {
  const { parseIncomingMessage, optKeyword } = await import('../src/lib/incoming.js');
  assert.deepEqual(parseIncomingMessage({ conversation: 'hi' }),
    { text: 'hi', buttonReply: null, listReply: null });
  assert.deepEqual(parseIncomingMessage({
    interactiveResponseMessage: {
      body: { text: 'Small' },
      nativeFlowResponseMessage: { name: 'single_select', paramsJson: '{"id":"size_s"}' },
    },
  }).listReply, { id: 'size_s', title: 'Small', description: null });
  assert.deepEqual(parseIncomingMessage({
    templateButtonReplyMessage: { selectedId: 'YES', selectedDisplayText: 'Yes' },
  }).buttonReply, { id: 'YES', text: 'Yes' });
  assert.deepEqual(parseIncomingMessage({
    buttonsResponseMessage: { selectedButtonId: 'b1', selectedDisplayText: 'One' },
  }).buttonReply, { id: 'b1', text: 'One' });
  assert.deepEqual(parseIncomingMessage({
    listResponseMessage: {
      title: 'Small', description: 'One person',
      singleSelectReply: { selectedRowId: 'size_s' },
    },
  }).listReply, { id: 'size_s', title: 'Small', description: 'One person' });
  assert.equal(optKeyword('STOP'), 'stop');
  assert.equal(optKeyword('unsubscribe'), 'stop');
  assert.equal(optKeyword('JOIN'), 'start');
  assert.equal(optKeyword('please stop now'), null);
});

test('STOP/START auto-reply per-send flag + opt/status/session webhooks', async () => {
  const http = await import('node:http');
  const { base, close, sockets, db } = await boot();
  const captured: Array<{ headers: any; body: any }> = [];
  const hookServer = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      captured.push({ headers: req.headers, body: JSON.parse(raw || '{}') });
      res.writeHead(200); res.end('ok');
    });
  });
  await new Promise<void>((r) => hookServer.listen(0, '127.0.0.1', r));
  const hookUrl = `http://127.0.0.1:${(hookServer.address() as any).port}/hook`;
  const events = (name: string) => captured.filter((c) => c.body.event === name);
  try {
    const cust = await register(base, 'autoreply@test.com');
    const other = await register(base, 'autoreply2@test.com');
    const def = (await fetch(`${base}/api/sessions`, { headers: auth(cust.token) })
      .then((r) => r.json())).sessions[0];
    const sock = await connectAndOpen(base, cust.token, def.id, sockets);
    let res = await fetch(`${base}/api/tenant/webhook`, {
      method: 'PUT', headers: auth(cust.token), body: JSON.stringify({ url: hookUrl }),
    });
    assert.equal(res.status, 200);
    // session.status: connected fired on open (before webhook was set it
    // may have been dropped); emit open again after a close/open cycle
    // below. Duplicate open must not duplicate the event.
    sock.ev.emit('connection.update', { connection: 'open' });
    await new Promise((r) => setTimeout(r, 200));

    const send = (body: any) => fetch(`${base}/api/send-message`, {
      method: 'POST', headers: auth(cust.token), body: JSON.stringify(body),
    });
    const incoming = (from: string, message: any, id: string) => sock.ev.emit('messages.upsert', {
      messages: [{ key: { remoteJid: `${from}@s.whatsapp.net`, id, fromMe: false }, message }],
    });
    const stopTap = (from: string, id: string) => incoming(from, {
      interactiveResponseMessage: {
        body: { text: 'Stop' },
        nativeFlowResponseMessage: {
          name: 'quick_reply', paramsJson: JSON.stringify({ id: 'STOP', display_text: 'Stop' }),
        },
      },
    }, id);

    // Default flag ON (omitted): Yes/Stop send to A.
    const a = '919111111111';
    const { result, message } = await sendAndWaitSent(base, cust.token, {
      to: a, text: 'Continue?', recipientOptIn: true,
      buttons: [
        { type: 'reply', text: 'Yes', id: 'YES' },
        { type: 'reply', text: 'Stop', id: 'STOP' },
      ],
    });
    assert.equal(message.stop_auto_reply, 1);
    const providerId = message.provider_message_id;
    assert.ok(providerId);

    // Receipts: delivered (dup via both event kinds) then read.
    sock.ev.emit('messages.update', [{
      key: { id: providerId, remoteJid: `${a}@s.whatsapp.net`, fromMe: true },
      update: { status: 3 },
    }]);
    sock.ev.emit('message-receipt.update', [{
      key: { id: providerId, remoteJid: `${a}@s.whatsapp.net`, fromMe: true },
      receipt: { receiptTimestamp: 123 },
    }]);
    sock.ev.emit('messages.update', [{
      key: { id: providerId, remoteJid: `${a}@s.whatsapp.net`, fromMe: true },
      update: { status: 3 },
    }]);
    await waitFor(async () => events('message.status').length >= 1, 'delivered webhook');
    sock.ev.emit('messages.update', [{
      key: { id: providerId, remoteJid: `${a}@s.whatsapp.net`, fromMe: true },
      update: { status: 4 },
    }]);
    await waitFor(async () => events('message.status').length >= 2, 'read webhook');
    await new Promise((r) => setTimeout(r, 200));
    assert.deepEqual(events('message.status').map((c) => c.body.data.status),
      ['delivered', 'read'], 'receipt transitions deduped');
    assert.equal(events('message.status')[0].body.data.messageId, result.messageId);
    assert.equal(events('message.status')[0].body.data.to, a);
    assert.ok(events('message.status')[0].headers['x-gateway-signature']
      ?.startsWith('sha256='), 'signed delivery');
    const detail = await fetch(`${base}/api/messages/${result.messageId}`,
      { headers: auth(cust.token) }).then((r) => r.json());
    assert.ok(detail.message.delivered_at && detail.message.read_at);

    // STOP tap -> opt_out webhook + one auto-reply confirmation.
    const sentBefore = sock.sent.length;
    stopTap(a, 'IN-STOP-A');
    await waitFor(async () => events('opt_out').length >= 1, 'opt_out webhook');
    assert.deepEqual(events('opt_out')[0].body.data,
      { phone: a, source: 'button', sessionId: def.id, externalId: null });
    assert.equal(events('opt_out')[0].body.tenantId, cust.tenant.id);
    await waitFor(async () => sock.sent.length > sentBefore, 'stop auto-reply sent');
    const reply = sock.sent[sock.sent.length - 1];
    assert.equal(reply.jid, `${a}@s.whatsapp.net`);
    assert.match(reply.content.text, /no longer receive messages/);
    assert.deepEqual(reply.options, {}, 'antiban-safe options object');
    // System row exists but is not plan-charged.
    const sysRows = await db.all(
      'SELECT * FROM messages WHERE tenant_id = ? AND is_system = 1', cust.tenant.id);
    assert.equal(sysRows.length, 1);
    const usage = await fetch(`${base}/api/usage`, { headers: auth(cust.token) }).then((r) => r.json());
    assert.equal(usage.usedThisMonth, 1, 'auto-reply not plan-charged');

    // Repeat STOP: no second webhook, no second reply.
    stopTap(a, 'IN-STOP-A2');
    await new Promise((r) => setTimeout(r, 1800));
    assert.equal(events('opt_out').length, 1);
    assert.equal(sock.sent.length, sentBefore + 1);

    // START -> opt_in webhook + resume confirmation.
    incoming(a, { conversation: 'START' }, 'IN-START-A');
    await waitFor(async () => events('opt_in').length >= 1, 'opt_in webhook');
    assert.equal(events('opt_in')[0].body.data.source, 'text');
    await waitFor(async () => sock.sent.length > sentBefore + 1, 'start auto-reply sent');
    assert.match(sock.sent[sock.sent.length - 1].content.text, /subscribed again/);

    // Flag OFF send to B: STOP opts out, webhook fires, NO reply.
    const b = '919222222222';
    res = await send({ to: b, text: 'hi', recipientOptIn: true, stopAutoReply: false });
    assert.equal(res.status, 202);
    await waitFor(async () => sock.sent.some((x: any) => x.jid === `${b}@s.whatsapp.net`),
      'B message sent');
    const sentBeforeB = sock.sent.length;
    incoming(b, { conversation: 'STOP' }, 'IN-STOP-B');
    await waitFor(async () => events('opt_out').length >= 2, 'B opt_out webhook');
    await new Promise((r) => setTimeout(r, 1800));
    assert.equal(sock.sent.length, sentBeforeB, 'flag off = no auto-reply');

    // Custom texts via settings API; tenant isolation on settings.
    res = await fetch(`${base}/api/tenant/auto-reply`, {
      method: 'PUT', headers: auth(cust.token),
      body: JSON.stringify({ stopReplyText: 'Band kar diya. START likho phir chalu karne ke liye.' }),
    });
    assert.equal(res.status, 200);
    const mine = await fetch(`${base}/api/tenant/auto-reply`,
      { headers: auth(cust.token) }).then((r) => r.json());
    assert.match(mine.stopReplyText, /Band kar diya/);
    assert.ok(mine.defaults.stopReplyText);
    const theirs = await fetch(`${base}/api/tenant/auto-reply`,
      { headers: auth(other.token) }).then((r) => r.json());
    assert.equal(theirs.stopReplyText, null, 'other tenant settings isolated');
    const c = '919333333333';
    res = await send({ to: c, text: 'hi', recipientOptIn: true, stopAutoReply: true });
    assert.equal(res.status, 202);
    await waitFor(async () => sock.sent.some((x: any) => x.jid === `${c}@s.whatsapp.net`),
      'C message sent');
    incoming(c, { conversation: 'STOP' }, 'IN-STOP-C');
    await waitFor(async () =>
      sock.sent.some((x: any) => /Band kar diya/.test(x.content.text ?? '')),
    'custom stop reply sent');

    // session.status transitions: disconnect -> disconnected, reconnect
    // -> connected, duplicate open deduped.
    const statusEvents = () => events('session.status').map((x) => x.body.data.status);
    res = await fetch(`${base}/api/sessions/${def.id}/disconnect`, {
      method: 'POST', headers: auth(cust.token), body: JSON.stringify({ logout: false }),
    });
    assert.equal(res.status, 200);
    await waitFor(async () => statusEvents().includes('disconnected'), 'disconnected webhook');
    const sock2 = await connectAndOpen(base, cust.token, def.id, sockets);
    await waitFor(async () =>
      statusEvents().filter((x) => x === 'connected').length >= 1, 'connected webhook');
    sock2.ev.emit('connection.update', { connection: 'open' });
    await new Promise((r) => setTimeout(r, 200));
    assert.equal(statusEvents().filter((x) => x === 'connected').length, 1,
      'duplicate open deduped');
    const lastStatus = events('session.status').at(-1);
    assert.equal(lastStatus.body.data.sessionId, def.id);
    assert.ok('externalId' in lastStatus.body.data && 'phone' in lastStatus.body.data);
  } finally {
    hookServer.close();
    await close();
  }
});
