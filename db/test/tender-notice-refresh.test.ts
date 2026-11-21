// 0218: the follow copies the notice's lots (with estimate and caution; one provisional guarantee per lot,
// the total never counted twice); the refresh pass (once per open notice read before the details / lots);
// a failed lot page tried once more. Invented notices only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, seedPartners, type Role, type SeededCompany } from '../src/seed.js';
import { centimesAsNumbers, createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
const as = (co: SeededCompany, role: Role): UserCtx => ({ userId: co.userIds[role], companyId: co.companyId });
// Raw rows: bigint centimes as numbers on node-pg too (PGlite already gives numbers).
const admin = async <R>(sql: string, params: unknown[] = []) =>
  (await t.asAdmin((q) => q<R & Record<string, unknown>>(sql, params))).map(centimesAsNumbers);
const importer = <R>(sql: string, params: unknown[] = []) =>
  t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_notice_importer');
    return q<R & Record<string, unknown>>(sql, params);
  });
const future = (days: number) => `${new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)}T10:00`;

const lot = (n: number, over: Record<string, unknown> = {}) => ({
  lot_no: n,
  object: `Bâtiment ${n}`,
  nature: 'travaux',
  estimate_centimes: 100_000_000 * n,
  caution_centimes: 1_000_000 * n,
  qualification_text: null,
  agrements: null,
  ...over,
});
function notice(ref: string, over: Record<string, unknown> = {}) {
  return {
    org: 'cmref',
    ref,
    procedure: 'aoo',
    nature: 'travaux',
    reference: `R${ref}/2030`,
    object: `Travaux ${ref}`,
    buyer_name: `Commune Démo ${ref}`,
    place: 'Ville Démo',
    estimate_centimes: 50_000_000,
    caution_centimes: 500_000,
    submission_deadline_local: future(30),
    missing: [],
    ...over,
  };
}
async function run(): Promise<string> {
  return (await importer<{ v: string }>('SELECT app.notice_import_begin()::text AS v'))[0]!.v;
}
async function publish(list: unknown[]): Promise<void> {
  await importer('SELECT app.notice_import_publish($1, $2::jsonb)', [await run(), JSON.stringify(list)]);
}
async function refresh(items: unknown[]): Promise<number> {
  return (await importer<{ v: { refreshed: number } }>('SELECT app.notice_import_refresh($1, $2::jsonb) AS v', [await run(), JSON.stringify(items)]))[0]!.v.refreshed;
}
const due = async (n = 50) => (await importer<{ key: string; what: string }>('SELECT key, what FROM app.notice_refresh_due($1)', [n])).map((r) => `${r.key}:${r.what}`);
const row = async (ref: string) => (await admin<Record<string, unknown>>('SELECT * FROM tender_notices WHERE portal_ref = $1', [ref]))[0]!;
const noticeId = async (ref: string) => (await row(ref)).id as string;
const lotCount = async (ref: string) =>
  (await admin<{ n: number }>('SELECT count(*)::int AS n FROM tender_notice_lots l JOIN tender_notices n ON n.id = l.notice_id WHERE n.portal_ref = $1', [ref]))[0]!.n;
const follow = async (ref: string) =>
  (await t.asUser(as(A, 'owner'), (q) => q<{ tender_id: string }>('SELECT tender_id::text AS tender_id FROM app.tender_create_from_notice_once($1, $2, NULL)', [crypto.randomUUID(), ref])))[0]!
    .tender_id;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'BTP A');
  await seedPartners(t, A);
  await publish([
    // lots with cautions; the notice's own figures empty -> sums
    notice('4001', { estimate_centimes: null, caution_centimes: null, missing: ['estimate', 'caution'], lots: [lot(1), lot(2)] }),
    // lots without cautions; the notice has its own caution
    notice('4002', { lots: [lot(1, { caution_centimes: null }), lot(2, { caution_centimes: null })] }),
    // no lots
    notice('4003'),
    // its lot page failed: one retry
    notice('4004', { lots_failed: true }),
  ]);
  // notices "read before 0212 / 0213": back to detail_level 0, no details, no lots
  await admin(`UPDATE tender_notices SET detail_level = 0, opening_place = NULL WHERE portal_ref IN ('4003')`);
  await publish([notice('4005', { estimate_centimes: null, missing: ['estimate'] }), notice('4006', { submission_deadline_local: '2020-01-01T10:00' })]);
  await admin(`UPDATE tender_notices SET detail_level = 0 WHERE portal_ref IN ('4005', '4006')`);
});
afterAll(async () => {
  await t.db.close();
});

