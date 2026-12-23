// Codex independent review (7ebc0a08) fixes — Findings 1, 2, 3, 4, 5 (migration 0314).
// Invented fixtures, fixed 2025 dates, runs on both PGlite and PostgreSQL 16.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, expectLedgerClean, expectLedgerCoreClean, ledgerOn, type TestDb, type UserCtx } from '../src/testing.js';
import { approveInvoiceText, createInvoice, postInvoice, seedInvoicing, serviceLine, type InvoicingCo } from './fixtures/invoicing.js';
import { mapFixtureExpenseCategory } from './fixtures/ledger-expense.js';

let t: TestDb;

async function rows<T extends object>(sql: string, params: unknown[] = []): Promise<T[]> {
  return t.asAdmin((q) => q<T>(sql, params));
}
async function val<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const r = await t.asUser(c, (q) => q<{ v: T }>(sql, params));
  return r[0]!.v;
}

interface Co extends InvoicingCo {
  register: string;
  category: string;
}

let seq = 0;
async function fresh(opts: { on?: boolean; booksStart?: string; settings?: object } = {}): Promise<Co> {
  seq += 1;
  const c = await seedInvoicing(t, `ReviewFix ${seq}`);
  await rows('UPDATE companies SET prices_include_vat = false WHERE id = $1', [c.co.companyId]);
  await t.asUser(c.as('owner'), (q) => q(`SELECT app.set_company_cost_basis('ht')`));
  await rows(`UPDATE suppliers SET tax_id = '12345678' WHERE id = $1`, [c.p.supplier]);
  const register = await val<string>(c.as('admin'), `SELECT app.create_cash_register('Caisse')::text AS v`);
  const category = (
    await rows<{ id: string }>(
      `INSERT INTO expense_categories (company_id, name, icon) VALUES ($1, 'Fournitures', 'icons/box.svg') RETURNING id::text AS id`,
      [c.co.companyId],
    )
  )[0]!.id;
  await mapFixtureExpenseCategory(t, c.as('owner'), category);
  if (opts.on !== false) {
    await ledgerOn(t, c.co.companyId, opts.booksStart ?? '2025-01-01');
    await t.asUser(c.as('admin'), (q) =>
      q(`SELECT app.post_cash_movement($1, 'opening', 100000000, $2::date)`, [register, opts.booksStart ?? '2025-01-01']),
    );
  }
  if (opts.settings) {
    await t.asUser(c.as('owner'), (q) => q('SELECT app.save_ledger_settings($1::jsonb)', [JSON.stringify(opts.settings)]));
  }
  return { ...c, register, category };
}

const postInv = async (c: InvoicingCo, lines: object[], date: string): Promise<string> => {
  const inv = await createInvoice(t, c.as('office'), c.p.customer, lines, date);
  await approveInvoiceText(t, c, inv);
  await postInvoice(t, c.as('office'), inv, c.cat.warehouse);
  return inv;
};

const custPay = (c: InvoicingCo, method: string, amount: number, on: string, allocs: object[] = [], box: string | null = null): Promise<string> =>
  val<string>(
    c.as('office'),
    `SELECT app.record_customer_payment($1, $2::app.payment_method, $3, $4::date, '{}'::jsonb, $5, $6::jsonb, NULL, NULL)::text AS v`,
    [c.p.customer, method, amount, on, box, JSON.stringify(allocs)],
  );

const suppPay = (c: InvoicingCo, method: string, amount: number, on: string, allocs: object[] = [], box: string | null = null): Promise<string> =>
  val<string>(
    c.as('admin'),
    `SELECT app.record_supplier_payment_once(gen_random_uuid(), $1, $2::app.payment_method, $3, $4::date, '{}'::jsonb, $5, $6::jsonb)::text AS v`,
    [c.p.supplier, method, amount, on, box, JSON.stringify(allocs)],
  );

