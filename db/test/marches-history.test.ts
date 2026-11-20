// 0181: Marchés Analyse (plan §4 "Analyse (db)"): old results (save / import replay-safe, all or nothing,
// delete audited), win / loss patterns on a hand-checked fixture of 12 results (a cut of 4 -> no rate),
// price position by hand (gap, median, a win never enters, the HT row apart for the % of the estimate),
// old results counted in the historique criterion, and the company wall (B never sees A's results; A's
// history never moves B's historique points). Invented results only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let N = '';

const as = (co: SeededCompany, role: Role): UserCtx => ({ userId: co.userIds[role], companyId: co.companyId });
const admin = <R>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<R & Record<string, unknown>>(sql, params));
async function val<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  return (await t.asUser(c, (q) => q<{ v: T }>(sql, params)))[0]!.v;
}
async function code(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return 'ok';
  } catch (e) {
    return (e as Error).message;
  }
}
const save = (c: UserCtx, fields: object, event: string = crypto.randomUUID(), id: string | null = null) =>
  val<string>(c, 'SELECT app.tender_history_save_once($1, $2, $3::jsonb)::text AS v', [event, id, JSON.stringify(fields)]);
const imp = (c: UserCtx, rows: object[], event: string = crypto.randomUUID()) =>
  val<number>(c, 'SELECT app.tender_history_import_once($1, $2::jsonb) AS v', [event, JSON.stringify(rows)]);
const rowsOf = async (co: SeededCompany) => (await admin<{ n: number }>('SELECT count(*)::int AS n FROM tender_history_entries WHERE company_id = $1', [co.companyId]))[0]!.n;

const W1 = { mots: 1, qualification: 1, zone: 1, taille: 1, charge: 1, caution: 1, papiers: 1, historique: 1, retours: 1 };
const H = (o: Record<string, unknown>) => ({ decided_on: '2026-03-01', nature: 'travaux', buyer_name: 'Commune', procedure: 'aoo', ...o });
// The fixture (10 old results + 2 tenders below = 12). our / win in centimes.
const FIXTURE = [
  H({ object: 'Voirie urbaine lot 1', estimate_centimes: 100_000_000, buyer_type: 'etat', place: 'Rabat', result: 'perdu', our_amount_centimes: 110_000_000, winning_amount_centimes: 100_000_000 }), // h1 gap +10
  H({ object: 'Voirie du quartier', estimate_centimes: 150_000_000, buyer_type: 'etat', place: 'Rabat', result: 'perdu', our_amount_centimes: 95_000_000, winning_amount_centimes: 100_000_000 }), // h2 gap −5
  H({ object: 'Voirie rurale', estimate_centimes: 120_000_000, buyer_type: 'collectivite', place: 'Salé', result: 'perdu', our_amount_centimes: 132_000_000, winning_amount_centimes: 120_000_000, amounts_basis: 'ht' }), // h3 gap +10, HT
  H({ object: 'Assainissement', estimate_centimes: 80_000_000, buyer_type: 'collectivite', place: 'Salé', procedure: 'aor', result: 'perdu', our_amount_centimes: 90_000_000, winning_amount_centimes: 80_000_000 }), // h4 gap +12,5
  H({ object: 'Voirie piste', estimate_centimes: 60_000_000, buyer_type: 'collectivite', place: 'Fès', result: 'gagne', our_amount_centimes: 60_000_000, winning_amount_centimes: 60_000_000, our_rank: 1 }), // h5 won
  H({ object: 'Pont', estimate_centimes: 300_000_000, buyer_type: 'etat', place: 'Rabat', result: 'gagne' }), // h6 won
  H({ object: 'Pont deux', estimate_centimes: 300_000_000, buyer_type: 'etat', place: 'Rabat', result: 'perdu', winning_amount_centimes: 250_000_000 }), // h7 no amount of ours
  H({ object: 'Fourniture bureau', nature: 'fournitures', estimate_centimes: 30_000_000, buyer_type: 'etat', place: 'Rabat', procedure: 'consultation', result: 'gagne' }), // h8 won
  H({ object: 'Fourniture bureau deux', nature: 'fournitures', estimate_centimes: 30_000_000, buyer_type: 'etat', place: 'Salé', procedure: 'consultation', result: 'perdu' }), // h9
  H({ object: 'Gardiennage', nature: 'services', buyer_type: 'collectivite', procedure: null, result: 'perdu' }), // h10
];

