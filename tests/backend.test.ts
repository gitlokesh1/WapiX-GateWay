import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApp } from '../src/app.js';
import { loadConfig } from '../src/config/env.js';
import { generateApiKey, hashApiKey, hashPassword, signToken, verifyPassword, verifyToken } from '../src/lib/crypto.js';
import { checkWebhookUrl } from '../src/lib/url-safety.js';
import { normalizePhone, sendMessageSchema } from '../src/modules/messages/messages.routes.js';
import { describeSendError } from '../src/modules/sessions/session-manager.js';
import { wrapSocket } from 'baileys-antiban';
import { EventEmitter } from 'node:events';

async function boot(nodeEnv = 'test') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wg-test-'));
  const config = loadConfig({
    NODE_ENV: nodeEnv, JWT_SECRET: 'test-secret-1234567890-abcdefghij',
    DATA_DIR: dir, DATABASE_PATH: path.join(dir, 'test.db'), DATABASE_URL: '', LOG_LEVEL: 'silent',
  });
  const ctx = createApp(config);
  const server = ctx.app.listen(0);
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  const close = async () => {
    server.close();
    await ctx.shutdown().catch(() => undefined);
    fs.rmSync(dir, { recursive: true, force: true });
  };
  return { ...ctx, base, dir, close };
}

async function register(base: string, email: string) {
  const res = await fetch(`${base}/api/auth/register`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: 'password123', businessName: 'Biz' }),
  });
  assert.equal(res.status, 201);
  return res.json();
}

async function makeKey(base: string, token: string) {
  const res = await fetch(`${base}/api/api-keys`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ name: 'Main' }),
  });
  assert.equal(res.status, 201);
  return res.json();
}

test('password hashing and JWT (alg, expiry, malformed)', () => {
  const stored = hashPassword('secret123');
  assert.equal(verifyPassword('secret123', stored), true);
  assert.equal(verifyPassword('wrong', stored), false);
  assert.equal(verifyPassword('secret123', 'scrypt:bad'), false);
  assert.equal(verifyPassword('secret123', 'garbage'), false);
  const token = signToken({ sub: 'u1' }, 'test-secret-1234567890');
  assert.equal(verifyToken(token, 'test-secret-1234567890')?.sub, 'u1');
  assert.equal(verifyToken(token, 'other-secret-123456789'), null);
  const expired = signToken({ sub: 'u1' }, 'test-secret-1234567890', -10);
  assert.equal(verifyToken(expired, 'test-secret-1234567890'), null);
  // alg=none style token must be rejected
  const noneHeader = Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify({ sub: 'u1', exp: 9999999999 })).toString('base64url');
  assert.equal(verifyToken(`${noneHeader}.${body}.`, 'test-secret-1234567890'), null);
  // token without exp must be rejected even if correctly signed
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const noExpBody = Buffer.from(JSON.stringify({ sub: 'u1' })).toString('base64url');
  const sig = crypto.createHmac('sha256', 'test-secret-1234567890').update(`${header}.${noExpBody}`).digest('base64url');
  assert.equal(verifyToken(`${header}.${noExpBody}.${sig}`, 'test-secret-1234567890'), null);
});

test('api key is hashed, prefix is separate', () => {
  const { key, prefix } = generateApiKey();
  assert.ok(key.startsWith(`wg_live_${prefix}_`));
  assert.notEqual(hashApiKey(key), key);
});

test('phone normalization + opt-in required', () => {
  assert.equal(normalizePhone('+91 99999 99999'), '919999999999');
  assert.equal(normalizePhone('09999999999'), null); // no country code
  assert.equal(normalizePhone('abc123'), null);
  assert.equal(normalizePhone('12345'), null);
  assert.equal(sendMessageSchema.safeParse({ to: '+91 99999 99999', text: 'hi', recipientOptIn: true }).success, true);
  assert.equal(sendMessageSchema.safeParse({ to: '919999999999', text: 'hi' }).success, false);
  assert.equal(sendMessageSchema.safeParse({ to: '919999999999', text: 'hi', recipientOptIn: true, extra: 1 }).success, false);
});

test('webhook SSRF checks', () => {
  assert.equal(checkWebhookUrl('https://example.com/hook', 'production').ok, true);
  assert.equal(checkWebhookUrl('http://example.com/hook', 'production').ok, false);
  assert.equal(checkWebhookUrl('https://127.0.0.1/hook', 'production').ok, false);
  assert.equal(checkWebhookUrl('https://169.254.169.254/latest/meta-data', 'production').ok, false);
  assert.equal(checkWebhookUrl('https://10.0.0.5/hook', 'production').ok, false);
  assert.equal(checkWebhookUrl('https://192.168.1.1/hook', 'production').ok, false);
  assert.equal(checkWebhookUrl('https://localhost/hook', 'production').ok, false);
  assert.equal(checkWebhookUrl('https://[::1]/hook', 'production').ok, false);
  assert.equal(checkWebhookUrl('http://127.0.0.1:9999/hook', 'test').ok, true); // local dev allowed
  assert.equal(checkWebhookUrl('https://user:pass@example.com/hook', 'production').ok, false);
  // IPv4-mapped / NAT64 / 6to4 embeddings of private targets (URL parsing
  // normalizes ::ffff:127.0.0.1 to ::ffff:7f00:1, so prefix checks missed it)
  for (const url of [
    'https://[::ffff:7f00:1]/hook', 'https://[::ffff:127.0.0.1]/hook',
    'https://[::ffff:a9fe:a9fe]/hook', 'https://[64:ff9b::a9fe:a9fe]/hook',
    'https://[2002:7f00:1::]/hook', 'https://192.0.2.1/hook',
    'https://198.18.0.1/hook', 'https://localhost./hook',
    'https://[fe80::1]/hook', 'https://[fd00::1]/hook',
  ]) {
    assert.equal(checkWebhookUrl(url, 'production').ok, false, url);
  }
  assert.equal(checkWebhookUrl('https://[2606:4700:4700::1111]/hook', 'production').ok, true);
  assert.equal(checkWebhookUrl('https://8.8.8.8/hook', 'production').ok, true);
});

