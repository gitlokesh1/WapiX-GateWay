import type { Database } from '../../db/database.js';
import { newId, nowIso, signWebhook } from '../../lib/crypto.js';
import { checkWebhookUrlResolved } from '../../lib/url-safety.js';

export class WebhookService {
  constructor(private db: Database, private nodeEnv: string = 'development') {}

  /**
   * Fire-and-forget safe: callers should not await this on the message path.
   * Retries transient failures (network, 408, 429, 5xx); other 4xx are final.
   * Redirects are refused so a public URL cannot bounce us to an internal host.
   */
  async deliver(tenantId: string, event: string, payload: unknown): Promise<void> {
    const tenant = await this.db.get(
      'SELECT webhook_url, webhook_secret, disabled FROM tenants WHERE id = ?', tenantId,
    );
    if (!tenant?.webhook_url || tenant.disabled) return;

    const deliveryId = newId();
    const record = (status: string, httpStatus: number | null, error: string | null, attempts: number) => {
      void this.db.run(
        'INSERT INTO webhook_deliveries (id, tenant_id, url, event, status, http_status, error, attempts, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
        deliveryId, tenantId, tenant.webhook_url, event, status, httpStatus, error, attempts, nowIso(),
      ).catch(() => undefined); /* DB may be closing during shutdown */
    };

    // Re-validate at delivery time (URL/DNS may have changed since it was saved).
    const check = await checkWebhookUrlResolved(tenant.webhook_url, this.nodeEnv);
    if (!check.ok) {
      record('failed', null, `Blocked unsafe webhook URL: ${check.reason}`, 0);
      return;
    }

    const body = JSON.stringify({ tenantId, event, data: payload, sentAt: nowIso() });
    let lastError = '';
    let httpStatus: number | null = null;

    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        const headers: Record<string, string> = {
          'content-type': 'application/json',
          'x-gateway-event': event,
          'x-gateway-delivery': deliveryId,
        };
        if (tenant.webhook_secret) headers['x-gateway-signature'] = signWebhook(tenant.webhook_secret, body);
        const res = await fetch(check.url, {
          method: 'POST', headers, body,
          redirect: 'error',
          signal: AbortSignal.timeout(10_000),
        });
        httpStatus = res.status;
        try { await res.body?.cancel(); } catch { /* ignore */ }
        if (res.ok) { record('delivered', httpStatus, null, attempt); return; }
        lastError = `HTTP ${res.status}`;
        const retryable = res.status === 408 || res.status === 429 || res.status >= 500;
        if (!retryable) { record('failed', httpStatus, lastError, attempt); return; }
      } catch (err: any) {
        lastError = String(err?.message ?? 'webhook failed').slice(0, 300);
      }
      if (attempt < 3) await new Promise((r) => setTimeout(r, attempt * 1000));
    }
    record('failed', httpStatus, lastError, 3);
  }
}
