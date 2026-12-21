import crypto from 'node:crypto';

const SCRYPT = { N: 16384, r: 8, p: 1, keylen: 64 } as const;

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(password, salt, SCRYPT.keylen, SCRYPT);
  return `scrypt:${SCRYPT.N}:${SCRYPT.r}:${SCRYPT.p}:${salt.toString('hex')}:${hash.toString('hex')}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  try {
    const parts = stored.split(':');
    let saltHex: string | undefined;
    let hashHex: string | undefined;
    let opts: { N: number; r: number; p: number } = { N: SCRYPT.N, r: SCRYPT.r, p: SCRYPT.p };
    if (parts.length === 6 && parts[0] === 'scrypt') {
      opts = { N: Number(parts[1]), r: Number(parts[2]), p: Number(parts[3]) };
      saltHex = parts[4]; hashHex = parts[5];
      // Reject absurd params from a tampered DB row (DoS guard).
      if (!(opts.N >= 1024 && opts.N <= 131072 && opts.r >= 1 && opts.r <= 32 && opts.p >= 1 && opts.p <= 16)) return false;
    } else if (parts.length === 3 && parts[0] === 'scrypt') {
      // Legacy format from v0.2: scrypt:<saltHex>:<hashHex> (salt was hex string)
      const candidate = crypto.scryptSync(password, parts[1], SCRYPT.keylen);
      const expected = Buffer.from(parts[2], 'hex');
      return expected.length === candidate.length && crypto.timingSafeEqual(candidate, expected);
    } else return false;
    if (!saltHex || !hashHex) return false;
    const expected = Buffer.from(hashHex, 'hex');
    if (expected.length !== SCRYPT.keylen) return false;
    const candidate = crypto.scryptSync(password, Buffer.from(saltHex, 'hex'), SCRYPT.keylen, opts);
    return crypto.timingSafeEqual(candidate, expected);
  } catch {
    return false;
  }
}

/** Precomputed dummy hash so login timing does not reveal whether email exists. */
export const DUMMY_PASSWORD_HASH = hashPassword(crypto.randomBytes(18).toString('hex'));

function b64url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url');
}

/** Minimal HS256 JWT (no extra dependency). */
export function signToken(payload: Record<string, unknown>, secret: string, ttlSeconds = 24 * 3600): string {
  const now = Math.floor(Date.now() / 1000);
  const header = b64url(JSON.stringify({ alg: 'HS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify({ ...payload, iat: now, exp: now + ttlSeconds }));
  const sig = crypto.createHmac('sha256', secret).update(`${header}.${body}`).digest('base64url');
  return `${header}.${body}.${sig}`;
}

export function verifyToken(token: string, secret: string): Record<string, any> | null {
  if (!token || token.length > 4096) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [header, body, sig] = parts;
  let headerObj: any;
  try { headerObj = JSON.parse(Buffer.from(header, 'base64url').toString('utf8')); } catch { return null; }
  if (headerObj?.alg !== 'HS256' || headerObj?.typ !== 'JWT') return null; // no alg confusion
  const expected = crypto.createHmac('sha256', secret).update(`${header}.${body}`).digest('base64url');
  if (sig.length !== expected.length || !crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected))) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    const now = Math.floor(Date.now() / 1000);
    if (typeof payload.exp !== 'number' || payload.exp <= now) return null; // exp is mandatory
    if (typeof payload.iat === 'number' && payload.iat > now + 60) return null;
    if (typeof payload.sub !== 'string' || !payload.sub) return null;
    return payload;
  } catch { return null; }
}

export function generateApiKey(): { key: string; prefix: string } {
  const prefix = crypto.randomBytes(4).toString('hex'); // 8 chars, shown in dashboard
  const secret = crypto.randomBytes(32).toString('base64url'); // 256-bit secret
  return { key: `wg_live_${prefix}_${secret}`, prefix };
}

export function hashApiKey(key: string): string {
  return crypto.createHash('sha256').update(key).digest('hex');
}

export function signWebhook(secret: string, body: string): string {
  return 'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex');
}

export function newId(): string { return crypto.randomUUID(); }
export function nowIso(): string { return new Date().toISOString(); }