let billSeq = 0;
const confirmBill = async (
  c: Co,
  total: number,
  vat: number,
  date: string,
  lines?: object[],
  kind: 'invoice' | 'credit_note' = 'invoice',
  correctsId?: string,
): Promise<string> => {
  billSeq += 1;
  const header: Record<string, unknown> = {
    supplier_id: c.p.supplier,
    supplier_ref: `RF-${billSeq}`,
    invoice_date: date,
    total_centimes: total,
    vat_centimes: vat,
    ...(correctsId ? { corrects_id: correctsId } : {}),
  };
  const body = lines ?? [{ description: 'Prestation', line_total_centimes: total, vat_centimes: vat, vat_rate_bp: 2000 }];
  const id = await val<string>(
    c.as('achats'),
    `SELECT app.propose_supplier_invoice($1, 'test/f.jpg', NULL, $2::jsonb, $3::jsonb, $4::app.payable_kind)::text AS v`,
    [randomUUID(), JSON.stringify(header), JSON.stringify(body), kind],
  );
  await val<number>(c.as('achats'), 'SELECT app.confirm_supplier_invoice($1) AS v', [id]);
  return id;
};

type VatRow = { side: string; line: string; vat_rate_bp: number | null; base_centimes: string; vat_centimes: string; flag: string | null };
const vatReturn = (c: Co, year: number, period: number): Promise<VatRow[]> =>
  t.asUser(c.as('owner'), (q) => q<VatRow>('SELECT * FROM app.ledger_vat_return($1, $2, NULL)', [year, period]));

const sumSide = (r: VatRow[], side: string, line?: string): number =>
  r.filter((x) => x.side === side && (line === undefined || x.line === line)).reduce((s, x) => s + Number(x.vat_centimes), 0);

beforeAll(async () => {
  t = await createTestDb();
});

afterAll(async () => {
  await t.db.close();
});

