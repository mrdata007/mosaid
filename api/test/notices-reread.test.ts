// 0698 (Ali, 2026-11-27: "re-read followed notices: YES") through the importer, end to end on a FAKE portal and a FAKE
// clock with the real database (PGlite, importer role): a notice FOLLOWED by a company is read again at J-7 and at
// J-2 (never one nobody follows), with what is left of the night's budget, at the same pace (10 s); the page read
// overwrites what it gives; a page that cannot be read is flagged (the person checks the portal).
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { CEILINGS, casablancaHour, noticeDetailPath, userAgent, type ImportLimits } from '../src/notices/config.js';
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
const inDays = (days: number, h = 10) => {
  const d = new Date(Date.now() + days * 86_400_000);
  return `${d.toISOString().slice(0, 10)}T${String(h).padStart(2, '0')}:00`;
};
const notice = (ref: string, deadline: string) => ({
  org: 'rr', ref, procedure: 'aoo', nature: 'travaux', reference: `R${ref}/2030`, object: `Travaux ${ref}`, buyer_name: `Commune ${ref}`,
  place: 'Ville', estimate_centimes: 1_000_000, caution_centimes: 100_000, submission_deadline_local: deadline, missing: [],
});
const row = async (ref: string) =>
  (await t.asAdmin((q) => q<{ reread: boolean; stage: number; failed: boolean; object: string }>(
    'SELECT reread_at IS NOT NULL AS reread, reread_stage AS stage, reread_failed_at IS NOT NULL AS failed, object FROM tender_notices WHERE portal_ref = $1', [ref])))[0]!;

beforeAll(async () => {
  t = await createTestDb();
  store = dbNoticeStore(t.db);
  detailPage = await fixture('detail-portal-layout.html');
  await t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_notice_importer');
    const run = (await q<{ id: string }>('SELECT app.notice_import_begin()::text AS id'))[0]!.id;
    await q('SELECT app.notice_import_publish($1, $2::jsonb)', [
      run,
      JSON.stringify([notice('9001', inDays(6)), notice('9002', inDays(1, 23)), notice('9003', inDays(3)), notice('9004', inDays(30))]),
    ]);
    await q('SELECT app.notice_import_end($1, 0, 0, 0, NULL)', [run]);
  });
  // a company follows 9001 (J-6), 9002 (J-1) and 9004 (J-30, not due); nobody follows 9003
  const A = await seedCompany(t, 'BTP test re-read');
  await t.asAdmin((q) =>
    q(`INSERT INTO tenders (company_id, reference, buyer_name, object, nature, stage, created_by, notice_id)
       SELECT $1, 'T-' || n.portal_ref, 'Commune', 'objet', 'travaux', 'etude', $2, n.id FROM tender_notices n WHERE n.portal_ref IN ('9001', '9002', '9004')`,
      [A.companyId, A.userIds.owner]),
  );
}, 180_000);
afterAll(async () => {
  await t.db.close();
});

async function night(route: (p: string) => Reply, lim: Partial<ImportLimits> = {}) {
  const clock = new FakeClock(casablancaAt(8));
  const p = fakePortal(route, clock);
  const limits: ImportLimits = { ...CEILINGS, maxListPages: 1, ...lim };
  const fetcher = new PoliteFetcher(p.fn, clock, limits, AGENT, { covers: noticePages(LIST, { lots: true }), log: () => {} });
  const s = await runImport({ store, fetcher, clock, limits, listPath: LIST, rawDir: null, log: () => {}, alert: () => {}, override: OVERRIDE });
  return { s, calls: p.calls.map((c) => c.path), at: p.calls.map((c) => c.at) };
}
const portal =
  (special: Record<string, Reply> = {}) =>
  (p: string): Reply => {
    if (special[p]) return special[p]!;
    if (p === '/robots.txt') return { status: 403 };
    if (p === LIST.replace('{page}', '1')) return { body: '<html><body>Aucune consultation</body></html>' };
    if (p.includes('EntrepriseDetailsConsultation')) return { body: detailPage };
    return { status: 404 };
  };

describe('J-7 / J-2 re-read of followed notices (0698)', () => {
  it('only the followed notices due; paced; the page overwrites; a failed page is flagged; never twice for a stage', async () => {
    const r = await night(portal({ [noticeDetailPath('rr', '9002')]: { status: 500 } }));
    expect(r.s.stopped).toBeNull();
    const details = r.calls.filter((c) => c.includes('EntrepriseDetailsConsultation'));
    expect(details.sort()).toEqual([noticeDetailPath('rr', '9001'), noticeDetailPath('rr', '9002')].sort());
    for (let i = 1; i < r.at.length; i++) expect(r.at[i]! - r.at[i - 1]!).toBeGreaterThanOrEqual(10_000);
    expect(r.s.reread).toBe(2);
    const a = await row('9001');
    expect(a).toMatchObject({ reread: true, stage: 7, failed: false });
    expect(a.object).not.toBe('Travaux 9001'); // the portal page's object overwrote it
    expect(await row('9002')).toMatchObject({ reread: false, stage: 2, failed: true });
    expect(await row('9003')).toMatchObject({ reread: false, stage: 0 });
    expect(await row('9004')).toMatchObject({ reread: false, stage: 0 });
    // a second night: nothing due any more (each stage once)
    const r2 = await night(portal());
    expect(r2.calls.filter((c) => c.includes('EntrepriseDetailsConsultation'))).toEqual([]);
  });

  it('no budget left after the night: nothing re-read', async () => {
    await t.asAdmin((q) => q(`UPDATE tender_notices SET reread_stage = 0, reread_at = NULL, reread_failed_at = NULL WHERE portal_ref IN ('9001', '9002')`));
    const r = await night(portal(), { maxRequests: 2 });
    expect(r.calls.filter((c) => c.includes('EntrepriseDetailsConsultation'))).toEqual([]);
    expect(r.s.reread ?? 0).toBe(0);
  });
});
