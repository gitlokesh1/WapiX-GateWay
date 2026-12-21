import path from 'node:path';
import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(0).max(65535).default(3000),
  JWT_SECRET: z.string().min(16).default('dev-only-change-me-secret-123456'),
  DATA_DIR: z.string().min(1).default(path.resolve('data')),
  DATABASE_PATH: z.string().optional(),
  // When set (Render production), PostgreSQL is used and users/data survive
  // restarts. Empty/unset = local SQLite file (dev/tests).
  DATABASE_URL: z.string().optional(),
  // Comma-separated allowlist. Empty = no cross-origin browser access.
  CORS_ORIGIN: z.string().default(''),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  TRUST_PROXY: z.enum(['true', 'false']).default('false'),
  // Comma-separated emails promoted to admin role on register/login.
  ADMIN_EMAILS: z.string().default(''),
  // Encrypts stored WhatsApp session credentials (AES-256-GCM) in the DB.
  // Strongly recommended in production; falls back to a JWT_SECRET-derived
  // key. Rotating it invalidates stored sessions (users pair again).
  SESSION_ENCRYPTION_KEY: z.string().optional(),
});

export type Config = z.infer<typeof schema> & { databasePath: string; databaseUrl?: string; corsOrigins: string[]; adminEmails: string[]; sessionEncryptionKey: string; sessionKeyIsFallback: boolean };

export function loadConfig(overrides: Partial<Record<string, string>> = {}): Config {
  const parsed = schema.parse({ ...process.env, ...overrides });
  const corsOrigins = parsed.CORS_ORIGIN.split(',').map((s) => s.trim()).filter(Boolean);
  const adminEmails = parsed.ADMIN_EMAILS.split(',').map((s) => s.trim().toLowerCase()).filter(Boolean);
  if (parsed.NODE_ENV === 'production') {
    if (parsed.JWT_SECRET.startsWith('dev-only') || parsed.JWT_SECRET.length < 32) {
      throw new Error('JWT_SECRET must be a strong secret of at least 32 characters in production');
    }
    if (corsOrigins.includes('*')) {
      throw new Error('CORS_ORIGIN must be an explicit allowlist in production, not *');
    }
  }
  return {
    ...parsed,
    corsOrigins,
    adminEmails,
    databasePath: parsed.DATABASE_PATH ?? path.join(parsed.DATA_DIR, 'gateway.db'),
    databaseUrl: parsed.DATABASE_URL?.trim() ? parsed.DATABASE_URL.trim() : undefined,
    sessionEncryptionKey: parsed.SESSION_ENCRYPTION_KEY?.trim() || parsed.JWT_SECRET,
    sessionKeyIsFallback: !parsed.SESSION_ENCRYPTION_KEY?.trim(),
  };
}