// -----------------------------------------------------------------------------------------------
// Finding 1: VAT on instalments (exact cumulative entitlement bounded by invoiced VAT)
// -----------------------------------------------------------------------------------------------
describe('Finding 1: VAT on instalments', () => {
  it('sales: 25 HT + 5 VAT settled by 9x3 in Jan and 1x3 in Feb declares <= 5 in Jan and 0 in Feb (never +9 / -4)', async () => {
    const c = await fresh();
    const inv = await postInv(c, [serviceLine(25, 'Mini service', { vat_rate_bp: 2000 })], '2025-01-05');
    for (let i = 0; i < 9; i++) {
      await custPay(c, 'transfer', 3, '2025-01-10', [{ document_id: inv, amount_centimes: 3 }]);
    }
    await custPay(c, 'transfer', 3, '2025-02-05', [{ document_id: inv, amount_centimes: 3 }]);

    const jan = await vatReturn(c, 2025, 1);
    const janVat = sumSide(jan, 'collected', 'sales');
    expect(janVat).toBeGreaterThanOrEqual(0);
    expect(janVat).toBeLessThanOrEqual(5);
    expect(janVat).toBe(5); // round(27 * 5 / 30) = round(4.5) = 5

    await t.asUser(c.as('owner'), (q) => q('SELECT app.declare_vat_return_once($1, 2025, 1)', [randomUUID()]));

    const feb = await vatReturn(c, 2025, 2);
    const febVat = sumSide(feb, 'collected', 'sales');
    expect(febVat).toBe(0); // never -4!
    expect(janVat + febVat).toBe(5);
    await expectLedgerClean(t, c.as('owner'));
  });

  it('sales multi-rate (20% + 10%) with tiny instalments across two declarations never exceeds per-rate VAT', async () => {
    const c = await fresh();
    // 25 @ 20% (5 VAT, 30 TTC) + 50 @ 10% (5 VAT, 55 TTC) => total 85 TTC, 10 VAT
    const inv = await postInv(
      c,
      [serviceLine(25, 'R20', { vat_rate_bp: 2000 }), serviceLine(50, 'R10', { vat_rate_bp: 1000 })],
      '2025-01-05',
    );
    // 25 transfers of 3 centimes = 75 in Jan, 10 in Feb
    for (let i = 0; i < 25; i++) {
      await custPay(c, 'transfer', 3, '2025-01-12', [{ document_id: inv, amount_centimes: 3 }]);
    }
    await custPay(c, 'transfer', 10, '2025-02-10', [{ document_id: inv, amount_centimes: 10 }]);

    const jan = await vatReturn(c, 2025, 1);
    const jan20 = Number(jan.find((x) => x.side === 'collected' && x.vat_rate_bp === 2000)?.vat_centimes ?? 0);
    const jan10 = Number(jan.find((x) => x.side === 'collected' && x.vat_rate_bp === 1000)?.vat_centimes ?? 0);
    expect(jan20).toBeLessThanOrEqual(5);
    expect(jan10).toBeLessThanOrEqual(5);
    expect(jan20 + jan10).toBe(9); // round(75 * 10 / 85) = round(8.82) = 9

    await t.asUser(c.as('owner'), (q) => q('SELECT app.declare_vat_return_once($1, 2025, 1)', [randomUUID()]));

    const feb = await vatReturn(c, 2025, 2);
    const feb20 = Number(feb.find((x) => x.side === 'collected' && x.vat_rate_bp === 2000)?.vat_centimes ?? 0);
    const feb10 = Number(feb.find((x) => x.side === 'collected' && x.vat_rate_bp === 1000)?.vat_centimes ?? 0);
    expect(feb20).toBeGreaterThanOrEqual(0);
    expect(feb10).toBeGreaterThanOrEqual(0);
    expect(jan20 + feb20).toBe(5);
    expect(jan10 + feb10).toBe(5);
    await expectLedgerClean(t, c.as('owner'));
  });

  it('purchases: 25 HT + 5 VAT bill settled by 9x3 in Jan and 1x3 in Feb never exceeds 5 VAT, and payment cancellation reverses in its period', async () => {
    const c = await fresh();
    const b = await confirmBill(c, 30, 5, '2025-01-05');
    const pays: string[] = [];
    for (let i = 0; i < 9; i++) {
      pays.push(await suppPay(c, 'transfer', 3, '2025-01-10', [{ document_id: b, amount_centimes: 3 }]));
    }
    const lastPay = await suppPay(c, 'transfer', 3, '2025-02-05', [{ document_id: b, amount_centimes: 3 }]);

    const jan = await vatReturn(c, 2025, 1);
    const janDed = sumSide(jan, 'deductible');
    expect(janDed).toBe(5);
    await t.asUser(c.as('owner'), (q) => q('SELECT app.declare_vat_return_once($1, 2025, 1)', [randomUUID()]));

    const feb = await vatReturn(c, 2025, 2);
    expect(sumSide(feb, 'deductible')).toBe(0);
    await t.asUser(c.as('owner'), (q) => q('SELECT app.declare_vat_return_once($1, 2025, 2)', [randomUUID()]));

    // Cancel 6 of the Jan payments in March -> cumulative paid drops from 30 to 12, cumulative VAT = round(12*5/30)=2 -> March delta = -3
    for (let i = 0; i < 6; i++) {
      await t.asUser(c.as('admin'), (q) => q(`SELECT app.set_payment_status($1, 'cancelled'::app.payment_status, '2025-03-10'::date)`, [pays[i]]));
    }
    const mar = await vatReturn(c, 2025, 3);
    expect(sumSide(mar, 'deductible')).toBe(-3);
    expect(lastPay).toBeTruthy();
    await expectLedgerClean(t, c.as('owner'));
  });
});

