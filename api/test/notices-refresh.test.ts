// 0218 through the importer, end to end on a FAKE portal and a FAKE clock with the real database (PGlite,
// importer role): after the new notices, the night refreshes once the open notices read before the details /
// lots and tries again a failed lot page; same pace, caps and stops; a refusal there halts too.
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { centimesAsNumbers, createTestDb, type TestDb } from '../../db/src/testing.js';
import { CEILINGS, casablancaHour, noticeDetailPath, noticeLotsPath, userAgent, type ImportLimits } from '../src/notices/config.js';
import { PoliteFetcher, type Clock, type FetchFn } from '../src/notices/fetcher.js';
import { runImport } from '../src/notices/importer.js';
import { noticePages, type RobotsOverride } from '../src/notices/permission.js';
import { dbNoticeStore, type NoticeStore } from '../src/notices/store.js';

const FIX = new URL('./fixtures/notices/', import.meta.url);
const fixture = (name: string) => readFile(new URL(name, FIX), 'utf8');
const AGENT = userAgent('https://mosaid.ma/bot/');
const LIST = '/index.php?page=entreprise.EntrepriseAdvancedSearch&AllCons&PagerTop={page}';
const OVERRIDE: RobotsOverride = { granted_by: 'TGR (verbal)', date: '2026-11-20', scope: 'public tender notices', proof: 'folder', lot_pages: 'Allowed by Ali' };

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
interface Reply {
  status?: number;
  body?: string;
}
function fakePortal(route: (p: string) => Reply, clock: FakeClock) {
  const calls: { path: string; at: number }[] = [];
  const fn: FetchFn = async (url) => {
    const u = new URL(url);
    calls.push({ path: u.pathname + u.search, at: clock.now().getTime() });
    const r = route(u.pathname + u.search);
    clock.t += 1000;
    return { status: r.status ?? 200, headers: { get: () => null }, arrayBuffer: async () => new TextEncoder().encode(r.body ?? '').buffer as ArrayBuffer };
  };
  return { fn, calls };
}

let t: TestDb;
let store: NoticeStore;
let detailPage: string;
let lotsPage: string;
const future = (days: number) => `${new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)}T10:00`;
const notice = (ref: string, over: Record<string, unknown> = {}) => ({
  org: 'fic',
  ref,
  procedure: 'aoo',
  nature: 'travaux',
  reference: `F${ref}/2030`,
  object: `Travaux ${ref}`,
  buyer_name: `Commune ${ref}`,
  place: 'Ville',
  estimate_centimes: null,
  caution_centimes: 100_000,
  submission_deadline_local: future(40),
  missing: ['estimate'],
  ...over,
});
const row = async (ref: string) => centimesAsNumbers((await t.asAdmin((q) => q<Record<string, unknown>>('SELECT * FROM tender_notices WHERE portal_ref = $1', [ref])))[0]!);
const lotCount = async (ref: string) =>
  (await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM tender_notice_lots l JOIN tender_notices n ON n.id = l.notice_id WHERE n.portal_ref = $1', [ref])))[0]!.n;

beforeAll(async () => {
  t = await createTestDb();
  store = dbNoticeStore(t.db);
  detailPage = (await fixture('detail-portal-layout.html')).replace(
    '</body>',
    `<a href="javascript:popUp('index.php?page=commun.PopUpDetailLots&orgAccronyme=fic&refConsultation=1&lang=fr','yes')">Détail des lots</a></body>`,
  );
  lotsPage = await fixture('lots-portal-layout.html');
  // three notices stored "before 0212 / 0213" (detail_level 0), one whose lot page failed
  await t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_notice_importer');
    const run = (await q<{ id: string }>('SELECT app.notice_import_begin()::text AS id'))[0]!.id;
    await q('SELECT app.notice_import_publish($1, $2::jsonb)', [
      run,
      JSON.stringify([
        notice('7001', { submission_deadline_local: future(40) }),
        notice('7002', { submission_deadline_local: future(41) }),
        notice('7003', { submission_deadline_local: future(42) }),
        notice('7004', { lots_failed: true, estimate_centimes: 1, missing: [], submission_deadline_local: future(43) }),
      ]),
    ]);
    await q('SELECT app.notice_import_end($1, 0, 0, 0, NULL)', [run]);
  });
  await t.asAdmin((q) => q(`UPDATE tender_notices SET detail_level = 0 WHERE portal_ref IN ('7001', '7002', '7003')`));
});
afterAll(async () => {
  await t.db.close();
});

