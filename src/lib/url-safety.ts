import dns from 'node:dns/promises';
import net from 'node:net';

/** SSRF guard for tenant-supplied webhook URLs. */

function isPrivateIpv4(a: number, b: number, c: number): boolean {
  return (
    a === 0 || a === 10 || a === 127 ||
    (a === 169 && b === 254) ||               // link-local + cloud metadata
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && c === 0) ||      // 192.0.0.0/24 special-purpose
    (a === 192 && b === 0 && c === 2) ||      // TEST-NET-1
    (a === 192 && b === 88 && c === 99) ||    // deprecated 6to4 relay anycast
    (a === 198 && (b === 18 || b === 19)) ||  // benchmarking 198.18.0.0/15
    (a === 198 && b === 51 && c === 100) ||   // TEST-NET-2
    (a === 203 && b === 0 && c === 113) ||    // TEST-NET-3
    (a === 100 && b >= 64 && b <= 127) ||     // CGNAT
    a >= 224                                   // multicast / reserved
  );
}

/** Expand an IPv6 address to its 8 hextets, or null if unparseable. */
function ipv6Hextets(ip: string): number[] | null {
  let addr = ip.toLowerCase();
  // Embedded IPv4 tail (::ffff:127.0.0.1) -> two hextets. Note URL parsing
  // already normalizes this to hex form (::ffff:7f00:1), so a string-prefix
  // check for the dotted form never matches real webhook URLs.
  const v4Tail = addr.match(/(\d+\.\d+\.\d+\.\d+)$/);
  if (v4Tail) {
    const [a, b, c, d] = v4Tail[1].split('.').map(Number);
    const hi = ((a << 8) | b).toString(16);
    const lo = ((c << 8) | d).toString(16);
    addr = `${addr.slice(0, -v4Tail[1].length)}${hi}:${lo}`;
  }
  const halves = addr.split('::');
  if (halves.length > 2) return null;
  const parse = (s: string) => (s === '' ? [] : s.split(':').map((h) => parseInt(h, 16)));
  let parts: number[];
  if (halves.length === 2) {
    const left = parse(halves[0]);
    const right = parse(halves[1]);
    if (left.length + right.length > 8) return null;
    parts = [...left, ...Array(8 - left.length - right.length).fill(0), ...right];
  } else {
    parts = parse(addr);
  }
  if (parts.length !== 8 || parts.some((p) => Number.isNaN(p) || p < 0 || p > 0xffff)) return null;
  return parts;
}

function isPrivateIp(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b, c] = ip.split('.').map(Number);
    return isPrivateIpv4(a, b, c);
  }
  if (net.isIPv6(ip)) {
    const h = ipv6Hextets(ip);
    if (!h) return true;
    const embeddedV4 = (hi: number, lo: number) =>
      isPrivateIpv4(hi >> 8, hi & 0xff, lo >> 8);
    if (h.every((p) => p === 0)) return true;                        // ::
    if (h.slice(0, 7).every((p) => p === 0) && h[7] === 1) return true; // ::1
    if ((h[0] & 0xffc0) === 0xfe80) return true;                     // fe80::/10 link-local
    if ((h[0] & 0xfe00) === 0xfc00) return true;                     // fc00::/7 unique-local
    if ((h[0] & 0xff00) === 0xff00) return true;                     // ff00::/8 multicast
    if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) return true; // 100::/64 discard
    if (h[0] === 0x2001 && h[1] === 0x0db8) return true;             // documentation
    if (h[0] === 0xfec0) return true;                                // deprecated site-local
    // IPv4-mapped ::ffff:a.b.c.d (either spelling) and IPv4-compatible.
    if (h.slice(0, 5).every((p) => p === 0) && (h[5] === 0xffff || h[5] === 0)) {
      return embeddedV4(h[6], h[7]);
    }
    // NAT64 64:ff9b::/96 and 64:ff9b:1::/48 embed an IPv4 target (at
    // different offsets per prefix length) — never a legit webhook host.
    if (h[0] === 0x0064 && h[1] === 0xff9b) return true;
    // 6to4 2002::/16 embeds the IPv4 relay/target in hextets 1-2.
    if (h[0] === 0x2002) return embeddedV4(h[1], h[2]);
    return false;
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
  // Strip brackets and a trailing root dot (localhost. == localhost).
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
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
  const host = base.url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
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
