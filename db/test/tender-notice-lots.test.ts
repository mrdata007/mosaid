// 0213: the lots of multi-lot public tender notices. Stored per lot; a notice without its own estimate /
// caution gets the sum of its lots (and says so); never a contact; bad lot lists ignored, not trusted;
// the importer's role still reads nothing; members with tenders.view read the lots. Invented notices only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { centimesAsNumbers, createTestDb, type TestDb } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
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
  object: `Lot ${n} : bâtiment ${n}`,
  nature: 'travaux',
  estimate_centimes: 100_000_000 * n,
  caution_centimes: 1_000_000 * n,
  qualification_text: 'Equipement / A- Construction / Classe 2',
  agrements: null,
  ...over,
});
function notice(ref: string, over: Record<string, unknown> = {}) {
  return {
    org: 'cmlots',
    ref,
    procedure: 'aoo',
    nature: 'travaux',
    reference: `L${ref}/2030`,
    object: `Construction en lots ${ref}`,
    buyer_name: `Office Démo ${ref}`,
    place: 'Ville Démo',
    estimate_centimes: null,
    caution_centimes: null,
    submission_deadline_local: future(30),
    missing: ['estimate', 'caution'],
    lots: [lot(1), lot(2), lot(3)],
    ...over,
  };
}
async function publish(list: unknown[]): Promise<void> {
  const run = (await importer<{ v: string }>('SELECT app.notice_import_begin()::text AS v'))[0]!.v;
  await importer('SELECT app.notice_import_publish($1, $2::jsonb)', [run, JSON.stringify(list)]);
}
const notice$ = async (ref: string) => (await admin<Record<string, unknown>>('SELECT * FROM tender_notices WHERE portal_ref = $1', [ref]))[0]!;
const lots$ = (ref: string) =>
  admin<Record<string, unknown>>(
    `SELECT l.lot_no, l.object, l.nature, l.estimate_centimes, l.caution_centimes, l.qualification_text, l.agrements
       FROM tender_notice_lots l JOIN tender_notices n ON n.id = l.notice_id WHERE n.portal_ref = $1 ORDER BY l.lot_no`,
    [ref],
  );

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'BTP A');
  await publish([
    notice('3001'),
    // its own figures are kept; the lots still stored
    notice('3002', { estimate_centimes: 999_000_000, caution_centimes: 5_000_000, missing: [] }),
    // one lot without a caution: no caution sum
    notice('3003', { lots: [lot(1), lot(2, { caution_centimes: null })] }),
    // a contact in a lot text: refused
    notice('3004', { lots: [lot(1, { object: 'Lot 1, renseignements : fictif@example.invalid', agrements: 'D14 - appeler le 0661 23 45 67' })] }),
    // bad lot lists: ignored (no lots, no sums)
    notice('3005', { lots: [lot(1), lot(1)] }),
    notice('3006', { lots: [lot(0)] }),
    notice('3007', { lots: 'trois lots' }),
    notice('3008', { lots: [{ ...lot(1), lot_no: '1' }] }),
  ]);
});
afterAll(async () => {
  await t.db.close();
});

describe('0213 notice lots', () => {
  it('stores each lot; the notice gets the sums of its lots and says so', async () => {
    expect(await lots$('3001')).toEqual([
      { lot_no: 1, object: 'Lot 1 : bâtiment 1', nature: 'travaux', estimate_centimes: 100_000_000, caution_centimes: 1_000_000, qualification_text: 'Equipement / A- Construction / Classe 2', agrements: null },
      { lot_no: 2, object: 'Lot 2 : bâtiment 2', nature: 'travaux', estimate_centimes: 200_000_000, caution_centimes: 2_000_000, qualification_text: 'Equipement / A- Construction / Classe 2', agrements: null },
      { lot_no: 3, object: 'Lot 3 : bâtiment 3', nature: 'travaux', estimate_centimes: 300_000_000, caution_centimes: 3_000_000, qualification_text: 'Equipement / A- Construction / Classe 2', agrements: null },
    ]);
    expect(await notice$('3001')).toMatchObject({
      estimate_centimes: 600_000_000,
      caution_centimes: 6_000_000,
      estimate_from_lots: true,
      caution_from_lots: true,
      parse_status: 'ok',
    });
    expect((await notice$('3001')).missing_fields).not.toContain('estimate');
    expect((await notice$('3001')).missing_fields).not.toContain('caution');
  });

  it("a notice's own figures win over the sums", async () => {
    expect(await notice$('3002')).toMatchObject({ estimate_centimes: 999_000_000, caution_centimes: 5_000_000, estimate_from_lots: false, caution_from_lots: false });
    expect(await lots$('3002')).toHaveLength(3);
  });

  it('no sum when a lot lacks the figure', async () => {
    expect(await notice$('3003')).toMatchObject({ estimate_centimes: 300_000_000, estimate_from_lots: true, caution_centimes: null, caution_from_lots: false });
    expect((await notice$('3003')).missing_fields).toContain('caution');
  });

  it('never a contact in a lot', async () => {
    expect(await lots$('3004')).toEqual([expect.objectContaining({ lot_no: 1, object: null, agrements: null })]);
  });

  it('bad lot lists are ignored: no lots, no sums', async () => {
    for (const ref of ['3005', '3006', '3007', '3008']) {
      expect(await lots$(ref)).toEqual([]);
      expect(await notice$(ref)).toMatchObject({ estimate_centimes: null, estimate_from_lots: false, parse_status: 'partiel' });
    }
  });

  it('a notice seen again keeps the lots it was first read with', async () => {
    await publish([notice('3001', { lots: [lot(1, { estimate_centimes: 1 })] })]);
    expect(await lots$('3001')).toHaveLength(3);
    expect((await lots$('3001'))[0]!.estimate_centimes).toBe(100_000_000);
  });

  it('members with tenders.view read the lots; the importer reads nothing', async () => {
    const r = await t.asUser({ userId: A.userIds.owner, companyId: A.companyId }, (q) =>
      q<{ n: number }>(`SELECT count(*)::int AS n FROM tender_notice_lots l JOIN tender_notices n ON n.id = l.notice_id WHERE n.portal_ref = '3001'`),
    );
    expect(r[0]!.n).toBe(3);
    await expect(importer('SELECT 1 FROM public.tender_notice_lots LIMIT 1')).rejects.toThrow(/permission denied/);
    await expect(t.asUser({ userId: A.userIds.owner, companyId: A.companyId }, (q) => q(`DELETE FROM tender_notice_lots`))).rejects.toThrow(/permission denied/);
  });
});
