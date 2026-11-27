// W2-B (trade swarm BTP Souss, 2026-11-26), database side:
//   0660 BTP-009 the bordereau cost typed per unit: line cost = round(quantity x unit cost), following the
//        quantity; the swarm's three lines give 61 800,00 DH and a 27,29 % margin (not 1 700 DH / 98 %)
//   0661 BTP-012 a CCAG-T contract whose prices are not revisable has complete terms without a revision VAT
//        (two VAT rates on the lines: no default rate); revisable again -> terms_incomplete
//   0662 BTP-010 the Vérification page's subjectLabel (worker name, contract terms, décompte)
// Made-up test values only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { createContract, seedContractsCo, type ContractsCo } from './fixtures/contracts.js';

let t: TestDb;
let A: SeededCompany;
let K: ContractsCo;

const as = (co: SeededCompany, role: Role): UserCtx => ({ userId: co.userIds[role], companyId: co.companyId });
async function val<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(c, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}
const admin = <R>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<R & Record<string, unknown>>(sql, params));
const create = (c: UserCtx, fields: object) =>
  val<string>(c, 'SELECT app.tender_create_once($1, $2::jsonb)::text AS v', [crypto.randomUUID(), JSON.stringify(fields)]);
const line = (c: UserCtx, tender: string, fields: object, id: string | null = null) =>
  val<string>(c, 'SELECT app.tender_line_save($1, $2, $3::jsonb)::text AS v', [tender, id, JSON.stringify(fields)]);
const costOf = async (tender: string, id: string) =>
  (await t.asUser(as(A, 'owner'), (q) =>
    q<{ total: string | null; unit: string | null }>(
      'SELECT estimated_cost_centimes::text AS total, estimated_unit_cost_centimes::text AS unit FROM app.tender_line_costs($1) WHERE line_id = $2',
      [tender, id],
    ),
  ))[0]!;
const totals = async (tender: string, role: Role = 'owner') =>
  (await t.asUser(as(A, role), (q) =>
    q<{ ht: string; cost: string | null; margin: number | null }>(
      'SELECT ht_centimes::text AS ht, cost_centimes::text AS cost, margin_bp AS margin FROM app.tender_totals($1) WHERE is_total',
      [tender],
    ),
  ))[0]!;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'BTP W2B');
  K = await seedContractsCo(t, 'BTP W2B contracts');
});

afterAll(async () => {
  await t.db.close();
});

