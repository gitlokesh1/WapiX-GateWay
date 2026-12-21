import { z } from 'zod';
// Ready-made middleware only: we read its preset definitions and pass
// supported config into wrapSocket(). Middleware code/defaults are untouched.
import { PRESETS } from 'baileys-antiban';
import type { Database, DbHandle } from '../../db/database.js';
import { nowIso } from '../../lib/crypto.js';

export const PRESET_NAMES = ['conservative', 'moderate', 'aggressive', 'high-volume'] as const;
export type PresetName = (typeof PRESET_NAMES)[number];
export const AUTO_PAUSE_LEVELS = ['low', 'medium', 'high', 'critical'] as const;
export type AutoPauseLevel = (typeof AUTO_PAUSE_LEVELS)[number];

/**
 * Admin-controllable middleware settings.
 * Nullable numeric fields mean "use the selected preset's value" — they are
 * simply omitted from the wrapSocket config.
 */
export interface MiddlewareSettings {
  preset: PresetName;
  maxPerMinute: number;
  maxPerHour: number;
  maxPerDay: number;
  autoPauseAt: AutoPauseLevel;
  minDelayMs: number | null;
  maxDelayMs: number | null;
  newChatDelayMs: number | null;
  maxIdenticalMessages: number | null;
  burstAllowance: number | null;
  warmupDays: number | null;
  day1Limit: number | null;
  growthFactor: number | null;
  groupMultiplier: number | null;
  /** wrapOptions.legitimacySignals — typing-galti + correction bhejta hai. */
  legitimacySignals: boolean;
  /** wrapOptions.groupOpGuard — group add/remove/create rate limit. */
  groupOpGuard: boolean;
  /** wrapOptions.autoRespondToIncoming — auto-reply suggestion bhejna. */
  autoRespond: boolean;
}

/**
 * Exactly the behaviour the gateway had before Middleware Control existed:
 * wrapSocket(raw, { preset:'moderate', maxPerMinute:8, maxPerHour:200,
 * maxPerDay:1000, autoPauseAt:'high', persist, logging }) with no
 * wrapOptions (legitimacySignals ON, groupOpGuard ON, autoRespond OFF are
 * the middleware's own defaults).
 */
export const DEFAULT_MIDDLEWARE_SETTINGS: MiddlewareSettings = {
  preset: 'moderate',
  maxPerMinute: 8,
  maxPerHour: 200,
  maxPerDay: 1000,
  autoPauseAt: 'high',
  minDelayMs: null,
  maxDelayMs: null,
  newChatDelayMs: null,
  maxIdenticalMessages: null,
  burstAllowance: null,
  warmupDays: null,
  day1Limit: null,
  growthFactor: null,
  groupMultiplier: null,
  legitimacySignals: true,
  groupOpGuard: true,
  autoRespond: false,
};

const nullableInt = (min: number, max: number) =>
  z.number().int().min(min).max(max).nullable();
const nullableNumber = (min: number, max: number) =>
  z.number().min(min).max(max).nullable();

export const middlewareSettingsSchema = z.object({
  preset: z.enum(PRESET_NAMES),
  // Bounded so an admin typo cannot turn the gateway into a spam cannon.
  maxPerMinute: z.number().int().min(1).max(60),
  maxPerHour: z.number().int().min(1).max(5000),
  maxPerDay: z.number().int().min(1).max(20000),
  autoPauseAt: z.enum(AUTO_PAUSE_LEVELS),
  minDelayMs: nullableInt(0, 60_000),
  maxDelayMs: nullableInt(0, 120_000),
  newChatDelayMs: nullableInt(0, 120_000),
  maxIdenticalMessages: nullableInt(1, 100),
  burstAllowance: nullableInt(0, 100),
  warmupDays: nullableInt(0, 30),
  day1Limit: nullableInt(1, 1000),
  growthFactor: nullableNumber(1, 5),
  groupMultiplier: nullableNumber(0.1, 2),
  legitimacySignals: z.boolean(),
  groupOpGuard: z.boolean(),
  autoRespond: z.boolean(),
}).strict().superRefine((s, ctx) => {
  if (s.minDelayMs !== null && s.maxDelayMs !== null && s.minDelayMs > s.maxDelayMs) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom, path: ['minDelayMs'],
      message: 'minDelayMs cannot be greater than maxDelayMs',
    });
  }
  if (s.maxPerHour < s.maxPerMinute) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom, path: ['maxPerHour'],
      message: 'maxPerHour cannot be less than maxPerMinute',
    });
  }
  if (s.maxPerDay < s.maxPerHour) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom, path: ['maxPerDay'],
      message: 'maxPerDay cannot be less than maxPerHour',
    });
  }
});

export const middlewareSettingsPatchSchema = middlewareSettingsSchema
  .innerType()
  .partial()
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'No settings provided' });

