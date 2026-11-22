// The only way the importer reaches the internet. One host (https://www.marchespublics.gov.ma), one
// request at a time, at least minIntervalMs between two, at most maxRequests a night, only inside the
// night window, the honest user agent, robots.txt obeyed (except on the notice pages when the recorded
// TGR permission override is on, see permission.ts). A redirect to another host is never
// followed; 403 / 429 / a captcha page stop the night. Never a browser disguise, never a retry from
// another address. Node's built-in fetch, injected so the tests run on a fake portal and a fake clock.
import { PORTAL_HOST, PORTAL_ORIGIN, inWindow, type ImportLimits } from './config.js';
import { portalEncoding } from './encoding.js';
import { isListPage } from './permission.js';
import { robotsAllows, type Robots } from './robots.js';

export type FetchFn = (
  url: string,
  init: { method: 'GET' | 'POST'; redirect: 'manual'; headers: Record<string, string>; body?: string; signal?: AbortSignal },
) => Promise<{
  status: number;
  headers: { get(name: string): string | null; getSetCookie?(): string[] };
  arrayBuffer(): Promise<ArrayBuffer>;
}>;

export interface Clock {
  now(): Date;
  sleep(ms: number): Promise<void>;
}

export const realClock: Clock = {
  now: () => new Date(),
  sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
};

export type StopReason = 'blocked' | 'off_host_redirect' | 'budget_reached' | 'window_ended' | 'robots_disallowed';

export type GetResult =
  | { kind: 'ok'; body: string; url: string }
  /** Not fetched: robots.txt disallows this path. */
  | { kind: 'disallowed' }
  /** The page answered something else than 200 / a redirect (404, 500, too big, timeout...). */
  | { kind: 'error'; status: number | null }
  /** Stop for the night. */
  | { kind: 'stop'; reason: StopReason };

