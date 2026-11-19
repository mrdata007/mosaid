// QA (independent review) of 0130-0134: findings proved with made-up figures. F1-F3 now assert the
// fix (frozen figures of invoiced décomptes, new check after an avenant, positive "autre" refused).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../src/testing.js';
import { approveTerms, createContract, priceLines, runDecompte, seedContractsCo, type ContractsCo } from './fixtures/contracts.js';

let t: TestDb;
let A: ContractsCo;
beforeAll(async () => {
  t = await createTestDb();
  A = await seedContractsCo(t, 'QA MP3');
});
afterAll(async () => {
  await t.db.close();
});

const ventes = () => A.as('ventes');
const buyer = (id: string) => A.val<any>(ventes(), `SELECT app.decompte_compute($1,'buyer') AS v`, [id]);

describe('QA findings', () => {
  it('F1 fixed: terms edited after D1 is invoiced do not rewrite D1 (frozen): D2 period retenue = cum - 960 000', async () => {
    const K = await createContract(t, A);
    const L = await priceLines(t, K);
    await approveTerms(t, A, K);
    const d1 = await runDecompte(t, A, K, { [L.l1]: 400, [L.l2]: 50 });
    const held1 = await t.asAdmin((q) => q<{ a: string }>(`SELECT amount_centimes::text a FROM invoice_holdbacks WHERE decompte_id=$1 AND kind='retenue_garantie'`, [d1.id]));
    expect(held1[0]!.a).toBe('960000');
    await A.call(ventes(), 'SELECT app.contract_update_terms($1,$2::jsonb)', [K, JSON.stringify({ retenue_bp: 500 })]);
    await approveTerms(t, A, K);
    const d2 = await runDecompte(t, A, K, { [L.l1]: 1000, [L.l2]: 150 }, { invoice: false });
    const c = await buyer(d2.id);
    // Cumulative retenue now = 5 % of 27 600 000 = 1 380 000; D1 stays as invoiced (960 000) -> period 420 000.
    expect(c.previous.retenue).toBe(960000);
    expect([c.cum.retenue, c.period.retenue]).toEqual([1_380_000, 420_000]);
    const d1c = await buyer(d1.id);
    expect([d1c.cum.retenue, d1c.cum.net]).toEqual([960_000, 8_640_000]);
  });

  it('F2 fixed: an avenant approved after the décompte check supersedes it: invoice -> check_required', async () => {
    const K = await createContract(t, A);
    const L = await priceLines(t, K);
    await approveTerms(t, A, K);
    const d = await runDecompte(t, A, K, { [L.l1]: 1000, [L.l2]: 150 }, { invoice: false });
    const check = await A.val<string>(ventes(), 'SELECT app.decompte_request_check($1)::text AS v', [d.id]);
    await A.call(A.as('checker'), 'SELECT app.decide_text_check($1,true)', [check]);
    const before = (await buyer(d.id)).cum.retenue;
    const av = await A.val<string>(ventes(), 'SELECT app.amendment_save($1,NULL,$2::jsonb)::text AS v', [K, JSON.stringify({ reason: 'x', amount_change_ht_centimes: 10_000_000 })]);
    await A.call(ventes(), 'SELECT app.amendment_approve($1,NULL)', [av]);
    const after = await buyer(d.id);
    expect(after.cum.retenue).not.toBe(before);
    expect(after.buyer_net_matches).toBe(false);
    await expect(
      A.val<string>(A.as('admin'), 'SELECT app.create_invoice_from_decompte_once($1,$2,NULL)::text AS v', [crypto.randomUUID(), d.id]),
    ).rejects.toThrow('check_required');
    expect(await A.val<string>(ventes(), `SELECT app.contract_check_state('decompte_approved', $1) AS v`, [d.id])).toBe('none');
  });

  it('F3 fixed: a positive "autre" in the period is refused at invoicing (invalid_amount)', async () => {
    const K = await createContract(t, A);
    const L = await priceLines(t, K);
    await approveTerms(t, A, K);
    const d = await runDecompte(t, A, K, { [L.l1]: 400, [L.l2]: 50 }, {
      invoice: false,
      adjustments: [{ code: 'autre', sign: 1, amount_cum_ours: 100000, label: 'Bonus' }],
      buyerNet: 8_740_000,
    });
    const c = await buyer(d.id);
    expect(c.period.net).toBe(8_740_000);
    const check = await A.val<string>(ventes(), 'SELECT app.decompte_request_check($1)::text AS v', [d.id]);
    await A.call(A.as('checker'), 'SELECT app.decide_text_check($1,true)', [check]);
    await expect(
      A.val<string>(A.as('admin'), 'SELECT app.create_invoice_from_decompte_once($1,$2,NULL)::text AS v', [crypto.randomUUID(), d.id]),
    ).rejects.toThrow('invalid_amount');
  });

  it('F4: app_user cannot write the new tables nor run admin_set_moratory_rate', async () => {
    await expect(t.asUser(A.as('admin'), (q) => q(`INSERT INTO moratory_rates (quarter, rate_bp) VALUES ('2030-Q1', 1)`))).rejects.toThrow();
    await expect(t.asUser(A.as('admin'), (q) => q(`SELECT app.admin_set_moratory_rate('2030-Q1', 1, 'x')`))).rejects.toThrow();
    await expect(t.asUser(A.as('admin'), (q) => q(`UPDATE decomptes SET status='facture'`))).rejects.toThrow();
  });
});
