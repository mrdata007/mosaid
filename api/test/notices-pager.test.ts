// Turning the list's pages with the portal's own form (pager.ts, list.ts; Ali, 2026-11-20: "the bot can
// turn list pages like a person clicking 'next', 10 s apart. Nothing else."). FAKE portal, FAKE clock.
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BOT_INFO_URL, CEILINGS, casablancaHour, noticeDetailPath, userAgent, type ImportLimits } from '../src/notices/config.js';
import { PoliteFetcher, type Clock, type FetchFn } from '../src/notices/fetcher.js';
import { runImport } from '../src/notices/importer.js';
import { isPagerClick, nextPageBody, pageSizeBody, readPagerForm } from '../src/notices/pager.js';
import type { ParsedNotice } from '../src/notices/parse.js';
import { noticePages, parseOverride, type RobotsOverride } from '../src/notices/permission.js';
import { runProbe } from '../src/notices/probe.js';
import { parseRobots } from '../src/notices/robots.js';
import type { NoticeStore } from '../src/notices/store.js';

const AGENT = userAgent(BOT_INFO_URL);
const LIST = '/index.php?page=entreprise.EntrepriseAdvancedSearch&AllCons&PagerTop={page}';
const ACTION = '/index.php?page=entreprise.EntrepriseAdvancedSearch&AllCons&PagerTop=1';
const NEXT = 'ctl0$CONTENU_PAGE$resultSearch$PagerTop$ctl2';
const SIZE = 'ctl0$CONTENU_PAGE$resultSearch$listePageSizeTop';
const BASE: RobotsOverride = { granted_by: 'TGR (verbal)', date: '2026-11-20', scope: 'public tender notices', proof: 'folder' };
const PAGER: RobotsOverride = { ...BASE, pager_form: 'Allowed by Ali on 2026-11-20: next page and 50 per page only' };

function casablancaAt(h: number): Date {
  for (let u = 0; u < 48; u++) {
    const d = new Date(Date.UTC(2030, 0, 14, u, 0));
    if (casablancaHour(d) === h && new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Casablanca', day: '2-digit' }).format(d) === '15') return d;
  }
  throw new Error('no such hour');
}

class FakeClock implements Clock {
  t: number;
  constructor(start: Date) {
    this.t = start.getTime();
  }
  now() {
    return new Date(this.t);
  }
  async sleep(ms: number) {
    this.t += ms;
  }
}

/** An invented list page in the portal's PRADO layout: notices from..to, page `page` of `pages`. */
function listPage(from: number, to: number, page: number, pages: number, size: number, state: string): string {
  const rows = Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i)
    .map((n) => `<tr><td><a href="https://www.marchespublics.gov.ma/index.php?page=entreprise.EntrepriseDetailsConsultation&amp;refConsultation=${900000 + n}&amp;orgAcronyme=o${n}&amp;echanges">AO ${n}</a></td></tr>`)
    .join('');
  const sel = (name: string) =>
    `<select name="${name}">${['10', '20', '50'].map((v) => `<option ${String(size) === v ? 'selected="selected" ' : ''}value="${v}">${v}</option>`).join('')}</select>`;
  return `<!DOCTYPE html><html><body>
<form id="ctl0_ctl2" method="post" action="${ACTION.replace(/&/g, '&amp;')}" name="main_form">
<input name="ctl0$menuGaucheEntreprise$quickSearch" type="text" value="Recherche rapide" />
<input type="submit" name="ctl0$menuGaucheEntreprise$imageOk" value="OK" />
${sel(SIZE)}
<input name="ctl0$CONTENU_PAGE$resultSearch$numPageTop" type="text" value="${page}" />
<span id="ctl0_CONTENU_PAGE_resultSearch_nombrePageTop">${pages}</span>
<a id="ctl0_CONTENU_PAGE_resultSearch_PagerTop_ctl2" href="javascript:;//ctl0_CONTENU_PAGE_resultSearch_PagerTop_ctl2">suivante</a>
<table>${rows}</table>
<textarea name="ctl0$CONTENU_PAGE$resultSearch$messageViadeo" rows="0" cols="0"></textarea>
<input type="hidden" name="PRADO_PAGESTATE" id="PRADO_PAGESTATE" value="${state}" />
</form><script>new Prado.WebUI.TLinkButton({'ID':"x"});</script></body></html>`;
}