async function tender(co: SeededCompany, stage: 'gagne' | 'perdu', object: string) {
  await admin(
    `INSERT INTO tenders (company_id, reference, buyer_name, object, nature, estimate_centimes, stage, created_by, submitted_at, submitted_by, submitted_rev, result_at,
                          winning_amount_centimes)
     VALUES ($1, $2, 'Commune', $3, 'travaux', 100000000, $4, $5, now(), $5, 1, now(), CASE WHEN $4 = 'perdu' THEN 90000000 END)`,
    [co.companyId, `T-${crypto.randomUUID().slice(0, 8)}`, object, stage, co.userIds.owner],
  );
}

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'BTP A');
  B = await seedCompany(t, 'BTP B');
  const profile = (terms: object[]) => ({
    natures: ['travaux'], estimate_min_centimes: null, estimate_max_centimes: null, caution_ceiling_centimes: null,
    min_days: 5, max_same_week: 2, weights: W1, terms,
  });
  await val(as(A, 'ventes'), 'SELECT app.reco_profile_save($1::jsonb, 0) AS v', [JSON.stringify(profile([
    { kind: 'domaine', label: 'Voirie', words: ['voirie'], region_code: null },
    { kind: 'zone', label: 'Rabat', words: ['Rabat'], region_code: null },
  ]))]);
  await val(as(B, 'ventes'), 'SELECT app.reco_profile_save($1::jsonb, 0) AS v', [JSON.stringify(profile([]))]);
  // one shared notice, travaux, 1 404 000 DH (band b1), open
  await t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_notice_importer');
    const run = (await q<{ id: string }>('SELECT app.notice_import_begin()::text AS id'))[0]!.id;
    await q('SELECT app.notice_import_publish($1, $2::jsonb)', [run, JSON.stringify([{
      org: 'cmsale', ref: '8001', procedure: 'aoo', nature: 'travaux', reference: '8001/2026', object: 'Voirie', buyer_name: 'Commune de Salé',
      place: 'Salé', estimate_centimes: 140_400_000, submission_deadline_local: '2030-12-01T10:00',
    }])]);
    await q('SELECT app.notice_import_end($1, 1, 0, 0, NULL)', [run]);
  });
  N = (await admin<{ id: string }>(`SELECT id::text AS id FROM tender_notices WHERE portal_ref = '8001'`))[0]!.id;
}, 120_000);
afterAll(async () => {
  await t.db.close();
});

