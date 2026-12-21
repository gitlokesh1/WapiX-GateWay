import { Router } from 'express';
import { z } from 'zod';
import type { Config } from '../../config/env.js';
import type { Database } from '../../db/database.js';
import { generateApiKey, hashApiKey, newId, nowIso } from '../../lib/crypto.js';
import { HttpError } from '../../lib/errors.js';
import { asyncRoute, requireJwt } from '../../middleware/auth.js';

const MAX_ACTIVE_KEYS = 10;

export function apiKeyRoutes(config: Config, db: Database) {
  const router = Router();
  router.use(requireJwt(config, db));

  router.post('/', asyncRoute(async (req, res) => {
    const parsed = z.object({ name: z.string().trim().min(1).max(80).default('Default') }).strict().safeParse(req.body ?? {});
    if (!parsed.success) throw new HttpError(400, 'Invalid input');
    const tenant = await db.get('SELECT disabled FROM tenants WHERE id = ?', req.tenantId);
    if (tenant?.disabled) throw new HttpError(403, 'This account is disabled. Contact support.');
    const { key, prefix } = generateApiKey();
    const id = newId();
    await db.transaction(async (tx) => {
      await tx.lockKey(`api-keys:${req.tenantId}`);
      const active = (await tx.get(
        'SELECT COUNT(*) AS c FROM api_keys WHERE tenant_id = ? AND revoked_at IS NULL', req.tenantId,
      )).c;
      if (active >= MAX_ACTIVE_KEYS) {
        throw new HttpError(429, `Maximum ${MAX_ACTIVE_KEYS} active API keys. Revoke an old key first.`);
      }
      await tx.run('INSERT INTO api_keys (id, tenant_id, name, prefix, key_hash, created_at) VALUES (?,?,?,?,?,?)',
        id, req.tenantId, parsed.data.name, prefix, hashApiKey(key), nowIso());
    });
    // Full key is shown only once. Only its hash is stored.
    res.status(201).json({ id, name: parsed.data.name, prefix, apiKey: key, warning: 'Save this key now, it will not be shown again' });
  }));

  router.get('/', asyncRoute(async (req, res) => {
    const keys = await db.all(
      'SELECT id, name, prefix, created_at, last_used_at, revoked_at FROM api_keys WHERE tenant_id = ? ORDER BY created_at DESC LIMIT 100',
      req.tenantId,
    );
    res.json({ apiKeys: keys });
  }));

  router.delete('/:id', asyncRoute(async (req, res) => {
    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(req.params.id)) throw new HttpError(404, 'API key not found');
    const result: any = await db.run(
      'UPDATE api_keys SET revoked_at = ? WHERE id = ? AND tenant_id = ? AND revoked_at IS NULL',
      nowIso(), req.params.id, req.tenantId,
    );
    if (!result.changes) throw new HttpError(404, 'API key not found');
    res.json({ ok: true });
  }));

  return router;
}
