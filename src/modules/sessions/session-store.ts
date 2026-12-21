import type { Database, DbHandle } from '../../db/database.js';
import { newId, nowIso } from '../../lib/crypto.js';

/** One row of the sessions table (a tenant can have many). */
export interface SessionRow {
  id: string;
  tenant_id: string;
  name: string;
  external_id: string | null;
  is_default: number;
  status: string;
  phone: string | null;
  created_at: string;
  updated_at: string;
  last_connected_at: string | null;
}

export const SESSION_ROW_COLUMNS =
  'id, tenant_id, name, external_id, is_default, status, phone, created_at, updated_at, last_connected_at';

export async function listSessionRows(db: DbHandle, tenantId: string): Promise<SessionRow[]> {
  // Default first, then oldest first — stable order for dashboard + API.
  return db.all(
    `SELECT ${SESSION_ROW_COLUMNS} FROM sessions
     WHERE tenant_id = ? ORDER BY is_default DESC, created_at, id`,
    tenantId,
  );
}

export async function getSessionRow(
  db: DbHandle, tenantId: string, sessionId: string,
): Promise<SessionRow | null> {
  // Tenant-scoped: another tenant's session id looks exactly like a
  // nonexistent one (404, no existence leak).
  return (await db.get(
    `SELECT ${SESSION_ROW_COLUMNS} FROM sessions WHERE id = ? AND tenant_id = ?`,
    sessionId, tenantId,
  )) ?? null;
}

export async function getSessionRowByExternalId(
  db: DbHandle, tenantId: string, externalId: string,
): Promise<SessionRow | null> {
  return (await db.get(
    `SELECT ${SESSION_ROW_COLUMNS} FROM sessions
     WHERE tenant_id = ? AND external_id = ?
     ORDER BY is_default DESC, created_at, id LIMIT 1`,
    tenantId, externalId,
  )) ?? null;
}

export async function getDefaultSessionRow(
  db: DbHandle, tenantId: string,
): Promise<SessionRow | null> {
  return (await db.get(
    `SELECT ${SESSION_ROW_COLUMNS} FROM sessions
     WHERE tenant_id = ? AND is_default = 1
     ORDER BY created_at, id LIMIT 1`,
    tenantId,
  )) ?? null;
}

/**
 * The tenant's default session, creating/promoting one if needed.
 * Lazy creation is what makes legacy single-session endpoints keep working
 * for tenants that predate multi-session (and for brand-new tenants whose
 * register-time default somehow does not exist). Serialized per tenant so
 * concurrent first calls cannot create two defaults (the partial unique
 * index is the backstop).
 */
export async function ensureDefaultSessionRow(
  db: Database, tenantId: string,
): Promise<SessionRow> {
  const existing = await getDefaultSessionRow(db, tenantId);
  if (existing) return existing;
  return db.transaction(async (tx) => {
    await tx.lockKey(`sessions:${tenantId}`);
    const again = await getDefaultSessionRow(tx, tenantId);
    if (again) return again;
    const oldest = await tx.get(
      `SELECT ${SESSION_ROW_COLUMNS} FROM sessions
       WHERE tenant_id = ? ORDER BY created_at, id LIMIT 1`,
      tenantId,
    );
    if (oldest) {
      await tx.run(
        'UPDATE sessions SET is_default = 1, updated_at = ? WHERE id = ?',
        nowIso(), oldest.id,
      );
      return { ...oldest, is_default: 1 };
    }
    const now = nowIso();
    const row: SessionRow = {
      id: newId(), tenant_id: tenantId, name: 'Default', external_id: null,
      is_default: 1, status: 'closed', phone: null,
      created_at: now, updated_at: now, last_connected_at: null,
    };
    await tx.run(
      `INSERT INTO sessions
         (id, tenant_id, name, external_id, is_default, status, phone,
          created_at, updated_at, last_connected_at)
       VALUES (?,?,?,?,1,'closed',NULL,?,?,NULL)`,
      row.id, tenantId, row.name, null, now, now,
    );
    return row;
  });
}
