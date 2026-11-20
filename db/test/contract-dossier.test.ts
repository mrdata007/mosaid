// 0185 "Dossier du marché": app.contract_dossier(contract) -> jsonb, one read of every figure.
//
// Worked example (company A, cost basis HT, made-up test data):
//   contract M-D1 (fixture lines): initial HT 29 000 000 / VAT 5 800 000 / TTC 34 800 000; avenant
//   +1 000 000 HT approved (+200 000 VAT = +1 200 000 TTC) -> current HT 30 000 000 / TTC 36 000 000.
//   D1 (L1 400 m3, L2 50 m3): invoice HT 8 000 000 / TTC 9 600 000, retenue 960 000, posted; paid
//   5 000 000 -> billed HT 8 000 000, TTC 9 600 000, billedBp 9 600 000 / 36 000 000 = 2 666.67 -> 2 667;
//   outstanding 9 600 000 - 960 000 - 5 000 000 = 3 640 000; retenue held 960 000.
//   caution définitive active at the bank 870 000 (release expected 2027-06-30) -> blocked 960 000 +
//   870 000 = 1 830 000.
//   costs: labour E2 4 000/h: 600 min = 40 000 + 7 min = 466.67 -> 467 = 40 467; materials 3 wood used
//   from the site store at CMUP 1 000 = 3 000; bills (HT basis): sous-traitance 600 000 TTC ->
//   500 000 HT (kind subcontracting), location grue 120 000 TTC -> 100 000 HT (other).
//   total = 40 467 + 3 000 + 500 000 + 100 000 = 643 467; marginToday = 8 000 000 - 643 467 = 7 356 533
//   = 9 195.67 -> 9 196 bp;
//   budget lines 25 000 000 -> expectedMargin 30 000 000 - 25 000 000 = 5 000 000 = 1 667 bp.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { approveInvoiceText, postInvoice } from './fixtures/invoicing.js';
import { approveTerms, createContract, priceLines, runDecompte, seedContractsCo, type ContractsCo } from './fixtures/contracts.js';

let t: TestDb;
let A: ContractsCo;
let B: ContractsCo;
let K = '';
let PRJ = '';
let G = '';
let materials = 0;

type Dossier = {
  contract: Record<string, unknown>;
  amount: Record<string, number>;
  billing: Record<string, number | null>;
  blocked: { retenueHeldCentimes: number; cautionsCentimes: number; totalCentimes: number; cautions: Record<string, unknown>[] };
  costs: Record<string, number | string | null> | null;
  events: { kind: string; on: string; late: boolean; refId: string | null; decompteNumber: number | null; amountCentimes: number | null }[];
};
const dossier = async (who: UserCtx, id = K): Promise<Dossier> => A.val<Dossier>(who, 'SELECT app.contract_dossier($1) AS v', [id]);
const uuid = () => crypto.randomUUID();

