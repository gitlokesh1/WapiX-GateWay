import { getLang, localizeError } from '../i18n';

const API_URL = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/$/, '')
  ?? 'http://localhost:3000';

export const TOKEN_KEY = 'wapix_token';

export interface User { id: string; email: string; role: 'customer' | 'admin' | string; created_at?: string }
export interface Tenant {
  id: string; name: string; plan_id?: string; plan?: string;
  webhook_url?: string | null; disabled?: boolean | number; created_at?: string;
}
export interface AuthResponse { token: string; user: User; tenant: Tenant }
export interface Usage { plan: string; monthlyLimit: number; usedThisMonth: number; remaining: number; sessions?: { used: number; limit: number } }
export interface Plan { id: string; name: string; monthly_message_limit: number; price_inr: number; max_sessions?: number; is_custom?: boolean | number }
export interface ApiKeyRow {
  id: string; name: string; prefix: string;
  created_at: string; last_used_at: string | null; revoked_at: string | null;
}
export interface SessionStatus {
  status: 'connecting' | 'qr' | 'open' | 'closed' | string;
  phone: string | null; qrDataUrl: string | null; qrLink: string | null; qrExpiresAt: string | null;
  antibanStats?: unknown; updatedAt?: string | null;
  hasStoredSession?: boolean; canRestart?: boolean; lastConnectedAt?: string | null;
}
export interface WaSession {
  id: string; tenantId: string; name: string | null; externalId: string | null;
  isDefault: boolean;
  status: 'connecting' | 'qr' | 'open' | 'closed' | string;
  phone: string | null; qrDataUrl: string | null; qrLink: string | null; qrExpiresAt: string | null;
  hasStoredSession: boolean; canRestart: boolean;
  lastConnectedAt: string | null; createdAt: string; updatedAt: string;
}
export interface SessionsResponse { sessions: WaSession[]; usage: { used: number; limit: number } }
export interface MessageRow {
  id: string; recipient: string; text: string; status: string;
  provider_message_id: string | null; error: string | null; attempts: number;
  created_at: string; updated_at: string;
  session_id?: string | null; session_name?: string | null; session_external_id?: string | null;
  image_url?: string | null; button_text?: string | null; button_url?: string | null;
  buttons?: OutgoingButton[] | null; list?: OutgoingList | null;
  stop_auto_reply?: number; is_system?: number;
  delivered_at?: string | null; read_at?: string | null;
}
export type OutgoingButton =
  | { type: 'url'; text: string; url: string }
  | { type: 'reply'; text: string; id: string }
  | { type: 'copy'; text: string; copyCode: string }
  | { type: 'call'; text: string; phone: string };
export interface OutgoingList {
  buttonText: string;
  sections: Array<{ title?: string; rows: Array<{ id: string; title: string; description?: string }> }>;
}
export interface OptOutRow { id: string; phone: string; source: string; created_at: string }
export interface AutoReplySettings {
  stopReplyText: string | null; startReplyText: string | null;
  defaults?: { stopReplyText: string; startReplyText: string };
}
export interface AdminStats {
  users: number; tenants: number; disabledTenants: number;
  messagesThisMonth: number; messagesTotal: number; activeSessions: number;
  tenantsByPlan: { plan: string; count: number }[];
}
export interface AdminTenant {
  id: string; name: string; plan: string; disabled: boolean; created_at: string;
  owner_email: string; owner_role: string; monthly_limit: number;
  session_status: string; session_phone: string | null; used_this_month: number;
  middleware_preset?: string | null;
  session_count?: number; connected_sessions?: number;
  custom_message_limit?: number | null; custom_max_sessions?: number | null;
}
export type MiddlewarePreset = 'conservative' | 'moderate' | 'aggressive' | 'high-volume';
export interface MiddlewareSettings {
  preset: MiddlewarePreset;
  maxPerMinute: number; maxPerHour: number; maxPerDay: number;
  autoPauseAt: 'low' | 'medium' | 'high' | 'critical';
  minDelayMs: number | null; maxDelayMs: number | null; newChatDelayMs: number | null;
  maxIdenticalMessages: number | null; burstAllowance: number | null;
  warmupDays: number | null; day1Limit: number | null;
  growthFactor: number | null; groupMultiplier: number | null;
  legitimacySignals: boolean; groupOpGuard: boolean; autoRespond: boolean;
}
export interface MiddlewarePresetSummary {
  name: MiddlewarePreset; maxPerMinute: number; maxPerHour: number; maxPerDay: number;
  minDelayMs: number; maxDelayMs: number; warmupDays: number; day1Limit: number;
  autoPauseAt: string;
}
export interface MiddlewareHealthSession {
  sessionId: string; name: string | null; externalId: string | null; isDefault: boolean;
  storedStatus: string; phone: string | null;
  live: boolean; status: string; paused: boolean;
  risk: string | null; riskScore: number | null; riskReasons: string[];
  recommendation: string | null;
  warmUp: { phase: string; day: number; totalDays: number; todayLimit: number; todaySent: number } | null;
  rateLimiter: {
    lastMinute: number; lastHour: number; lastDay: number;
    limits: { perMinute: number; perHour: number; perDay: number };
  } | null;
  messagesAllowed: number | null; messagesBlocked: number | null;
}
export interface MiddlewareHealthRow {
  tenantId: string; name: string; ownerEmail: string; plan: string;
  middlewarePreset: string | null; storedStatus: string; phone: string | null;
  live: boolean; status: string; paused: boolean;
  risk: string | null; riskScore: number | null; riskReasons: string[];
  recommendation: string | null;
  warmUp: { phase: string; day: number; totalDays: number; todayLimit: number; todaySent: number } | null;
  rateLimiter: {
    lastMinute: number; lastHour: number; lastDay: number;
    limits: { perMinute: number; perHour: number; perDay: number };
  } | null;
  messagesAllowed: number | null; messagesBlocked: number | null;
  appliedConfig: { maxPerMinute: number; maxPerHour: number; maxPerDay: number; autoPauseAt: string } | null;
  sessions?: MiddlewareHealthSession[];
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) { super(message); this.status = status; }
}