const DETAIL_OK = () => readFile(new URL('./fixtures/notices/detail-ok.html', import.meta.url), 'utf8');

/**
 * A fake portal that pages through 200 notices: GET list = page 1 of 10 per page; a POST "50 per page"
 * gives notices 1-50; each POST "next" gives the next 50. Records every call and the posted target.
 */
function fakePortal(clock: FakeClock, detail: string, special: Record<string, { status?: number; body?: string }> = {}) {
  const calls: { method: string; path: string; at: number; agent: string; cookie: string | null; target: string | null; contentType: string | null }[] = [];
  let page = 1;
  let size = 10;
  const fn: FetchFn = async (url, init) => {
    const u = new URL(url);
    const path = u.pathname + u.search;
    const body = init.body ?? '';
    const params = new URLSearchParams(body);
    const target = init.method === 'POST' ? params.get('PRADO_POSTBACK_TARGET') : null;
    calls.push({ method: init.method, path, at: clock.now().getTime(), agent: init.headers['User-Agent']!, cookie: init.headers.Cookie ?? null, target, contentType: init.headers['Content-Type'] ?? null });
    clock.t += 1000;
    const key = `${init.method} ${target ?? path}`;
    let r: { status?: number; body?: string; cookie?: string } = special[key] ?? { status: 404, body: 'not found' };
    if (!special[key]) {
      if (path === '/robots.txt') r = { status: 403, body: 'Forbidden' };
      else if (init.method === 'GET' && path === LIST.replace('{page}', '1')) {
        page = 1;
        size = 10;
        r = { body: listPage(1, 10, 1, 20, 10, 'S1'), cookie: 'PHPSESSID=abc123; path=/; HttpOnly' };
      } else if (init.method === 'POST' && path === ACTION) {
        if (target === SIZE) {
          size = Number(params.get(SIZE));
          page = 1;
        } else if (target === NEXT) page++;
        const from = (page - 1) * size + 1;
        r = { body: listPage(from, Math.min(200, page * size), page, Math.ceil(200 / size), size, `S${page}${size}`) };
      } else if (path.includes('EntrepriseDetailsConsultation')) r = { body: detail };
    }
    const headers = new Map<string, string>();
    if (r.cookie) headers.set('set-cookie', r.cookie);
    return {
      status: r.status ?? 200,
      headers: { get: (n: string) => headers.get(n.toLowerCase()) ?? null },
      arrayBuffer: async () => new TextEncoder().encode(r.body ?? '').buffer as ArrayBuffer,
    };
  };
  return { fn, calls };
}

// ---------------------------------------------------------------------------------------------

describe('the page-turning form', () => {
  it('reads the list form and builds only the two allowed clicks', () => {
    const f = readPagerForm(listPage(1, 10, 1, 20, 10, 'S1'))!;
    expect(f.action).toBe(ACTION);
    expect(f.page).toBe(1);
    expect(f.pages).toBe(20);
    expect(f.fields.map(([n]) => n)).toEqual(['ctl0$menuGaucheEntreprise$quickSearch', SIZE, 'ctl0$CONTENU_PAGE$resultSearch$numPageTop', 'ctl0$CONTENU_PAGE$resultSearch$messageViadeo', 'PRADO_PAGESTATE']);
    const next = new URLSearchParams(nextPageBody(f));
    expect(next.get('PRADO_POSTBACK_TARGET')).toBe(NEXT);
    expect(next.get('PRADO_PAGESTATE')).toBe('S1');
    expect(next.has('ctl0$menuGaucheEntreprise$imageOk')).toBe(false); // no button is clicked
    const size = new URLSearchParams(pageSizeBody(f, '50'));
    expect(size.get(SIZE)).toBe('50');
    expect(size.get('PRADO_POSTBACK_TARGET')).toBe(SIZE);
    expect(isPagerClick(nextPageBody(f))).toBe(true);
    expect(isPagerClick(pageSizeBody(f, '50'))).toBe(true);
  });

  it('refuses any other click', () => {
    expect(isPagerClick('PRADO_POSTBACK_TARGET=ctl0%24menuGaucheEntreprise%24imageOk')).toBe(false);
    expect(isPagerClick(`PRADO_POSTBACK_TARGET=${encodeURIComponent(NEXT)}&PRADO_POSTBACK_TARGET=x`)).toBe(false);
    expect(isPagerClick(`PRADO_POSTBACK_TARGET=${encodeURIComponent(SIZE)}&${encodeURIComponent(SIZE)}=500`)).toBe(false);
    expect(isPagerClick('')).toBe(false);
    expect(readPagerForm('<html><form action="/index.php?page=x"><input name="a"></form></html>')).toBeNull();
  });

  it('the record says whether the pager form is allowed; the repo record allows it', async () => {
    const raw = await readFile(new URL('../../deploy/notices/robots-override.json', import.meta.url), 'utf8');
    expect(parseOverride(raw).pager_form).toMatch(/next page/);
    expect(parseOverride(JSON.stringify(BASE)).pager_form).toBeUndefined();
    expect(() => parseOverride(JSON.stringify({ ...BASE, pager_form: '' }))).toThrow(/config_invalid/);
  });
});