describe('old results: save, import, delete', () => {
  it('save: same event -> same id, nothing doubled; other content -> invalid_event; refusals; unknown id -> not_found', async () => {
    const v = as(A, 'ventes');
    const ev = crypto.randomUUID();
    const f = H({ object: 'Essai', result: 'perdu' });
    const id = await save(v, f, ev);
    expect(await save(v, f, ev)).toBe(id);
    expect(await rowsOf(A)).toBe(1);
    expect(await code(save(v, { ...f, object: 'Autre' }, ev))).toBe('invalid_event');
    for (const bad of [
      { ...f, result: 'gagne', our_rank: 2 },
      { ...f, decided_on: '2099-01-01' },
      { ...f, decided_on: '2026-02-30' },
      { ...f, nature: 'batiment' },
      { ...f, amounts_basis: 'hors_taxe' },
      { ...f, buyer_name: ' ' },
      { ...f, contact: 'M. Untel' },
      { ...f, our_amount_centimes: -1 },
    ]) {
      expect([JSON.stringify(bad).slice(0, 60), await code(save(v, bad))]).toEqual([JSON.stringify(bad).slice(0, 60), 'invalid_event']);
    }
    expect(await code(save(v, f, crypto.randomUUID(), crypto.randomUUID()))).toBe('not_found');
    expect(await code(save(as(A, 'checker'), f))).toBe('forbidden_role');
    // replace, then delete (audited)
    expect(await save(v, { ...f, object: 'Essai corrigé' }, crypto.randomUUID(), id)).toBe(id);
    expect((await admin<{ o: string }>('SELECT object AS o FROM tender_history_entries WHERE id = $1', [id]))[0]!.o).toBe('Essai corrigé');
    await t.asUser(v, (q) => q('SELECT app.tender_history_delete($1)', [id]));
    expect(await code(t.asUser(v, (q) => q('SELECT app.tender_history_delete($1)', [id])))).toBe('not_found');
    expect((await admin<{ n: number }>(`SELECT count(*)::int AS n FROM audit_log WHERE table_name = 'tender_history_entries' AND action = 'delete' AND row_id = $1`, [id]))[0]!.n).toBe(1);
    expect(await rowsOf(A)).toBe(0);
  });

  it('import: one bad row -> nothing written; the fixture of 10 in one go; the same event again -> the same count', async () => {
    const v = as(A, 'ventes');
    expect(await code(imp(v, [...FIXTURE.slice(0, 3), { ...FIXTURE[0], result: 'nul' }]))).toBe('invalid_event');
    expect(await rowsOf(A)).toBe(0);
    expect(await code(imp(v, []))).toBe('invalid_event');
    const ev = crypto.randomUUID();
    expect(await imp(v, FIXTURE, ev)).toBe(10);
    expect(await imp(v, FIXTURE, ev)).toBe(10);
    expect(await rowsOf(A)).toBe(10);
    expect(await code(imp(v, FIXTURE.slice(0, 2), ev))).toBe('invalid_event');
    // the replay count is the first one, even after rows of that import were deleted
    const ev2 = crypto.randomUUID();
    expect(await imp(v, [H({ object: 'Temporaire 1', result: 'perdu' }), H({ object: 'Temporaire 2', result: 'perdu' })], ev2)).toBe(2);
    const tmp = await admin<{ id: string }>(`SELECT id::text AS id FROM tender_history_entries WHERE company_id = $1 AND object LIKE 'Temporaire%'`, [A.companyId]);
    for (const x of tmp) await t.asUser(v, (q) => q('SELECT app.tender_history_delete($1)', [x.id]));
    expect(await imp(v, [H({ object: 'Temporaire 1', result: 'perdu' }), H({ object: 'Temporaire 2', result: 'perdu' })], ev2)).toBe(2);
    expect(await rowsOf(A)).toBe(10);
    // + two decided tenders: a loss without price lines (no amount of ours) and a win -> 12 results
    await tender(A, 'perdu', 'Voirie tender');
    await tender(A, 'gagne', 'Bâtiment');
  });

  it('company wall: B never sees A\'s results (RLS, patterns, price position)', async () => {
    expect((await t.asUser(as(B, 'owner'), (q) => q('SELECT 1 FROM tender_history_entries'))).length).toBe(0);
    expect((await t.asUser(as(A, 'owner'), (q) => q('SELECT 1 FROM tender_history_entries'))).length).toBe(10);
    expect((await t.asUser(as(A, 'worker'), (q) => q('SELECT 1 FROM tender_history_entries'))).length).toBe(0);
    expect(await code(t.asUser(as(A, 'owner'), (q) => q(`DELETE FROM tender_history_entries`)))).toMatch(/permission denied/);
    const p = await val<{ total: number; natureBand: unknown[] }>(as(B, 'owner'), 'SELECT app.marches_patterns() AS v');
    expect([p.total, p.natureBand]).toEqual([0, []]);
    const pp = await val<{ rows: unknown[]; notComparable: number; oursPctOfEstimate: null }>(as(B, 'owner'), 'SELECT app.marches_price_position() AS v');
    expect([pp.rows, pp.notComparable, pp.oursPctOfEstimate]).toEqual([[], 0, null]);
    expect(await code(t.asUser(as(A, 'worker'), (q) => q('SELECT app.marches_patterns()')))).toBe('forbidden_role');
  });
});

