import type { DbHandle } from '../db/database.js';

/**
 * Effective plan limits for a tenant.
 *
 * Normal plans: the plan row's monthly_message_limit / max_sessions.
 * Custom plan (plans.is_custom = 1, contact-sales): per-tenant overrides
 * tenants.custom_message_limit / tenants.custom_max_sessions win when set
 * (non-NULL); otherwise the custom plan's generous base limits apply.
 * Overrides left over from a previous custom period are ignored while the
 * tenant is on a non-custom plan, so downgrading really downgrades.
 */
export interface EffectiveLimits {
  planId: string;
  isCustom: boolean;
  /** Effective monthly message limit (override applied). */
  messageLimit: number;
  /** Effective WhatsApp session limit (override applied). */
  maxSessions: number;
  /** Plan-row values before overrides. */
  planMessageLimit: number;
  planMaxSessions: number;
  customMessageLimit: number | null;
  customMaxSessions: number | null;
}

export async function getEffectiveLimits(
  db: DbHandle, tenantId: string,
): Promise<EffectiveLimits | null> {
  const row = await db.get(
    `SELECT t.plan_id, t.custom_message_limit, t.custom_max_sessions,
            p.monthly_message_limit, COALESCE(p.max_sessions, 1) AS max_sessions,
            COALESCE(p.is_custom, 0) AS is_custom
     FROM tenants t JOIN plans p ON p.id = t.plan_id
     WHERE t.id = ?`,
    tenantId,
  );
  if (!row) return null;
  const isCustom = Boolean(row.is_custom);
  // Admin API only accepts positive integers, but a hand-edited/corrupt
  // row must not produce negative limits in usage or weird gate maths.
  const clamp = (v: unknown) => Math.max(0, Math.floor(Number(v) || 0));
  const customMessageLimit = row.custom_message_limit ?? null;
  const customMaxSessions = row.custom_max_sessions ?? null;
  return {
    planId: row.plan_id,
    isCustom,
    messageLimit: clamp(isCustom && customMessageLimit !== null
      ? customMessageLimit : row.monthly_message_limit),
    maxSessions: clamp(isCustom && customMaxSessions !== null
      ? customMaxSessions : row.max_sessions),
    planMessageLimit: clamp(row.monthly_message_limit),
    planMaxSessions: clamp(row.max_sessions),
    customMessageLimit,
    customMaxSessions,
  };
}