describe('the fetcher sends the form only when allowed', () => {
  const limits: ImportLimits = { ...CEILINGS };
  const f0 = readPagerForm(listPage(1, 10, 1, 20, 10, 'S1'))!;

  it('no override, or an override without the pager form: nothing sent', async () => {
    for (const ov of [null, { covers: noticePages(LIST), log: () => {} }]) {
      const clock = new FakeClock(casablancaAt(8));
      const p = fakePortal(clock, '');
      const f = new PoliteFetcher(p.fn, clock, limits, AGENT, ov);
      expect(await f.postPager(ACTION, nextPageBody(f0), isPagerClick)).toEqual({ kind: 'disallowed' });
      expect(p.calls).toHaveLength(0);
    }
  });

  it('allowed: a POST to the list page with the honest agent, the form type and the session cookie; other targets refused', async () => {
    const clock = new FakeClock(casablancaAt(8));
    const p = fakePortal(clock, '');
    const f = new PoliteFetcher(p.fn, clock, limits, AGENT, { covers: noticePages(LIST), log: () => {}, pagerForm: true });
    f.setRobots(parseRobots('User-agent: *\nDisallow: /\n'));
    expect((await f.get(LIST.replace('{page}', '1'))).kind).toBe('ok');
    expect((await f.postPager(ACTION, pageSizeBody(f0, '50'), isPagerClick)).kind).toBe('ok');
    expect(p.calls[1]).toMatchObject({ method: 'POST', path: ACTION, agent: AGENT, cookie: 'PHPSESSID=abc123', target: SIZE, contentType: 'application/x-www-form-urlencoded' });
    expect(p.calls[1]!.at - p.calls[0]!.at).toBeGreaterThanOrEqual(10_000);
    expect(await f.postPager(ACTION, 'PRADO_POSTBACK_TARGET=ctl0%24menuGaucheEntreprise%24imageOk', isPagerClick)).toEqual({ kind: 'disallowed' });
    expect(await f.postPager('/index.php?page=entreprise.EntrepriseDownloadCompleteDce', nextPageBody(f0), isPagerClick)).toEqual({ kind: 'disallowed' });
    expect(p.calls).toHaveLength(2);
  });

  it('the session cookie is kept and sent only when the pager form is allowed; the form never goes to a notice page', async () => {
    for (const pagerForm of [false, true]) {
      const clock = new FakeClock(casablancaAt(8));
      const p = fakePortal(clock, '');
      const f = new PoliteFetcher(p.fn, clock, limits, AGENT, { covers: noticePages(LIST), log: () => {}, pagerForm });
      f.setRobots(parseRobots('User-agent: *\nAllow: /\n'));
      await f.get(LIST.replace('{page}', '1'));
      await f.get(noticeDetailPath('o1', '900001'));
      expect(p.calls[1]!.cookie).toBe(pagerForm ? 'PHPSESSID=abc123' : null);
      if (pagerForm) expect(await f.postPager(noticeDetailPath('o1', '900001'), nextPageBody(f0), isPagerClick)).toEqual({ kind: 'disallowed' });
      expect(p.calls).toHaveLength(2);
    }
  });

  it('a refusal on the form stops', async () => {
    const clock = new FakeClock(casablancaAt(8));
    const p = fakePortal(clock, '', { [`POST ${NEXT}`]: { status: 429 } });
    const f = new PoliteFetcher(p.fn, clock, limits, AGENT, { covers: noticePages(LIST), log: () => {}, pagerForm: true });
    expect(await f.postPager(ACTION, nextPageBody(f0), isPagerClick)).toEqual({ kind: 'stop', reason: 'blocked' });
  });
});