describe('Analyse by hand (12 results: 10 old + 2 tenders; won h5, h6, h8 and the won tender = 4)', () => {
  interface Cut { key: string; decided: number; won: number; lost: number; ratePct: number | null }
  const cut = (key: string, decided: number, won: number, ratePct: number | null): Cut => ({ key, decided, won, lost: decided - won, ratePct });

  it('patterns: every cut by hand; under 5 decided -> no rate; dismiss reasons from masque marks', async () => {
    await t.asUser(as(A, 'ventes'), (q) => q(`SELECT app.reco_notice_mark($1, 'masque', 'trop_loin', NULL)`, [N]));
    const p = await val<Record<string, unknown>>(as(A, 'checker'), 'SELECT app.marches_patterns() AS v');
    expect([p.total, p.won]).toEqual([12, 4]);
    // travaux|b1: h1 h2 h3 h4 h5 + both tenders (1 000 000 DH) = 7, won h5 + the tender = 2 -> 28,6 -> 29 %
    expect(p.natureBand).toEqual([cut('travaux|b1', 7, 2, 29), cut('fournitures|b0', 2, 1, null), cut('travaux|b2', 2, 1, null), cut('services|inconnue', 1, 0, null)]);
    // etat: h1 h2 h6 h7 h8 h9 = 6, won h6 h8 -> 33 %; collectivite: h3 h4 h5 h10 = 4 -> no rate; tenders: no customer
    expect(p.buyerType).toEqual([cut('etat', 6, 2, 33), cut('collectivite', 4, 1, null), cut('inconnu', 2, 1, null)]);
    // aoo: h1 h2 h3 h5 h6 h7 = 6, won h5 h6 -> 33 %
    expect(p.procedure).toEqual([cut('aoo', 6, 2, 33), cut('inconnue', 3, 1, null), cut('consultation', 2, 1, null), cut('aor', 1, 0, null)]);
    // Voirie (the word "voirie"): h1 h2 h3 h5 + the lost tender = 5, won h5 -> 20 %; the rest 7, won h6 h8 + tender -> 42,9 -> 43 %
    expect(p.family).toEqual([cut('autre', 7, 3, 43), cut('Voirie', 5, 1, 20)]);
    // Rabat (place): h1 h2 h6 h7 h8 = 5, won h6 h8 -> 40 %; the rest 7, won h5 + tender -> 29 %
    expect(p.zone).toEqual([cut('autre', 7, 2, 29), cut('Rabat', 5, 2, 40)]);
    expect(p.dismissReasons).toEqual([{ reason: 'trop_loin', count: 1 }]);
  });

  it('price position: lost rows with both amounts only (h1 +10, h2 −5, h3 +10 HT, h4 +12,5); medians by hand', async () => {
    const pp = await val<{
      family: unknown[]; natureBand: unknown[]; buyerType: unknown[];
      rows: { source: string; gapPct: number; amountsBasis: string; object: string }[];
      oursPctOfEstimate: number | null; winnerPctOfEstimate: number | null; notComparable: number;
    }>(as(A, 'checker'), 'SELECT app.marches_price_position() AS v');
    expect(pp.rows.map((r) => [r.object, r.gapPct, r.amountsBasis, r.source]).sort()).toEqual(
      [['Assainissement', 12.5, 'ttc', 'history'], ['Voirie du quartier', -5, 'ttc', 'history'], ['Voirie rurale', 10, 'ht', 'history'], ['Voirie urbaine lot 1', 10, 'ttc', 'history']].sort(),
    );
    // Voirie: [10, −5, 10] -> median 10, min −5, max 10; autre: h4 alone -> listed, no median
    expect(pp.family).toEqual([
      { key: 'Voirie', n: 3, medianGapPct: 10, minGapPct: -5, maxGapPct: 10 },
      { key: 'autre', n: 1, medianGapPct: null, minGapPct: null, maxGapPct: null },
    ]);
    // travaux|b1: [−5, 10, 10, 12,5] -> median (10 + 10) / 2 = 10
    expect(pp.natureBand).toEqual([{ key: 'travaux|b1', n: 4, medianGapPct: 10, minGapPct: -5, maxGapPct: 12.5 }]);
    expect(pp.buyerType).toEqual([
      { key: 'collectivite', n: 2, medianGapPct: null, minGapPct: null, maxGapPct: null },
      { key: 'etat', n: 2, medianGapPct: null, minGapPct: null, maxGapPct: null },
    ]);
    // % of the estimate on TTC rows: ours h1 110, h2 63,3, h4 112,5 -> median 110; winner 100, 66,7, 100 -> 100. h3 (HT) apart.
    expect([pp.oursPctOfEstimate, pp.winnerPctOfEstimate, pp.notComparable]).toEqual([110, 100, 1]);
  });

  it('old results count in the historique criterion; A\'s history never moves B\'s points', async () => {
    const h = async (co: SeededCompany) =>
      (await val<{ reasons: { criterion: string; state: string; points: number | null; data: Record<string, unknown> }[] }>(
        as(co, 'owner'), 'SELECT app.tender_recommendation($1) AS v', [N],
      )).reasons.find((r) => r.criterion === 'historique')!;
    // A, travaux|b1: 7 decided, 2 won -> (2 + 1) / (7 + 2) × 10 = 3,3
    expect(await h(A)).toMatchObject({ state: 'a_verifier', points: 3.3, data: { segment: 'nature_bande', band: 'b1', won: 2, decided: 7, needed: 5 } });
    expect(await h(B)).toMatchObject({ state: 'inconnu', points: null, data: { segment: null, won: 0, decided: 0 } });
  });

  it('a lost tender WITH a priced line: our amount is the bid TTC (app.tender_bid_amounts), the row is TTC, notComparable unchanged', async () => {
    const r = await admin<{ id: string }>(
      `INSERT INTO tenders (company_id, reference, buyer_name, object, nature, stage, created_by, submitted_at, submitted_by, submitted_rev, result_at,
                            winning_amount_centimes)
       VALUES ($1, 'T-PRIX', 'Commune', 'Éclairage public', 'travaux', 'perdu', $2, now(), $2, 1, now(), 55000000) RETURNING id::text AS id`,
      [A.companyId, A.userIds.owner],
    );
    // one line: 1 × 500 000,00 DH HT, VAT 20 % -> HT 50 000 000, VAT 10 000 000, TTC 60 000 000 centimes
    await admin(
      `INSERT INTO tender_price_lines (company_id, tender_id, position, kind, designation, quantity, unit_price_centimes, vat_rate_bp, ht_centimes, vat_centimes, ttc_centimes)
       VALUES ($1, $2, 1, 'prix', 'Candélabres', 1, 50000000, 2000, 50000000, 10000000, 60000000)`,
      [A.companyId, r[0]!.id],
    );
    const bid = await t.asUser(as(A, 'owner'), (q) => q<{ ttc: string }>('SELECT ttc_centimes::text AS ttc FROM app.tender_bid_amounts($1)', [[r[0]!.id]]));
    expect(bid[0]!.ttc).toBe('60000000');
    const pp = await val<{ rows: { id: string; source: string; ourAmountCentimes: number; winningAmountCentimes: number; amountsBasis: string; gapPct: number }[]; notComparable: number }>(
      as(A, 'checker'), 'SELECT app.marches_price_position() AS v',
    );
    // (60 − 55) / 55 = 9,09 % -> 9,1
    expect(pp.rows.find((x) => x.id === r[0]!.id)).toEqual({
      source: 'tender', id: r[0]!.id, decidedOn: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/), nature: 'travaux', object: 'Éclairage public',
      ourAmountCentimes: 60_000_000, winningAmountCentimes: 55_000_000, amountsBasis: 'ttc', gapPct: 9.1,
    });
    expect(pp.notComparable).toBe(1);
  });
});