test('production config rejects weak secret and CORS *', () => {
  assert.throws(() => loadConfig({ NODE_ENV: 'production', JWT_SECRET: 'dev-only-change-me-secret-123456' }));
  assert.throws(() => loadConfig({ NODE_ENV: 'production', JWT_SECRET: 'x'.repeat(40), CORS_ORIGIN: '*' }));
});

test('app flow + tenant isolation / IDOR + revoke + idempotency + validation', async () => {
  const { base, close, db } = await boot();
  try {
    assert.equal((await fetch(`${base}/health`).then((r) => r.json())).ok, true);
    assert.equal((await fetch(`${base}/ready`)).status, 200);

    const a = await register(base, 'a@test.com');
    const b = await register(base, 'b@test.com');
    const keyA = await makeKey(base, a.token);
    const keyB = await makeKey(base, b.token);

    // Duplicate register -> 409; wrong login -> 401; unknown email -> 401 (same message)
    const dup = await fetch(`${base}/api/auth/register`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'A@test.com', password: 'password123' }),
    });
    assert.equal(dup.status, 409);
    for (const email of ['a@test.com', 'nobody@test.com']) {
      const bad = await fetch(`${base}/api/auth/login`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, password: 'wrong-password' }),
      });
      assert.equal(bad.status, 401);
    }

    // Usage is tenant-scoped
    const usageA = await fetch(`${base}/api/usage`, { headers: { 'x-api-key': keyA.apiKey } }).then((r) => r.json());
    assert.deepEqual([usageA.plan, usageA.monthlyLimit, usageA.usedThisMonth], ['free', 100, 0]);
    assert.equal((await fetch(`${base}/api/usage`, { headers: { 'x-api-key': 'wg_live_bad' } })).status, 401);
    assert.equal((await fetch(`${base}/api/usage`)).status, 401);
    // JWT usage + public plans must not be blocked by message-route auth
    assert.equal((await fetch(`${base}/api/usage`, { headers: { authorization: `Bearer ${a.token}` } })).status, 200);
    assert.equal((await fetch(`${base}/api/plans`)).status, 200);

    // Send without session -> 409, and idempotency replay returns same messageId
    const sendOpts = {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': keyA.apiKey, 'idempotency-key': 'order-12345' },
      body: JSON.stringify({ to: '919999999999', text: 'hello', recipientOptIn: true }),
    };
    const send1 = await fetch(`${base}/api/send-message`, sendOpts);
    assert.equal(send1.status, 409);
    const send1Body = await send1.json();
    const messageId = send1Body.details.messageId;
    assert.ok(messageId);
    const replay = await fetch(`${base}/api/send-message`, sendOpts);
    // Session still closed: either replay 200 or 409 with same id — never a duplicate row.
    const replayBody = await replay.json();
    assert.ok([200, 409].includes(replay.status));
    if (replay.status === 200) assert.equal(replayBody.messageId, messageId);
    // Same idempotency key, different payload -> 409 conflict
    const conflict = await fetch(`${base}/api/send-message`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': keyA.apiKey, 'idempotency-key': 'order-12345' },
      body: JSON.stringify({ to: '919999999999', text: 'DIFFERENT', recipientOptIn: true }),
    });
    assert.equal(conflict.status, 409);

    // IDOR: tenant B cannot read tenant A's message; A can.
    assert.equal((await fetch(`${base}/api/messages/${messageId}`, { headers: { 'x-api-key': keyB.apiKey } })).status, 404);
    assert.equal((await fetch(`${base}/api/messages/${messageId}`, { headers: { 'x-api-key': keyA.apiKey } })).status, 200);
    const listB = await fetch(`${base}/api/messages`, { headers: { 'x-api-key': keyB.apiKey } }).then((r) => r.json());
    assert.equal(listB.pagination.total, 0);
    // Pagination validation
    assert.equal((await fetch(`${base}/api/messages?limit=-5`, { headers: { 'x-api-key': keyA.apiKey } })).status, 400);
    assert.equal((await fetch(`${base}/api/messages?status=nope`, { headers: { 'x-api-key': keyA.apiKey } })).status, 400);

    // IDOR: B cannot revoke A's key; A can, then key stops working.
    assert.equal((await fetch(`${base}/api/api-keys/${keyA.id}`, {
      method: 'DELETE', headers: { authorization: `Bearer ${b.token}` },
    })).status, 404);
    assert.equal((await fetch(`${base}/api/api-keys/${keyA.id}`, {
      method: 'DELETE', headers: { authorization: `Bearer ${a.token}` },
    })).status, 200);
    assert.equal((await fetch(`${base}/api/usage`, { headers: { 'x-api-key': keyA.apiKey } })).status, 401);

    // Malformed JSON -> 400 (not 500); invalid phone -> 400
    const malformed = await fetch(`${base}/api/auth/login`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{oops',
    });
    assert.equal(malformed.status, 400);
    const badPhone = await fetch(`${base}/api/send-message`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': keyB.apiKey },
      body: JSON.stringify({ to: '123', text: 'hi', recipientOptIn: true }),
    });
    assert.equal(badPhone.status, 400);

    // Plan limit: fill tenant B's free quota, next send -> 429
    await db.run('UPDATE plans SET monthly_message_limit = 1 WHERE id = ?', 'free');
    const now = new Date().toISOString();
    await db.run(
      "INSERT INTO messages (id, tenant_id, recipient, text, status, created_at, updated_at) VALUES (?,?,?,?,'sent',?,?)",
      'quota-msg-1', b.tenant.id, '919999999999', 'x', now, now,
    );
    const overLimit = await fetch(`${base}/api/send-message`, {
      method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': keyB.apiKey },
      body: JSON.stringify({ to: '919999999999', text: 'hi', recipientOptIn: true }),
    });
    assert.equal(overLimit.status, 429);
  } finally {
    await close();
  }
});

