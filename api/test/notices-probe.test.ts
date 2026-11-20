// MI0 probe (notices/probe.ts) on a FAKE portal and a FAKE clock, never the real site. Ali's rules of
// 2026-11-19: bot page live first; robots.txt first and obeyed; one page at a time, paced; stop at the
// first refusal; at most three pages; the honest user agent naming our bot page.
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BOT_INFO_URL, noticeDetailPath, userAgent } from '../src/notices/config.js';
import type { Clock, FetchFn } from '../src/notices/fetcher.js';
import { parseListPage } from '../src/notices/parse.js';
import { PROBE_LIMITS, runProbe } from '../src/notices/probe.js';

const FIX = new URL('./fixtures/notices/', import.meta.url);
const page = (name: string) => readFile(new URL(name, FIX), 'utf8');
const LIST = '/index.php?page=list&p={page}';
const AGENT = userAgent(BOT_INFO_URL);

class FakeClock implements Clock {
  t = Date.UTC(2030, 0, 15, 12, 0); // midday: the probe is not tied to the night window
  now() {
    return new Date(this.t);
  }
  async sleep(ms: number) {
    this.t += ms;
  }
}

interface Reply {
  status?: number;
  body?: string;
  location?: string;
}

function fakePortal(routes: Record<string, Reply>, clock: FakeClock) {
  const calls: { path: string; at: number; agent: string }[] = [];
  const fn: FetchFn = async (url, init) => {
    const u = new URL(url);
    calls.push({ path: u.pathname + u.search, at: clock.now().getTime(), agent: init.headers['User-Agent']! });
    const r = routes[u.pathname + u.search] ?? { status: 404, body: 'not found' };
    clock.t += 1000;
    const headers = new Map<string, string>();
    if (r.location) headers.set('location', r.location);
    return {
      status: r.status ?? 200,
      headers: { get: (n: string) => headers.get(n.toLowerCase()) ?? null },
      arrayBuffer: async () => new TextEncoder().encode(r.body ?? '').buffer as ArrayBuffer,
    };
  };
  return { fn, calls };
}

async function setup(routes: Record<string, Reply>, botLive = true) {
  const clock = new FakeClock();
  const portal = fakePortal(routes, clock);
  const outDir = await mkdtemp(join(tmpdir(), 'mi0-'));
  const checked: string[] = [];
  const report = await runProbe({
    fetchFn: portal.fn,
    clock,
    agent: AGENT,
    infoUrl: BOT_INFO_URL,
    listPath: LIST,
    outDir,
    checkBotPage: async (u) => {
      checked.push(u);
      return botLive;
    },
  });
  return { report, calls: portal.calls, outDir, checked };
}

const ROBOTS_OK = { body: 'User-agent: *\nDisallow: /admin\n' };

describe('MI0 probe', () => {
  it('names our bot page in the user agent', () => {
    expect(AGENT).toBe('MosaidBot/1.0 (+https://mosaid.ma/bot/)');
    expect(PROBE_LIMITS.maxRequests).toBe(3);
    expect(PROBE_LIMITS.minIntervalMs).toBeGreaterThanOrEqual(10_000);
  });

  it('does not touch the portal while our bot page is not live', async () => {
    const { report, calls, checked } = await setup({ '/robots.txt': ROBOTS_OK }, false);
    expect(checked).toEqual([BOT_INFO_URL]);
    expect(calls).toHaveLength(0);
    expect(report.stopped).toBe('bot_page_not_live');
  });

  it('good run: robots.txt, list page 1, one notice; paced; saved', async () => {
    const list = await page('list-1.html');
    const first = parseListPage(list)[0]!;
    const { report, calls, outDir } = await setup({
      '/robots.txt': ROBOTS_OK,
      '/index.php?page=list&p=1': { body: list },
      [noticeDetailPath(first.org, first.ref)]: { body: await page('detail-ok.html') },
    });
    expect(report.stopped).toBeNull();
    expect(calls.map((c) => c.path)).toEqual(['/robots.txt', '/index.php?page=list&p=1', noticeDetailPath(first.org, first.ref)]);
    expect(calls.every((c) => c.agent === AGENT)).toBe(true);
    for (let i = 1; i < calls.length; i++) expect(calls[i]!.at - calls[i - 1]!.at).toBeGreaterThanOrEqual(10_000);
    expect(report.requests).toBe(3);
    expect(report.list?.keys).toBeGreaterThan(0);
    expect(report.detail?.status).toBe('ok');
    expect(report.files).toEqual(['robots.txt', 'list-1.html', 'detail-1.html', 'notices.json', 'report.json']);
    expect(JSON.parse(await readFile(join(outDir, 'report.json'), 'utf8')).stopped).toBeNull();
  });

  it('robots.txt says no to bots: stops there, nothing else asked', async () => {
    const { report, calls } = await setup({ '/robots.txt': { body: 'User-agent: *\nDisallow: /\n' } });
    expect(report.stopped).toBe('robots_disallowed');
    expect(calls.map((c) => c.path)).toEqual(['/robots.txt']);
  });

  it('robots.txt refused (403) or a captcha page: stops there', async () => {
    const a = await setup({ '/robots.txt': { status: 403, body: 'Accès refusé' } });
    expect(a.report.stopped).toBe('robots_refused');
    expect(a.calls).toHaveLength(1);
    const b = await setup({ '/robots.txt': { body: '<html><div class="g-recaptcha"></div></html>' } });
    expect(b.report.stopped).toBe('robots_refused');
    expect(b.calls).toHaveLength(1);
  });

  it('robots.txt unreadable (404 / an HTML page): stops there', async () => {
    const a = await setup({});
    expect(a.report.stopped).toBe('robots_unreadable');
    expect(a.calls).toHaveLength(1);
    const b = await setup({ '/robots.txt': { body: '<!doctype html><html><body>Accueil</body></html>' } });
    expect(b.report.stopped).toBe('robots_unreadable');
  });

  it('access refused on the list page: stops, no retry, no notice page', async () => {
    const { report, calls } = await setup({ '/robots.txt': ROBOTS_OK, '/index.php?page=list&p=1': { status: 403 } });
    expect(report.stopped).toBe('blocked');
    expect(calls.map((c) => c.path)).toEqual(['/robots.txt', '/index.php?page=list&p=1']);
  });

  it('access refused on the notice page: stops', async () => {
    const list = await page('list-1.html');
    const first = parseListPage(list)[0]!;
    const { report, calls } = await setup({
      '/robots.txt': ROBOTS_OK,
      '/index.php?page=list&p=1': { body: list },
      [noticeDetailPath(first.org, first.ref)]: { status: 429 },
    });
    expect(report.stopped).toBe('blocked');
    expect(calls).toHaveLength(3);
  });

  it('a redirect off the portal is not followed', async () => {
    const { report, calls } = await setup({ '/robots.txt': ROBOTS_OK, '/index.php?page=list&p=1': { status: 302, location: 'https://elsewhere.example/x' } });
    expect(report.stopped).toBe('off_host_redirect');
    expect(calls).toHaveLength(2);
  });

  it('a list with no notice link stops before any notice page', async () => {
    const { report, calls } = await setup({ '/robots.txt': ROBOTS_OK, '/index.php?page=list&p=1': { body: '<html><body>Aucun résultat</body></html>' } });
    expect(report.stopped).toBe('no_notice_on_list');
    expect(calls).toHaveLength(2);
  });
});
