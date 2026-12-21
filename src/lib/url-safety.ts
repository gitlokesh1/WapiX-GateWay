import dns from 'node:dns/promises';
import net from 'node:net';

/** SSRF guard for tenant-supplied webhook URLs. */

function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return (
      a === 0 || a === 10 || a === 127 ||
      (a === 169 && b === 254) ||               // link-local + cloud metadata
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127) ||     // CGNAT
      a >= 224                                   // multicast / reserved
    );
  }
  if (net.isIPv6(ip)) {
    const lower = ip.toLowerCase();
    return lower === '::1' || lower === '::' ||
      lower.startsWith('fe8') || lower.startsWith('fe9') ||
      lower.startsWith('fea') || lower.startsWith('feb') || // fe80::/10
      lower.startsWith('fc') || lower.startsWith('fd') ||   // fc00::/7
      lower.startsWith('::ffff:127.') || lower.startsWith('::ffff:10.') ||
      lower.startsWith('::ffff:192.168.') || lower.startsWith('::ffff:169.254.');
  }
  return true; // unparseable -> treat as unsafe
}

export type UrlCheck = { ok: true; url: URL } | { ok: false; reason: string };

/** Synchronous checks (scheme, literal IP, obvious internal hostnames). */
export function checkWebhookUrl(raw: string, nodeEnv: string): UrlCheck {
  let url: URL;
  try { url = new URL(raw); } catch { return { ok: false, reason: 'Invalid webhook URL' }; }
  const isProd = nodeEnv === 'production';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && !isProd)) {
    return { ok: false, reason: isProd ? 'Webhook URL must use https' : 'Webhook URL must use http or https' };
  }
  if (url.username || url.password) return { ok: false, reason: 'Webhook URL must not contain credentials' };
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return { ok: false, reason: 'Invalid webhook URL' };
  const localNames = ['localhost', 'metadata.google.internal'];
  const isLocalName = localNames.includes(host) || host.endsWith('.local') || host.endsWith('.internal');
  if (isLocalName && isProd) return { ok: false, reason: 'Webhook URL must not point to an internal host' };
  if (net.isIP(host) && isPrivateIp(host) && isProd) {
    return { ok: false, reason: 'Webhook URL must not point to a private/internal IP' };
  }
  if (net.isIP(host) && isPrivateIp(host) && !isProd && !(host === '127.0.0.1' || host === '::1')) {
    return { ok: false, reason: 'Webhook URL must not point to a private/internal IP' };
  }
  return { ok: true, url };
}

/** Async check incl. DNS resolution (best-effort anti-rebinding at set/deliver time). */
export async function checkWebhookUrlResolved(raw: string, nodeEnv: string): Promise<UrlCheck> {
  const base = checkWebhookUrl(raw, nodeEnv);
  if (!base.ok) return base;
  const host = base.url.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (net.isIP(host) || host === 'localhost') return base;
  try {
    const records = await dns.lookup(host, { all: true, verbatim: true });
    if (nodeEnv === 'production' && records.some((r) => isPrivateIp(r.address))) {
      return { ok: false, reason: 'Webhook host resolves to a private/internal IP' };
    }
  } catch {
    if (nodeEnv === 'production') return { ok: false, reason: 'Webhook host could not be resolved' };
  }
  return base;
}