// -----------------------------------------------------------------------------------------------
// Finding 2: Returns reuse original posting accounts and dimensions (sales & purchases)
// -----------------------------------------------------------------------------------------------
describe('Finding 2: linked returns reverse original posting accounts', () => {
  it('sales return (partial + remaining) debits original 7124 even after sales_no_item rule changes to 7111; discount still uses discount account', async () => {
    const c = await fresh();
    const inv = await postInv(c, [serviceLine(10000, 'Conseil', { vat_rate_bp: 2000 })], '2025-01-10');

    const origLine = (
      await rows<{ code: string }>(
        `SELECT a.code FROM ledger_entries e
         JOIN ledger_lines l ON l.entry_id = e.id
         JOIN ledger_accounts a ON a.id = l.account_id
        WHERE e.company_id = $1 AND e.source_type = 'invoice' AND e.source_id = $2 AND l.credit_centimes = 10000`,
        [c.co.companyId, inv],
      )
    )[0]!;
    expect(origLine.code).toBe('7124');

    // Change sales_no_item rule to 7111 BEFORE the return
    const acc7111 = (await rows<{ id: string }>(`SELECT id::text FROM ledger_accounts WHERE company_id = $1 AND code = '7111'`, [c.co.companyId]))[0]!.id;
    await t.asUser(c.as('owner'), (q) =>
      q(`SELECT app.save_ledger_rule('sales_no_item', NULL, NULL, NULL, $1::uuid)`, [acc7111]),
    );

    const invLineId = (await rows<{ id: string }>(`SELECT id::text FROM invoice_lines WHERE invoice_id = $1`, [inv]))[0]!.id;

    // Partial return: qty 0.4 -> 4,000 HT + 800 VAT
    const cn1 = await val<string>(
      c.as('office'),
      `SELECT app.create_credit_note($1, $2::jsonb, '2025-01-20'::date)::text AS v`,
      [inv, JSON.stringify([{ invoice_line_id: invLineId, qty: 0.4 }])],
    );
    await t.asUser(c.as('office'), (q) => q('SELECT app.post_credit_note_once(gen_random_uuid(), $1)', [cn1]));

    const cn1Acc = (
      await rows<{ code: string }>(
        `SELECT a.code FROM ledger_entries e
         JOIN ledger_lines l ON l.entry_id = e.id
         JOIN ledger_accounts a ON a.id = l.account_id
        WHERE e.company_id = $1 AND e.source_type = 'invoice' AND e.source_id = $2 AND l.debit_centimes = 4000`,
        [c.co.companyId, cn1],
      )
    )[0]!;
    expect(cn1Acc.code).toBe('7124');

    // Remaining return: qty 0.6 -> 6,000 HT + 1,200 VAT
    const cn2 = await val<string>(
      c.as('office'),
      `SELECT app.create_credit_note($1, $2::jsonb, '2025-01-25'::date)::text AS v`,
      [inv, JSON.stringify([{ invoice_line_id: invLineId, qty: 0.6 }])],
    );
    await t.asUser(c.as('office'), (q) => q('SELECT app.post_credit_note_once(gen_random_uuid(), $1)', [cn2]));

    const bal7124 = (
      await rows<{ bal: string }>(
        `SELECT coalesce(sum(l.credit_centimes - l.debit_centimes), 0)::text AS bal
           FROM ledger_lines l JOIN ledger_accounts a ON a.id = l.account_id
          WHERE l.company_id = $1 AND a.code = '7124'`,
        [c.co.companyId],
      )
    )[0]!.bal;
    expect(Number(bal7124)).toBe(0);

    // Commercial discount on a separate invoice still uses sales_discount_other (7129)
    const inv2 = await postInv(c, [serviceLine(5000, 'Prestation 2', { vat_rate_bp: 2000 })], '2025-01-26');
    const inv2LineId = (await rows<{ id: string }>(`SELECT id::text FROM invoice_lines WHERE invoice_id = $1`, [inv2]))[0]!.id;
    const cnDisc = await val<string>(
      c.as('office'),
      `SELECT app.create_credit_note($1, $2::jsonb, '2025-01-27'::date)::text AS v`,
      [inv2, JSON.stringify([{ invoice_line_id: inv2LineId, qty: 0.5 }])],
    );
    await t.asUser(c.as('owner'), (q) =>
      q(`SELECT app.set_ledger_document_option_once($1, 'invoice', $2, 'credit_note_reason', 'discount')`, [
        randomUUID(),
        cnDisc,
      ]),
    );
    await t.asUser(c.as('office'), (q) => q('SELECT app.post_credit_note_once(gen_random_uuid(), $1)', [cnDisc]));
    const discAcc = (
      await rows<{ code: string }>(
        `SELECT a.code FROM ledger_entries e
         JOIN ledger_lines l ON l.entry_id = e.id
         JOIN ledger_accounts a ON a.id = l.account_id
        WHERE e.company_id = $1 AND e.source_type = 'invoice' AND e.source_id = $2 AND l.debit_centimes = 2500`,
        [c.co.companyId, cnDisc],
      )
    )[0]!;
    expect(discAcc.code).toBe('7129');
    await expectLedgerClean(t, c.as('owner'));
  });

  it('supplier return credits original purchase account even after purchase_no_item rule changes', async () => {
    const c = await fresh();
    const b = await confirmBill(c, 12000, 2000, '2025-01-10');
    const origAcc = (
      await rows<{ code: string }>(
        `SELECT a.code FROM ledger_entries e
         JOIN ledger_lines l ON l.entry_id = e.id
         JOIN ledger_accounts a ON a.id = l.account_id
        WHERE e.company_id = $1 AND e.source_type = 'supplier_invoice' AND e.source_id = $2 AND l.debit_centimes = 10000`,
        [c.co.companyId, b],
      )
    )[0]!;

    // Change purchase_no_item rule to 61251 BEFORE supplier return
    const accOther = (await rows<{ id: string }>(`SELECT id::text FROM ledger_accounts WHERE company_id = $1 AND code = '61251'`, [c.co.companyId]))[0]!.id;
    expect(origAcc.code).not.toBe('61251');
    await t.asUser(c.as('owner'), (q) =>
      q(`SELECT app.save_ledger_rule('purchase_no_item', NULL, NULL, NULL, $1::uuid, true)`, [accOther]),
    );

    // Partial supplier return: 6,000 TTC (5,000 HT + 1,000 VAT)
    const cn = await confirmBill(c, 6000, 1000, '2025-01-20', undefined, 'credit_note', b);
    const cnAcc = (
      await rows<{ code: string }>(
        `SELECT a.code FROM ledger_entries e
         JOIN ledger_lines l ON l.entry_id = e.id
         JOIN ledger_accounts a ON a.id = l.account_id
        WHERE e.company_id = $1 AND e.source_type = 'supplier_invoice' AND e.source_id = $2 AND l.credit_centimes = 5000`,
        [c.co.companyId, cn],
      )
    )[0]!;
    expect(cnAcc.code).toBe(origAcc.code);
    await expectLedgerClean(t, c.as('owner'));
  });
});