test('webhook SSRF blocked in production mode via API', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wg-test-'));
  const config = loadConfig({
    NODE_ENV: 'production', JWT_SECRET: 'x'.repeat(40),
    DATA_DIR: dir, DATABASE_PATH: path.join(dir, 'test.db'), DATABASE_URL: '', LOG_LEVEL: 'silent',
    CORS_ORIGIN: 'https://dashboard.example.com',
  });
  const ctx = createApp(config);
  const server = ctx.app.listen(0);
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  try {
    const a = await register(base, 'prod@test.com');
    for (const url of ['https://127.0.0.1/hook', 'https://169.254.169.254/', 'http://example.com/hook']) {
      const res = await fetch(`${base}/api/tenant/webhook`, {
        method: 'PUT',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${a.token}` },
        body: JSON.stringify({ url }),
      });
      assert.equal(res.status, 400, url);
    }
  } finally {
    server.close();
    await ctx.shutdown().catch(() => undefined);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('admin panel: guard, plan change, disabled tenant blocked', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wg-admin-test-'));
  const config = loadConfig({
    NODE_ENV: 'test', JWT_SECRET: 'test-secret-1234567890-abcdefghij',
    DATA_DIR: dir, DATABASE_PATH: path.join(dir, 'test.db'), DATABASE_URL: '', LOG_LEVEL: 'silent',
    ADMIN_EMAILS: 'admin@example.com',
  });
  const ctx = createApp(config);
  const server = ctx.app.listen(0);
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  try {
    const admin = await register(base, 'admin@example.com');
    const customer = await register(base, 'customer@example.com');
    assert.equal(admin.user.role, 'admin');
    assert.equal(customer.user.role, 'customer');

    // Non-admin is forbidden, anonymous is unauthorized.
    let res = await fetch(`${base}/api/admin/stats`, {
      headers: { authorization: `Bearer ${customer.token}` },
    });
    assert.equal(res.status, 403);
    res = await fetch(`${base}/api/admin/stats`);
    assert.equal(res.status, 401);

    // Admin can see stats + tenants.
    res = await fetch(`${base}/api/admin/stats`, {
      headers: { authorization: `Bearer ${admin.token}` },
    });
    assert.equal(res.status, 200);
    const stats = await res.json();
    assert.equal(stats.tenants, 2);
    assert.equal(stats.users, 2);

    res = await fetch(`${base}/api/admin/tenants`, {
      headers: { authorization: `Bearer ${admin.token}` },
    });
    assert.equal(res.status, 200);
    const { tenants } = await res.json();
    const cust = tenants.find((t: any) => t.owner_email === 'customer@example.com');
    assert.ok(cust);
    assert.equal(cust.plan, 'free');
    assert.equal(cust.disabled, false);

    // Admin changes plan; customer usage reflects it.
    res = await fetch(`${base}/api/admin/tenants/${cust.id}/plan`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${admin.token}` },
      body: JSON.stringify({ plan: 'basic' }),
    });
    assert.equal(res.status, 200);
    res = await fetch(`${base}/api/usage`, {
      headers: { authorization: `Bearer ${customer.token}` },
    });
    assert.equal((await res.json()).monthlyLimit, 5000);

    // Unknown plan rejected.
    res = await fetch(`${base}/api/admin/tenants/${cust.id}/plan`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${admin.token}` },
      body: JSON.stringify({ plan: 'nope' }),
    });
    assert.equal(res.status, 400);

    // Disable customer: send + session connect are blocked with 403.
    const key = await makeKey(base, customer.token);
    res = await fetch(`${base}/api/admin/tenants/${cust.id}/disabled`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${admin.token}` },
      body: JSON.stringify({ disabled: true }),
    });
    assert.equal(res.status, 200);

    // Creating new credentials while disabled is blocked too.
    res = await fetch(`${base}/api/api-keys`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${customer.token}` },
      body: JSON.stringify({ name: 'while-disabled' }),
    });
    assert.equal(res.status, 403);
    res = await fetch(`${base}/api/send-message`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-api-key': key.apiKey },
      body: JSON.stringify({ to: '919999999999', text: 'hi', recipientOptIn: true }),
    });
    assert.equal(res.status, 403);

    res = await fetch(`${base}/api/sessions/connect`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${customer.token}` },
      body: JSON.stringify({}),
    });
    assert.equal(res.status, 403);

    // Re-enable restores normal behaviour (send now fails only for no session = 409).
    res = await fetch(`${base}/api/admin/tenants/${cust.id}/disabled`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${admin.token}` },
      body: JSON.stringify({ disabled: false }),
    });
    assert.equal(res.status, 200);
    res = await fetch(`${base}/api/send-message`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${customer.token}` },
      body: JSON.stringify({ to: '919999999999', text: 'hi', recipientOptIn: true }),
    });
    assert.equal(res.status, 409); // JWT send allowed for dashboard; no WhatsApp session
  } finally {
    server.close();
    await ctx.shutdown().catch(() => undefined);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('pairing code: validation, auth, disabled, stubbed socket, rate limit', async () => {
  const { base, close, db, sessions } = await boot();
  try {
    const a = await register(base, 'pair@test.com');
    const post = (body: unknown, token?: string) => fetch(`${base}/api/sessions/pairing-code`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    });

    // Unauthenticated -> 401; invalid phones -> 400 (no socket started)
    assert.equal((await post({ phone: '919999999999' })).status, 401);
    assert.equal((await post({ phone: '12345' }, a.token)).status, 400);
    assert.equal((await post({ phone: '09999999999' }, a.token)).status, 400); // no country code
    assert.equal((await post({ phone: 'abcdefghij' }, a.token)).status, 400);
    assert.equal((await post({ phone: '919999999999', extra: 1 }, a.token)).status, 400);

    // Stub a ready (qr-state) socket: no real WhatsApp involved.
    const tenantId = a.tenant.id;
    const defaultA = await sessions.ensureDefaultSession(tenantId);
    (sessions as any).sessions.set(defaultA.id, {
      id: defaultA.id, tenantId, name: 'Default', externalId: null, isDefault: true,
      status: 'qr', registered: false, intentionalClose: false, reconnectAttempts: 0,
      sock: { requestPairingCode: async (phone: string) => { assert.equal(phone, '919999999999'); return 'ABCD1234'; } },
    });
    let res = await post({ phone: '+91 99999 99999' }, a.token);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.code, 'ABCD-1234');
    assert.equal(body.phone, '919999999999');

    // Immediate second request -> 429 rate limit
    res = await post({ phone: '919999999999' }, a.token);
    assert.equal(res.status, 429);

    // Already connected -> 409
    const b = await register(base, 'pair2@test.com');
    const defaultB = await sessions.ensureDefaultSession(b.tenant.id);
    (sessions as any).sessions.set(defaultB.id, {
      id: defaultB.id, tenantId: b.tenant.id, name: 'Default', externalId: null, isDefault: true,
      status: 'open', registered: true, intentionalClose: false, reconnectAttempts: 0,
      sock: { requestPairingCode: async () => 'XXXX0000' },
    });
    res = await post({ phone: '919999999999' }, b.token);
    assert.equal(res.status, 409);

    // Disabled tenant -> 403
    await db.run('UPDATE tenants SET disabled = 1 WHERE id = ?', b.tenant.id);
    res = await post({ phone: '919999999999' }, b.token);
    assert.equal(res.status, 403);
  } finally { await close(); }
});

