import { Router } from 'express';
import { z } from 'zod';
import type { Config } from '../../config/env.js';
import type { Database } from '../../db/database.js';
import { DUMMY_PASSWORD_HASH, hashPassword, newId, nowIso, signToken, verifyPassword } from '../../lib/crypto.js';
import { HttpError } from '../../lib/errors.js';
import { asyncRoute, rateLimit, requireJwt } from '../../middleware/auth.js';

const emailSchema = z.string().trim().toLowerCase().email().max(254);
const registerSchema = z.object({
  email: emailSchema,
  password: z.string().min(8).max(128),
  businessName: z.string().trim().min(1).max(120).default('My Business'),
}).strict();
const loginSchema = z.object({ email: emailSchema, password: z.string().min(1).max(128) }).strict();

export function authRoutes(config: Config, db: Database) {
  const router = Router();
  // Strict limits on credential endpoints (per IP + email).
  const authLimiter = rateLimit(10, { keyBy: 'ip+email' });

  router.post('/register', authLimiter, asyncRoute(async (req, res) => {
    const parsed = registerSchema.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, 'Invalid input', parsed.error.flatten());
    const { email, password, businessName } = parsed.data;
    const userId = newId();
    const tenantId = newId();
    const passwordHash = hashPassword(password);
    const role = config.adminEmails.includes(email) ? 'admin' : 'customer';
    try {
      await db.transaction(async (tx) => {
        await tx.run('INSERT INTO users (id, email, password_hash, role, created_at) VALUES (?,?,?,?,?)',
          userId, email, passwordHash, role, nowIso());
        await tx.run("INSERT INTO tenants (id, user_id, name, plan_id, created_at) VALUES (?,?,?,'free',?)",
          tenantId, userId, businessName, nowIso());
        // Every tenant starts with a default WhatsApp session (the legacy
        // single-session endpoints target it). Existing tenants get theirs
        // lazily on first session/send/status call.
        const now = nowIso();
        await tx.run(
          `INSERT INTO sessions
             (id, tenant_id, name, external_id, is_default, status, phone,
              created_at, updated_at, last_connected_at)
           VALUES (?,?, 'Default', NULL, 1, 'closed', NULL, ?, ?, NULL)`,
          newId(), tenantId, now, now,
        );
      });
    } catch (err: any) {
      if (err?.code === '23505' || /UNIQUE|unique/.test(err?.message ?? '')) throw new HttpError(409, 'Email already registered');
      throw err;
    }
    const token = signToken({ sub: userId, tenantId }, config.JWT_SECRET);
    res.status(201).json({ token, user: { id: userId, email, role }, tenant: { id: tenantId, name: businessName, plan: 'free' } });
  }));

  router.post('/login', authLimiter, asyncRoute(async (req, res) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, 'Invalid input');
    const user = await db.get('SELECT * FROM users WHERE email = ?', parsed.data.email);
    // Always run scrypt (dummy hash if no user) to avoid timing enumeration.
    const ok = verifyPassword(parsed.data.password, user?.password_hash ?? DUMMY_PASSWORD_HASH);
    if (!user || !ok) throw new HttpError(401, 'Wrong email or password');
    const tenant = await db.get('SELECT * FROM tenants WHERE user_id = ?', user.id);
    if (!tenant) throw new HttpError(401, 'Wrong email or password');
    let role = user.role ?? 'customer';
    if (role !== 'admin' && config.adminEmails.includes(String(user.email).toLowerCase())) {
      await db.run("UPDATE users SET role = 'admin' WHERE id = ?", user.id);
      role = 'admin';
    }
    const token = signToken({ sub: user.id, tenantId: tenant.id }, config.JWT_SECRET);
    res.json({ token, user: { id: user.id, email: user.email, role }, tenant: { id: tenant.id, name: tenant.name, plan: tenant.plan_id, disabled: Boolean(tenant.disabled) } });
  }));

  router.get('/me', requireJwt(config, db), asyncRoute(async (req, res) => {
    const user = await db.get('SELECT id, email, role, created_at FROM users WHERE id = ?', req.userId);
    const tenant = await db.get('SELECT id, name, plan_id, webhook_url, disabled, created_at FROM tenants WHERE id = ? AND user_id = ?', req.tenantId, req.userId);
    if (!user || !tenant) throw new HttpError(404, 'Account not found');
    res.json({ user, tenant: { ...tenant, disabled: Boolean(tenant.disabled) } });
  }));

  return router;
}