beforeAll(async () => {
  t = await createTestDb();
  A = await seedContractsCo(t, 'Dossier A');
  B = await seedContractsCo(t, 'Dossier B');
  await t.asAdmin((q) => q(`UPDATE companies SET cost_basis = 'ht' WHERE id = $1`, [A.co.companyId]));
  const owner = A.as('owner');

  K = await createContract(t, A, { number: 'M-D1' });
  PRJ = (await t.asAdmin((q) => q<{ p: string }>('SELECT project_id::text AS p FROM contracts WHERE id = $1', [K])))[0]!.p;
  const L = await priceLines(t, K);
  await approveTerms(t, A, K);
  const av = await A.val<string>(A.as('ventes'), 'SELECT app.amendment_save($1, NULL, $2::jsonb)::text AS v', [
    K,
    JSON.stringify({ reason: 'Travaux en plus', amount_change_ht_centimes: 1_000_000 }),
  ]);
  await A.call(A.as('ventes'), 'SELECT app.amendment_approve($1, $2::date)', [av, '2026-02-01']);

  const d1 = await runDecompte(t, A, K, { [L.l1]: 400, [L.l2]: 50 });
  await approveInvoiceText(t, A, d1.invoice!);
  await postInvoice(t, A.as('office'), d1.invoice!);
  await A.call(
    A.as('admin'),
    `SELECT app.record_customer_payment($1, 'transfer'::app.payment_method, $2, $3::date, '{}'::jsonb, NULL, $4::jsonb, NULL, NULL)`,
    [A.p.customer, 5_000_000, '2026-04-10', JSON.stringify([{ document_id: d1.invoice, amount_centimes: 5_000_000 }])],
  );

  // the prepared caution définitive, now at the bank
  G = (await t.asAdmin((q) => q<{ id: string }>(`SELECT id::text FROM guarantees WHERE contract_id = $1 AND kind = 'definitive'`, [K])))[0]!.id;
  await t.asAdmin((q) =>
    q(
      `UPDATE guarantees SET status = 'active', bank = 'Banque Test', reference = 'CD-1', issued_on = '2026-01-20',
              amount_centimes = 870000, expected_release_on = '2027-06-30' WHERE id = $1`,
      [G],
    ),
  );

  // labour: validated timesheet lines on the contract's project
  const lines: string[] = [];
  for (const m of [600, 7]) {
    lines.push(
      await A.val<string>(owner, 'SELECT app.timesheet_log_once(gen_random_uuid(), $1, $2, NULL, $3::date, $4, $5)::text AS v', [
        A.prod.e2,
        PRJ,
        '2026-03-03',
        m,
        'coffrage',
      ]),
    );
  }
  await A.call(owner, 'SELECT app.timesheet_validate($1::uuid[])', [lines]);

  // materials: 100 wood in the depot at 10,00 DH; the project as a chantier ('suivi' store), 10 moved in, 3 used
  await A.call(owner, `SELECT app.post_stock_movement($1, $2, NULL, 'receipt', 100, 100000, 'test', NULL)`, [A.cat.wood, A.cat.warehouse]);
  await A.call(owner, `SELECT app.create_chantier_once($1, $2, NULL, NULL, '{}'::jsonb, 'suivi', NULL)`, [uuid(), PRJ]);
  const req = await A.val<string>(owner, `SELECT app.draft_site_request_once($1, $2, NULL, 'urgent', $3::jsonb)::text AS v`, [
    uuid(),
    PRJ,
    JSON.stringify([{ item_id: A.cat.wood, qty: 10, unit_id: A.cat.piece }]),
  ]);
  await A.call(owner, `SELECT app.site_request_to_transfer_once($1, $2, $3, $4::jsonb)`, [
    uuid(),
    req,
    A.cat.warehouse,
    JSON.stringify([{ item_id: A.cat.wood, qty_base: 10 }]),
  ]);
  const use = await A.val<string>(owner, `SELECT app.site_stock_use_once($1, $2, $3, NULL, 3)::text AS v`, [uuid(), PRJ, A.cat.wood]);
  materials = -Number(
    (await t.asAdmin((q) => q<{ v: string }>('SELECT value_centimes::text AS v FROM stock_movements WHERE id = $1', [use])))[0]!.v,
  );

  // supplier bills on the project (one set to sous-traitance)
  const bill = async (ref: string, total: number, vat: number, description: string): Promise<string> => {
    const id = await A.val<string>(
      A.as('admin'),
      `SELECT app.propose_supplier_invoice(gen_random_uuid(), 'test/f.jpg', NULL, $1::jsonb, $2::jsonb, 'invoice'::app.payable_kind)::text AS v`,
      [
        JSON.stringify({ supplier_id: A.p.supplier, supplier_ref: ref, invoice_date: '2026-03-10', total_centimes: total, vat_centimes: vat }),
        JSON.stringify([{ description, line_total_centimes: total, vat_centimes: vat, vat_rate_bp: 2000, project_id: PRJ }]),
      ],
    );
    await A.call(A.as('admin'), 'SELECT app.confirm_supplier_invoice($1)', [id]);
    return (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM supplier_invoice_lines WHERE supplier_invoice_id = $1', [id])))[0]!.id;
  };
  const sub = await bill('F-ST1', 600_000, 100_000, 'Sous-traitance étanchéité');
  await bill('F-GR1', 120_000, 20_000, 'Location grue');
  await A.call(owner, `SELECT app.set_project_cost_kind('supplier_invoice_line', $1, 'subcontracting')`, [sub]);

  // budget: 25 000 000 planned
  await t.asAdmin((q) =>
    q(
      `INSERT INTO project_budget_lines (company_id, project_id, kind, planned_centimes)
       VALUES ($1, $2, 'material', 10000000), ($1, $2, 'labour', 9000000), ($1, $2, 'other', 6000000)`,
      [A.co.companyId, PRJ],
    ),
  );
});

afterAll(async () => {
  await t.db.close();
});

describe('worked example (to the centime)', () => {
  it('amount: initial + approved avenant = current', async () => {
    const d = await dossier(A.as('owner'));
    expect(d.contract).toMatchObject({ id: K, number: 'M-D1', clientKind: 'public', projectId: PRJ });
    expect(d.amount).toEqual({
      initialHtCentimes: 29_000_000,
      initialVatCentimes: 5_800_000,
      initialTtcCentimes: 34_800_000,
      avenantsTtcCentimes: 1_200_000,
      currentHtCentimes: 30_000_000,
      currentVatCentimes: 6_000_000,
      currentTtcCentimes: 36_000_000,
    });
  });

  it('billing: billed 8 000 000 HT / 9 600 000 TTC (2 667 bp), paid 5 000 000, outstanding 3 640 000', async () => {
    const d = await dossier(A.as('owner'));
    expect(d.billing).toEqual({
      billedHtCentimes: 8_000_000,
      billedTtcCentimes: 9_600_000,
      billedBp: 2667,
      draftTtcCentimes: 0,
      paidCentimes: 5_000_000,
      outstandingCentimes: 3_640_000,
      invoiceCount: 1,
    });
  });

  it('blocked: retenue 960 000 + caution 870 000 = 1 830 000', async () => {
    const d = await dossier(A.as('owner'));
    expect(d.blocked).toMatchObject({ retenueHeldCentimes: 960_000, cautionsCentimes: 870_000, totalCentimes: 1_830_000 });
    expect(d.blocked.cautions).toEqual([
      { id: G, kind: 'definitive', form: 'caution_bancaire', bank: 'Banque Test', reference: 'CD-1', status: 'active', amountCentimes: 870_000, expectedReleaseOn: '2027-06-30' },
    ]);
  });

  it('costs: labour 40 467 + materials + sous-traitance 500 000 + bills 100 000 = total = project_actuals; margins', async () => {
    expect(materials).toBe(3_000);
    const d = await dossier(A.as('owner'));
    const total = 643_467;
    expect(d.costs).toEqual({
      costBasis: 'ht',
      labourCentimes: 40_467,
      materialsCentimes: 3_000,
      subcontractingCentimes: 500_000,
      supplierBillsCentimes: 100_000,
      totalCentimes: total,
      billedHtCentimes: 8_000_000,
      marginTodayCentimes: 7_356_533,
      marginTodayBp: 9196,
      contractHtCentimes: 30_000_000,
      plannedCostCentimes: 25_000_000,
      expectedMarginCentimes: 5_000_000,
      expectedMarginBp: 1667,
    });
    const act = await A.val<string>(A.as('owner'), 'SELECT (app.project_actuals($1)).total_cost_centimes::text AS v', [PRJ]);
    expect(Number(act)).toBe(total);
  });

  it('events: payment due of D1 (net 8 640 000), caution release 2027-06-30; oldest first', async () => {
    const d = await dossier(A.as('owner'));
    const kinds = d.events.map((e) => [e.kind, e.on, e.amountCentimes]);
    expect(kinds).toContainEqual(['payment_due', '2026-05-14', 8_640_000]);
    expect(kinds).toContainEqual(['caution_release', '2027-06-30', 870_000]);
    const dates = d.events.map((e) => e.on);
    expect([...dates].sort()).toEqual(dates);
    expect(d.events.find((e) => e.kind === 'payment_due')!.decompteNumber).toBe(1);
  });

  it("a draft décompte invoice (D2: +100 m3 x 50,00 = 500 000 HT -> 600 000 TTC) is not billed: shown apart", async () => {
    const L = await priceLines(t, K);
    await runDecompte(t, A, K, { [L.l1]: 500, [L.l2]: 50 }, { periodTo: '2026-03-31' });
    const d = await dossier(A.as('owner'));
    expect(d.billing).toMatchObject({ billedTtcCentimes: 9_600_000, draftTtcCentimes: 600_000, invoiceCount: 1 });
  });
});

describe('rights and walls', () => {
  it('without costs.view (ventes, admin): every figure but costs = null', async () => {
    for (const r of ['ventes', 'admin'] as const) {
      const d = await dossier(A.as(r));
      expect(d.costs).toBeNull();
      expect(d.billing.billedTtcCentimes).toBe(9_600_000);
      expect(d.blocked.totalCentimes).toBe(1_830_000);
    }
  });

  it('a role without contracts.view -> forbidden_role', async () => {
    await expect(dossier(A.as('magasin'))).rejects.toThrow('forbidden_role');
  });

  it("another company's contract -> not_found; an unknown id -> not_found", async () => {
    await expect(dossier(B.as('owner'))).rejects.toThrow('not_found');
    await expect(dossier(A.as('owner'), uuid())).rejects.toThrow('not_found');
  });
});