// -----------------------------------------------------------------------------------------------
// Finding 3: Audit read rules protect all newly audited ledger tables (SQL level)
// -----------------------------------------------------------------------------------------------
describe('Finding 3: audit_log hides ledger tables without ledger.view', () => {
  it('custom role with audit.view but without ledger.view sees 0 audit rows for vat_returns, withholdings and ledger_settings; owner sees them', async () => {
    const c = await fresh();
    const inv = await postInv(c, [serviceLine(10000, 'Service', { vat_rate_bp: 2000 })], '2025-01-05');
    await custPay(c, 'transfer', 12000, '2025-01-10', [{ document_id: inv, amount_centimes: 12000 }]);
    await t.asUser(c.as('owner'), (q) => q('SELECT app.declare_vat_return_once($1, 2025, 1)', [randomUUID()]));

    // Also create a withholding certificate on a second invoice
    const inv2 = await postInv(c, [serviceLine(20000, 'Travaux', { vat_rate_bp: 2000 })], '2025-02-05');
    await t.asUser(c.as('office'), (q) =>
      q(`SELECT app.record_vat_withholding_once($1, $2, 3000, '2025-02-10'::date, 'CERT-001')`, [randomUUID(), inv2]),
    );

    // Create custom role with audit.view (+ its requires) and NO ledger.view using the real role ops
    const auditorRoleId = await val<string>(c.as('owner'), `SELECT app.create_role('Auditeur Sans Compta', NULL, false)::text AS v`);
    await t.asUser(c.as('owner'), (q) => q(`SELECT app.set_role_permissions($1, ARRAY['audit.view'])`, [auditorRoleId]));
    await t.asUser(c.as('owner'), (q) => q(`SELECT app.set_member_role($1, $2)`, [c.co.userIds.worker, auditorRoleId]));
    const auditorCtx: UserCtx = c.as('worker');

    const ledgerTables = [
      'vat_returns',
      'ledger_vat_withholdings',
      'ledger_settings',
      'ledger_accounts',
      'ledger_journals',
      'fiscal_years',
      'fiscal_periods',
      'ledger_account_rules',
      'ledger_item_natures',
      'ledger_document_options',
      'ledger_line_accounts',
      'ledger_activations',
      'ledger_opening_vat',
      'ledger_vat_settings_history',
    ];

    const denied = await t.asUser(auditorCtx, (q) =>
      q<{ table_name: string }>(`SELECT table_name FROM public.audit_log WHERE table_name = ANY($1::text[])`, [ledgerTables]),
    );
    expect(denied).toEqual([]);

    const allowed = await t.asUser(c.as('owner'), (q) =>
      q<{ table_name: string }>(`SELECT DISTINCT table_name FROM public.audit_log WHERE table_name = ANY($1::text[])`, [ledgerTables]),
    );
    const allowedNames = allowed.map((r) => r.table_name);
    expect(allowedNames).toContain('vat_returns');
    expect(allowedNames).toContain('ledger_vat_withholdings');
  });
});

