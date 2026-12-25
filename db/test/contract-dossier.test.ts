// 0185 "Dossier du marché": app.contract_dossier(contract) -> jsonb, one read of every figure; 0188: the margin
// on work done (attachements), the fallback on billed when no attachement exists.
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
//   total = 40 467 + 3 000 + 500 000 + 100 000 = 643 467. No attachement yet -> base 'billed':
//   marginToday = 8 000 000 - 643 467 = 7 356 533 = 9 195.67 -> 9 196 bp;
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
  await A.call(owner, `SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 100, 100000, 'test', NULL)`, [A.cat.wood, A.cat.warehouse]);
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
      attachementCount: 0,
      workDoneHtCentimes: null,
      workDoneRevisionHtCentimes: null,
      workNotBilledHtCentimes: null,
      billedAheadHtCentimes: null,
    });
  });

  it('blocked: retenue 960 000 + caution 870 000 = 1 830 000', async () => {
    const d = await dossier(A.as('owner'));
    expect(d.blocked).toMatchObject({ retenueHeldCentimes: 960_000, cautionsCentimes: 870_000, totalCentimes: 1_830_000 });
    expect(d.blocked.cautions).toEqual([
      { id: G, kind: 'definitive', form: 'caution_bancaire', bank: 'Banque Test', reference: 'CD-1', status: 'active', amountCentimes: 870_000, expectedReleaseOn: '2027-06-30' },
    ]);
  });

  it('costs: labour 40 467 + materials + sous-traitance 500 000 + bills 100 000 = total = project_actuals; no attachement -> margin on billed', async () => {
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
      marginBase: 'billed',
      marginBaseHtCentimes: 8_000_000,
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

  it('events: payment due of D1 (still to collect 3 640 000 = outstanding), caution release 2027-06-30; oldest first', async () => {
    const d = await dossier(A.as('owner'));
    const kinds = d.events.map((e) => [e.kind, e.on, e.amountCentimes]);
    expect(kinds).toContainEqual(['payment_due', '2026-05-14', 3_640_000]);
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
  it('QA: a role with contracts.view but not tenders.view sees the blocked total, not the caution lines', async () => {
    const reader = await t.asAdmin(async (q) => {
      const role = (await q<{ id: string }>(`INSERT INTO company_roles (company_id, name) VALUES ($1, 'Lecteur marchés') RETURNING id::text AS id`, [A.co.companyId]))[0]!.id;
      await q(`INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, 'contracts.view')`, [A.co.companyId, role]);
      const u = (await q<{ id: string }>(`INSERT INTO users (display_name) VALUES ('Lecteur') RETURNING id::text AS id`))[0]!.id;
      await q('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [A.co.companyId, u, role]);
      return u;
    });
    const d = await dossier({ userId: reader, companyId: A.co.companyId });
    expect(d.blocked).toMatchObject({ cautionsCentimes: 870_000, totalCentimes: 1_830_000, cautions: [] });
    expect(d.costs).toBeNull();
    expect(d.events.some((e) => e.kind === 'caution_setup' || e.kind === 'caution_release')).toBe(false);
    expect(d.events.some((e) => e.kind === 'payment_due')).toBe(true);
  });

  it('T19-004: caution_setup and caution_release events require tenders.view', async () => {
    const reader = await t.asAdmin(async (q) => {
      const role = (await q<{ id: string }>(`INSERT INTO company_roles (company_id, name) VALUES ($1, 'Lecteur sans cautions') RETURNING id::text AS id`, [A.co.companyId]))[0]!.id;
      await q(`INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, 'contracts.view'), ($1, $2, 'costs.view')`, [A.co.companyId, role]);
      const u = (await q<{ id: string }>(`INSERT INTO users (display_name) VALUES ('Lecteur Sans Cautions') RETURNING id::text AS id`))[0]!.id;
      await q('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [A.co.companyId, u, role]);
      return u;
    });
    const setupId = await t.asAdmin(async (q) => {
      const rows = await q<{ id: string }>(
        `INSERT INTO guarantees (company_id, contract_id, kind, form, status, amount_centimes, expected_setup_on, created_by)
         VALUES ($1, $2, 'retenue', 'caution_bancaire', 'a_constituer', 250000, '2027-05-01', $3)
         RETURNING id::text AS id`,
        [A.co.companyId, K, A.co.userIds.owner],
      );
      return rows[0]!.id;
    });
    try {
      const withPerm = await dossier(A.as('owner'));
      expect(withPerm.events.map((e) => [e.kind, e.refId, e.amountCentimes])).toContainEqual(['caution_setup', setupId, 250_000]);
      expect(withPerm.events.map((e) => [e.kind, e.refId, e.amountCentimes])).toContainEqual(['caution_release', G, 870_000]);

      const withoutPerm = await dossier({ userId: reader, companyId: A.co.companyId });
      expect(withoutPerm.blocked.cautions).toEqual([]);
      expect(withoutPerm.blocked.cautionsCentimes).toBe(870_000);
      expect(withoutPerm.events.filter((e) => e.kind === 'caution_setup' || e.kind === 'caution_release')).toEqual([]);
      expect(withoutPerm.events.some((e) => e.kind === 'payment_due')).toBe(true);
    } finally {
      await t.asAdmin((q) => q('DELETE FROM guarantees WHERE id = $1', [setupId]));
    }
  });

  it('QA: a caution with mainlevée asked stays blocked and keeps its release date', async () => {
    await t.asAdmin((q) => q(`UPDATE guarantees SET status = 'mainlevee_demandee', release_asked_on = '2026-04-01' WHERE id = $1`, [G]));
    const d = await dossier(A.as('owner'));
    expect(d.blocked.cautionsCentimes).toBe(870_000);
    expect(d.events.map((e) => [e.kind, e.on])).toContainEqual(['caution_release', '2027-06-30']);
    await t.asAdmin((q) => q(`UPDATE guarantees SET status = 'active', release_asked_on = NULL WHERE id = $1`, [G]));
  });

  it('QA: once fully paid (net of retenue), no payment-due line is left', async () => {
    const inv = (await t.asAdmin((q) => q<{ i: string }>(`SELECT invoice_id::text AS i FROM decomptes WHERE contract_id = $1 AND number = 1`, [K])))[0]!.i;
    await A.call(
      A.as('admin'),
      `SELECT app.record_customer_payment($1, 'transfer'::app.payment_method, $2, $3::date, '{}'::jsonb, NULL, $4::jsonb, NULL, NULL)`,
      [A.p.customer, 3_640_000, '2026-05-10', JSON.stringify([{ document_id: inv, amount_centimes: 3_640_000 }])],
    );
    const d = await dossier(A.as('owner'));
    expect(d.billing).toMatchObject({ paidCentimes: 8_640_000, outstandingCentimes: 0 });
    expect(d.events.some((e) => e.kind === 'payment_due')).toBe(false);
  });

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

// GitHub #103 (1140): a released retenue de garantie is owed again until paid. Worked example, M-R103
// (same fixture lines as M-D1): D1 L1 400 + L2 50 -> TTC 9 600 000, retenue 960 000, net 8 640 000.
//   paid 8 000 000          -> outstanding 9 600 000 - 960 000 - 8 000 000 = 640 000, held 960 000
//   release 2026-06-01      -> outstanding 9 600 000 - 0 - 8 000 000 = 1 600 000, held 0; due on the décompte
//                              due date (the net is not fully paid yet)
//   paid 640 000 (net done) -> outstanding 960 000, due from the release day 2026-06-01 (later than the due date)
//   paid 960 000            -> outstanding 0, no payment-due line
describe('#103 released retenue de garantie (to the centime)', () => {
  let KR = '';
  let INV = '';
  const pay = (amount: number, on: string) =>
    A.call(
      A.as('admin'),
      `SELECT app.record_customer_payment($1, 'transfer'::app.payment_method, $2, $3::date, '{}'::jsonb, NULL, $4::jsonb, NULL, NULL)`,
      [A.p.customer, amount, on, JSON.stringify([{ document_id: INV, amount_centimes: amount }])],
    );
  const due = (d: Dossier) => d.events.filter((e) => e.kind === 'payment_due').map((e) => [e.on, e.amountCentimes, e.decompteNumber]);
  let dueOn = '';

  beforeAll(async () => {
    KR = await createContract(t, A, { number: 'M-R103' });
    const L = await priceLines(t, KR);
    await approveTerms(t, A, KR);
    const d1 = await runDecompte(t, A, KR, { [L.l1]: 400, [L.l2]: 50 });
    INV = d1.invoice!;
    await approveInvoiceText(t, A, INV);
    await postInvoice(t, A.as('office'), INV);
    await pay(8_000_000, '2026-04-10');
  });

  it('net partly paid, retenue held: outstanding 640 000, held 960 000', async () => {
    const d = await dossier(A.as('owner'), KR);
    expect(d.billing).toMatchObject({ billedTtcCentimes: 9_600_000, paidCentimes: 8_000_000, outstandingCentimes: 640_000 });
    expect(d.blocked.retenueHeldCentimes).toBe(960_000);
    const rows = due(d);
    expect(rows).toHaveLength(1);
    expect(rows[0]![1]).toBe(640_000);
    dueOn = rows[0]![0] as string;
    expect(dueOn < '2026-06-01').toBe(true);
  });

  it('released 2026-06-01 before the net is paid: held 0, outstanding 1 600 000 on the décompte due date', async () => {
    const hb = (
      await t.asAdmin((q) =>
        q<{ id: string }>(`SELECT id::text FROM invoice_holdbacks WHERE invoice_id = $1 AND kind = 'retenue_garantie'`, [INV]),
      )
    )[0]!.id;
    await A.call(A.as('owner'), 'SELECT app.release_holdback_once($1, $2, $3::date)', [uuid(), hb, '2026-06-01']);
    const d = await dossier(A.as('owner'), KR);
    expect(d.blocked.retenueHeldCentimes).toBe(0);
    expect(d.blocked.totalCentimes).toBe(d.blocked.cautionsCentimes);
    expect(d.billing).toMatchObject({ paidCentimes: 8_000_000, outstandingCentimes: 1_600_000 });
    expect(due(d)).toEqual([[dueOn, 1_600_000, 1]]);
    expect(d.events.some((e) => e.kind === 'retenue_release')).toBe(false);
  });

  it('net paid, released retenue left: outstanding 960 000, due from the release day', async () => {
    await pay(640_000, '2026-06-05');
    const d = await dossier(A.as('owner'), KR);
    expect(d.billing).toMatchObject({ paidCentimes: 8_640_000, outstandingCentimes: 960_000 });
    expect(d.blocked.retenueHeldCentimes).toBe(0);
    expect(due(d)).toEqual([['2026-06-01', 960_000, 1]]);
  });

  it('released retenue paid: outstanding 0, no payment-due line', async () => {
    await pay(960_000, '2026-06-20');
    const d = await dossier(A.as('owner'), KR);
    expect(d.billing).toMatchObject({ paidCentimes: 9_600_000, outstandingCentimes: 0 });
    expect(d.blocked.retenueHeldCentimes).toBe(0);
    expect(due(d)).toEqual([]);
  });
});

// #103 (Fable money review): two décomptes on M-R103B. D1 L1 400 + L2 50 -> TTC 9 600 000, retenue 960 000;
// D2 cumulative L1 400 + L2 175 -> period TTC 18 000 000, retenue capped at 7 % of 34 800 000 = 2 436 000
// cumulative -> 1 476 000.
//   nothing paid      -> outstanding 8 640 000 + 16 524 000 = 25 164 000, held 960 000 + 1 476 000 = 2 436 000
//   D1 retenue released -> outstanding 25 164 000 + 960 000 = 26 124 000, held 1 476 000
//   D1 paid in full (9 600 000) + 1 000 000 on D2 -> outstanding 16 524 000 - 1 000 000 = 15 524 000
describe('#103 released retenue, two décomptes (to the centime)', () => {
  it('25 164 000 / 2 436 000 -> release D1 -> 26 124 000 / 1 476 000 -> D1 paid + 1 000 000 on D2 -> 15 524 000', async () => {
    const KT = await createContract(t, A, { number: 'M-R103B' });
    const L = await priceLines(t, KT);
    await approveTerms(t, A, KT);
    const d1 = await runDecompte(t, A, KT, { [L.l1]: 400, [L.l2]: 50 });
    await approveInvoiceText(t, A, d1.invoice!);
    await postInvoice(t, A.as('office'), d1.invoice!);
    const d2 = await runDecompte(t, A, KT, { [L.l1]: 400, [L.l2]: 175 }, { periodTo: '2026-03-31' });
    await approveInvoiceText(t, A, d2.invoice!);
    await postInvoice(t, A.as('office'), d2.invoice!);

    let d = await dossier(A.as('owner'), KT);
    expect(d.billing).toMatchObject({ billedTtcCentimes: 27_600_000, paidCentimes: 0, outstandingCentimes: 25_164_000, invoiceCount: 2 });
    expect(d.blocked.retenueHeldCentimes).toBe(2_436_000);

    const hb = (
      await t.asAdmin((q) =>
        q<{ id: string }>(`SELECT id::text FROM invoice_holdbacks WHERE invoice_id = $1 AND kind = 'retenue_garantie'`, [d1.invoice]),
      )
    )[0]!.id;
    await A.call(A.as('owner'), 'SELECT app.release_holdback_once($1, $2, $3::date)', [uuid(), hb, '2026-05-01']);
    d = await dossier(A.as('owner'), KT);
    expect(d.billing).toMatchObject({ paidCentimes: 0, outstandingCentimes: 26_124_000 });
    expect(d.blocked.retenueHeldCentimes).toBe(1_476_000);

    for (const [inv, amount] of [
      [d1.invoice!, 9_600_000],
      [d2.invoice!, 1_000_000],
    ] as const) {
      await A.call(
        A.as('admin'),
        `SELECT app.record_customer_payment($1, 'transfer'::app.payment_method, $2, $3::date, '{}'::jsonb, NULL, $4::jsonb, NULL, NULL)`,
        [A.p.customer, amount, '2026-06-10', JSON.stringify([{ document_id: inv, amount_centimes: amount }])],
      );
    }
    d = await dossier(A.as('owner'), KT);
    expect(d.billing).toMatchObject({ paidCentimes: 10_600_000, outstandingCentimes: 15_524_000 });
    expect(d.blocked.retenueHeldCentimes).toBe(1_476_000);
    expect(d.events.filter((e) => e.kind === 'payment_due').map((e) => [e.decompteNumber, e.amountCentimes])).toEqual([[2, 15_524_000]]);
  });
});

// 0188 (Ali 2026-11-20): margin on work done. Runs last: K keeps its costs 643 467 and billed HT 8 000 000
// (D1 posted; D2's invoice is a draft).
describe('0188 margin on work done', () => {
  const attach = (contract: string, from: string, to: string, lines: object[]) =>
    A.val<string>(A.as('ventes'), 'SELECT app.attachement_save_once($1, $2, NULL, $3::jsonb)::text AS v', [
      uuid(),
      contract,
      JSON.stringify({ period_from: from, period_to: to, lines }),
    ]);

  it('work ahead of billing: A1 (L1 400, L2 50, filed) + A2 (L1 200, L2 30, brouillon) = L1 600 x 50,00 + L2 80 x 1 200,00 = 12 600 000 HT; not billed 4 600 000; margin 12 600 000 - 643 467 = 11 956 533 = 9 489 bp', async () => {
    const L = await priceLines(t, K);
    const a1 = await attach(K, '2026-02-01', '2026-02-28', [{ price_line_id: L.l1, qty_period: 400 }, { price_line_id: L.l2, qty_period: 50 }]);
    await A.call(A.as('ventes'), 'SELECT app.attachement_file($1, $2::date)', [a1, '2026-03-01']);
    await attach(K, '2026-03-01', '2026-03-31', [{ price_line_id: L.l1, qty_period: 200 }, { price_line_id: L.l2, qty_period: 30 }]);
    const d = await dossier(A.as('owner'));
    expect(d.billing).toMatchObject({
      billedHtCentimes: 8_000_000,
      attachementCount: 2,
      workDoneHtCentimes: 12_600_000,
      workDoneRevisionHtCentimes: 0,
      workNotBilledHtCentimes: 4_600_000,
      billedAheadHtCentimes: 0,
    });
    expect(d.costs).toMatchObject({
      totalCentimes: 643_467,
      marginBase: 'work_done',
      marginBaseHtCentimes: 12_600_000,
      marginTodayCentimes: 11_956_533,
      marginTodayBp: 9489,
      expectedMarginCentimes: 5_000_000,
      expectedMarginBp: 1667,
    });
  });

  it('work done is not a cost: ventes sees it, costs stay null; no contracts.view -> forbidden_role', async () => {
    const d = await dossier(A.as('ventes'));
    expect(d.billing).toMatchObject({ workDoneHtCentimes: 12_600_000, workNotBilledHtCentimes: 4_600_000 });
    expect(d.costs).toBeNull();
    await expect(dossier(A.as('magasin'))).rejects.toThrow('forbidden_role');
  });

  it('billing ahead of work: M-D3 billed 8 000 000 HT (D1 posted), attachement L1 100 x 50,00 = 500 000 -> ahead 7 500 000, not billed 0; margin on work done 500 000 - 0 = 500 000 = 10 000 bp', async () => {
    const K3 = await createContract(t, A, { number: 'M-D3' });
    const L = await priceLines(t, K3);
    await approveTerms(t, A, K3);
    const d1 = await runDecompte(t, A, K3, { [L.l1]: 400, [L.l2]: 50 });
    await approveInvoiceText(t, A, d1.invoice!);
    await postInvoice(t, A.as('office'), d1.invoice!);
    await attach(K3, '2026-02-01', '2026-02-28', [{ price_line_id: L.l1, qty_period: 100 }]);
    const d = await dossier(A.as('owner'), K3);
    expect(d.billing).toMatchObject({ billedHtCentimes: 8_000_000, attachementCount: 1, workDoneHtCentimes: 500_000, workNotBilledHtCentimes: 0, billedAheadHtCentimes: 7_500_000 });
    expect(d.costs).toMatchObject({ totalCentimes: 0, marginBase: 'work_done', marginBaseHtCentimes: 500_000, marginTodayCentimes: 500_000, marginTodayBp: 10000, plannedCostCentimes: null, expectedMarginCentimes: null });
  });

  it('an attachement whose lines are all 0 still counts as entered: work done 0, margin on work done = - costs, bp null', async () => {
    const K4 = await createContract(t, A, { number: 'M-D4' });
    await attach(K4, '2026-02-01', '2026-02-28', []);
    const d = await dossier(A.as('owner'), K4);
    expect(d.billing).toMatchObject({ attachementCount: 1, workDoneHtCentimes: 0, workNotBilledHtCentimes: 0, billedAheadHtCentimes: 0 });
    expect(d.costs).toMatchObject({ marginBase: 'work_done', marginBaseHtCentimes: 0, marginTodayCentimes: 0, marginTodayBp: null });
  });

  it('revision included (Ali 2026-11-20): M-D5 attachement L1 400 + L2 50 = 8 000 000, décompte with revision 100 000 invoiced and posted -> billed 8 100 000 = work done 8 000 000 + 100 000; not billed 0, ahead 0', async () => {
    const K5 = await createContract(t, A, { number: 'M-D5' });
    const L = await priceLines(t, K5);
    await approveTerms(t, A, K5);
    await attach(K5, '2026-02-01', '2026-02-28', [{ price_line_id: L.l1, qty_period: 400 }, { price_line_id: L.l2, qty_period: 50 }]);
    // before any décompte: no revision yet
    expect((await dossier(A.as('owner'), K5)).billing).toMatchObject({ workDoneHtCentimes: 8_000_000, workDoneRevisionHtCentimes: 0 });
    // a draft décompte with the revision already counts it on the work side (typed work counts before invoicing)
    const d1 = await runDecompte(t, A, K5, { [L.l1]: 400, [L.l2]: 50 }, { adjustments: [{ code: 'revision_prix', amount_cum_ours: 100_000 }] });
    await approveInvoiceText(t, A, d1.invoice!);
    await postInvoice(t, A.as('office'), d1.invoice!);
    const d = await dossier(A.as('owner'), K5);
    expect(d.billing).toMatchObject({
      billedHtCentimes: 8_100_000,
      workDoneHtCentimes: 8_100_000,
      workDoneRevisionHtCentimes: 100_000,
      workNotBilledHtCentimes: 0,
      billedAheadHtCentimes: 0,
    });
    expect(d.costs).toMatchObject({ marginBase: 'work_done', marginBaseHtCentimes: 8_100_000, marginTodayCentimes: 8_100_000 });
  });

  it('revision on a draft décompte (not invoiced): counted on the work side, not billed', async () => {
    const K6 = await createContract(t, A, { number: 'M-D6' });
    const L = await priceLines(t, K6);
    await approveTerms(t, A, K6);
    await attach(K6, '2026-02-01', '2026-02-28', [{ price_line_id: L.l1, qty_period: 100 }]);
    const dd = await A.val<string>(A.as('ventes'), 'SELECT app.decompte_create($1, $2::jsonb)::text AS v', [K6, JSON.stringify({ period_to: '2026-02-28' })]);
    await A.call(A.as('ventes'), 'SELECT app.decompte_save($1, $2::jsonb)', [dd, JSON.stringify({ adjustments: [{ code: 'revision_prix', amount_cum_ours: 20_000 }] })]);
    expect((await dossier(A.as('owner'), K6)).billing).toMatchObject({ billedHtCentimes: 0, workDoneHtCentimes: 520_000, workDoneRevisionHtCentimes: 20_000, workNotBilledHtCentimes: 520_000 });
  });

  it("another company's attachements never count (company wall)", async () => {
    const KB = await createContract(t, B, { number: 'M-B1' });
    const LB = await priceLines(t, KB);
    await B.val<string>(B.as('ventes'), 'SELECT app.attachement_save_once($1, $2, NULL, $3::jsonb)::text AS v', [
      uuid(),
      KB,
      JSON.stringify({ period_from: '2026-02-01', period_to: '2026-02-28', lines: [{ price_line_id: LB.l1, qty_period: 999 }] }),
    ]);
    expect((await dossier(A.as('owner'))).billing.workDoneHtCentimes).toBe(12_600_000);
    await expect(dossier(A.as('owner'), KB)).rejects.toThrow('not_found');
  });
});