describe('0218: the follow copies the lots', () => {
  it('lots with their estimate and caution; one provisional guarantee per lot, none for the total', async () => {
    const tid = await follow(await noticeId('4001'));
    const lots = await admin<{ lot_no: number; object: string; estimate_centimes: number; caution_centimes: number; we_bid: boolean }>(
      'SELECT lot_no, object, estimate_centimes, caution_centimes, we_bid FROM tender_lots WHERE tender_id = $1 ORDER BY lot_no',
      [tid],
    );
    expect(lots).toEqual([
      { lot_no: 1, object: 'Bâtiment 1', estimate_centimes: 100_000_000, caution_centimes: 1_000_000, we_bid: true },
      { lot_no: 2, object: 'Bâtiment 2', estimate_centimes: 200_000_000, caution_centimes: 2_000_000, we_bid: true },
    ]);
    const tender = (await admin<{ caution_centimes: number | null; estimate_centimes: number }>('SELECT caution_centimes, estimate_centimes FROM tenders WHERE id = $1', [tid]))[0]!;
    expect(tender).toEqual({ caution_centimes: null, estimate_centimes: 300_000_000 });
    const g = await admin<{ lot: boolean; amount_centimes: number }>(
      `SELECT lot_id IS NOT NULL AS lot, amount_centimes FROM guarantees WHERE tender_id = $1 AND kind = 'provisoire' ORDER BY amount_centimes`,
      [tid],
    );
    expect(g).toEqual([
      { lot: true, amount_centimes: 1_000_000 },
      { lot: true, amount_centimes: 2_000_000 },
    ]);
  });

  it('lots without cautions: the notice caution stays on the tender', async () => {
    const tid = await follow(await noticeId('4002'));
    expect((await admin<{ n: number }>('SELECT count(*)::int AS n FROM tender_lots WHERE tender_id = $1', [tid]))[0]!.n).toBe(2);
    expect((await admin<{ c: number }>('SELECT caution_centimes::int AS c FROM tenders WHERE id = $1', [tid]))[0]!.c).toBe(500_000);
    const g = await admin<{ lot: boolean }>(`SELECT lot_id IS NOT NULL AS lot FROM guarantees WHERE tender_id = $1 AND kind = 'provisoire'`, [tid]);
    expect(g).toEqual([{ lot: false }]);
  });

  it("only some lots show a caution: the notice's own caution is kept, never lost and never counted twice", async () => {
    await publish([notice('4008', { caution_centimes: 10_000_000, lots: [lot(1, { caution_centimes: 4_000_000 }), lot(2, { caution_centimes: null })] })]);
    const tid = await follow(await noticeId('4008'));
    expect((await admin<{ c: number }>('SELECT caution_centimes::int AS c FROM tenders WHERE id = $1', [tid]))[0]!.c).toBe(10_000_000);
    const lots = await admin<{ lot_no: number; caution_centimes: number | null }>(
      'SELECT lot_no, caution_centimes FROM tender_lots WHERE tender_id = $1 ORDER BY lot_no',
      [tid],
    );
    expect(lots).toEqual([
      { lot_no: 1, caution_centimes: null },
      { lot_no: 2, caution_centimes: null },
    ]);
    const g = await admin<{ lot: boolean; amount_centimes: number }>(
      `SELECT lot_id IS NOT NULL AS lot, amount_centimes FROM guarantees WHERE tender_id = $1 AND kind = 'provisoire' ORDER BY amount_centimes`,
      [tid],
    );
    expect(g).toEqual([{ lot: false, amount_centimes: 10_000_000 }]);
  });

  it('only some lots show a caution and the notice has none: the lot caution is kept', async () => {
    await publish([
      notice('4009', {
        caution_centimes: null,
        missing: ['caution'],
        lots: [lot(1, { caution_centimes: 4_000_000 }), lot(2, { caution_centimes: null })],
      }),
    ]);
    const tid = await follow(await noticeId('4009'));
    expect((await admin<{ c: number | null }>('SELECT caution_centimes AS c FROM tenders WHERE id = $1', [tid]))[0]!.c).toBeNull();
    const g = await admin<{ lot: boolean; amount_centimes: number }>(
      `SELECT lot_id IS NOT NULL AS lot, amount_centimes FROM guarantees WHERE tender_id = $1 AND kind = 'provisoire' ORDER BY amount_centimes`,
      [tid],
    );
    expect(g).toEqual([{ lot: true, amount_centimes: 4_000_000 }]);
  });

  it('a notice without lots: no lot, as before', async () => {
    const tid = await follow(await noticeId('4003'));
    expect((await admin<{ n: number }>('SELECT count(*)::int AS n FROM tender_lots WHERE tender_id = $1', [tid]))[0]!.n).toBe(0);
  });
});