test('pairing code: not-ready socket times out cleanly (503, no hang)', async () => {
  const { base, close, sessions } = await boot();
  try {
    const a = await register(base, 'pair-timeout@test.com');
    const def = await sessions.ensureDefaultSession(a.tenant.id);
    (sessions as any).pairingWaitMs = 300;
    (sessions as any).sessions.set(def.id, {
      id: def.id, tenantId: a.tenant.id, name: 'Default', externalId: null, isDefault: true,
      status: 'connecting', registered: false, intentionalClose: false, reconnectAttempts: 0,
      sock: { requestPairingCode: async () => 'ABCD1234' },
    });
    await assert.rejects(
      () => sessions.requestPairingCode(a.tenant.id, '919999999999'),
      (err: any) => err.status === 503,
    );
  } finally { await close(); }
});

test('send regression: wrapped socket needs options object; gateway passes {} and maps cryptic errors', async () => {
  // Real middleware (npm) around a fake Baileys socket, configured as gateway does.
  const ev: any = new EventEmitter(); ev.process = undefined;
  const raw: any = {
    ev, user: { id: '919999999999:1@s.whatsapp.net' },
    sendMessage: async (jid: string, content: any, options: any) => ({ key: { id: 'MSG1', remoteJid: jid }, content, options }),
  };
  const sock: any = wrapSocket(raw, {
    preset: 'moderate', maxPerMinute: 8, maxPerHour: 200, maxPerDay: 1000,
    autoPauseAt: 'high', logging: false,
  } as any);
  try {
    // The bug: omitting per-call options throws inside the middleware.
    await assert.rejects(
      () => sock.sendMessage('918888888888@s.whatsapp.net', { text: 'hello test message' }),
      /Cannot read properties of undefined \(reading 'circuitBreaker'\)/,
    );
    // The gateway fix: always pass {} — send succeeds, text unaltered.
    const result = await sock.sendMessage('918888888888@s.whatsapp.net', { text: 'hello' }, {});
    assert.equal(result.key.id, 'MSG1');
    assert.equal(result.content.text, 'hello');
  } finally { try { sock.antiban.destroy(); } catch { /* ignore */ } }

  // Cryptic errors become a clear stored message; known errors pass through.
  assert.match(describeSendError(new Error("Cannot read properties of undefined (reading 'circuitBreaker')")), /internal error/);
  assert.equal(describeSendError(new Error('WhatsApp session is not connected')), 'WhatsApp session is not connected');
});