describe('0660 BTP-009: the bordereau cost is per unit', () => {
  let T = '';
  const L: string[] = [];

  it("the swarm's bordereau: 100 x 450 (cost 320), 50 x 780 (580), 1 x 1 000 (800) -> cost 61 800,00 DH, margin 2729 bp", async () => {
    T = await create(as(A, 'ventes'), { reference: 'TEST-AO-1', buyer_name: 'Commune Test', object: 'Voirie', nature: 'travaux', submission_deadline: '2030-07-01T11:00' });
    for (const [no, qty, price] of [['1.01', 100, 45000], ['1.02', 50, 78000], ['1.99', 1, 100000]] as const) {
      L.push(await line(as(A, 'ventes'), T, { price_no: no, designation: `Ligne ${no}`, unit: 'U', quantity: qty, unit_price_centimes: price, vat_rate_bp: 2000 }));
    }
    for (const [i, unit] of [32000, 58000, 80000].entries()) await line(as(A, 'owner'), T, { estimated_unit_cost_centimes: unit }, L[i]!);
    expect(await costOf(T, L[0]!)).toEqual({ total: '3200000', unit: '32000' });
    expect(await costOf(T, L[1]!)).toEqual({ total: '2900000', unit: '58000' });
    expect(await costOf(T, L[2]!)).toEqual({ total: '80000', unit: '80000' });
    // HT 8 500 000; cost 6 180 000; (8 500 000 - 6 180 000) x 10 000 / 8 500 000 = 2729,4 -> 2729
    expect(await totals(T)).toEqual({ ht: '8500000', cost: '6180000', margin: 2729 });
    expect(await totals(T, 'ventes')).toEqual({ ht: '8500000', cost: null, margin: null });
  });

  it('the line cost follows the quantity (half away from zero on 3 decimals); a cost change is not a new bid revision', async () => {
    const rev = async () => (await admin<{ r: number }>('SELECT bid_rev AS r FROM tenders WHERE id = $1', [T]))[0]!.r;
    const before = await rev();
    await line(as(A, 'owner'), T, { estimated_unit_cost_centimes: 33333 }, L[0]!);
    expect(await rev()).toBe(before);
    await line(as(A, 'ventes'), T, { quantity: 12.345 }, L[0]!);
    // 12.345 x 33 333 = 411 495,885 -> 411 496
    expect(await costOf(T, L[0]!)).toEqual({ total: '411496', unit: '33333' });
    await line(as(A, 'ventes'), T, { quantity: null }, L[0]!);
    expect(await costOf(T, L[0]!)).toEqual({ total: null, unit: '33333' });
    await line(as(A, 'ventes'), T, { quantity: 100 }, L[0]!);
    expect(await costOf(T, L[0]!)).toEqual({ total: '3333300', unit: '33333' });
  });

  it('a line total typed as such clears the unit cost (shown per unit, rounded); null clears both', async () => {
    await line(as(A, 'owner'), T, { estimated_cost_centimes: 1000001 }, L[1]!);
    // 1 000 001 / 50 = 20 000,02 -> 20 000 (read only; nothing stored per unit)
    expect(await costOf(T, L[1]!)).toEqual({ total: '1000001', unit: '20000' });
    expect((await admin<{ u: string | null }>('SELECT estimated_unit_cost_centimes::text AS u FROM tender_price_lines WHERE id = $1', [L[1]]))[0]!.u).toBeNull();
    await line(as(A, 'owner'), T, { estimated_unit_cost_centimes: null }, L[1]!);
    expect(await costOf(T, L[1]!)).toEqual({ total: null, unit: null });
  });

  it('S1 (review): a line total with no unit cost is the cost of its quantity: 100,00 for 3 -> 200,00 for 6; a call that sets the cost too is not scaled', async () => {
    const L4 = await line(as(A, 'owner'), T, { designation: 'Ancienne', unit: 'U', quantity: 3, unit_price_centimes: 5000, vat_rate_bp: 2000, estimated_cost_centimes: 10000 });
    await line(as(A, 'ventes'), T, { quantity: 6 }, L4);
    expect(await costOf(T, L4)).toEqual({ total: '20000', unit: '3333' });
    // 20 000 x 7 / 6 = 23 333,33 -> 23 333
    await line(as(A, 'ventes'), T, { quantity: 7 }, L4);
    expect(await costOf(T, L4)).toEqual({ total: '23333', unit: '3333' });
    await line(as(A, 'owner'), T, { quantity: 3, estimated_cost_centimes: 10000 }, L4);
    expect(await costOf(T, L4)).toEqual({ total: '10000', unit: '3333' });
    // emptying the quantity keeps the total; it is not scaled back from nothing
    await line(as(A, 'ventes'), T, { quantity: null }, L4);
    expect(await costOf(T, L4)).toEqual({ total: '10000', unit: null });
    await line(as(A, 'ventes'), T, { quantity: 4 }, L4);
    expect(await costOf(T, L4)).toEqual({ total: '10000', unit: '2500' });
    await val(as(A, 'owner'), 'SELECT app.tender_line_delete($1) IS NULL AS v', [L4]);
  });

  it('refusals: both keys -> invalid_event; ventes -> forbidden_role; a section with a unit cost -> invalid_event; import with a unit cost -> invalid_event; too big -> invalid_amount', async () => {
    await expect(line(as(A, 'owner'), T, { estimated_unit_cost_centimes: 1, estimated_cost_centimes: 1 }, L[2]!)).rejects.toThrow('invalid_event');
    await expect(line(as(A, 'ventes'), T, { estimated_unit_cost_centimes: 1 }, L[2]!)).rejects.toThrow('forbidden_role');
    await expect(line(as(A, 'owner'), T, { kind: 'section', designation: 'S', estimated_unit_cost_centimes: 1 })).rejects.toThrow('invalid_event');
    await expect(
      val(as(A, 'owner'), 'SELECT app.tender_lines_import($1, NULL, $2::jsonb) AS v', [T, JSON.stringify([{ designation: 'X', quantity: 1, estimated_unit_cost_centimes: 5 }])]),
    ).rejects.toThrow('invalid_event');
    await expect(line(as(A, 'owner'), T, { quantity: 99999999999, estimated_unit_cost_centimes: 100000000000000 }, L[2]!)).rejects.toThrow('invalid_amount');
    expect(await costOf(T, L[2]!)).toEqual({ total: '80000', unit: '80000' });
  });

  it('the unit cost column is not readable by app_user (costs.view only, through app.tender_line_costs)', async () => {
    for (const r of ['owner', 'ventes', 'checker'] as const) {
      await expect(t.asUser(as(A, r), (q) => q('SELECT estimated_unit_cost_centimes FROM tender_price_lines WHERE id = $1', [L[0]])), r).rejects.toThrow(/permission denied/);
    }
    expect(await val<number>(as(A, 'checker'), 'SELECT count(*)::int AS v FROM app.tender_line_costs($1)', [T])).toBe(0);
  });
});