describe('0218: refresh once, retry a lot page once', () => {
  it('due: open notices read before the details, and failed lot pages; never closed ones', async () => {
    expect((await due()).sort()).toEqual(['cmref/4003:details', 'cmref/4004:lots', 'cmref/4005:details']);
    expect(await due(1)).toHaveLength(1);
  });

  it('details: fills what is empty, adds the lots and their sums, re-derives the status; once only', async () => {
    expect((await row('4005')).parse_status).toBe('partiel');
    const n = await refresh([
      {
        org: 'cmref',
        ref: '4005',
        what: 'details',
        notice_type: 'Annonce de consultation',
        opening_place: 'Salle B',
        meeting: 'appeler le 0661 23 45 67',
        lots: [lot(1), lot(2)],
      },
    ]);
    expect(n).toBe(1);
    expect(await row('4005')).toMatchObject({
      notice_type: 'Annonce de consultation',
      opening_place: 'Salle B',
      meeting: null, // a phone: never stored
      estimate_centimes: 300_000_000,
      estimate_from_lots: true,
      caution_centimes: 500_000, // its own, kept
      caution_from_lots: false,
      detail_level: 1,
      parse_status: 'ok',
    });
    expect((await row('4005')).missing_fields).toEqual([]);
    expect(await lotCount('4005')).toBe(2);
    // once: a second refresh changes nothing
    expect(await refresh([{ org: 'cmref', ref: '4005', what: 'details', notice_type: 'Autre', lots: [lot(3)] }])).toBe(0);
    expect((await row('4005')).notice_type).toBe('Annonce de consultation');
    expect(await lotCount('4005')).toBe(2);
  });

  it('details that cannot be read again: marked done anyway (once is enough)', async () => {
    await refresh([{ org: 'cmref', ref: '4003', what: 'details', failed: true }]);
    expect(await row('4003')).toMatchObject({ detail_level: 1, opening_place: null });
    expect(await due()).not.toContain('cmref/4003:details');
  });

  it('a failed lot page is retried once: success adds the lots; then never again', async () => {
    expect((await row('4004')).lots_retry).toBe(1);
    await refresh([{ org: 'cmref', ref: '4004', what: 'lots', lots: [lot(1), lot(2)] }]);
    expect(await row('4004')).toMatchObject({ lots_retry: 2 });
    expect(await lotCount('4004')).toBe(2);
    expect(await due()).toEqual([]);
  });

  it('a retry that fails again gives up', async () => {
    await publish([notice('4007', { lots_failed: true })]);
    await refresh([{ org: 'cmref', ref: '4007', what: 'lots', failed: true }]);
    expect(await row('4007')).toMatchObject({ lots_retry: 2 });
    expect(await lotCount('4007')).toBe(0);
  });

  it('bad items are refused; unknown notices skipped', async () => {
    await expect(refresh([{ org: 'cmref', ref: '4001', what: 'everything' }])).rejects.toThrow(/invalid_event/);
    await expect(refresh([{ org: 'x y', ref: '4001', what: 'lots' }])).rejects.toThrow(/invalid_event/);
    // missing what / org / ref: refused, never a NULL that slips through
    await expect(refresh([{ org: 'cmref', ref: '4001' }])).rejects.toThrow(/invalid_event/);
    await expect(refresh([{ ref: '4001', what: 'lots' }])).rejects.toThrow(/invalid_event/);
    await expect(refresh([{ org: 'cmref', what: 'lots' }])).rejects.toThrow(/invalid_event/);
    expect(await refresh([{ org: 'cmref', ref: '999999', what: 'details' }])).toBe(0);
  });
});