test('sendText passes empty options object to wrapped socket', async () => {
  const { close, sessions } = await boot();
  try {
    let seen: any[] = [];
    (sessions as any).sessions.set('session-send', {
      id: 'session-send', tenantId: 'tenant-send', name: 'Default', externalId: null, isDefault: true,
      status: 'open', intentionalClose: false, reconnectAttempts: 0,
      sock: { sendMessage: async (...args: any[]) => { seen = args; return { key: { id: 'MID9' } }; } },
    });
    const id = await sessions.sendTextViaSession('session-send', '918888888888', 'namaste');
    assert.equal(id, 'MID9');
    assert.deepEqual(seen, ['918888888888@s.whatsapp.net', { text: 'namaste' }, {}]);
  } finally { await close(); }
});

test('middleware control: defaults unchanged, CRUD validation, guard, health, pause 409', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wg-mw-test-'));
  const config = loadConfig({
    NODE_ENV: 'test', JWT_SECRET: 'test-secret-1234567890-abcdefghij',
    DATA_DIR: dir, DATABASE_PATH: path.join(dir, 'test.db'), DATABASE_URL: '', LOG_LEVEL: 'silent',
    ADMIN_EMAILS: 'admin@example.com',
  });
  const ctx = createApp(config);
  const server = ctx.app.listen(0);
  const base = `http://127.0.0.1:${(server.address() as any).port}`;
  try {
    const admin = await register(base, 'admin@example.com');
    const customer = await register(base, 'customer@example.com');
    const auth = { 'content-type': 'application/json', authorization: `Bearer ${admin.token}` };

    // Guard: customer 403, anonymous 401.
    assert.equal((await fetch(`${base}/api/admin/middleware`, {
      headers: { authorization: `Bearer ${customer.token}` },
    })).status, 403);
    assert.equal((await fetch(`${base}/api/admin/middleware`)).status, 401);
    assert.equal((await fetch(`${base}/api/admin/middleware/health`, {
      headers: { authorization: `Bearer ${customer.token}` },
    })).status, 403);

    // Defaults are exactly the pre-Middleware-Control behaviour.
    let res = await fetch(`${base}/api/admin/middleware`, { headers: auth });
    assert.equal(res.status, 200);
    const { settings, defaults, presets } = await res.json();
    assert.deepEqual(settings, defaults);
    assert.equal(settings.preset, 'moderate');
    assert.deepEqual(
      [settings.maxPerMinute, settings.maxPerHour, settings.maxPerDay, settings.autoPauseAt],
      [8, 200, 1000, 'high'],
    );
    assert.equal(settings.legitimacySignals, true);
    assert.equal(settings.groupOpGuard, true);
    assert.equal(settings.autoRespond, false);
    assert.equal(settings.minDelayMs, null); // preset value
    assert.deepEqual(presets.map((p: any) => p.name),
      ['conservative', 'moderate', 'aggressive', 'high-volume']);

    // Dangerous / invalid values rejected.
    for (const body of [
      { maxPerMinute: 61 }, { maxPerMinute: 0 }, { preset: 'turbo' },
      { autoPauseAt: 'never' }, { minDelayMs: 9000, maxDelayMs: 100 },
      { maxPerHour: 5 }, // less than maxPerMinute 8
      { legitimacySignals: 'yes' }, { unknown: 1 }, {},
    ]) {
      res = await fetch(`${base}/api/admin/middleware`, {
        method: 'PATCH', headers: auth, body: JSON.stringify(body),
      });
      assert.equal(res.status, 400, JSON.stringify(body));
    }

    // PATCH merges and persists; PUT replaces; reset restores defaults.
    res = await fetch(`${base}/api/admin/middleware`, {
      method: 'PATCH', headers: auth,
      body: JSON.stringify({ preset: 'conservative', legitimacySignals: false, minDelayMs: 3000 }),
    });
    assert.equal(res.status, 200);
    let saved = (await res.json()).settings;
    assert.equal(saved.preset, 'conservative');
    assert.equal(saved.legitimacySignals, false);
    assert.equal(saved.minDelayMs, 3000);
    assert.equal(saved.maxPerMinute, 8); // untouched field kept

    res = await fetch(`${base}/api/admin/middleware/reset`, { method: 'POST', headers: auth, body: '{}' });
    assert.equal(res.status, 200);
    saved = (await res.json()).settings;
    assert.deepEqual(saved, defaults);

    // Health lists customers with stored status; pause without live session -> 409.
    res = await fetch(`${base}/api/admin/middleware/health`, { headers: auth });
    assert.equal(res.status, 200);
    const { customers } = await res.json();
    const cust = customers.find((c: any) => c.ownerEmail === 'customer@example.com');
    assert.ok(cust);
    assert.equal(cust.live, false);
    assert.equal(cust.risk, null);
    assert.equal(cust.middlewarePreset, null);

    for (const action of ['pause', 'resume']) {
      res = await fetch(`${base}/api/admin/middleware/tenants/${cust.tenantId}/${action}`, {
        method: 'POST', headers: auth, body: '{}',
      });
      assert.equal(res.status, 409, action);
    }
    res = await fetch(`${base}/api/admin/middleware/tenants/nope/pause`, {
      method: 'POST', headers: auth, body: '{}',
    });
    assert.equal(res.status, 404);

    // Per-tenant preset override set + clear; invalid rejected.
    res = await fetch(`${base}/api/admin/middleware/tenants/${cust.tenantId}/preset`, {
      method: 'PATCH', headers: auth, body: JSON.stringify({ preset: 'conservative' }),
    });
    assert.equal(res.status, 200);
    res = await fetch(`${base}/api/admin/middleware/tenants/${cust.tenantId}/preset`, {
      method: 'PATCH', headers: auth, body: JSON.stringify({ preset: 'turbo' }),
    });
    assert.equal(res.status, 400);
    res = await fetch(`${base}/api/admin/middleware/health`, { headers: auth });
    assert.equal(
      (await res.json()).customers.find((c: any) => c.tenantId === cust.tenantId).middlewarePreset,
      'conservative',
    );
  } finally {
    server.close();
    await ctx.shutdown().catch(() => undefined);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('middleware control: session start passes saved settings to wrapSocket; pause/resume live', async () => {
  const { buildWrapArgs, DEFAULT_MIDDLEWARE_SETTINGS } =
    await import('../src/modules/middleware/settings.js');
  const { SessionManager } = await import('../src/modules/sessions/session-manager.js');

  // Default wrap args = previous hard-coded config + default wrapOptions.
  const def = buildWrapArgs(DEFAULT_MIDDLEWARE_SETTINGS, '/tmp/antiban-state.json', false);
  assert.deepEqual(def.config, {
    preset: 'moderate', maxPerMinute: 8, maxPerHour: 200, maxPerDay: 1000,
    autoPauseAt: 'high', persist: '/tmp/antiban-state.json', logging: false,
  });
  assert.deepEqual(def.wrapOptions, {
    legitimacySignals: {}, groupOpGuard: {}, autoRespondToIncoming: false,
  });

  const { base, close, db, dir } = await boot();
  try {
    const a = await register(base, 'mw-session@test.com');
    // Save non-default global settings + per-tenant preset override.
    const { saveMiddlewareSettings } = await import('../src/modules/middleware/settings.js');
    await saveMiddlewareSettings(db, {
      ...DEFAULT_MIDDLEWARE_SETTINGS, legitimacySignals: false, minDelayMs: 3000,
    });
    await db.run('UPDATE tenants SET middleware_preset = ? WHERE id = ?', 'conservative', a.tenant.id);

    const config = loadConfig({
      NODE_ENV: 'test', JWT_SECRET: 'test-secret-1234567890-abcdefghij',
      DATA_DIR: dir, DATABASE_PATH: path.join(dir, 'test.db'), DATABASE_URL: '', LOG_LEVEL: 'silent',
    });
    let captured: any = null;
    let paused = false;
    const ev: any = new EventEmitter();
    const fakeSock: any = {
      ev, user: { id: '919999999999:1@s.whatsapp.net' },
      sendMessage: async () => ({ key: { id: 'X' } }),
      end: () => undefined,
    };
    const manager = new SessionManager(config, db, { deliver: async () => undefined } as any, 1000, {
      makeSocketFn: () => fakeSock,
      wrapSocketFn: (sock: any, cfg: any, _warm: any, wrapOptions: any) => {
        captured = { cfg, wrapOptions };
        return Object.assign(Object.create(sock), {
          antiban: {
            pause: () => { paused = true; },
            resume: () => { paused = false; },
            getStats: () => ({
              messagesAllowed: 3, messagesBlocked: 1,
              health: { risk: 'low', score: 5, reasons: [], recommendation: 'ok' },
              warmUp: { phase: 'warming', day: 2, totalDays: 10, todayLimit: 27, todaySent: 3 },
              rateLimiter: { lastMinute: 1, lastHour: 3, lastDay: 3, limits: { perMinute: 5, perHour: 100, perDay: 800 } },
            }),
            getConfig: () => ({ maxPerMinute: 5, maxPerHour: 100, maxPerDay: 800, autoPauseAt: 'medium' }),
          },
        });
      },
    });
    try {
      await manager.start(a.tenant.id);
      // Tenant preset wins for preset/limits; global toggle still applies;
      // global minDelayMs is dropped because tenant preset supplies delays.
      assert.equal(captured.cfg.preset, 'conservative');
      assert.deepEqual(
        [captured.cfg.maxPerMinute, captured.cfg.maxPerHour, captured.cfg.maxPerDay, captured.cfg.autoPauseAt],
        [5, 100, 800, 'medium'],
      );
      assert.equal('minDelayMs' in captured.cfg, false);
      assert.equal(captured.wrapOptions.legitimacySignals, false);
      assert.deepEqual(captured.wrapOptions.groupOpGuard, {});

      const health = manager.antibanHealth(a.tenant.id);
      assert.equal(health.live, true);
      assert.equal(health.risk, 'low');
      assert.equal(health.warmUp.day, 2);

      manager.setAntibanPaused(a.tenant.id, true);
      assert.equal(paused, true);
      assert.equal(manager.antibanHealth(a.tenant.id).paused, true);
      manager.setAntibanPaused(a.tenant.id, false);
      assert.equal(paused, false);
      assert.throws(
        () => manager.setAntibanPaused('no-such-tenant', true),
        (err: any) => err.status === 409,
      );
    } finally { await manager.shutdown(); }
  } finally { await close(); }
});

test('db auth state: encrypted round-trip of creds + signal keys, clear, wrong key', async () => {
  const { AuthStateStore, deriveSessionKey, encryptValue, decryptValue } =
    await import('../src/modules/sessions/auth-state.js');
  const { initAuthCreds } = await import('@whiskeysockets/baileys');

  // Encryption primitive: round-trip + tamper/wrong-key rejection.
  const key = deriveSessionKey('unit-test-session-secret');
  const sealed = encryptValue(key, 'tenant1', 'creds', 'hello-secret');
  assert.equal(sealed.includes('hello-secret'), false);
  assert.equal(decryptValue(key, 'tenant1', 'creds', sealed), 'hello-secret');
  assert.throws(() => decryptValue(deriveSessionKey('other-secret'), 'tenant1', 'creds', sealed));
  assert.throws(() => decryptValue(key, 'tenant2', 'creds', sealed)); // AAD binds tenant

  const { base, close, db } = await boot();
  try {
    const a = await register(base, 'auth-state@test.com');
    const store = new AuthStateStore(db, 'unit-test-session-secret');
    assert.equal(await store.hasStoredSession(a.tenant.id), false);

    const first = await store.load(a.tenant.id);
    assert.equal(first.registered, false);
    // Simulate pairing: Baileys mutates creds, then saveCreds persists.
    first.state.creds.registered = true;
    first.state.creds.me = { id: '919999999999:1@s.whatsapp.net', name: 'Biz' };
    await first.saveCreds();
    await first.state.keys.set({
      'pre-key': { 1: { public: Buffer.from([1, 2, 3]), private: Buffer.from([4, 5, 6]) } },
      session: { '919999999999.1': Buffer.from([9, 8, 7]) },
      'sender-key': { '123@g.us::919999999999.1': Buffer.from([3, 3, 3]) },
    });
    await first.flush();
    assert.equal(await store.hasStoredSession(a.tenant.id), true);

    // Stored rows are encrypted, never plaintext creds.
    const rows = await db.all('SELECT key_id, value FROM whatsapp_auth WHERE tenant_id = ?', a.tenant.id);
    assert.equal(rows.length, 4);
    for (const row of rows) assert.equal(String(row.value).startsWith('v1:'), true);

    // Fresh load (simulated server restart) restores everything, Buffers intact.
    const second = await store.load(a.tenant.id);
    assert.equal(second.registered, true);
    assert.equal(second.state.creds.me.id, '919999999999:1@s.whatsapp.net');
    assert.ok(Buffer.isBuffer(second.state.creds.noiseKey.private));
    const preKeys = await second.state.keys.get('pre-key', ['1', 'missing']);
    assert.deepEqual([...preKeys['1'].public], [1, 2, 3]);
    assert.equal(preKeys.missing, undefined);
    const sessions = await second.state.keys.get('session', ['919999999999.1']);
    assert.deepEqual([...sessions['919999999999.1']], [9, 8, 7]);
    const listed: string[] = [];
    for await (const id of second.state.keys.listIds('sender-key')) listed.push(id);
    assert.deepEqual(listed, ['123@g.us::919999999999.1']);

    // Delete via set(null), clear() keeps creds, clear(tenant) removes all.
    await second.state.keys.set({ 'pre-key': { 1: null } });
    assert.deepEqual(await second.state.keys.get('pre-key', ['1']), {});
    await second.state.keys.clear();
    assert.equal(await store.hasStoredSession(a.tenant.id), true);
    assert.deepEqual(await second.state.keys.get('session', ['919999999999.1']), {});
    await store.clear(a.tenant.id);
    assert.equal(await store.hasStoredSession(a.tenant.id), false);

    // Wrong encryption key -> stored session unreadable, treated as none.
    const third = await store.load(a.tenant.id);
    third.state.creds.registered = true;
    await third.saveCreds();
    const wrongKeyStore = new AuthStateStore(db, 'rotated-secret');
    assert.equal(await wrongKeyStore.hasStoredSession(a.tenant.id), false);
    void initAuthCreds;
  } finally { await close(); }
});

test('restart endpoint: 409 without stored session, disabled 403, status fields', async () => {
  const { base, close, db } = await boot();
  try {
    const a = await register(base, 'restart-none@test.com');
    const auth = { 'content-type': 'application/json', authorization: `Bearer ${a.token}` };

    let res = await fetch(`${base}/api/sessions/status`, { headers: auth });
    let body = await res.json();
    assert.equal(body.hasStoredSession, false);
    assert.equal(body.canRestart, false);
    assert.equal(body.lastConnectedAt, null);

    res = await fetch(`${base}/api/sessions/restart`, { method: 'POST', headers: auth, body: '{}' });
    assert.equal(res.status, 409);
    assert.match((await res.json()).error, /No saved WhatsApp session/);

    await db.run('UPDATE tenants SET disabled = 1 WHERE id = ?', a.tenant.id);
    res = await fetch(`${base}/api/sessions/restart`, { method: 'POST', headers: auth, body: '{}' });
    assert.equal(res.status, 403);
  } finally { await close(); }
});

test('session restart + boot restore use stored auth without pairing; logout clears', async () => {
  const { SessionManager } = await import('../src/modules/sessions/session-manager.js');
  const { AuthStateStore } = await import('../src/modules/sessions/auth-state.js');
  const { base, close, db, dir } = await boot();
  try {
    const a = await register(base, 'restart-ok@test.com');
    const config = loadConfig({
      NODE_ENV: 'test', JWT_SECRET: 'test-secret-1234567890-abcdefghij',
      DATA_DIR: dir, DATABASE_PATH: path.join(dir, 'test.db'), DATABASE_URL: '', LOG_LEVEL: 'silent',
    });

    // Seed a registered stored session, as if paired before a restart.
    const store = new AuthStateStore(db, config.sessionEncryptionKey);
    const defaultRow = await db.get(
      'SELECT id FROM sessions WHERE tenant_id = ? AND is_default = 1', a.tenant.id,
    );
    assert.ok(defaultRow?.id, 'register creates a default session');
    const seeded = await store.load(a.tenant.id, defaultRow.id);
    seeded.state.creds.registered = true;
    seeded.state.creds.me = { id: '919999999999:1@s.whatsapp.net', name: 'Biz' };
    await seeded.saveCreds();
    await db.run(
      "UPDATE sessions SET status = 'open', phone = ?, updated_at = ? WHERE id = ?",
      '919999999999', new Date().toISOString(), defaultRow.id,
    );

    const sockets: any[] = [];
    const makeManager = () => new SessionManager(
      config, db, { deliver: async () => undefined } as any, 1000, {
        makeSocketFn: (opts: any) => {
          const ev: any = new EventEmitter();
          const sock: any = {
            ev, auth: opts.auth, user: { id: '919999999999:1@s.whatsapp.net' },
            sendMessage: async () => ({ key: { id: 'X' } }),
            end: () => undefined, logout: async () => undefined,
          };
          sockets.push(sock);
          return sock;
        },
        wrapSocketFn: (sock: any) => sock,
      },
    );

    // Boot restore: previously-open tenant with stored creds reconnects,
    // socket receives registered creds (no QR/pairing needed).
    const manager = makeManager();
    try {
      const restored = await manager.restoreAll(2, 0);
      assert.deepEqual(restored, [defaultRow.id]); // session ids, not tenant ids
      assert.equal(sockets.length, 1);
      assert.equal(sockets[0].auth.creds.registered, true);
      sockets[0].ev.emit('connection.update', { connection: 'open' });
      await new Promise((r) => setTimeout(r, 50));
      let status = await manager.status(a.tenant.id);
      assert.equal(status.status, 'open');
      assert.equal(status.hasStoredSession, true);
      assert.equal(status.canRestart, true);
      assert.ok(status.lastConnectedAt);

      // Manual restart: old socket torn down, new socket from stored auth.
      const restarted = await manager.restart(a.tenant.id);
      assert.equal(sockets.length, 2);
      assert.equal(sockets[1].auth.creds.registered, true);
      assert.equal(restarted.canRestart, true);
      sockets[1].ev.emit('connection.update', { connection: 'open' });
      await new Promise((r) => setTimeout(r, 50));
      assert.equal((await manager.status(a.tenant.id)).status, 'open');

      // Logout clears stored auth: restart no longer possible.
      await manager.disconnect(a.tenant.id, true);
      assert.equal(await store.hasStoredSession(a.tenant.id), false);
      status = await manager.status(a.tenant.id);
      assert.equal(status.canRestart, false);
      await assert.rejects(
        () => manager.restart(a.tenant.id),
        (err: any) => err.status === 409,
      );

      // Boot restore skips tenants without stored creds / closed status.
      assert.deepEqual(await manager.restoreAll(2, 0), []);
    } finally { await manager.shutdown(); }
  } finally { await close(); }
});

test('openapi.json: public 3.1 spec, customer routes only, no admin paths', async () => {
  const { base, close } = await boot();
  try {
    const res = await fetch(`${base}/openapi.json`);
    assert.equal(res.status, 200);
    const spec = await res.json();
    assert.match(spec.openapi, /^3\.1\./);
    assert.ok(spec.paths['/api/send-message']?.post, 'send-message documented');
    assert.ok(spec.paths['/api/sessions/pairing-code']?.post, 'pairing-code documented');
    assert.ok(spec.paths['/api/tenant/webhook']?.put, 'webhook PUT documented');
    assert.equal(spec.paths['/api/tenant/webhook']?.get, undefined, 'no invented GET webhook');
    assert.ok(spec.components.securitySchemes.ApiKeyAuth, 'ApiKeyAuth scheme present');
    assert.equal(spec.components.securitySchemes.ApiKeyAuth.name, 'x-api-key');
    assert.ok(spec.components.securitySchemes.BearerAuth, 'BearerAuth scheme present');
    assert.equal(spec.components.securitySchemes.BearerAuth.scheme, 'bearer');
    for (const path of Object.keys(spec.paths)) {
      assert.equal(path.startsWith('/api/admin'), false, `admin path leaked into public spec: ${path}`);
    }
    assert.ok(spec.webhooks?.messageReceived?.post, 'incoming webhook documented');
  } finally { await close(); }
});

test('hardening: login rate limit cannot be bypassed by rotating x-api-key', async () => {
  const { base, close } = await boot();
  try {
    await register(base, 'victim@test.com');
    const statuses: number[] = [];
    for (let i = 0; i < 15; i++) {
      const res = await fetch(`${base}/api/auth/login`, {
        method: 'POST',
        // Rotating a fake API key used to mint a fresh rate-limit bucket
        // per request, defeating the 10/min credential limiter entirely.
        headers: { 'content-type': 'application/json', 'x-api-key': `fake-key-${i}` },
        body: JSON.stringify({ email: 'victim@test.com', password: 'wrong-password' }),
      });
      statuses.push(res.status);
    }
    assert.ok(statuses.includes(429), `expected a 429, got ${statuses.join(',')}`);
    assert.equal(statuses[statuses.length - 1], 429);
  } finally { await close(); }
});

test('hardening: /auth/me disabled is boolean; invalid api key does not mask valid JWT', async () => {
  const { base, close, db } = await boot();
  try {
    const a = await register(base, 'me@test.com');
    await db.run('UPDATE tenants SET disabled = 1 WHERE id = ?', a.tenant.id);
    const me = await fetch(`${base}/api/auth/me`, {
      headers: { authorization: `Bearer ${a.token}` },
    }).then((r) => r.json());
    assert.equal(me.tenant.disabled, true);
    assert.equal(typeof me.tenant.disabled, 'boolean');
    const usage = await fetch(`${base}/api/usage`, {
      headers: { authorization: `Bearer ${a.token}`, 'x-api-key': 'wg_live_stale_invalid' },
    });
    assert.equal(usage.status, 200);
  } finally { await close(); }
});