// A challenge page: these markers on any answer; the bare word "captcha" only on a non-200 answer (a real
// notice may mention the word).
const CHALLENGE = /g-recaptcha|h-captcha|hcaptcha|cf-challenge|challenge-platform|cf_chl_/i;
const CAPTCHA = /captcha/i;
// A firewall's block page, whatever its status: these never appear on a notice.
const BLOCK_PAGE = /the requested url was rejected|your support id is|request rejected/i;
// "Access refused" words: anywhere on a non-200 answer, in the <title> of a 200 one.
const REFUSED_WORDS = /acc[eè]s\s+(refus[eé]|interdit|bloqu[eé])|access\s+denied/i;
const TITLE = /<title[^>]*>([\s\S]{0,300}?)<\/title>/i;
// A short page (a notice is long) whose visible text says "access refused" is a block page too.
const SHORT_PAGE_CHARS = 3000;
const visibleText = (body: string) =>
  body
    .replace(/<(script|style|noscript)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<[^>]*>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
export const isChallenge = (status: number, body: string): boolean => {
  if (CHALLENGE.test(body) || BLOCK_PAGE.test(body)) return true;
  if (status !== 200) return CAPTCHA.test(body) || REFUSED_WORDS.test(body);
  if (REFUSED_WORDS.test(TITLE.exec(body)?.[1] ?? '')) return true;
  const text = visibleText(body);
  return text.length < SHORT_PAGE_CHARS && REFUSED_WORDS.test(text);
};
const MAX_REDIRECTS = 3;

/** A URL on the portal from a path; anything off the host / not https -> null. */
export function portalUrl(pathOrUrl: string, base: string = PORTAL_ORIGIN): URL | null {
  let u: URL;
  try {
    u = new URL(pathOrUrl, base);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' || u.host !== PORTAL_HOST || u.username || u.password) return null;
  return u;
}

export class PoliteFetcher {
  requests = 0;
  private last: number | null = null;
  private robots: Robots | null = null;

  /** Notice pages fetched although robots.txt said no (or could not be read), under the override. */
  overridden = 0;

  constructor(
    private readonly fetchFn: FetchFn,
    private readonly clock: Clock,
    private readonly limits: ImportLimits,
    private readonly agent: string,
    /**
     * The robots.txt override (permission.ts): which paths it covers (the notice pages only) and where to
     * log each use. null = robots.txt obeyed everywhere (the default).
     */
    private readonly override: { covers: (path: string) => boolean; log: (line: string) => void; pagerForm?: boolean } | null = null,
  ) {}

  setRobots(r: Robots): void {
    this.robots = r;
  }

  allowed(path: string): boolean {
    return this.robots !== null && robotsAllows(this.robots, path);
  }

  /** One request, paced; no robots check (robots.txt itself, and the checked calls below). */
  /** The portal's session cookies (name -> value), kept for the portal only, sent back like a browser. */
  private cookies = new Map<string, string>();

  private keepCookies(h: { get(name: string): string | null; getSetCookie?(): string[] }): void {
    const list = h.getSetCookie?.() ?? (h.get('set-cookie') ? [h.get('set-cookie')!] : []);
    for (const c of list) {
      const m = /^\s*([A-Za-z0-9_.-]{1,64})=([^;\s]{0,512})/.exec(c);
      if (m && this.cookies.size < 10) this.cookies.set(m[1]!, m[2]!);
    }
  }

  private async raw(u: URL, form?: string): Promise<{ status: number; location: string | null; body: string | null; bytes?: Buffer; encoding?: string | undefined } | { stop: StopReason }> {
    if (this.requests >= this.limits.maxRequests) return { stop: 'budget_reached' };
    if (this.last !== null) {
      const wait = this.last + this.limits.minIntervalMs - this.clock.now().getTime();
      if (wait > 0) await this.clock.sleep(wait);
    }
    if (!inWindow(this.clock.now(), this.limits)) return { stop: 'window_ended' };
    this.requests++;
    this.last = this.clock.now().getTime();
    try {
      const headers: Record<string, string> = { 'User-Agent': this.agent, Accept: 'text/html,application/pdf,text/plain;q=0.9', 'Accept-Language': 'fr' };
      // The session cookie only matters to the page-turning form: kept and sent only when it is allowed.
      const cookies = this.override?.pagerForm === true;
      if (cookies && this.cookies.size > 0) headers.Cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
      if (form !== undefined) headers['Content-Type'] = 'application/x-www-form-urlencoded';
      const res = await this.fetchFn(u.toString(), {
        method: form === undefined ? 'GET' : 'POST',
        redirect: 'manual',
        headers,
        ...(form === undefined ? {} : { body: form }),
        signal: AbortSignal.timeout(this.limits.requestTimeoutMs),
      });
      if (cookies && res.status === 200) this.keepCookies(res.headers);
      const len = Number(res.headers.get('content-length') ?? '0');
      if (len > this.limits.maxPageBytes) return { status: -1, location: null, body: null };
      const buf = await res.arrayBuffer();
      if (buf.byteLength > this.limits.maxPageBytes) return { status: -1, location: null, body: null };
      const bytes = Buffer.from(buf);
      const encoding = bytes.subarray(0, 5).toString() === '%PDF-' ? undefined : portalEncoding(bytes, res.headers.get('content-type'));
      return { status: res.status, location: res.headers.get('location'), body: encoding ? new TextDecoder(encoding).decode(bytes) : '', bytes, encoding };
    } catch {
      return { status: -1, location: null, body: null };
    } finally {
      // The pause counts from the END of a request too (a slow answer is not followed at once).
      this.last = this.clock.now().getTime();
    }
  }

  /** robots.txt: the body when 200, else why not. */
  async robotsTxt(): Promise<
    { kind: 'ok'; body: string } | { kind: 'refused'; why: '403' | '429' | 'challenge' } | { kind: 'unreadable' } | { kind: 'stop'; reason: StopReason }
  > {
    const r = await this.raw(new URL('/robots.txt', PORTAL_ORIGIN));
    if ('stop' in r) return { kind: 'stop', reason: r.stop };
    if (r.status === 429) return { kind: 'refused', why: '429' };
    if (r.status === 403) return { kind: 'refused', why: '403' };
    // A web page instead of a robots file: a challenge page = refused; anything else = unreadable.
    const html = r.body !== null && /<\s*(!doctype|html|body|script)\b/i.test(r.body);
    if (html && isChallenge(r.status, r.body!)) return { kind: 'refused', why: 'challenge' };
    if (r.status !== 200 || r.body === null || html) return { kind: 'unreadable' };
    return { kind: 'ok', body: r.body };
  }

  /**
   * The list's own page-turning form, sent back read-only (Ali, 2026-11-20): only under the override, only
   * when the record allows the pager form, only to a notice page it covers, and only for the targets in
   * pager.ts (next page, 50 per page). Same pace, caps, window, user agent and refusal stops as a GET; a
   * redirect is never followed.
   */
  async postPager(path: string, form: string, allowedTarget: (body: string) => boolean): Promise<GetResult> {
    const u = portalUrl(path);
    if (!u) return { kind: 'stop', reason: 'off_host_redirect' };
    const p = u.pathname + u.search;
    // Only to the list page itself (never the notice page, even though the override covers it).
    if (!this.override?.covers(p) || !this.override.pagerForm || !isListPage(p) || !allowedTarget(form)) return { kind: 'disallowed' };
    this.overridden++;
    this.override.log(`page-turning form sent to ${p} (TGR permission override, pager form allowed)`);
    const r = await this.raw(u, form);
    if ('stop' in r) return { kind: 'stop', reason: r.stop };
    if (r.status === 403 || r.status === 429) return { kind: 'stop', reason: 'blocked' };
    if (r.body !== null && isChallenge(r.status, r.body)) return { kind: 'stop', reason: 'blocked' };
    if (r.status >= 300 && r.status < 400) return { kind: 'error', status: r.status };
    if (r.status !== 200 || r.body === null) return { kind: 'error', status: r.status > 0 ? r.status : null };
    return { kind: 'ok', body: r.body, url: u.toString() };
  }

  /** A page of the portal, robots.txt obeyed at every hop. */
  async get(path: string): Promise<GetResult> {
    const r = await this.document(path);
    return r.kind === 'ok' ? { kind: 'ok', body: r.body, url: r.url } : r;
  }

  /** Preserve original PDF/HTML bytes for hashing. Back off on transient errors; refusal always stops. */
  async getDocument(path: string) {
    let result = await this.document(path);
    for (let retry = 0; retry < 2 && result.kind === 'error' && (result.status === null || [500,502,503,504].includes(result.status)); retry++) {
      await this.clock.sleep(this.limits.minIntervalMs * 2 ** (retry + 1));
      result = await this.document(path);
    }
    return result;
  }

  private async document(path: string): Promise<Exclude<GetResult, {kind:'ok'}> | {kind:'ok'; body:string; bytes:Buffer; encoding?:string | undefined; url:string}> {
    const first = portalUrl(path);
    if (!first) return { kind: 'stop', reason: 'off_host_redirect' };
    let u: URL = first;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const p = u.pathname + u.search;
      if (!this.allowed(p)) {
        if (!this.override?.covers(p)) return { kind: 'disallowed' };
        this.overridden++;
        this.override.log(`robots.txt ${this.robots ? 'disallows' : 'not readable for'} ${p}: fetched under the TGR permission override`);
      }
      const r = await this.raw(u);
      if ('stop' in r) return { kind: 'stop', reason: r.stop };
      if (r.status === 403 || r.status === 429) return { kind: 'stop', reason: 'blocked' };
      if (r.body !== null && isChallenge(r.status, r.body)) return { kind: 'stop', reason: 'blocked' };
      if (r.status >= 300 && r.status < 400) {
        const next: URL | null = r.location ? portalUrl(r.location, u.toString()) : null;
        if (!next) return { kind: 'stop', reason: 'off_host_redirect' };
        u = next;
        continue;
      }
      if (r.status !== 200 || r.body === null) return { kind: 'error', status: r.status > 0 ? r.status : null };
      return { kind: 'ok', body: r.body, bytes: r.bytes!, encoding: r.encoding, url: u.toString() };
    }
    return { kind: 'error', status: null };
  }
}
