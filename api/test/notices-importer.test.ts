// The notice importer (plan §6.10, 0135) on a FAKE portal and a FAKE clock: never the real site. Saved
// invented pages in test/fixtures/notices. Covers: strict parsing (fr amounts, dates with the hour),
// no personal contact kept, list links inside scripts ignored, robots rules, the host allow-list and
// off-host redirects, 403 / 429 / captcha stop the night, pace and night budget, the night window, the
// 20 % rule (nothing published), each notice read once, three refused nights = halted until --resume,
// raw pages kept then purged after 30 days. The database side runs as app_notice_importer (PGlite).
import { mkdtemp, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { CEILINGS, casablancaHour, limitsFromEnv, noticeDetailPath, userAgent, type ImportLimits } from '../src/notices/config.js';
import { PoliteFetcher, type Clock, type FetchFn } from '../src/notices/fetcher.js';
import { purgeRaw, runImport } from '../src/notices/importer.js';
import { parseAmountFr, parseDateTimeFr, parseListPage, parseNoticePage } from '../src/notices/parse.js';
import { parseRobots, robotsAllows } from '../src/notices/robots.js';
import { dbNoticeStore, type NoticeStore } from '../src/notices/store.js';

const FIX = new URL('./fixtures/notices/', import.meta.url);
const page = (name: string) => readFile(new URL(name, FIX), 'utf8');
const AGENT = userAgent('https://mosaid.example/robot');
const LIST = '/index.php?page=list&p={page}';
const ORIGIN = 'https://www.marchespublics.gov.ma';

/** A Date at hh:mm Casablanca on 2030-01-15 (found by asking Intl, whatever the zone rules are). */
function casablancaAt(h: number, m = 0): Date {
  for (let u = 0; u < 48; u++) {
    const d = new Date(Date.UTC(2030, 0, 14, u, m));
    if (casablancaHour(d) === h && d.getUTCDate() === 15 - (u < 24 ? 1 : 0) + (u < 24 ? 1 : 0)) {
      if (new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Casablanca', day: '2-digit' }).format(d) === '15') return d;
    }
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

interface Reply {
  status?: number;
  body?: string;
  location?: string;
}

/** A fake portal: path+query -> reply. Records every call (url, clock time, user agent). */
function fakePortal(routes: Record<string, Reply | (() => Reply)>, clock: FakeClock) {
  const calls: { url: string; at: number; agent: string }[] = [];
  const fn: FetchFn = async (url, init) => {
    calls.push({ url, at: clock.now().getTime(), agent: init.headers['User-Agent']! });
    const u = new URL(url);
    const r0 = routes[u.pathname + u.search];
    const r = typeof r0 === 'function' ? r0() : (r0 ?? { status: 404, body: 'not found' });
    // Each answer takes one second.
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

const limits: ImportLimits = { ...CEILINGS };
const detail = (ref: string, org: string) => noticeDetailPath(org, ref);

// ---------------------------------------------------------------------------------------------

describe('parsing (strict, plain text, no personal contact)', () => {
  it('amounts in the French format only', () => {
    expect(parseAmountFr('1 404 000,00 DH')).toBe(140_400_000);
    expect(parseAmountFr('1 404 000,00 DH')).toBe(140_400_000);
    expect(parseAmountFr('1.404.000,00 Dhs TTC')).toBe(140_400_000);
    expect(parseAmountFr('20000')).toBe(2_000_000);
    expect(parseAmountFr('20 000,5')).toBe(2_000_050);
    expect(parseAmountFr('environ 2 millions')).toBeNull();
    expect(parseAmountFr('1,404,000.00')).toBeNull();
    expect(parseAmountFr('12 34')).toBeNull();
    expect(parseAmountFr('-500')).toBeNull();
  });

  it('dates need the day AND the hour, and must exist', () => {
    expect(parseDateTimeFr('09/12/2026 10:00')).toBe('2026-12-09T10:00');
    expect(parseDateTimeFr('09/12/2026 à 10h00')).toBe('2026-12-09T10:00');
    expect(parseDateTimeFr('9-12-2026 - 8:05')).toBe('2026-12-09T08:05');
    expect(parseDateTimeFr('09/12/2026')).toBeNull();
    expect(parseDateTimeFr('30/02/2026 10:00')).toBeNull();
    expect(parseDateTimeFr('09/12/2026 25:00')).toBeNull();
    expect(parseDateTimeFr('12/09/26 10:00')).toBeNull();
  });

  it('a full notice page: every field, text decoded as plain text, the contact line never read', async () => {
    const n = parseNoticePage({ org: 'cms', ref: '900101' }, await page('detail-ok.html'));
    expect(n).toMatchObject({
      org: 'cms',
      ref: '900101',
      procedure: 'aoo',
      nature: 'travaux',
      reference: '12/2026/CS',
      object: "Construction d'une école primaire <lot unique> à Hay Salam",
      buyer_name: 'COMMUNE DE SALE',
      place: 'Salé',
      estimate_centimes: 140_400_000,
      caution_centimes: 2_000_000,
      qualification_text: 'Secteur A - Qualification A2 - Classe 3',
      submission_deadline_local: '2030-12-09T10:00',
      site_visit_local: '2030-11-25T09:30',
      opening_local: '2030-12-09T10:30',
      parse_status: 'ok',
      missing: [],
    });
    expect(JSON.stringify(n)).not.toMatch(/Fictif|0661|@/);
  });

  it('a partial page: a date without hour and a vague amount stay empty; phone and e-mail in a text are removed', async () => {
    const n = parseNoticePage({ org: 'dpetr', ref: '900102' }, await page('detail-partial.html'));
    expect(n.parse_status).toBe('partiel');
    expect(n.submission_deadline_local).toBeNull();
    expect(n.estimate_centimes).toBeNull();
    expect(n.object).toBe('Entretien de routes - joindre au … ou …');
    expect(n.missing).toEqual(expect.arrayContaining(['deadline', 'estimate', 'place', 'caution', 'nature']));
  });

  it('a page we cannot read is illisible, not a crash', async () => {
    const n = parseNoticePage({ org: 'onee', ref: '900103' }, await page('detail-unreadable.html'));
    expect(n.parse_status).toBe('illisible');
    expect(n.missing).toContain('reference');
    expect(parseNoticePage({ org: 'x', ref: '1' }, '<<<>>>&#9999999;&bogus;').parse_status).toBe('illisible');
  });

  it('QA: an unknown procedure stays empty; an empty label never takes the next label as its value', () => {
    const n = parseNoticePage(
      { org: 'x', ref: '1' },
      '<p>Procédure : blabla inconnu</p><p>Objet :</p><p>Acheteur public : Commune X</p><p>Référence : R-1</p>',
    );
    expect(n.procedure).toBeNull();
    expect(n.object).toBeNull();
    expect(n.buyer_name).toBe('Commune X');
    expect(n.reference).toBe('R-1');
    // "Procédure de passation : AOO" is still read.
    expect(parseNoticePage({ org: 'x', ref: '1' }, "<p>Procédure de passation : Appel d'offres ouvert</p>").procedure).toBe('aoo');
  });

  it('list page: notice keys in order, duplicates once, links inside scripts ignored', async () => {
    expect(parseListPage(await page('list-1.html'))).toEqual([
      { org: 'cms', ref: '900101' },
      { org: 'dpetr', ref: '900102' },
      { org: 'onee', ref: '900103' },
    ]);
  });
});

describe('robots.txt', () => {
  it('our group wins over *, longest rule wins, Allow on a tie, * and $ understood', () => {
    const r = parseRobots(
      ['User-agent: *', 'Disallow: /', '', 'User-agent: MosaidBot', 'Disallow: /admin', 'Disallow: /*.pdf$', 'Allow: /admin/public', 'Disallow:'].join('\n'),
    );
    expect(robotsAllows(r, '/index.php?page=x')).toBe(true);
    expect(robotsAllows(r, '/admin/secret')).toBe(false);
    expect(robotsAllows(r, '/admin/public/x')).toBe(true);
    expect(robotsAllows(r, '/files/dce.pdf')).toBe(false);
    expect(robotsAllows(r, '/files/dce.pdf?x=1')).toBe(true);
    const star = parseRobots('User-agent: *\nDisallow: /index.php?page=entreprise.EntrepriseDetails');
    expect(robotsAllows(star, '/index.php?page=entreprise.EntrepriseDetailsConsultation&refConsultation=1')).toBe(false);
    expect(robotsAllows(parseRobots(''), '/anything')).toBe(true);
  });

  it('QA: a prefix or empty user-agent is not our group (the * ban holds)', () => {
    for (const agent of ['m', 'mosaid', '', 'MosaidBotX']) {
      const r = parseRobots(['User-agent: *', 'Disallow: /', '', `User-agent: ${agent}`, 'Allow: /'].join('\n'));
      expect(robotsAllows(r, '/index.php'), agent).toBe(false);
    }
    expect(robotsAllows(parseRobots(['User-agent: *', 'Disallow: /', '', 'User-agent: MosaidBot/1.0', 'Allow: /'].join('\n')), '/index.php')).toBe(true);
  });
});

describe('config: ceilings only go down; honest user agent', () => {
  it('the environment cannot make the importer faster or bigger', () => {
    const l = limitsFromEnv({ NOTICE_MIN_INTERVAL_MS: '1000', NOTICE_MAX_REQUESTS: '5000', NOTICE_MAX_LIST_PAGES: '99' });
    expect([l.minIntervalMs, l.maxRequests, l.maxListPages]).toEqual([10_000, 300, 20]);
    const slower = limitsFromEnv({ NOTICE_MIN_INTERVAL_MS: '30000', NOTICE_MAX_REQUESTS: '50' });
    expect([slower.minIntervalMs, slower.maxRequests]).toEqual([30_000, 50]);
  });

  it('user agent: MosaidBot with a public https page, never an e-mail; none -> no run', () => {
    expect(AGENT).toBe('MosaidBot/1.0 (+https://mosaid.example/robot)');
    expect(() => userAgent(undefined)).toThrow('config_invalid');
    expect(() => userAgent('https://x.ma/?mail=a@b.ma')).toThrow('config_invalid');
    expect(() => userAgent('http://insecure.ma')).toThrow('config_invalid');
  });
});

describe('the polite fetcher', () => {
  const robotsOk = { status: 200, body: 'User-agent: *\nDisallow: /private' };

  it('pace: one request at a time, >= 10 s apart; the user agent on every call', async () => {
    const clock = new FakeClock(casablancaAt(8));
    const p = fakePortal({ '/robots.txt': robotsOk, '/a': { body: 'a' }, '/b': { body: 'b' }, '/c': { body: 'c' } }, clock);
    const f = new PoliteFetcher(p.fn, clock, limits, AGENT);
    const rb = await f.robotsTxt();
    if (rb.kind !== 'ok') throw new Error('robots');
    f.setRobots(parseRobots(rb.body));
    for (const x of ['/a', '/b', '/c']) expect((await f.get(x)).kind).toBe('ok');
    const gaps = p.calls.slice(1).map((c, i) => c.at - p.calls[i]!.at);
    expect(Math.min(...gaps)).toBeGreaterThanOrEqual(10_000);
    expect(new Set(p.calls.map((c) => c.agent))).toEqual(new Set([AGENT]));
  });

  it('a path robots.txt disallows is not fetched', async () => {
    const clock = new FakeClock(casablancaAt(8));
    const p = fakePortal({ '/robots.txt': robotsOk, '/private/x': { body: 'secret' } }, clock);
    const f = new PoliteFetcher(p.fn, clock, limits, AGENT);
    f.setRobots(parseRobots(robotsOk.body));
    expect(await f.get('/private/x')).toEqual({ kind: 'disallowed' });
    expect(p.calls).toHaveLength(0);
  });

  it('host allow-list: another host, http, or a user-info URL is never fetched', async () => {
    const clock = new FakeClock(casablancaAt(8));
    const p = fakePortal({}, clock);
    const f = new PoliteFetcher(p.fn, clock, limits, AGENT);
    f.setRobots(parseRobots(''));
    for (const u of ['https://evil.example/x', 'http://www.marchespublics.gov.ma/x', 'https://a@www.marchespublics.gov.ma/x', '//evil.example/x']) {
      expect(await f.get(u)).toEqual({ kind: 'stop', reason: 'off_host_redirect' });
    }
    expect(p.calls).toHaveLength(0);
  });

  it('redirects: same host followed (robots checked again); another host never followed', async () => {
    const clock = new FakeClock(casablancaAt(8));
    const p = fakePortal(
      {
        '/old': { status: 302, location: '/new' },
        '/new': { body: 'here' },
        '/away': { status: 301, location: 'https://evil.example/steal' },
        '/to-private': { status: 302, location: '/private/x' },
      },
      clock,
    );
    const f = new PoliteFetcher(p.fn, clock, limits, AGENT);
    f.setRobots(parseRobots(robotsOk.body));
    expect(await f.get('/old')).toMatchObject({ kind: 'ok', body: 'here', url: `${ORIGIN}/new` });
    expect(await f.get('/away')).toEqual({ kind: 'stop', reason: 'off_host_redirect' });
    expect(await f.get('/to-private')).toEqual({ kind: 'disallowed' });
    expect(p.calls.map((c) => new URL(c.url).host)).not.toContain('evil.example');
  });

  it('403, 429 and a captcha page stop the night', async () => {
    const clock = new FakeClock(casablancaAt(8));
    const p = fakePortal(
      {
        '/f': { status: 403 },
        '/t': { status: 429 },
        '/c': { body: '<html><div class="g-recaptcha"></div></html>' },
        '/e': { status: 500 },
      },
      clock,
    );
    const f = new PoliteFetcher(p.fn, clock, limits, AGENT);
    f.setRobots(parseRobots(''));
    expect(await f.get('/f')).toEqual({ kind: 'stop', reason: 'blocked' });
    expect(await f.get('/t')).toEqual({ kind: 'stop', reason: 'blocked' });
    expect(await f.get('/c')).toEqual({ kind: 'stop', reason: 'blocked' });
    expect(await f.get('/e')).toEqual({ kind: 'error', status: 500 });
  });

  it('QA: a real page that only mentions the word "captcha" is not a refusal', async () => {
    const clock = new FakeClock(casablancaAt(8));
    const p = fakePortal({ '/n': { body: "<html><p>Objet : fourniture d'un module captcha pour le site</p></html>" } }, clock);
    const f = new PoliteFetcher(p.fn, clock, limits, AGENT);
    f.setRobots(parseRobots(''));
    expect((await f.get('/n')).kind).toBe('ok');
  });

  it('night budget and window', async () => {
    const clock = new FakeClock(casablancaAt(8));
    const p = fakePortal({ '/x': { body: 'x' } }, clock);
    const f = new PoliteFetcher(p.fn, clock, { ...limits, maxRequests: 3 }, AGENT);
    f.setRobots(parseRobots(''));
    for (let i = 0; i < 3; i++) expect((await f.get('/x')).kind).toBe('ok');
    expect(await f.get('/x')).toEqual({ kind: 'stop', reason: 'budget_reached' });
    expect(p.calls).toHaveLength(3);

    const late = new FakeClock(new Date(casablancaAt(11, 59).getTime() + 55_000));
    const q = fakePortal({ '/x': { body: 'x' } }, late);
    const g = new PoliteFetcher(q.fn, late, limits, AGENT);
    g.setRobots(parseRobots(''));
    expect((await g.get('/x')).kind).toBe('ok');
    expect(await g.get('/x')).toEqual({ kind: 'stop', reason: 'window_ended' });
    expect(q.calls).toHaveLength(1);
  });
});

// ---------------------------------------------------------------------------------------------

describe('a night of import (fake portal, PGlite, importer role)', () => {
  let t: TestDb;
  let store: NoticeStore;
  let rawDir: string;
  const alerts: string[] = [];

  beforeAll(async () => {
    t = await createTestDb();
    store = dbNoticeStore(t.db);
    rawDir = await mkdtemp(join(tmpdir(), 'notices-raw-'));
  });
  afterAll(async () => {
    await t.db.close();
  });

  async function night(routes: Record<string, Reply | (() => Reply)>, opts: { at?: Date; resume?: boolean; lim?: Partial<ImportLimits> } = {}) {
    const clock = new FakeClock(opts.at ?? casablancaAt(8));
    const p = fakePortal(routes, clock);
    const lim = { ...limits, ...opts.lim };
    const fetcher = new PoliteFetcher(p.fn, clock, lim, AGENT);
    const s = await runImport(
      { store, fetcher, clock, limits: lim, listPath: LIST, rawDir, log: () => {}, alert: (l) => alerts.push(l) },
      { resume: opts.resume ?? false },
    );
    return { s, calls: p.calls.map((c) => new URL(c.url).pathname + new URL(c.url).search) };
  }
  const notices = () => t.asAdmin((q) => q<{ ref: string; status: string }>('SELECT portal_ref AS ref, parse_status AS status FROM tender_notices ORDER BY 1'));
  const lastRun = () =>
    t
      .asAdmin((q) => q<Record<string, unknown>>('SELECT requests, new_notices, known_notices, unreadable, stopped_reason FROM notice_import_runs ORDER BY started_at DESC LIMIT 1'))
      .then((r) => r[0]);

  let pages: { list: string; ok: string; partial: string; unreadable: string };
  beforeAll(async () => {
    pages = {
      list: await page('list-1.html'),
      ok: await page('detail-ok.html'),
      partial: await page('detail-partial.html'),
      unreadable: await page('detail-unreadable.html'),
    };
  });
  const site = (third: string) => ({
    '/robots.txt': { body: 'User-agent: *\nDisallow: /admin' },
    '/index.php?page=list&p=1': { body: pages.list },
    '/index.php?page=list&p=2': { body: pages.list },
    [detail('900101', 'cms')]: { body: pages.ok },
    [detail('900102', 'dpetr')]: { body: pages.partial },
    [detail('900103', 'onee')]: { body: third },
  });

  it('outside 08:00-12:00 Casablanca: no request, no run', async () => {
    const { s, calls } = await night(site(''), { at: casablancaAt(14) });
    expect(s.ran).toBe(false);
    expect(calls).toEqual([]);
    expect(await lastRun()).toBeUndefined();
  });

  it('more than 20 % unreadable = "the portal changed": nothing of the run is published', async () => {
    const { s } = await night(site(pages.unreadable));
    expect(s).toMatchObject({ stopped: 'portal_changed', read: 3, unreadable: 1, published: null });
    expect(await notices()).toEqual([]);
    expect(await lastRun()).toMatchObject({ stopped_reason: 'portal_changed', unreadable: 1, new_notices: 0 });
    expect(alerts.some((a) => a.includes('portal_changed'))).toBe(true);
  });

  it('a good night: robots first, list pages until no new key, one page per notice, published; raw pages kept', async () => {
    const third = pages.ok.replace('12/2026/CS', '7/2026').replace('COMMUNE DE SALE', 'ONEE');
    const { s, calls } = await night(site(third));
    expect(calls).toEqual([
      '/robots.txt',
      '/index.php?page=list&p=1',
      '/index.php?page=list&p=2',
      detail('900101', 'cms'),
      detail('900102', 'dpetr'),
      detail('900103', 'onee'),
    ]);
    expect(s).toMatchObject({ stopped: null, read: 3, unreadable: 0, published: { new: 3, known: 0 } });
    expect(await notices()).toEqual([
      { ref: '900101', status: 'ok' },
      { ref: '900102', status: 'partiel' },
      { ref: '900103', status: 'ok' },
    ]);
    expect(await lastRun()).toMatchObject({ requests: 6, new_notices: 3, known_notices: 0, stopped_reason: null });
    const day = (await readdir(rawDir)).filter((d) => /^\d{4}-/.test(d));
    expect(day).toHaveLength(1);
    expect((await readdir(join(rawDir, day[0]!))).sort()).toEqual(['cms_900101.html', 'dpetr_900102.html', 'list-last-2.html', 'onee_900103.html']); // + the last list page (repair)
  });

  it('each notice read once: the next night asks no detail page again', async () => {
    const { s, calls } = await night(site(pages.ok));
    expect(calls).toEqual(['/robots.txt', '/index.php?page=list&p=1', '/index.php?page=list&p=2']);
    expect(s).toMatchObject({ stopped: null, knownBefore: 3, read: 0 });
    expect(await lastRun()).toMatchObject({ known_notices: 3, new_notices: 0 });
  });

  it('robots.txt unreadable (404 or a web page) -> no run that night; robots disallowing the list -> stop', async () => {
    let r = await night({ ...site(''), '/robots.txt': { status: 404 } });
    expect(r.s.stopped).toBe('robots_unreadable');
    expect(r.calls).toEqual(['/robots.txt']);
    r = await night({ ...site(''), '/robots.txt': { body: '<!DOCTYPE html><html>maintenance</html>' } });
    expect(r.s.stopped).toBe('robots_unreadable');
    r = await night({ ...site(''), '/robots.txt': { body: 'User-agent: *\nDisallow: /index.php' } });
    expect(r.s.stopped).toBe('robots_disallowed');
    expect(r.calls).toEqual(['/robots.txt']);
  });

  it('a 403 in the middle stops the night; what was fully read is still published', async () => {
    const routes = {
      '/robots.txt': { body: '' },
      '/index.php?page=list&p=1': { body: '<a href="?refConsultation=777001&orgAcronyme=aa">1</a><a href="?refConsultation=777002&orgAcronyme=aa">2</a>' },
      '/index.php?page=list&p=2': { body: '' },
      [detail('777001', 'aa')]: { body: pages.ok.replace('12/2026/CS', 'AA-1').replace('COMMUNE DE SALE', 'Agence A') },
      [detail('777002', 'aa')]: { status: 403 },
    };
    const { s } = await night(routes);
    expect(s).toMatchObject({ stopped: 'blocked', read: 1, published: { new: 1, known: 0 } });
    expect((await notices()).map((n) => n.ref)).toContain('777001');
  });

  it('QA: a detail page we cannot GET is not published and is asked again the next night', async () => {
    const good = pages.ok.replace('12/2026/CS', 'CC-1').replace('COMMUNE DE SALE', 'Agence C');
    const list = { body: Array.from({ length: 10 }, (_, i) => `<a href="?refConsultation=99900${i}&orgAcronyme=cc">x</a>`).join('') };
    const routes = (failing: boolean) => ({
      '/robots.txt': { body: '' },
      '/index.php?page=list&p=1': list,
      '/index.php?page=list&p=2': { body: '' },
      ...Object.fromEntries(
        Array.from({ length: 10 }, (_, i) => [
          detail(`99900${i}`, 'cc'),
          i === 0 && failing ? { status: 500 } : { body: good.replace('CC-1', `CC-${i}`) },
        ]),
      ),
    });
    const first = await night(routes(true));
    expect(first.s).toMatchObject({ stopped: null, read: 10, unreadable: 1, published: { new: 9, known: 0 } });
    expect((await notices()).map((n) => n.ref)).not.toContain('999000');
    const second = await night(routes(false));
    expect(second.calls).toContain(detail('999000', 'cc'));
    expect(second.s.published).toEqual({ new: 1, known: 0 });
  });

  it('three refused nights in a row -> halted: no request until a person runs it once with --resume', async () => {
    const refused = { ...site(''), '/robots.txt': { status: 403 } };
    for (let i = 0; i < 3; i++) expect((await night(refused)).s.stopped).toBe('blocked');
    const h = await night(site(pages.ok));
    expect(h.s.stopped).toBe('halted');
    expect(h.calls).toEqual([]);
    expect((await night(site(pages.ok))).calls).toEqual([]);
    const resumed = await night(site(pages.ok), { resume: true });
    expect(resumed.s.stopped).toBeNull();
    expect(resumed.calls[0]).toBe('/robots.txt');
    expect((await night(site(pages.ok))).s.stopped).toBeNull();
  });

  it('the night budget stops the run politely', async () => {
    const routes = {
      '/robots.txt': { body: '' },
      '/index.php?page=list&p=1': {
        body: Array.from({ length: 6 }, (_, i) => `<a href="?refConsultation=88800${i}&orgAcronyme=bb">x</a>`).join(''),
      },
      '/index.php?page=list&p=2': { body: '' },
      ...Object.fromEntries(
        Array.from({ length: 6 }, (_, i) => [detail(`88800${i}`, 'bb'), { body: pages.ok.replace('12/2026/CS', `BB-${i}`).replace('COMMUNE DE SALE', 'Agence B') }]),
      ),
    };
    const { s, calls } = await night(routes, { lim: { maxRequests: 5 } });
    expect(s.stopped).toBe('budget_reached');
    expect(calls).toHaveLength(5);
  });

  it('raw pages older than 30 days are removed', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'notices-purge-'));
    for (const d of ['2030-01-01', '2029-12-10', '2029-12-20', 'other']) {
      await mkdir(join(dir, d));
      await writeFile(join(dir, d, 'x.html'), 'x');
    }
    expect(await purgeRaw(dir, '2030-01-15', 30)).toBe(1);
    expect((await readdir(dir)).sort()).toEqual(['2029-12-20', '2030-01-01', 'other']);
  });
});
