import type { NextFunction, Request, Response } from 'express';
import crypto from 'node:crypto';
import type { Config } from '../config/env.js';
import type { Database } from '../db/database.js';
import { hashApiKey, nowIso, verifyToken } from '../lib/crypto.js';
import { HttpError } from '../lib/errors.js';

declare global {
  namespace Express {
    interface Request {
      userId?: string;
      tenantId?: string;
      apiKeyId?: string;
      userRole?: string;
      requestId?: string;
    }
  }
}

export function requestId(req: Request, res: Response, next: NextFunction) {
  const incoming = req.header('x-request-id');
  req.requestId = incoming && /^[a-zA-Z0-9_-]{1,64}$/.test(incoming) ? incoming : crypto.randomUUID();
  res.setHeader('x-request-id', req.requestId);
  next();
}

export function securityAndCors(config: Config) {
  return (req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    if (config.NODE_ENV === 'production') {
      res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    const origin = req.header('origin');
    if (origin && (config.corsOrigins.includes('*') || config.corsOrigins.includes(origin))) {
      res.setHeader('Access-Control-Allow-Origin', config.corsOrigins.includes('*') ? '*' : origin);
      res.setHeader('Vary', 'Origin');
      res.setHeader('Access-Control-Allow-Headers', 'content-type, authorization, x-api-key, idempotency-key');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      res.setHeader('Access-Control-Max-Age', '600');
    }
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  };
}

async function jwtTenant(config: Config, db: Database, req: Request): Promise<boolean> {
  const auth = req.header('authorization');
  if (!auth || !/^Bearer\s+\S+$/i.test(auth)) return false;
  const payload = verifyToken(auth.replace(/^Bearer\s+/i, ''), config.JWT_SECRET);
  if (!payload?.sub) return false;
  const tenant = await db.get('SELECT id FROM tenants WHERE user_id = ?', payload.sub);
  if (!tenant) return false;
  const user = await db.get('SELECT email, role FROM users WHERE id = ?', payload.sub);
  if (!user) return false;
  // ADMIN_EMAILS promotes existing accounts too (checked against DB email).
  let role = user.role ?? 'customer';
  if (role !== 'admin' && config.adminEmails.includes(String(user.email).toLowerCase())) {
    await db.run("UPDATE users SET role = 'admin' WHERE id = ?", payload.sub);
    role = 'admin';
  }
  req.userId = payload.sub;
  req.tenantId = tenant.id;
  req.userRole = role;
  return true;
}

async function apiKeyTenant(db: Database, req: Request): Promise<boolean> {
  const key = req.header('x-api-key');
  if (!key || key.length > 200) return false;
  const row = await db.get(
    'SELECT id, tenant_id, last_used_at FROM api_keys WHERE key_hash = ? AND revoked_at IS NULL',
    hashApiKey(key),
  );
  if (!row) return false;
  // Throttle last_used_at writes (max once per minute per key).
  if (!row.last_used_at || Date.now() - Date.parse(row.last_used_at) > 60_000) {
    await db.run('UPDATE api_keys SET last_used_at = ? WHERE id = ?', nowIso(), row.id);
  }
  req.tenantId = row.tenant_id;
  req.apiKeyId = row.id;
  return true;
}

/** Dashboard auth: Bearer JWT -> user + their tenant (tenant from DB, never from claims alone). */
export function requireJwt(config: Config, db: Database) {
  return (req: Request, _res: Response, next: NextFunction) => {
    jwtTenant(config, db, req)
      .then((ok) => (ok ? next() : next(new HttpError(401, 'Login required'))))
      .catch(next);
  };
}

/** Admin panel auth: dashboard JWT + admin role in DB (never from claims alone). */
export function requireAdmin(config: Config, db: Database) {
  return (req: Request, _res: Response, next: NextFunction) => {
    jwtTenant(config, db, req)
      .then((ok) => {
        if (!ok) return next(new HttpError(401, 'Login required'));
        if (req.userRole !== 'admin') return next(new HttpError(403, 'Admin access required'));
        next();
      })
      .catch(next);
  };
}

/** Gateway API auth: x-api-key -> tenant. Keys are stored hashed only. */
export function requireApiKey(db: Database) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.header('x-api-key')) return next(new HttpError(401, 'x-api-key header required'));
    apiKeyTenant(db, req)
      .then((ok) => (ok ? next() : next(new HttpError(401, 'Invalid API key'))))
      .catch(next);
  };
}

/** Either dashboard JWT or gateway API key; tenant always resolved server-side. */
export function requireJwtOrApiKey(config: Config, db: Database) {
  return (req: Request, _res: Response, next: NextFunction) => {
    const check = req.header('x-api-key') ? apiKeyTenant(db, req) : jwtTenant(config, db, req);
    check
      .then((ok) => (ok ? next() : next(new HttpError(401, req.header('x-api-key') ? 'Invalid API key' : 'Authentication required'))))
      .catch(next);
  };
}

/**
 * In-memory fixed-window rate limit. Buckets expire and are pruned so the
 * map cannot grow unbounded. Use Redis in multi-instance production.
 */
export function rateLimit(maxPerMinute = 120, opts: { keyBy?: 'ip' | 'ip+email' } = {}) {
  const buckets = new Map<string, { count: number; resetAt: number }>();
  let lastPrune = Date.now();
  return (req: Request, res: Response, next: NextFunction) => {
    const now = Date.now();
    if (now - lastPrune > 60_000) {
      lastPrune = now;
      for (const [k, v] of buckets) if (v.resetAt < now) buckets.delete(k);
    }
    let id = req.ip ?? 'unknown';
    const apiKey = req.header('x-api-key');
    if (apiKey) id += `:${crypto.createHash('sha256').update(apiKey).digest('hex').slice(0, 16)}`;
    if (opts.keyBy === 'ip+email') {
      const email = typeof (req.body as any)?.email === 'string' ? (req.body as any).email.toLowerCase() : '';
      id += `:${email}`;
    }
    const bucket = buckets.get(id);
    if (!bucket || bucket.resetAt < now) {
      if (buckets.size > 50_000) buckets.clear(); // hard cap against memory abuse
      buckets.set(id, { count: 1, resetAt: now + 60_000 });
      return next();
    }
    bucket.count += 1;
    if (bucket.count > maxPerMinute) {
      res.setHeader('Retry-After', String(Math.max(1, Math.ceil((bucket.resetAt - now) / 1000))));
      return next(new HttpError(429, 'Too many requests, slow down'));
    }
    next();
  };
}

export function errorHandler(err: any, req: Request, res: Response, _next: NextFunction) {
  // Body-parser errors (malformed JSON / too large) are client errors, not 500s.
  let status = err instanceof HttpError ? err.status : 500;
  let message = err instanceof HttpError ? err.message : 'Internal server error';
  if (err?.type === 'entity.parse.failed' || err instanceof SyntaxError) { status = 400; message = 'Invalid JSON body'; }
  if (err?.type === 'entity.too.large') { status = 413; message = 'Request body too large'; }
  if (status >= 500) console.error({ requestId: req.requestId, error: err?.message ?? 'unknown' });
  if (res.headersSent) return;
  res.status(status).json({
    error: message,
    ...(err instanceof HttpError && err.details ? { details: err.details } : {}),
    requestId: req.requestId,
  });
}

export function asyncRoute(fn: (req: Request, res: Response) => Promise<any>) {
  return (req: Request, res: Response, next: NextFunction) => {
    fn(req, res).catch(next);
  };
}
