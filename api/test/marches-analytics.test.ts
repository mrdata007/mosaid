// Marchés > Analyse, the full picture (1626): marches_reco.overview / market / contracts. Every figure is worked out by
// hand from a few rows: a won tender counts its won lot only, an HT or missing amount is never added, the previous
// period is kept apart, a rate needs 5 results, the nature filter, the regions of the public notices, the company wall,
// and contracts.view for the contracts (tenders.view alone is refused). Invented data only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { OpOutput } from '@erp/contract';
import { marchesRecoContracts, marchesRecoMarket, marchesRecoOverview } from '@erp/contract';
import { seedCompany, type Role, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, mirrorSessions, poolFor, testConfig } from './helpers.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tok = (c: SeededCompany, role: Role) => {
  const k = `${c.companyId}.${role}`;
  contexts.set(k, { userId: c.userIds[role], companyId: c.companyId, deviceId: c.deviceId, isShop: false });
  return k;
};
async function op(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await op(name, token, payload);
  if (r.status !== 200) throw new Error(`${name}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}
type Overview = OpOutput<typeof marchesRecoOverview>;
type Market = OpOutput<typeof marchesRecoMarket>;
type Contracts = OpOutput<typeof marchesRecoContracts>;

interface Tender {
  ref: string;
  stage: string;
  buyer?: string;
  nature?: string;
  estimate?: number;
  /** HT centimes per lot; `result` of the lot. */
  lots?: { ht: number; result: string | null; weBid?: boolean }[];
  winner?: { name: string; amount: number; rank: number };
  /** Days before today. */
  created?: number;
  filed?: number;
  result?: number;
}
/** A tender written straight in the tables, at the dates the test needs (the ops always write "now"). */
async function tender(x: Tender) {
  await t.asAdmin(async (q) => {
    const filed = ['depose', 'gagne', 'perdu'].includes(x.stage);
    const decided = ['gagne', 'perdu'].includes(x.stage);
    const id = (
      await q<{ id: string }>(
        `INSERT INTO tenders (company_id, reference, buyer_name, object, nature, stage, estimate_centimes, submission_deadline, created_at, created_by, responsible_user_id,
                              submitted_at, submitted_by, submitted_rev, result_at, winner_name, winning_amount_centimes, our_rank)
         VALUES ($1, $2, $3, 'Travaux ' || $2, $4, $5, $6, now() + interval '3 days', now() - make_interval(days => $7), $8, $8,
                 now() - make_interval(days => $9), $10, $11, now() - make_interval(days => $12), $13, $14, $15) RETURNING id::text AS id`,
        [A.companyId, x.ref, x.buyer ?? 'Commune de Salé', x.nature ?? 'travaux', x.stage, x.estimate ?? null, x.created ?? 0, A.userIds.owner,
          filed ? (x.filed ?? 0) : null, filed ? A.userIds.owner : null, filed ? 1 : null, decided ? (x.result ?? 0) : null,
          x.winner?.name ?? null, x.winner?.amount ?? null, x.winner?.rank ?? null],
      )
    )[0]!.id;
    for (const [i, l] of (x.lots ?? []).entries()) {
      const lot = (await q<{ id: string }>(`INSERT INTO tender_lots (company_id, tender_id, lot_no, object, we_bid, result) VALUES ($1, $2, $3, 'Lot', $4, $5) RETURNING id::text AS id`, [A.companyId, id, i + 1, l.weBid ?? true, l.result]))[0]!.id;
      await q(
        `INSERT INTO tender_price_lines (company_id, tender_id, lot_id, position, kind, designation, unit, quantity, unit_price_centimes, vat_rate_bp, ht_centimes, vat_centimes, ttc_centimes)
         VALUES ($1, $2, $3, $4, 'prix', 'Prix', 'u', 1, $5, 2000, $5, $6, $7)`,
        [A.companyId, id, lot, i + 1, l.ht, l.ht / 5, l.ht + l.ht / 5],
      );
    }
  });
}
const history = (x: object) => ({ clientEventId: crypto.randomUUID(), fields: { nature: 'travaux', buyerName: 'Commune de Rabat', object: 'Voirie', ...x } });
const dayAgo = async (sql: string) => (await t.asAdmin((q) => q<{ d: string }>(`SELECT to_char((${sql})::date, 'YYYY-MM-DD') AS d`)))[0]!.d;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'BTP A');
  B = await seedCompany(t, 'BTP B');
  pool = poolFor(t);
  app = buildServer({ config: testConfig(), db: pool, sessions: mirrorSessions(sessions) });
  await tender({ ref: 'T1', stage: 'repere', estimate: 100_000_000 });
  await tender({ ref: 'T2', stage: 'depose', lots: [{ ht: 100_000, result: null }, { ht: 900_000, result: null, weBid: false }] });
  await tender({ ref: 'T3', stage: 'gagne', lots: [{ ht: 100_000, result: 'gagne' }, { ht: 500_000, result: 'perdu' }] });
  await tender({ ref: 'T4', stage: 'perdu', lots: [{ ht: 100_000, result: 'perdu' }], winner: { name: 'Rival SARL', amount: 100_000, rank: 2 } });
  await tender({ ref: 'T5', stage: 'perdu', nature: 'services', lots: [{ ht: 100_000, result: 'perdu' }], winner: { name: 'RIVAL  sarl', amount: 119_000, rank: 3 } });
  const o = tok(A, 'owner');
  const today = await dayAgo(`app._casablanca_day(now())`);
  const before = await dayAgo(`app._casablanca_day(now()) - interval '12 months'`);
  await data('marches_reco.history_save', o, history({ decidedOn: today, result: 'gagne', ourAmountCentimes: 300_000 }));
  await data('marches_reco.history_save', o, history({ decidedOn: today, result: 'perdu', ourAmountCentimes: 777_000, amountsBasis: 'ht' }));
  await data('marches_reco.history_save', o, history({ decidedOn: before, result: 'gagne', ourAmountCentimes: 5_000_000 }));
  // guarantees: one blocked and late to come back, one blocked, one to set up
  await t.asAdmin(async (q) => {
    const id = (await q<{ id: string }>(`SELECT id::text AS id FROM tenders WHERE company_id = $1 AND reference = 'T3'`, [A.companyId]))[0]!.id;
    await q(
      `INSERT INTO guarantees (company_id, tender_id, kind, bank, reference, amount_centimes, issued_on, expected_release_on, status, created_by) VALUES
         ($1, $2, 'provisoire', 'Banque Démo', 'P1', 2000, current_date - 90, current_date - 5, 'active', $3),
         ($1, $2, 'definitive', 'Banque Démo', 'D1', 3000, current_date - 9, current_date + 90, 'active', $3),
         ($1, $2, 'retenue', NULL, NULL, 700, NULL, NULL, 'a_constituer', $3)`,
      [A.companyId, id, A.userIds.owner],
    );
    await q('SET LOCAL ROLE app_notice_importer');
    const run = (await q<{ id: string }>('SELECT app.notice_import_begin()::text AS id'))[0]!.id;
    const d = (await q<{ d: string }>(`SELECT to_char(now() + interval '20 days', 'YYYY-MM-DD') AS d`))[0]!.d;
    const n = (ref: string, place: string | null, nature: string, estimate: number | null) => ({
      org: 'demo', ref, reference: `${ref}/2026`, object: `Objet ${ref}`, buyer_name: ref === '9003' ? 'Province de Safi' : 'Commune de Démo', procedure: 'aoo',
      nature, place, estimate_centimes: estimate, submission_deadline_local: `${d}T10:00`,
    });
    await q('SELECT app.notice_import_publish($1, $2::jsonb)', [
      run,
      JSON.stringify([n('9001', 'TANGER', 'travaux', 100_000_000), n('9002', 'Agadir, Rabat', 'travaux', 300_000_000), n('9003', 'Safi', 'fournitures', null), n('9004', 'Lieu inconnu', 'travaux', 10_000_000)]),
    ]);
    await q('SELECT app.notice_import_end($1, 4, 0, 0, NULL)', [run]);
  });
}, 120_000);
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('marches_reco.overview', () => {
  it('counts and money of the period, by hand', async () => {
    const v = await data<Overview>('marches_reco.overview', tok(A, 'owner'));
    expect(marchesRecoOverview.output.parse(v)).toEqual(v);
    // won: T3's won lot (120 000, never the lost lot's 600 000) + the TTC history (300 000). lost: T4 + T5; the HT one is only counted.
    expect(v.current).toEqual({ followed: 5, submitted: 4, won: 2, lost: 3, ratePct: 40, wonCentimes: 420_000, lostCentimes: 240_000, unknownAmounts: 1 });
    expect(v.previous).toEqual({ followed: 0, submitted: 0, won: 1, lost: 0, ratePct: null, wonCentimes: 5_000_000, lostCentimes: 0, unknownAmounts: 0 });
    expect(v.open).toEqual({ preparing: 1, preparingEstimateCentimes: 100_000_000, waiting: 1, waitingBidCentimes: 120_000 });
    expect(v.funnel).toEqual({ followed: 5, go: 4, submitted: 4, won: 1, lost: 2, noGo: 0, cancelled: 0 });
    expect(v.months).toHaveLength(12);
    expect(v.months.at(-1)).toMatchObject({ followed: 5, submitted: 4, won: 2, lost: 3, wonCentimes: 420_000 });
    expect(v.months.slice(0, -1).every((m) => m.followed + m.submitted + m.won + m.lost + m.wonCentimes === 0)).toBe(true);
  });

  it('rivals under one name whatever the typing, gaps, cautions, workload, the last results', async () => {
    const v = await data<Overview>('marches_reco.overview', tok(A, 'owner'));
    expect(v.rivals).toHaveLength(1);
    expect(v.rivals[0]).toMatchObject({ count: 2, totalCentimes: 219_000, medianGapPct: null });
    expect(v.gaps).toEqual({ under: 0, to2: 1, to5: 0, to10: 0, to20: 1, over20: 0 });
    expect(v.second).toBe(1);
    expect(v.cautions).toMatchObject({ blockedCentimes: 5000, blockedCount: 2, toSetUpCentimes: 700, overdueCentimes: 2000, overdueCount: 1 });
    expect(v.cautions.kinds).toEqual([{ key: 'definitive', count: 1, centimes: 3000 }, { key: 'provisoire', count: 1, centimes: 2000 }]);
    expect(v.cautions.banks).toEqual([{ key: 'Banque Démo', count: 2, centimes: 5000 }]);
    expect(v.weeks).toHaveLength(8);
    expect(v.weeks.reduce((n, w) => n + w.count, 0)).toBe(1);
    expect(v.results).toHaveLength(5);
    expect(v.results.find((r) => r.reference === 'T4')).toMatchObject({ result: 'perdu', ourCentimes: 120_000, winnerCentimes: 100_000, gapPct: 20, winnerName: 'Rival SARL' });
    expect(v.team[0]).toMatchObject({ followed: 5, submitted: 4, won: 1, lost: 2, openNow: 2 });
    expect(v.buyers.map((b) => [b.key, b.won, b.lost, b.wonCentimes])).toEqual([['Commune de Rabat', 1, 1, 300_000], ['Commune de Salé', 1, 2, 120_000]]);
  });

  it('nature and period filters; a longer period takes the older win in', async () => {
    const s = await data<Overview>('marches_reco.overview', tok(A, 'owner'), { nature: 'services' });
    expect(s.current).toMatchObject({ followed: 1, submitted: 1, won: 0, lost: 1, ratePct: null });
    expect(s.natures.map((n) => n.key)).toEqual(['services']);
    const long = await data<Overview>('marches_reco.overview', tok(A, 'owner'), { months: 24 });
    expect(long.current).toMatchObject({ won: 3, lost: 3, ratePct: 50, wonCentimes: 5_420_000 });
    expect((await op('marches_reco.overview', tok(A, 'owner'), { months: 7 })).status).toBe(400);
  });

  it('another company sees nothing of it', async () => {
    const v = await data<Overview>('marches_reco.overview', tok(B, 'owner'));
    expect(v.current).toEqual({ followed: 0, submitted: 0, won: 0, lost: 0, ratePct: null, wonCentimes: 0, lostCentimes: 0, unknownAmounts: 0 });
    expect([v.buyers, v.rivals, v.results, v.team, v.natures, v.cautions.kinds]).toEqual([[], [], [], [], [], []]);
  });
});

describe('marches_reco.market', () => {
  it('the public notices per nature, size, buyer and region; two regions in one place count in both', async () => {
    const v = await data<Market>('marches_reco.market', tok(A, 'owner'));
    expect(v).toMatchObject({ total: 4, open: 4, closingWeek: 0, followed: 0, estimateCentimes: 410_000_000, withoutEstimate: 1, medianEstimateCentimes: 100_000_000, medianDaysToBid: 20, buyersTotal: 2 });
    expect(Object.fromEntries(v.regions.map((r) => [r.key, r.count]))).toEqual({ tanger_tetouan_al_hoceima: 1, souss_massa: 1, rabat_sale_kenitra: 1, marrakech_safi: 1, inconnue: 1 });
    expect(v.regions.at(-1)!.key).toBe('inconnue');
    expect(Object.fromEntries(v.bands.map((r) => [r.key, r.count]))).toEqual({ b0: 1, b1: 1, b2: 1, inconnue: 1 });
    expect(v.buyers[0]).toEqual({ key: 'Commune de Démo', count: 3, open: 3, followed: 0, estimateCentimes: 410_000_000 });
    expect((await data<Market>('marches_reco.market', tok(A, 'owner'), { nature: 'fournitures' })).total).toBe(1);
  });

  it('followed is per company', async () => {
    const id = (await t.asAdmin((q) => q<{ id: string }>(`SELECT id::text AS id FROM tender_notices WHERE portal_ref = '9001'`)))[0]!.id;
    await data('tenders.create_from_notice', tok(B, 'owner'), { clientEventId: crypto.randomUUID(), noticeId: id });
    expect((await data<Market>('marches_reco.market', tok(B, 'owner'))).followed).toBe(1);
    expect((await data<Market>('marches_reco.market', tok(A, 'owner'))).followed).toBe(0);
  });
});

describe('marches_reco.contracts', () => {
  it('empty without a contract; refused without contracts.view', async () => {
    const v = await data<Contracts>('marches_reco.contracts', tok(A, 'owner'));
    expect(v).toMatchObject({ total: 0, running: 0, runningCentimes: 0, rows: [], statuses: [] });
    const roles = Object.keys(A.userIds) as Role[];
    for (const role of roles) {
      const can = (await t.asUser({ userId: A.userIds[role], companyId: A.companyId }, (q) => q<{ v: boolean }>(`SELECT app.has_permission('contracts.view') AS v`)))[0]!.v;
      expect([role, (await op('marches_reco.contracts', tok(A, role))).status]).toEqual([role, can ? 200 : 403]);
    }
  });
});
