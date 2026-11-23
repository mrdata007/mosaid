// The TGR permission override (permission.ts; Ali, 2026-11-20) on a FAKE portal and a FAKE clock, never
// the real site. Off: robots.txt obeyed exactly as before. On: robots.txt asked and logged, the notice
// pages (list + detail) fetched anyway, nothing else; same user agent, pace, caps and night window; the
// first refusal (403 / 429 / captcha / block page) stops at once and halts the import until --resume.
import { readFile } from 'node:fs/promises';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BOT_INFO_URL, CEILINGS, SWEEP_LIMITS, casablancaHour, isLocalDatabaseUrl, noticeDetailPath, noticeLotsPath, userAgent, type ImportLimits } from '../src/notices/config.js';
import { PoliteFetcher, isChallenge, type Clock, type FetchFn } from '../src/notices/fetcher.js';
import { runImport } from '../src/notices/importer.js';
import type { ParsedNotice } from '../src/notices/parse.js';
import { noticePages, overrideFromEnv, parseOverride, type RobotsOverride } from '../src/notices/permission.js';
import { PROBE_MAX_NOTICES, runProbe } from '../src/notices/probe.js';
import { parseRobots } from '../src/notices/robots.js';
import type { NoticeStore } from '../src/notices/store.js';

const FIX = new URL('./fixtures/notices/', import.meta.url);
const fixture = (name: string) => readFile(new URL(name, FIX), 'utf8');
const AGENT = userAgent(BOT_INFO_URL);
const LIST = '/index.php?page=entreprise.EntrepriseAdvancedSearch&AllCons&PagerTop={page}';
const DCE = '/index.php?page=entreprise.EntrepriseDownloadCompleteDce&refConsultation=1&orgAcronyme=x';
const OVERRIDE: RobotsOverride = { granted_by: 'TGR (verbal)', date: '2026-11-20', scope: 'public tender notices', proof: 'C:/dev/erp-data/marches-samples/permission/' };