async function request<T>(path: string, options: RequestInit = {}): Promise<T> {
  const token = localStorage.getItem(TOKEN_KEY);
  const headers: Record<string, string> = {
    'content-type': 'application/json',
    ...(options.headers as Record<string, string> | undefined),
  };
  if (token) headers.authorization = `Bearer ${token}`;
  let res: Response;
  try {
    res = await fetch(`${API_URL}${path}`, { ...options, headers });
  } catch (err) {
    console.error('Wapix API unreachable:', API_URL, err);
    throw new ApiError(0, localizeError('Cannot reach Wapix', getLang(), 0));
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/api/auth/')) {
      localStorage.removeItem(TOKEN_KEY);
      if (!window.location.pathname.startsWith('/login')) {
        sessionStorage.setItem('wapix_expired', '1');
        sessionStorage.setItem('wapix_from', window.location.pathname + window.location.search);
        window.location.href = '/login';
      }
    }
    if (res.status >= 500) {
      console.error('Wapix API server error:', res.status, data?.error);
      throw new ApiError(res.status, localizeError(data?.error, getLang(), res.status));
    }
    throw new ApiError(res.status, localizeError(data?.error ?? `Request failed (${res.status})`, getLang(), res.status));
  }
  return data as T;
}

const post = <T,>(path: string, body?: unknown) =>
  request<T>(path, { method: 'POST', body: JSON.stringify(body ?? {}) });