async function night(route: (p: string) => Reply, lim: Partial<ImportLimits> = {}) {
  const clock = new FakeClock(casablancaAt(8));
  const p = fakePortal(route, clock);
  const limits: ImportLimits = { ...CEILINGS, maxListPages: 1, ...lim };
  const fetcher = new PoliteFetcher(p.fn, clock, limits, AGENT, { covers: noticePages(LIST, { lots: true }), log: () => {} });
  const alerts: string[] = [];
  const s = await runImport({ store, fetcher, clock, limits, listPath: LIST, rawDir: null, log: () => {}, alert: (a) => alerts.push(a), override: OVERRIDE });
  return { s, calls: p.calls.map((c) => c.path), at: p.calls.map((c) => c.at), alerts };
}
/** A portal whose list holds no new notice: only the refresh pass reads pages. */
const portal =
  (special: Record<string, Reply> = {}) =>
  (p: string): Reply => {
    if (special[p]) return special[p]!;
    if (p === '/robots.txt') return { status: 403 };
    if (p === LIST.replace('{page}', '1')) return { body: '<html><body>Aucune consultation</body></html>' };
    if (p.includes('PopUpDetailLots')) return { body: lotsPage };
    if (p.includes('EntrepriseDetailsConsultation')) return { body: detailPage };
    return { status: 404 };
  };

describe('the refresh pass (0218)', () => {
  it('budget too small: refreshes only what fits (two pages per notice)', async () => {
    const r = await night(portal(), { maxRequests: 4 });
    // robots + list = 2, 2 left -> one notice due (the soonest), its page + lot page
    expect(r.calls.filter((c) => c.includes('EntrepriseDetailsConsultation'))).toHaveLength(1);
    expect(r.s.refreshed).toBe(1);
    expect(r.calls).toContain(noticeDetailPath('fic', '7001')); // the soonest deadline first
  });

  it('refreshes the rest once: details filled, lots added, sums, status; a failed lot page tried again; paced', async () => {
    const r = await night(portal({ [noticeDetailPath('fic', '7003')]: { status: 500 } }));
    expect(r.s.stopped).toBeNull();
    for (let i = 1; i < r.at.length; i++) expect(r.at[i]! - r.at[i - 1]!).toBeGreaterThanOrEqual(10_000);
    expect(r.calls).toContain(noticeLotsPath('fic', '7004'));
    expect(r.calls.filter((c) => c.includes('EntrepriseDetailsConsultation') && c.includes('7004'))).toEqual([]); // lot page only
    const refreshed = await row('7002');
    expect(refreshed).toMatchObject({
      notice_type: 'Annonce de consultation',
      opening_place: "Salle de réunion fictive, Ville d'Essai",
      detail_level: 1,
      estimate_centimes: 450_000_000 + 196_000_050,
      estimate_from_lots: true,
      caution_centimes: 100_000, // its own, kept
      parse_status: 'ok',
    });
    expect(await row('7003')).toMatchObject({ detail_level: 1, notice_type: null }); // could not be read: done anyway
    expect(await row('7004')).toMatchObject({ lots_retry: 2 });
    expect(await lotCount('7004')).toBe(2);
    // nothing left to refresh: a next night asks only robots + list
    const again = await night(portal());
    expect(again.calls).toEqual(['/robots.txt', LIST.replace('{page}', '1')]);
  });

  it('a refusal during the refresh halts the import', async () => {
    await t.asAdmin((q) => q(`UPDATE tender_notices SET detail_level = 0 WHERE portal_ref = '7001'`));
    const r = await night(portal({ [noticeDetailPath('fic', '7001')]: { status: 403 } }));
    expect(r.s.stopped).toBe('halted');
    expect(r.calls.at(-1)).toBe(noticeDetailPath('fic', '7001'));
  });
});
