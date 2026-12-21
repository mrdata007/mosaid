// 1591: the form token of the guide 2027 page (bot / mail-bomb brake, no outside service).
// GET /v1/public/guide-leads/token gives the page a short token; POST /v1/public/guide-leads must carry it (field
// `jeton`). Token = <issued ms, base36>.<16 random bytes>.<HMAC-SHA256>, the HMAC keyed by the server's PIN pepper
// (derived key, never the pepper itself) over the time, the nonce and the visitor's network (/24 for IPv4, /48 for
// IPv6: a phone that changes address inside its carrier's block keeps a valid token).
// Valid from 3 seconds (a person needs that long to fill the form) to 30 minutes after it was issued, ONCE (the
// nonce is remembered in memory until it expires; one API process serves the site). A script must make a GET, wait
// and POST from the same network for each form: this stops blind floods; a determined bot with a browser still
// passes, then the per-IP / per-network / per-e-mail limits and the daily Brevo cap hold. Stronger option if abuse
// appears: Cloudflare Turnstile (a third-party service: Ali's decision).
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { isIPv4, isIPv6 } from 'node:net';

export const TOKEN_MIN_AGE_MS = 3_000;
export const TOKEN_MAX_AGE_MS = 30 * 60_000;

export type TokenCheck = 'ok' | 'missing' | 'bad' | 'early' | 'expired' | 'used';

/** The visitor's network: IPv4 /24 ("a.b.c"), IPv6 /48 (first three groups), IPv4-mapped IPv6 as IPv4. */
export function networkOf(ip: string): string {
  const v = ip.trim().toLowerCase().replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/, '');
  if (isIPv4(v)) return v.split('.').slice(0, 3).join('.');
  if (isIPv6(v)) {
    const [head = '', tail = ''] = v.split('::');
    const h = head ? head.split(':') : [];
    const t = tail ? tail.split(':') : [];
    const full = v.includes('::') ? [...h, ...Array<string>(8 - h.length - t.length).fill('0'), ...t] : h;
    return full.slice(0, 3).map((g) => g.replace(/^0+(?=.)/, '')).join(':') + '::/48';
  }
  return 'unknown';
}

export interface GuideTokens {
  issue(ip: string): string;
  check(token: string | undefined, ip: string): TokenCheck;
}

export function makeGuideTokens(secret: string, now: () => number = Date.now): GuideTokens {
  const key = createHmac('sha256', secret).update('mosaid-guide-form-token-v1').digest();
  const used = new Map<string, number>();
  const sign = (ts: string, nonce: string, net: string) => createHmac('sha256', key).update(`${ts}.${nonce}.${net}`).digest('base64url');
  return {
    issue(ip) {
      const ts = now().toString(36);
      const nonce = randomBytes(16).toString('base64url');
      return `${ts}.${nonce}.${sign(ts, nonce, networkOf(ip))}`;
    },
    check(token, ip) {
      if (token === undefined || token === '') return 'missing';
      const parts = token.split('.');
      if (parts.length !== 3 || !/^[0-9a-z]{1,12}$/.test(parts[0]!) || !/^[A-Za-z0-9_-]{22}$/.test(parts[1]!) || !/^[A-Za-z0-9_-]{43}$/.test(parts[2]!)) return 'bad';
      const [ts, nonce, sig] = parts as [string, string, string];
      const want = Buffer.from(sign(ts, nonce, networkOf(ip)));
      const got = Buffer.from(sig);
      if (want.length !== got.length || !timingSafeEqual(want, got)) return 'bad';
      const t = now();
      for (const [n, exp] of used) if (exp <= t) used.delete(n);
      const age = t - parseInt(ts, 36);
      if (age < TOKEN_MIN_AGE_MS) return 'early';
      if (age > TOKEN_MAX_AGE_MS) return 'expired';
      if (used.has(nonce)) return 'used';
      used.set(nonce, parseInt(ts, 36) + TOKEN_MAX_AGE_MS);
      return 'ok';
    },
  };
}