/** Merge stored/partial values over defaults and validate; invalid stored
 *  JSON falls back to defaults rather than breaking session start. */
export function normalizeMiddlewareSettings(value: unknown): MiddlewareSettings {
  const merged = { ...DEFAULT_MIDDLEWARE_SETTINGS, ...(value as object ?? {}) };
  const parsed = middlewareSettingsSchema.safeParse(merged);
  return parsed.success ? parsed.data : { ...DEFAULT_MIDDLEWARE_SETTINGS };
}

const SETTINGS_KEY = 'middleware';

export async function loadMiddlewareSettings(db: Database | DbHandle): Promise<MiddlewareSettings> {
  const row = await db.get('SELECT value FROM settings WHERE key = ?', SETTINGS_KEY).catch(() => null);
  if (!row?.value) return { ...DEFAULT_MIDDLEWARE_SETTINGS };
  try {
    return normalizeMiddlewareSettings(JSON.parse(row.value));
  } catch {
    return { ...DEFAULT_MIDDLEWARE_SETTINGS };
  }
}

export async function saveMiddlewareSettings(
  db: Database | DbHandle, settings: MiddlewareSettings,
): Promise<MiddlewareSettings> {
  const valid = middlewareSettingsSchema.parse(settings);
  await db.run(
    `INSERT INTO settings (key, value, updated_at) VALUES (?,?,?)
     ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`,
    SETTINGS_KEY, JSON.stringify(valid), nowIso(),
  );
  return valid;
}

/**
 * Per-tenant preset override: that customer runs the chosen preset as-is
 * (its limits/delays/warmup/autoPauseAt), while the global feature toggles
 * (legitimacySignals/groupOpGuard/autoRespond) still apply.
 */
export function effectiveSettings(
  global: MiddlewareSettings, tenantPreset: string | null | undefined,
): MiddlewareSettings {
  if (!tenantPreset || !(PRESET_NAMES as readonly string[]).includes(tenantPreset)) {
    return global;
  }
  const preset = tenantPreset as PresetName;
  const p = (PRESETS as any)[preset];
  return {
    ...global,
    preset,
    maxPerMinute: p.maxPerMinute,
    maxPerHour: p.maxPerHour,
    maxPerDay: p.maxPerDay,
    autoPauseAt: p.autoPauseAt,
    minDelayMs: null, maxDelayMs: null, newChatDelayMs: null,
    maxIdenticalMessages: null, burstAllowance: null,
    warmupDays: null, day1Limit: null, growthFactor: null, groupMultiplier: null,
  };
}

/** Build the exact wrapSocket(config, wrapOptions) arguments for settings. */
export function buildWrapArgs(
  settings: MiddlewareSettings, persistPath: string, logging: boolean,
): { config: Record<string, unknown>; wrapOptions: Record<string, unknown> } {
  const config: Record<string, unknown> = {
    preset: settings.preset,
    maxPerMinute: settings.maxPerMinute,
    maxPerHour: settings.maxPerHour,
    maxPerDay: settings.maxPerDay,
    autoPauseAt: settings.autoPauseAt,
    persist: persistPath,
    logging,
  };
  // Null = preset ka value use karo: field config mein bhejo hi mat.
  const optional = [
    'minDelayMs', 'maxDelayMs', 'newChatDelayMs', 'maxIdenticalMessages',
    'burstAllowance', 'warmupDays', 'day1Limit', 'growthFactor', 'groupMultiplier',
  ] as const;
  for (const key of optional) {
    if (settings[key] !== null) config[key] = settings[key];
  }
  return {
    config,
    wrapOptions: {
      // {} = middleware default ON (jaisa pehle tha), false = band.
      legitimacySignals: settings.legitimacySignals ? {} : false,
      groupOpGuard: settings.groupOpGuard ? {} : false,
      autoRespondToIncoming: settings.autoRespond,
    },
  };
}

/** Preset definitions summary for the admin UI (read from the middleware). */
export function presetSummaries() {
  return PRESET_NAMES.map((name) => {
    const p = (PRESETS as any)[name];
    return {
      name,
      maxPerMinute: p.maxPerMinute,
      maxPerHour: p.maxPerHour,
      maxPerDay: p.maxPerDay,
      minDelayMs: p.minDelayMs,
      maxDelayMs: p.maxDelayMs,
      newChatDelayMs: p.newChatDelayMs,
      maxIdenticalMessages: p.maxIdenticalMessages,
      burstAllowance: p.burstAllowance,
      warmupDays: p.warmupDays,
      day1Limit: p.day1Limit,
      growthFactor: p.growthFactor,
      autoPauseAt: p.autoPauseAt,
      groupMultiplier: p.groupMultiplier,
    };
  });
}