describe('probe and nightly import with the pager form', () => {
  async function probe(override: RobotsOverride, special: Record<string, { status?: number; body?: string }> = {}) {
    const clock = new FakeClock(casablancaAt(8));
    const p = fakePortal(clock, await DETAIL_OK(), special);
    const report = await runProbe({
      fetchFn: p.fn, clock, agent: AGENT, infoUrl: BOT_INFO_URL, listPath: LIST, outDir: await mkdtemp(join(tmpdir(), 'mi0p-')),
      checkBotPage: async () => true, maxNotices: 25, maxListPages: 3, override,
    });
    return { report, calls: p.calls };
  }

  it('probe: list page 1, one "50 per page" click, 25 notices; paced; 28 requests', async () => {
    const { report, calls } = await probe(PAGER);
    expect(report.stopped).toBeNull();
    expect(report.list).toMatchObject({ pages: 2, keys: 50, pager: true });
    expect(report.notices).toMatchObject({ asked: 25, ok: 25 });
    expect(calls.map((c) => `${c.method} ${c.target ?? c.path.slice(0, 40)}`).slice(0, 3)).toEqual([
      'GET /robots.txt',
      `GET ${LIST.replace('{page}', '1').slice(0, 40)}`,
      `POST ${SIZE}`,
    ]);
    expect(calls).toHaveLength(1 + 2 + 25);
    for (let i = 1; i < calls.length; i++) expect(calls[i]!.at - calls[i - 1]!.at).toBeGreaterThanOrEqual(10_000);
    expect(calls.filter((c) => c.method === 'POST').every((c) => c.target === SIZE || c.target === NEXT)).toBe(true);
  });

  it('probe without the pager form in the record: GET pages only, no POST', async () => {
    const { calls } = await probe(BASE);
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('probe: a refusal on the click stops before any notice page', async () => {
    const { report, calls } = await probe(PAGER, { [`POST ${SIZE}`]: { status: 403 } });
    expect(report.stopped).toBe('blocked');
    expect(calls).toHaveLength(3);
  });

  it('nightly: pages through with "next" until the list budget, and halts on a refusal', async () => {
    const runs: (string | null)[] = [];
    const store: NoticeStore = {
      history: async (n) => runs.slice(-n).reverse().map((r) => r ?? 'ok'),
      begin: async () => String(runs.push('running') - 1),
      known: async (keys) => keys, // everything already known: only the list is read
      publish: async (_r, ns: ParsedNotice[]) => ({ new: ns.length, known: 0 }),
      end: async (run, _a, _b, _c, stopped) => {
        runs[Number(run)] = stopped;
      },
    };
    const night = async (special: Record<string, { status?: number; body?: string }> = {}) => {
      const clock = new FakeClock(casablancaAt(8));
      const p = fakePortal(clock, await DETAIL_OK(), special);
      const lim: ImportLimits = { ...CEILINGS, maxListPages: 4 };
      const fetcher = new PoliteFetcher(p.fn, clock, lim, AGENT, { covers: noticePages(LIST), log: () => {}, pagerForm: true });
      const s = await runImport({ store, fetcher, clock, limits: lim, listPath: LIST, rawDir: null, log: () => {}, alert: () => {}, override: PAGER });
      return { s, calls: p.calls };
    };
    const ok = await night();
    expect(ok.s.stopped).toBeNull();
    expect(ok.s.listed).toBe(150); // GET (10) + size 50 (1-50) + next (51-100) + next (101-150)
    expect(ok.calls.filter((c) => c.method === 'POST').map((c) => c.target)).toEqual([SIZE, NEXT, NEXT]);
    const refused = await night({ [`POST ${NEXT}`]: { body: '<html><title>Request Rejected</title><body>The requested URL was rejected.</body></html>' } });
    expect(refused.s.stopped).toBe('halted');
  });
});