// -----------------------------------------------------------------------------------------------
// Finding 4: Cash ceiling evaluated as of p_as_of (later cancellations stay in their own period)
// -----------------------------------------------------------------------------------------------
describe('Finding 4: cash ceiling does not rewrite past months on later cancellation', () => {
  it('open historical March report stays 83,333 after later cancellation; cancellation period after frozen March recognises +36,667 recovery', async () => {
    // Company 1: tests open historical report (March 2025 never declared)
    const cOpen = await fresh({
      settings: { cash_deduction_mode: 'excess', cash_deduction_day_limit_centimes: 500000, cash_deduction_month_limit_centimes: 5000000 },
    });
    // 4 March 2025: 480,000 cash expense (400,000 HT + 80,000 VAT)
    const expOpen = await val<string>(
      cOpen.as('driver'),
      `SELECT app.propose_expense($1, 'test/e.jpg', NULL, '{}'::jsonb)::text AS v`,
      [randomUUID()],
    );
    await t.asUser(cOpen.as('admin'), (q) =>
      q(`SELECT app.confirm_expense($1, $2::jsonb)`, [
        expOpen,
        JSON.stringify({
          total_centimes: 480000,
          vat_centimes: 80000,
          vat_rate_bp: 2000,
          expense_date: '2025-03-04',
          paid_from: 'cash',
          cash_register_id: cOpen.register,
          category_id: cOpen.category,
          supplier_id: cOpen.p.supplier,
        }),
      ]),
    );
    // 4 March 2025: 240,000 cash bill payment (40,000 VAT) -> over = 220,000, lost = 36,667, allowed = 3,333
    const billOpen = await confirmBill(cOpen, 240000, 40000, '2025-03-04');
    await suppPay(cOpen, 'cash', 240000, '2025-03-04', [{ document_id: billOpen, amount_centimes: 240000 }], cOpen.register);

    const marBefore = await vatReturn(cOpen, 2025, 3);
    expect(sumSide(marBefore, 'deductible')).toBe(80000 + 3333);

    // Cancel the March 2025 expense later (cancelled_at = now(), in a later year/month)
    await t.asUser(cOpen.as('admin'), (q) => q(`SELECT app.cancel_expense($1, 'Erreur de saisie')`, [expOpen]));

    // Open historical March 2025 report MUST still be 83,333 (never rewritten to 40,000!)
    const marAfter = await vatReturn(cOpen, 2025, 3);
    expect(sumSide(marAfter, 'deductible')).toBe(80000 + 3333);

    // Company 2: declare March 2025 (frozen), cancel expense in the current month -> next/cancellation period recognises -80,000 + 36,667 = -43,333
    const cFrozen = await fresh({
      settings: { cash_deduction_mode: 'excess', cash_deduction_day_limit_centimes: 500000, cash_deduction_month_limit_centimes: 5000000 },
    });
    const expFrozen = await val<string>(
      cFrozen.as('driver'),
      `SELECT app.propose_expense($1, 'test/e.jpg', NULL, '{}'::jsonb)::text AS v`,
      [randomUUID()],
    );
    await t.asUser(cFrozen.as('admin'), (q) =>
      q(`SELECT app.confirm_expense($1, $2::jsonb)`, [
        expFrozen,
        JSON.stringify({
          total_centimes: 480000,
          vat_centimes: 80000,
          vat_rate_bp: 2000,
          expense_date: '2025-03-04',
          paid_from: 'cash',
          cash_register_id: cFrozen.register,
          category_id: cFrozen.category,
          supplier_id: cFrozen.p.supplier,
        }),
      ]),
    );
    const billFrozen = await confirmBill(cFrozen, 240000, 40000, '2025-03-04');
    await suppPay(cFrozen, 'cash', 240000, '2025-03-04', [{ document_id: billFrozen, amount_centimes: 240000 }], cFrozen.register);

    await t.asUser(cFrozen.as('owner'), (q) => q('SELECT app.declare_vat_return_once($1, 2025, 1)', [randomUUID()]));
    await t.asUser(cFrozen.as('owner'), (q) => q('SELECT app.declare_vat_return_once($1, 2025, 2)', [randomUUID()]));
    await t.asUser(cFrozen.as('owner'), (q) => q('SELECT app.declare_vat_return_once($1, 2025, 3)', [randomUUID()]));

    await t.asUser(cFrozen.as('admin'), (q) => q(`SELECT app.cancel_expense($1, 'Annulation tardive')`, [expFrozen]));
    const cancelYm = (
      await rows<{ y: number; m: number }>(
        `SELECT extract(year FROM app._casablanca_day(cancelled_at))::int AS y, extract(month FROM app._casablanca_day(cancelled_at))::int AS m FROM expenses WHERE id = $1`,
        [expFrozen],
      )
    )[0]!;

    // April 2025 (before cancellation month): 0 delta
    expect(sumSide(await vatReturn(cFrozen, 2025, 4), 'deductible')).toBe(0);

    // Cancellation month: -80,000 expense VAT + 36,667 bill cash-ceiling recovery = -43,333
    const cancelPeriod = await vatReturn(cFrozen, cancelYm.y, cancelYm.m);
    expect(sumSide(cancelPeriod, 'deductible')).toBe(-80000 + 36667);
    await expectLedgerCoreClean(t, cFrozen.as('owner'));
  });
});