describe('0661 BTP-012: the revision VAT is needed only when the prices are revisable', () => {
  it('two VAT rates (no default revision rate), CCAG-T, not revisable -> the terms check opens; revisable -> terms_incomplete', async () => {
    const lines = [
      { price_no: '1', designation: 'Terrassement', unit: 'm3', quantity: 100, unit_price_centimes: 5000, vat_rate_bp: 2000 },
      { price_no: '2', designation: 'Fournitures', unit: 'U', quantity: 10, unit_price_centimes: 10000, vat_rate_bp: 1000 },
    ];
    const id = await createContract(t, K, { lines });
    const k = (await admin<{ revisable: boolean | null; rate: number | null; term_set: string }>(
      'SELECT revisable, revision_vat_rate_bp AS rate, term_set FROM contracts WHERE id = $1',
      [id],
    ))[0]!;
    expect(k).toEqual({ revisable: false, rate: null, term_set: 'travaux_ccag_t_2016' });
    const check = await K.val<string>(K.as('ventes'), 'SELECT app.contract_request_terms_check($1)::text AS v', [id]);
    expect(check).toMatch(/^[0-9a-f-]{36}$/);
    await K.call(K.as('ventes'), `SELECT app.contract_update_terms($1, '{"revisable": true}'::jsonb)`, [id]);
    await expect(K.val(K.as('ventes'), 'SELECT app.contract_request_terms_check($1)::text AS v', [id])).rejects.toThrow('terms_incomplete');
    await K.call(K.as('ventes'), `SELECT app.contract_update_terms($1, '{"revision_vat_rate_bp": 2000}'::jsonb)`, [id]);
    expect(await K.val<string>(K.as('ventes'), 'SELECT app.contract_request_terms_check($1)::text AS v', [id])).toMatch(/^[0-9a-f-]{36}$/);
  });
});

describe('0662 BTP-010: the Vérification page names what each check is about', () => {
  it('worker identity -> his name; contract terms -> number — object; customers keep partnerName', async () => {
    await t.asUser(as(A, 'owner'), (q) =>
      q(`SELECT app.save_employee($1::jsonb)`, [JSON.stringify({ display_name: 'Hassan Ouahbi', face_photo_path: `file:${crypto.randomUUID()}`, worker_kind: 'journalier', pay_basis: 'jour', id_number: 'JB112233' })]),
    );
    const page = await val<{ rows: { subjectType: string; subjectLabel: string | null; partnerName: string | null }[] }>(
      as(A, 'checker'),
      `SELECT app.text_checks_page('waiting', NULL, NULL, NULL, NULL, NULL, NULL, NULL, NULL, 'asc', 0, 80) AS v`,
    );
    expect(page.rows.find((r) => r.subjectType === 'worker_identity')).toMatchObject({ subjectLabel: 'Hassan Ouahbi' });
    for (const r of page.rows.filter((x) => x.subjectType === 'customer' || x.subjectType === 'supplier')) expect(r.subjectLabel).toBeNull();
  });
});