/** A Date at hh:mm Casablanca on 2030-01-15. */
function casablancaAt(h: number, m = 0): Date {
  for (let u = 0; u < 48; u++) {
    const d = new Date(Date.UTC(2030, 0, 14, u, m));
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

interface Reply {
  status?: number;
  body?: string;
}

/** route(path+query) -> reply; every call recorded with its clock time and user agent. */
function fakePortal(route: (path: string) => Reply, clock: FakeClock) {
  const calls: { path: string; at: number; agent: string }[] = [];
  const fn: FetchFn = async (url, init) => {
    const u = new URL(url);
    calls.push({ path: u.pathname + u.search, at: clock.now().getTime(), agent: init.headers['User-Agent']! });
    const r = route(u.pathname + u.search);
    clock.t += 1000;
    return {
      status: r.status ?? 200,
      headers: { get: () => null },
      arrayBuffer: async () => new TextEncoder().encode(r.body ?? '').buffer as ArrayBuffer,
    };
  };
  return { fn, calls };
}

const listPath = (p: number) => LIST.replace('{page}', String(p));
/** A list page linking notices from..to (refs 900000+). */
const listHtml = (from: number, to: number) =>
  `<html><body><table>${Array.from({ length: to - from + 1 }, (_, i) => from + i)
    .map((n) => `<tr><td><a href="/index.php?page=entreprise.EntrepriseDetailsConsultation&amp;refConsultation=${900000 + n}&amp;orgAcronyme=org${n}">AO ${n}</a></td></tr>`)
    .join('')}</table></body></html>`;

const ROBOTS_ALL_CLOSED = { body: 'User-agent: *\nDisallow: /\n' };
const ROBOTS_403 = { status: 403, body: 'Accès refusé' };
const F5_PAGE = '<html><head><title>Request Rejected</title></head><body>The requested URL was rejected. Please consult with your administrator.<br>Your support ID is: 1234</body></html>';

/** A portal of 3 list pages x 10 notices, every notice page the "ok" fixture, robots.txt as given. */
function portal(robots: Reply, detailOk: string, special: Record<string, Reply> = {}) {
  return (p: string): Reply => {
    if (special[p]) return special[p]!;
    if (p === '/robots.txt') return robots;
    for (let i = 1; i <= 3; i++) if (p === listPath(i)) return { body: listHtml((i - 1) * 10 + 1, i * 10) };
    if (p.includes('EntrepriseDetailsConsultation')) return { body: detailOk };
    return { status: 404, body: 'not found' };
  };
}

// ---------------------------------------------------------------------------------------------

describe('the permission record', () => {
  it('off unless NOTICE_ROBOTS_OVERRIDE names a record', () => {
    expect(overrideFromEnv({})).toBeNull();
    expect(overrideFromEnv({ NOTICE_ROBOTS_OVERRIDE: '' })).toBeNull();
    expect(overrideFromEnv({ NOTICE_ROBOTS_OVERRIDE: 'x.json' }, () => JSON.stringify(OVERRIDE))).toEqual(OVERRIDE);
  });

  it('the record in deploy/ is valid and names the TGR, the date, the scope and the proof folder', async () => {
    const raw = await readFile(new URL('../../deploy/notices/robots-override.json', import.meta.url), 'utf8');
    const o = parseOverride(raw);
    expect(o.granted_by).toContain('TGR');
    expect(o.date).toBe('2026-11-20');
    expect(o.scope).toBe('public tender notices');
    expect(o.proof).toContain('marches-samples/permission');
  });

  it('a set but invalid record is an error, never a silent "on"', () => {
    const bad = (o: unknown) => () => overrideFromEnv({ NOTICE_ROBOTS_OVERRIDE: 'x' }, () => JSON.stringify(o));
    expect(bad({ ...OVERRIDE, scope: 'everything' })).toThrow(/config_invalid/);
    expect(bad({ ...OVERRIDE, proof: '' })).toThrow(/config_invalid/);
    expect(bad({ ...OVERRIDE, date: '20/11/2026' })).toThrow(/config_invalid/);
    expect(bad({ ...OVERRIDE, granted_by: undefined })).toThrow(/config_invalid/);
    expect(() => overrideFromEnv({ NOTICE_ROBOTS_OVERRIDE: 'x' }, () => '{nope')).toThrow(/config_invalid/);
    expect(() =>
      overrideFromEnv({ NOTICE_ROBOTS_OVERRIDE: 'x' }, () => {
        throw new Error('ENOENT');
      }),
    ).toThrow(/config_invalid/);
  });

  it('covers the notice pages only: the list and the notice detail, never tender files or other pages', () => {
    const covers = noticePages(LIST);
    expect(covers(listPath(1))).toBe(true);
    expect(covers(listPath(7))).toBe(true);
    expect(covers(noticeDetailPath('cms', '900101'))).toBe(true);
    expect(covers(DCE)).toBe(false);
    expect(covers('/index.php?page=entreprise.EntrepriseHome')).toBe(false);
    expect(covers('/index.php')).toBe(false);
    expect(covers('/robots.txt')).toBe(false);
    expect(covers('/other.php?page=entreprise.EntrepriseDetailsConsultation')).toBe(false);
    // two page= values (PHP keeps the last one): not covered
    expect(covers(`${noticeDetailPath('cms', '900101')}&page=entreprise.EntrepriseDownloadCompleteDce`)).toBe(false);
  });

  it('NOTICE_LIST_PATH cannot widen the override to another page', () => {
    const covers = noticePages('/index.php?page=entreprise.EntrepriseDownloadCompleteDce&p={page}');
    expect(covers('/index.php?page=entreprise.EntrepriseDownloadCompleteDce&p=1')).toBe(false);
    expect(covers(noticeDetailPath('cms', '900101'))).toBe(true);
  });
});

describe('the fetcher', () => {
  const limits: ImportLimits = { ...CEILINGS };

  it('override off: a robots "Disallow" is obeyed, no request', async () => {
    const clock = new FakeClock(casablancaAt(8));
    const p = fakePortal(() => ({ body: 'x' }), clock);
    const f = new PoliteFetcher(p.fn, clock, limits, AGENT);
    f.setRobots(parseRobots(ROBOTS_ALL_CLOSED.body!));
    expect(await f.get(listPath(1))).toEqual({ kind: 'disallowed' });
    expect(p.calls).toHaveLength(0);
  });

  it('override on: notice pages fetched and logged; a tender file stays closed', async () => {
    const clock = new FakeClock(casablancaAt(8));
    const p = fakePortal(() => ({ body: 'x' }), clock);
    const lines: string[] = [];
    const f = new PoliteFetcher(p.fn, clock, limits, AGENT, { covers: noticePages(LIST), log: (l) => lines.push(l) });
    f.setRobots(parseRobots(ROBOTS_ALL_CLOSED.body!));
    expect((await f.get(listPath(1))).kind).toBe('ok');
    expect((await f.get(noticeDetailPath('cms', '900101'))).kind).toBe('ok');
    expect(await f.get(DCE)).toEqual({ kind: 'disallowed' });
    expect(p.calls.map((c) => c.path)).toEqual([listPath(1), noticeDetailPath('cms', '900101')]);
    expect(f.overridden).toBe(2);
    expect(lines.every((l) => l.includes('override'))).toBe(true);
    expect(p.calls.every((c) => c.agent === 'MosaidBot/1.0 (+https://mosaid.ma/bot/)')).toBe(true);
  });

  it('block pages are seen as refusals, a notice that merely mentions the words is not', () => {
    expect(isChallenge(200, F5_PAGE)).toBe(true);
    expect(isChallenge(200, '<html><head><title>Accès refusé</title></head><body>x</body></html>')).toBe(true);
    expect(isChallenge(500, '<html><body>Accès refusé</body></html>')).toBe(true);
    // a short 200 page saying it in the body is a block page; a long notice that mentions it is not
    expect(isChallenge(200, '<html><head><title>Portail</title></head><body><h1>Accès refusé</h1></body></html>')).toBe(true);
    const longNotice = `<html><head><title>Avis</title></head><body>${'Objet : travaux de voirie. '.repeat(200)}Accès refusé aux véhicules lourds</body></html>`;
    expect(isChallenge(200, longNotice)).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------

/** The import's database side, in memory (the real store is tested in notices-importer.test.ts). */
function memStore() {
  const runs: { status: string | null }[] = [];
  const published: ParsedNotice[] = [];
  const store: NoticeStore = {
    history: async (n) => runs.slice(-n).reverse().map((r) => r.status ?? 'ok'),
    begin: async () => {
      runs.push({ status: 'running' });
      return String(runs.length - 1);
    },
    known: async () => [],
    publish: async (_run, ns) => {
      published.push(...ns);
      return { new: ns.length, known: 0 };
    },
    end: async (run, _r, _k, _u, stopped) => {
      runs[Number(run)]!.status = stopped;
    },
  };
  return { store, runs, published };
}

describe('a night of import with the override', () => {
  async function night(route: (p: string) => Reply, override: RobotsOverride | null, m: ReturnType<typeof memStore>, resume = false) {
    const clock = new FakeClock(casablancaAt(8));
    const p = fakePortal(route, clock);
    const lim: ImportLimits = { ...CEILINGS, maxListPages: 1 };
    const logs: string[] = [];
    const alerts: string[] = [];
    const fetcher = new PoliteFetcher(p.fn, clock, lim, AGENT, override ? { covers: noticePages(LIST), log: (l) => logs.push(l) } : null);
    const s = await runImport(
      { store: m.store, fetcher, clock, limits: lim, listPath: LIST, rawDir: null, log: (l) => logs.push(l), alert: (l) => alerts.push(l), override },
      { resume },
    );
    return { s, calls: p.calls, logs, alerts };
  }

  it('override off: a refused robots.txt stops the night after one request, as before', async () => {
    const ok = await fixture('detail-ok.html');
    const r = await night(portal(ROBOTS_403, ok), null, memStore());
    expect(r.s.stopped).toBe('blocked');
    expect(r.calls.map((c) => c.path)).toEqual(['/robots.txt']);
  });

  it('override on: robots.txt refused is logged; the list and the notices are read, paced, and published', async () => {
    const ok = await fixture('detail-ok.html');
    const m = memStore();
    const r = await night(portal(ROBOTS_403, ok), OVERRIDE, m);
    expect(r.s.stopped).toBeNull();
    expect(r.calls[0]!.path).toBe('/robots.txt');
    expect(r.calls[1]!.path).toBe(listPath(1));
    expect(r.calls).toHaveLength(1 + 1 + 10);
    expect(r.calls.some((c) => c.path.includes('Dce'))).toBe(false);
    for (let i = 1; i < r.calls.length; i++) expect(r.calls[i]!.at - r.calls[i - 1]!.at).toBeGreaterThanOrEqual(10_000);
    expect(m.published).toHaveLength(10);
    expect(r.logs.some((l) => l.includes('robots.txt override ON') && l.includes('TGR'))).toBe(true);
  });

  it('override on: the first refusal halts the import at once, and it stays halted until --resume', async () => {
    const ok = await fixture('detail-ok.html');
    const m = memStore();
    const first = await night(portal(ROBOTS_403, ok, { [listPath(1)]: { status: 403 } }), OVERRIDE, m);
    expect(first.s.stopped).toBe('halted');
    expect(first.calls.map((c) => c.path)).toEqual(['/robots.txt', listPath(1)]);
    expect(first.alerts.some((a) => a.includes('HALTED'))).toBe(true);

    const next = await night(portal({ body: 'User-agent: *\nAllow: /\n' }, ok), OVERRIDE, m);
    expect(next.s.stopped).toBe('halted');
    expect(next.calls).toHaveLength(0);

    const resumed = await night(portal({ body: 'User-agent: *\nAllow: /\n' }, ok), OVERRIDE, m, true);
    expect(resumed.s.stopped).toBeNull();
  });

  it('the full sweep publishes as it goes (every N notices), the same notices in the end', async () => {
    const ok = await fixture('detail-ok.html');
    const m = memStore();
    const batches: number[] = [];
    const publish = m.store.publish.bind(m.store);
    m.store.publish = async (run, ns) => {
      batches.push(ns.length);
      return publish(run, ns);
    };
    const clock = new FakeClock(casablancaAt(8));
    const p = fakePortal(portal(ROBOTS_403, ok), clock);
    const lim: ImportLimits = { ...CEILINGS, maxListPages: 1 };
    const fetcher = new PoliteFetcher(p.fn, clock, lim, AGENT, { covers: noticePages(LIST), log: () => {} });
    const s = await runImport({ store: m.store, fetcher, clock, limits: lim, listPath: LIST, rawDir: null, log: () => {}, alert: () => {}, override: OVERRIDE, publishEvery: 4 });
    expect(s.stopped).toBeNull();
    expect(batches).toEqual([4, 4, 2]);
    expect(m.published).toHaveLength(10);
    expect(s.published).toEqual({ new: 10, known: 0 });
  });

  it('the portal "unavailable" (503) three times in a row: stop for now, not halted, nothing more asked', async () => {
    const ok = await fixture('detail-ok.html');
    const m = memStore();
    const clock = new FakeClock(casablancaAt(8));
    const base = portal(ROBOTS_403, ok);
    const p = fakePortal((path) => (/refConsultation=90000[3-9]/.test(path) ? { status: 503, body: 'Service Unavailable' } : base(path)), clock);
    const lim: ImportLimits = { ...CEILINGS, maxListPages: 1 };
    const fetcher = new PoliteFetcher(p.fn, clock, lim, AGENT, { covers: noticePages(LIST), log: () => {} });
    const alerts: string[] = [];
    const s = await runImport({ store: m.store, fetcher, clock, limits: lim, listPath: LIST, rawDir: null, log: () => {}, alert: (a) => alerts.push(a), override: OVERRIDE });
    expect(s.stopped).toBe('error');
    expect(p.calls.filter((c) => c.path.includes('EntrepriseDetailsConsultation'))).toHaveLength(2 + 3);
    expect(m.published).toHaveLength(2); // what was read is kept
    expect(alerts.some((a) => a.includes('unavailable'))).toBe(true);
    expect(m.runs.at(-1)!.status).toBe('error'); // not halted: the next run goes on
  });

  it('the full sweep stops reading after N closed notices in a row (the list runs latest deadline first)', async () => {
    const ok = await fixture('detail-ok.html');
    const closed = ok.replace(/09\/12\/2030/g, '09/12/2029');
    expect(closed).not.toBe(ok);
    const m = memStore();
    const clock = new FakeClock(casablancaAt(8));
    const base = portal(ROBOTS_403, ok);
    const p = fakePortal((path) => (/refConsultation=90000([4-9]|10)\b/.test(path) || path.includes('900010') ? { body: closed } : base(path)), clock);
    const lim: ImportLimits = { ...CEILINGS, maxListPages: 1 };
    const fetcher = new PoliteFetcher(p.fn, clock, lim, AGENT, { covers: noticePages(LIST), log: () => {} });
    const s = await runImport({ store: m.store, fetcher, clock, limits: lim, listPath: LIST, rawDir: null, log: () => {}, alert: () => {}, override: OVERRIDE, stopAfterClosed: 3 });
    expect(s.stopped).toBeNull();
    // 3 open, then 3 closed in a row: stop (notices 7-10 never asked)
    expect(p.calls.filter((c) => c.path.includes('EntrepriseDetailsConsultation'))).toHaveLength(6);
    expect(m.published).toHaveLength(6);
  });

  it('the sweep writes only to a database on this computer; the record says who allowed it', async () => {
    expect(isLocalDatabaseUrl('postgres://u:p@localhost:5432/erp')).toBe(true);
    expect(isLocalDatabaseUrl('postgresql://u:p@127.0.0.1:28543/erp')).toBe(true);
    expect(isLocalDatabaseUrl('postgres://u:p@db.mosaid.ma:5432/erp')).toBe(false);
    expect(isLocalDatabaseUrl('postgres://u:p@10.0.0.5/erp')).toBe(false);
    expect(isLocalDatabaseUrl('not a url')).toBe(false);
    const raw = await readFile(new URL('../../deploy/notices/robots-override.json', import.meta.url), 'utf8');
    expect(parseOverride(raw).full_sweep).toMatch(/local test copy only/);
    expect(SWEEP_LIMITS.minIntervalMs).toBe(10_000);
    expect(() => parseOverride(JSON.stringify({ ...OVERRIDE, full_sweep: '' }))).toThrow(/config_invalid/);
  });

  it('override on: a 429 on robots.txt ("slow down") still stops and halts, nothing more asked', async () => {
    const r = await night(portal({ status: 429 }, await fixture('detail-ok.html')), OVERRIDE, memStore());
    expect(r.s.stopped).toBe('halted');
    expect(r.calls).toHaveLength(1);
  });

  it('override on: a block page in the middle of the notices halts; nothing more is asked', async () => {
    const ok = await fixture('detail-ok.html');
    const m = memStore();
    const r = await night(portal(ROBOTS_ALL_CLOSED, ok, { [noticeDetailPath('org4', '900004')]: { body: F5_PAGE } }), OVERRIDE, m);
    expect(r.s.stopped).toBe('halted');
    expect(r.calls).toHaveLength(1 + 1 + 4);
    expect(r.calls.at(-1)!.path).toBe(noticeDetailPath('org4', '900004'));
  });
});

// ---------------------------------------------------------------------------------------------

describe('lot pages (0213; Ali, 2026-11-20: "read the lots")', () => {
  const LOTS_OK: RobotsOverride = { ...OVERRIDE, lot_pages: 'Allowed by Ali on 2026-11-20' };
  /** notices 2 and 5 have lots (their page links the lot page); every lot page answers the invented one. */
  async function route(special: Record<string, Reply> = {}) {
    const ok = await fixture('detail-ok.html');
    const lotsPage = await fixture('lots-portal-layout.html');
    const withLink = (n: number) =>
      ok.replace('</body>', `<a href="javascript:popUp('index.php?page=commun.PopUpDetailLots&orgAccronyme=org${n}&refConsultation=${900000 + n}&lang=fr','yes')">Détail des lots</a></body>`);
    return (p: string): Reply => {
      if (special[p]) return special[p]!;
      if (p.includes('PopUpDetailLots')) return { body: lotsPage };
      for (const n of [2, 5]) if (p === noticeDetailPath(`org${n}`, String(900000 + n))) return { body: withLink(n) };
      return portal(ROBOTS_403, ok)(p);
    };
  }
  async function night(override: RobotsOverride, special: Record<string, Reply> = {}) {
    const clock = new FakeClock(casablancaAt(8));
    const p = fakePortal(await route(special), clock);
    const lim: ImportLimits = { ...CEILINGS, maxListPages: 1 };
    const m = memStore();
    const fetcher = new PoliteFetcher(p.fn, clock, lim, AGENT, { covers: noticePages(LIST, { lots: !!override.lot_pages }), log: () => {} });
    const s = await runImport({ store: m.store, fetcher, clock, limits: lim, listPath: LIST, rawDir: null, log: () => {}, alert: () => {}, override });
    return { s, calls: p.calls, m };
  }
  const lotCalls = (calls: { path: string }[]) => calls.filter((c) => c.path.includes('PopUpDetailLots')).map((c) => c.path);

  it('without lot_pages in the record: never asked, the notices have no lots', async () => {
    const r = await night(OVERRIDE);
    expect(lotCalls(r.calls)).toEqual([]);
    expect(r.m.published.every((n) => n.lots.length === 0)).toBe(true);
    // and the fetcher refuses the page even if asked
    const clock = new FakeClock(casablancaAt(8));
    const f = new PoliteFetcher(fakePortal(() => ({ body: 'x' }), clock).fn, clock, { ...CEILINGS }, AGENT, { covers: noticePages(LIST), log: () => {} });
    expect(await f.get(noticeLotsPath('org2', '900002'))).toEqual({ kind: 'disallowed' });
  });

  it('with lot_pages: one lot page per notice with lots, paced, the lots published with the notice', async () => {
    const r = await night(LOTS_OK);
    expect(r.s.stopped).toBeNull();
    expect(lotCalls(r.calls)).toEqual([noticeLotsPath('org2', '900002'), noticeLotsPath('org5', '900005')]);
    for (let i = 1; i < r.calls.length; i++) expect(r.calls[i]!.at - r.calls[i - 1]!.at).toBeGreaterThanOrEqual(10_000);
    const two = r.m.published.find((n) => n.ref === '900002')!;
    expect(two.lots.map((l) => [l.lot_no, l.estimate_centimes])).toEqual([
      [1, 450_000_000],
      [2, 196_000_050],
    ]);
    expect(r.m.published.find((n) => n.ref === '900001')!.lots).toEqual([]);
  });

  it('a refused lot page halts the import; nothing more is asked', async () => {
    const r = await night(LOTS_OK, { [noticeLotsPath('org2', '900002')]: { status: 403 } });
    expect(r.s.stopped).toBe('halted');
    expect(r.calls.at(-1)!.path).toBe(noticeLotsPath('org2', '900002'));
  });

  it('a lot page that cannot be read leaves the lots empty; the notice is still published', async () => {
    const r = await night(LOTS_OK, { [noticeLotsPath('org2', '900002')]: { status: 500 } });
    expect(r.s.stopped).toBeNull();
    expect(r.m.published.find((n) => n.ref === '900002')!.lots).toEqual([]);
  });
});

// ---------------------------------------------------------------------------------------------

describe('the probe with the override', () => {
  async function probe(route: (p: string) => Reply, opts: { override?: RobotsOverride | null; notices?: number; listPages?: number; at?: Date } = {}) {
    const clock = new FakeClock(opts.at ?? casablancaAt(8));
    const p = fakePortal(route, clock);
    const outDir = await mkdtemp(join(tmpdir(), 'mi0o-'));
    const report = await runProbe({
      fetchFn: p.fn,
      clock,
      agent: AGENT,
      infoUrl: BOT_INFO_URL,
      listPath: LIST,
      outDir,
      checkBotPage: async () => true,
      maxNotices: opts.notices,
      maxListPages: opts.listPages,
      override: opts.override === undefined ? OVERRIDE : opts.override,
    });
    return { report, calls: p.calls, outDir };
  }

  it('off: a refused robots.txt still stops at request 1', async () => {
    const { report, calls } = await probe(portal(ROBOTS_403, await fixture('detail-ok.html')), { override: null, notices: 25, listPages: 3 });
    expect(report.stopped).toBe('robots_refused');
    expect(calls).toHaveLength(1);
  });

  it('off: asking for 30 notices changes nothing, still three pages at most', async () => {
    const { report, calls } = await probe(portal({ body: 'User-agent: *\nAllow: /\n' }, await fixture('detail-ok.html')), { override: null, notices: 30, listPages: 3 });
    expect(report.stopped).toBeNull();
    expect(calls).toHaveLength(3);
  });

  it('on: a 429 or a block page on robots.txt behaves as Ali decided (429 stops; block page logged, list tried)', async () => {
    const slow = await probe(portal({ status: 429 }, await fixture('detail-ok.html')), { notices: 25, listPages: 3 });
    expect(slow.report.stopped).toBe('robots_refused');
    expect(slow.calls).toHaveLength(1);
    const f5 = await probe(portal({ body: F5_PAGE }, await fixture('detail-ok.html'), { [listPath(1)]: { body: F5_PAGE } }), { notices: 25, listPages: 3 });
    expect(f5.report.robots).toMatchObject({ status: 'refused', why: 'challenge' });
    expect(f5.report.stopped).toBe('blocked');
    expect(f5.calls).toHaveLength(2);
  });

  it('on: 25 notices over 3 list pages, cap and pace kept, notices and label report saved', async () => {
    const { report, calls, outDir } = await probe(portal(ROBOTS_403, await fixture('detail-ok.html')), { notices: 25, listPages: 3 });
    expect(report.stopped).toBeNull();
    expect(report.robots.status).toBe('refused');
    expect(report.list?.pages).toBe(3);
    expect(report.notices).toEqual({ asked: 25, ok: 25, partiel: 0, illisible: 0, getError: 0 });
    expect(calls).toHaveLength(1 + 3 + 25);
    for (let i = 1; i < calls.length; i++) expect(calls[i]!.at - calls[i - 1]!.at).toBeGreaterThanOrEqual(10_000);
    expect(calls.every((c) => c.agent === AGENT)).toBe(true);
    expect(report.overridden).toBe(3 + 25);
    const saved = JSON.parse(await readFile(join(outDir, 'notices.json'), 'utf8')) as ParsedNotice[];
    expect(saved).toHaveLength(25);
    expect(report.labels).toBeDefined();
  });

  it('on: never more than 30 notices, whatever is asked', async () => {
    const { report, calls } = await probe(portal(ROBOTS_ALL_CLOSED, await fixture('detail-ok.html')), { notices: 500, listPages: 9 });
    expect(PROBE_MAX_NOTICES).toBe(30);
    expect(report.notices?.asked).toBe(30);
    expect(calls).toHaveLength(1 + 3 + 30);
  });

  it('on: a block page on a notice stops the probe there', async () => {
    const { report, calls } = await probe(portal(ROBOTS_403, await fixture('detail-ok.html'), { [noticeDetailPath('org5', '900005')]: { status: 429 } }), { notices: 25, listPages: 3 });
    expect(report.stopped).toBe('blocked');
    expect(calls).toHaveLength(1 + 3 + 5);
  });

  it('on: only inside the morning window (started at 11:59, it stops when 12:00 comes)', async () => {
    const at = new Date(casablancaAt(11, 59).getTime());
    const { report, calls } = await probe(portal(ROBOTS_403, await fixture('detail-ok.html')), { notices: 25, listPages: 3, at });
    expect(report.stopped).toBe('window_ended');
    expect(calls.length).toBeLessThanOrEqual(7);
    const outside = await probe(portal(ROBOTS_403, await fixture('detail-ok.html')), { notices: 25, at: casablancaAt(12) });
    expect(outside.report.stopped).toBe('window_ended');
    expect(outside.calls).toHaveLength(0);
  });

  it('on with anyHour (--now): runs at midday, same pace and cap', async () => {
    const clock = new FakeClock(casablancaAt(12));
    const p = fakePortal(portal(ROBOTS_403, await fixture('detail-ok.html')), clock);
    const report = await runProbe({
      fetchFn: p.fn, clock, agent: AGENT, infoUrl: BOT_INFO_URL, listPath: LIST, outDir: await mkdtemp(join(tmpdir(), 'mi0n-')),
      checkBotPage: async () => true, maxNotices: 25, maxListPages: 3, override: OVERRIDE, anyHour: true,
    });
    expect(report.stopped).toBeNull();
    expect(p.calls).toHaveLength(1 + 3 + 25);
    for (let i = 1; i < p.calls.length; i++) expect(p.calls[i]!.at - p.calls[i - 1]!.at).toBeGreaterThanOrEqual(10_000);
  });
});