// -----------------------------------------------------------------------------------------------
// Finding 5: CLI-only activation refused BEFORE any work when app.ledger_cli <> 'on'
// -----------------------------------------------------------------------------------------------
describe('Finding 5: CLI-only activation gate in SQL', () => {
  it('refuses dry-run and real activation with ledger_cli_required before creating any fiscal year or entry; succeeds with app.ledger_cli=on', async () => {
    const c = await fresh({ on: false });
    await rows(`UPDATE ledger_settings SET cli_activation_required = true WHERE company_id = $1`, [c.co.companyId]);

    await expect(
      t.asUser(c.as('owner'), (q) => q(`SELECT app.ledger_activate('2025-01-01'::date, true, true)`)),
    ).rejects.toThrow('ledger_cli_required');

    await expect(
      t.asUser(c.as('owner'), (q) => q(`SELECT app.ledger_activate_once($1, '2025-01-01'::date, true)`, [randomUUID()])),
    ).rejects.toThrow('ledger_cli_required');

    // Confirm ZERO work was performed
    const fyCount = (await rows<{ n: string }>(`SELECT count(*)::text AS n FROM fiscal_years WHERE company_id = $1`, [c.co.companyId]))[0]!.n;
    const actCount = (await rows<{ n: string }>(`SELECT count(*)::text AS n FROM ledger_activations WHERE company_id = $1`, [c.co.companyId]))[0]!.n;
    expect(Number(fyCount)).toBe(0);
    expect(Number(actCount)).toBe(0);

    // With app.ledger_cli = 'on' (as the CLI sets it), activation succeeds
    const actId = await t.asUser(c.as('owner'), async (q) => {
      await q(`SELECT set_config('app.ledger_cli', 'on', true)`);
      const r = await q<{ id: string }>(`SELECT app.ledger_activate_once($1, '2025-01-01'::date, true)::text AS id`, [randomUUID()]);
      return r[0]!.id;
    });
    expect(actId).toBeTruthy();
  });
});
