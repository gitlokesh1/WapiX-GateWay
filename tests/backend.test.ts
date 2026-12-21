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
    res = await fetch(`${base}/api/admin/tenants/${cust.id}/disabled`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${admin.token}` },
      body: JSON.stringify({ disabled: true }),
    });
    assert.equal(res.status, 200);

    const key = await makeKey(base, customer.token);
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
    (sessions as any).sessions.set(tenantId, {
      tenantId, status: 'qr', registered: false, intentionalClose: false, reconnectAttempts: 0,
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
    (sessions as any).sessions.set(b.tenant.id, {
      tenantId: b.tenant.id, status: 'open', registered: true, intentionalClose: false, reconnectAttempts: 0,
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
  const { close, sessions } = await boot();
  try {
    (sessions as any).pairingWaitMs = 300;
    (sessions as any).sessions.set('tenant-x', {
      tenantId: 'tenant-x', status: 'connecting', registered: false, intentionalClose: false, reconnectAttempts: 0,
      sock: { requestPairingCode: async () => 'ABCD1234' },
    });
    await assert.rejects(
      () => sessions.requestPairingCode('tenant-x', '919999999999'),
      (err: any) => err.status === 503,
    );
  } finally { await close(); }
});