export const api = {
  register: (email: string, password: string, businessName: string) =>
    post<AuthResponse>('/api/auth/register', { email, password, businessName }),
  login: (email: string, password: string) =>
    post<AuthResponse>('/api/auth/login', { email, password }),
  me: () => request<{ user: User; tenant: Tenant }>('/api/auth/me'),
  plans: () => request<{ plans: Plan[] }>('/api/plans'),
  usage: () => request<Usage>('/api/usage'),

  sessionStatus: () => request<SessionStatus>('/api/sessions/status'),
  sessionConnect: () => post<SessionStatus>('/api/sessions/connect'),
  sessionRestart: () => post<SessionStatus>('/api/sessions/restart'),
  sessionDisconnect: (logout: boolean) => post<{ ok: boolean }>('/api/sessions/disconnect', { logout }),
  sessionPairingCode: (phone: string) =>
    post<{ code: string; phone: string; status: string }>('/api/sessions/pairing-code', { phone }),

  // Multi-session (per-number) endpoints
  listSessions: () => request<SessionsResponse>('/api/sessions'),
  createSession: (name?: string, externalId?: string) =>
    post<{ session: WaSession }>('/api/sessions', {
      ...(name ? { name } : {}), ...(externalId ? { externalId } : {}),
    }),
  getSession: (id: string) => request<{ session: WaSession }>(`/api/sessions/${encodeURIComponent(id)}`),
  deleteSession: (id: string) =>
    request<{ ok: boolean }>(`/api/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  connectSession: (id: string) => post<WaSession>(`/api/sessions/${encodeURIComponent(id)}/connect`),
  pairingCodeSession: (id: string, phone: string) =>
    post<{ code: string; phone: string; status: string; sessionId: string }>(
      `/api/sessions/${encodeURIComponent(id)}/pairing-code`, { phone }),
  restartSession: (id: string) => post<WaSession>(`/api/sessions/${encodeURIComponent(id)}/restart`),
  disconnectSession: (id: string, logout: boolean) =>
    post<{ ok: boolean; status: string; sessionId: string }>(
      `/api/sessions/${encodeURIComponent(id)}/disconnect`, { logout }),

  listApiKeys: () => request<{ apiKeys: ApiKeyRow[] }>('/api/api-keys'),
  createApiKey: (name: string) =>
    post<{ id: string; name: string; prefix: string; apiKey: string; warning: string }>('/api/api-keys', { name }),
  revokeApiKey: (id: string) => request<{ ok: boolean }>(`/api/api-keys/${id}`, { method: 'DELETE' }),

  sendMessage: (
    to: string, text: string, sessionId?: string,
    extras?: { imageUrl?: string; button?: { text: string; url: string };
      buttons?: OutgoingButton[]; list?: OutgoingList; stopAutoReply?: boolean },
  ) =>
    post<{ ok: boolean; messageId: string; status: string; sessionId?: string }>('/api/send-message',
      {
        to, text, recipientOptIn: true,
        ...(sessionId ? { sessionId } : {}),
        ...(extras?.imageUrl ? { imageUrl: extras.imageUrl } : {}),
        ...(extras?.button ? { button: extras.button } : {}),
        ...(extras?.buttons?.length ? { buttons: extras.buttons } : {}),
        ...(extras?.list ? { list: extras.list } : {}),
        ...(extras?.stopAutoReply !== undefined ? { stopAutoReply: extras.stopAutoReply } : {}),
      }),
  optOuts: () => request<{ optOuts: OptOutRow[] }>('/api/opt-outs'),
  removeOptOut: (phone: string) =>
    request<{ ok: boolean }>(`/api/opt-outs/${encodeURIComponent(phone)}`, { method: 'DELETE' }),

  messages: (limit: number, offset: number, status?: string) => {
    const q = new URLSearchParams({ limit: String(limit), offset: String(offset) });
    if (status) q.set('status', status);
    return request<{ messages: MessageRow[]; pagination: { limit: number; offset: number; total: number } }>(
      `/api/messages?${q.toString()}`);
  },

  saveWebhook: (url: string, secret?: string) =>
    request<{ ok: boolean; webhookUrl: string; webhookSecret: string }>('/api/tenant/webhook', {
      method: 'PUT', body: JSON.stringify(secret ? { url, secret } : { url }),
    }),
  deleteWebhook: () => request<{ ok: boolean }>('/api/tenant/webhook', { method: 'DELETE' }),
  autoReplySettings: () => request<AutoReplySettings>('/api/tenant/auto-reply'),
  saveAutoReplySettings: (stopReplyText: string | null, startReplyText: string | null) =>
    request<{ ok: boolean } & AutoReplySettings>('/api/tenant/auto-reply', {
      method: 'PUT', body: JSON.stringify({ stopReplyText, startReplyText }),
    }),

  adminStats: () => request<AdminStats>('/api/admin/stats'),
  adminTenants: (limit: number, offset: number, search?: string) => {
    const q = new URLSearchParams({ limit: String(limit), offset: String(offset) });
    if (search) q.set('search', search);
    return request<{ tenants: AdminTenant[]; pagination: { limit: number; offset: number; total: number } }>(
      `/api/admin/tenants?${q.toString()}`);
  },
  adminSetPlan: (tenantId: string, plan: string) =>
    request<{ ok: boolean }>(`/api/admin/tenants/${tenantId}/plan`, {
      method: 'PATCH', body: JSON.stringify({ plan }),
    }),
  adminSetCustomLimits: (tenantId: string, customMessageLimit: number | null, customMaxSessions: number | null) =>
    request<{ ok: boolean }>(`/api/admin/tenants/${tenantId}/custom-limits`, {
      method: 'PATCH', body: JSON.stringify({ customMessageLimit, customMaxSessions }),
    }),
  adminSetDisabled: (tenantId: string, disabled: boolean) =>
    request<{ ok: boolean }>(`/api/admin/tenants/${tenantId}/disabled`, {
      method: 'PATCH', body: JSON.stringify({ disabled }),
    }),

  adminMiddleware: () => request<{
    settings: MiddlewareSettings; defaults: MiddlewareSettings;
    presets: MiddlewarePresetSummary[]; appliesOn: string;
  }>('/api/admin/middleware'),
  adminSaveMiddleware: (settings: MiddlewareSettings) =>
    request<{ ok: boolean; settings: MiddlewareSettings }>('/api/admin/middleware', {
      method: 'PUT', body: JSON.stringify(settings),
    }),
  adminResetMiddleware: () =>
    post<{ ok: boolean; settings: MiddlewareSettings }>('/api/admin/middleware/reset'),
  adminMiddlewareHealth: () =>
    request<{ customers: MiddlewareHealthRow[] }>('/api/admin/middleware/health'),
  adminMiddlewarePause: (tenantId: string, paused: boolean) =>
    post<{ ok: boolean; paused: boolean }>(
      `/api/admin/middleware/tenants/${tenantId}/${paused ? 'pause' : 'resume'}`),
  adminMiddlewareSessionPause: (sessionId: string, paused: boolean) =>
    post<{ ok: boolean; paused: boolean }>(
      `/api/admin/middleware/sessions/${encodeURIComponent(sessionId)}/${paused ? 'pause' : 'resume'}`),
  adminMiddlewareTenantPreset: (tenantId: string, preset: MiddlewarePreset | null) =>
    request<{ ok: boolean; middlewarePreset: string | null }>(
      `/api/admin/middleware/tenants/${tenantId}/preset`, {
        method: 'PATCH', body: JSON.stringify({ preset }),
      }),
};
