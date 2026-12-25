// 0035: Plan 3 final review fixes (Sonnet Block 4 review + Fable final review) [lead decisions 2026-11-17].
//   1. Advance payments: an allocation counts in the aging only from max(payment date, document date);
//      before that the amount is an unallocated advance.
//   2. Aging at a past date uses the payment status AS OF that date (payment_status_history) and the
//      day an allocation was released by a bounce / cancel (released_on).
//   3. app.cancel_expense(id, reason) (expenses.confirm): reversal of the cash movement, status
//      cancelled, out of project costs; project closed -> project_closed.
//   4. A cleared cheque / LCN can later bounce: allocations released, the invoice is owed again.
//   5. A credit note on a paid document: never negative debt; shown as partner credit.
//   6. companies.invoicing_live (default false): post_invoice / post_credit_note -> not_live; only the
//      owner switches it on, and only when every required mention rule is verified.
//   7. display_number frozen at posting: default format '{kind_prefix}-{year}-{number:0000}', FA / AV.
//
// Hand-computed (test rate 2000 bp, prices include VAT, test values only):
//   INV = 3 CHAIR at 10000 = 30000 TTC, dated 2025-03-02, due 2025-04-01.
//   (1) transfer 5000 on 2025-01-05 on INV: 2025-02-01 -> unallocated 5000, nothing open;
//       2025-03-31 -> open 25000 not due, unallocated 0.
//   (2) cheque 30000 on 2025-03-10 on INV, bounced 2025-04-15: 2025-04-01 -> open 0, pending 30000;
//       2025-04-15 -> open 30000, 14 days late (d1_30), pending 0.
//   (4) cheque 30000 2025-03-10, deposited 03-12, cleared 03-20, bounced 04-20: 03-11 pending 30000;
//       03-25 open 0 pending 0; 04-20 open 30000 (19 days late).
//   (5) INV paid 30000, credit note 1 CHAIR (10000) 2025-03-10 -> open 0, customer credit 10000.
//       Supplier invoice 120000 paid 120000, supplier credit note 12000 -> owed 0, supplier credit 12000.
//
// Fixtures: seedInvoicing switches invoicing_live on directly as the admin (fixtures only; the
// real switch is app.set_invoicing_live). This file verifies the mention rules of ITS OWN database
// in the fix-6 test; invoices.test.ts still checks that the shipped rules are all unverified.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCatalog, seedCompany, seedPartners, type Role, type SeededCatalog, type SeededCompany, type SeededPartners } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { approveInvoiceText, chairLine, seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;

beforeAll(async () => {
  t = await createTestDb();
});

afterAll(async () => {
  await t.db.close();
});

let n = 0;
async function fresh(live = true): Promise<InvoicingCo> {
  n += 1;
  const c = await seedInvoicing(t, `Atelier F${n}`, { live });
  await t.asUser(c.as('owner'), (q) =>
    q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'opening', 20, 760000, 'test', NULL)`, [c.chair, c.cat.warehouse]),
  );
  return c;
}

async function val<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(c, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}

const draftInvoice = (c: InvoicingCo, qty: number, date: string, due: string | null = null): Promise<string> =>
  val<string>(c.as('office'), 'SELECT app.create_invoice($1, $2::jsonb, $3::date, $4::date)::text AS v', [
    c.p.customer,
    JSON.stringify([chairLine(c, qty, 10000)]),
    date,
    due,
  ]);

const post = (c: InvoicingCo, id: string): Promise<unknown> =>
  t.asUser(c.as('office'), (q) => q('SELECT app.post_invoice($1, $2)', [id, c.cat.warehouse]));

async function invoice(c: InvoicingCo, qty: number, date: string, due: string, first: boolean): Promise<string> {
  const id = await draftInvoice(c, qty, date, due);
  if (first) await approveInvoiceText(t, c, id);
  await post(c, id);
  return id;
}

async function creditNote(c: InvoicingCo, inv: string, qty: number, date: string): Promise<string> {
  const line = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1', [inv])))[0]!.id;
  return val<string>(c.as('office'), 'SELECT app.create_credit_note($1, $2::jsonb, $3::date)::text AS v', [
    inv,
    JSON.stringify([{ invoice_line_id: line, qty }]),
    date,
  ]);
}

const postCredit = (c: InvoicingCo, cn: string): Promise<unknown> => t.asUser(c.as('office'), (q) => q('SELECT app.post_credit_note_once(gen_random_uuid(), $1)', [cn]));

interface PayOpts {
  instrument?: object;
  allocations?: { document_id: string; amount_centimes: number }[];
}
const payIn = (c: UserCtx, customer: string, method: string, amount: number, on: string, o: PayOpts = {}): Promise<string> =>
  val<string>(
    c,
    'SELECT app.record_customer_payment($1, $2::app.payment_method, $3, $4::date, $5::jsonb, NULL, $6::jsonb)::text AS v',
    [customer, method, amount, on, JSON.stringify(o.instrument ?? {}), JSON.stringify(o.allocations ?? [])],
  );
const payOut = (c: UserCtx, supplier: string, method: string, amount: number, on: string, o: PayOpts = {}): Promise<string> =>
  val<string>(
    c,
    'SELECT app.record_supplier_payment_once(gen_random_uuid(), $1, $2::app.payment_method, $3, $4::date, $5::jsonb, NULL, $6::jsonb)::text AS v',
    [supplier, method, amount, on, JSON.stringify(o.instrument ?? {}), JSON.stringify(o.allocations ?? [])],
  );

const setStatus = (c: UserCtx, payment: string, status: string, on: string): Promise<unknown> =>
  t.asUser(c, (q) => q('SELECT app.set_payment_status($1, $2::app.payment_status, $3::date)', [payment, status, on]));

interface Aging {
  partner: string;
  total: number;
  not_due: number;
  d1_30: number;
  d31_60: number;
  d61_90: number;
  d90_plus: number;
  pending: number;
  unallocated: number;
  credit: number;
}
async function aging(c: UserCtx, asOf: string, side: 'receivables' | 'payables' = 'receivables'): Promise<Aging[]> {
  const key = side === 'receivables' ? 'customer_id' : 'supplier_id';
  const credit = side === 'receivables' ? 'customer_credit_centimes' : 'supplier_credit_centimes';
  const rows = await t.asUser(c, (q) =>
    q<Record<string, string>>(
      `SELECT ${key}::text AS partner, total_open_centimes::text AS total, not_due_centimes::text AS not_due,
              d1_30_centimes::text AS d1_30, d31_60_centimes::text AS d31_60, d61_90_centimes::text AS d61_90,
              d90_plus_centimes::text AS d90_plus, pending_instruments_centimes::text AS pending,
              unallocated_centimes::text AS unallocated, ${credit}::text AS credit
         FROM app.${side}_aging($1::date) ORDER BY 1`,
      [asOf],
    ),
  );
  return rows.map((r) => ({
    partner: r.partner!,
    total: Number(r.total),
    not_due: Number(r.not_due),
    d1_30: Number(r.d1_30),
    d31_60: Number(r.d31_60),
    d61_90: Number(r.d61_90),
    d90_plus: Number(r.d90_plus),
    pending: Number(r.pending),
    unallocated: Number(r.unallocated),
    credit: Number(r.credit),
  }));
}

const row = (partner: string, o: Partial<Aging>): Aging => ({
  partner,
  total: 0,
  not_due: 0,
  d1_30: 0,
  d31_60: 0,
  d61_90: 0,
  d90_plus: 0,
  pending: 0,
  unallocated: 0,
  credit: 0,
  ...o,
});

async function documentOpen(c: InvoicingCo, doc: string): Promise<number> {
  // The open amount the allocation check uses (internal function, read as the admin in c's context).
  const rows = await t.asAdmin(async (q) => {
    await q(`SELECT set_config('app.company_id', $1, true), set_config('app.user_id', $2, true)`, [c.co.companyId, c.co.userIds.office]);
    return q<{ v: string }>(`SELECT app._document_open('in', $1)::text AS v`, [doc]);
  });
  return Number(rows[0]!.v);
}

// ---------------------------------------------------------------------------------------------
// Fix 1 — advance payments
// ---------------------------------------------------------------------------------------------

describe('fix 1: a payment allocated to a later invoice is an advance until the invoice date', () => {
  let c: InvoicingCo;
  let INV: string;

  beforeAll(async () => {
    c = await fresh();
    INV = await invoice(c, 3, '2025-03-02', '2025-04-01', true);
  });

  it('transfer 5000 on 2025-01-05 allocated to INV (2025-03-02) is accepted', async () => {
    await payIn(c.as('office'), c.p.customer, 'transfer', 5000, '2025-01-05', { allocations: [{ document_id: INV, amount_centimes: 5000 }] });
    const alloc = await t.asAdmin((q) =>
      q<{ n: number }>('SELECT count(*)::int AS n FROM payment_allocations WHERE invoice_id = $1 AND released_at IS NULL', [INV]),
    );
    expect(alloc[0]!.n).toBe(1);
  });

  it('as of 2025-02-01 (before the invoice) -> unallocated advance 5000, nothing open', async () => {
    expect(await aging(c.as('office'), '2025-02-01')).toEqual([row(c.p.customer, { unallocated: 5000 })]);
  });

  it('as of 2025-03-31 -> allocated: open 25000 not due, unallocated 0', async () => {
    expect(await aging(c.as('office'), '2025-03-31')).toEqual([row(c.p.customer, { total: 25000, not_due: 25000 })]);
  });

  it('on the invoice date itself (2025-03-02) the allocation counts', async () => {
    expect(await aging(c.as('office'), '2025-03-02')).toEqual([row(c.p.customer, { total: 25000, not_due: 25000 })]);
  });
});

// ---------------------------------------------------------------------------------------------
// Fix 2 — status as of the aging date
// ---------------------------------------------------------------------------------------------

describe('fix 2: aging at a past date uses the payment status of that date', () => {
  let c: InvoicingCo;
  let INV: string;
  let CH: string;

  beforeAll(async () => {
    c = await fresh();
    INV = await invoice(c, 3, '2025-03-02', '2025-04-01', true);
    CH = await payIn(c.as('office'), c.p.customer, 'cheque', 30000, '2025-03-10', {
      instrument: { number: 'CH-F2' },
      allocations: [{ document_id: INV, amount_centimes: 30000 }],
    });
    await setStatus(c.as('office'), CH, 'bounced', '2025-04-15');
  });

  it('as of 2025-04-01 (before the bounce) the cheque is paid-waiting: open 0, pending 30000', async () => {
    expect(await aging(c.as('office'), '2025-04-01')).toEqual([row(c.p.customer, { pending: 30000 })]);
  });

  it('as of 2025-04-15 (bounce day) -> INV owed again, 14 days late, pending 0', async () => {
    expect(await aging(c.as('office'), '2025-04-15')).toEqual([row(c.p.customer, { total: 30000, d1_30: 30000 })]);
  });

  it('payment_status_history holds recorded (2025-03-10) then bounced (2025-04-15); the release day is stored', async () => {
    const h = await t.asAdmin((q) =>
      q<{ s: string; d: string }>('SELECT status::text AS s, on_day::text AS d FROM payment_status_history WHERE payment_id = $1 ORDER BY seq', [CH]),
    );
    expect(h).toEqual([
      { s: 'recorded', d: '2025-03-10' },
      { s: 'bounced', d: '2025-04-15' },
    ]);
    const a = await t.asAdmin((q) => q<{ d: string }>('SELECT released_on::text AS d FROM payment_allocations WHERE payment_id = $1', [CH]));
    expect(a).toEqual([{ d: '2025-04-15' }]);
  });

  it('payment_status_history is append-only (immutable_row as app_owner) and readable only with payments.view', async () => {
    for (const sql of ['UPDATE payment_status_history SET on_day = on_day + 1 WHERE payment_id = $1', 'DELETE FROM payment_status_history WHERE payment_id = $1']) {
      await expect(
        t.asAdmin(async (q) => {
          await q('SET LOCAL ROLE app_owner');
          await q(sql, [CH]);
        }),
      ).rejects.toThrow('immutable_row');
    }
    expect((await t.asUser(c.as('office'), (q) => q('SELECT 1 FROM payment_status_history'))).length).toBe(2);
    expect((await t.asUser(c.as('checker'), (q) => q('SELECT 1 FROM payment_status_history'))).length).toBe(0);
  });

  it('a manual release (a wrong allocation) is void from the start, even at a past date', async () => {
    const c2 = await fresh();
    const inv = await invoice(c2, 3, '2025-03-02', '2025-04-01', true);
    const p = await payIn(c2.as('office'), c2.p.customer, 'transfer', 10000, '2025-03-05');
    const a = await val<string>(c2.as('office'), 'SELECT app.allocate_payment($1, $2, 10000)::text AS v', [p, inv]);
    await t.asUser(c2.as('office'), (q) => q('SELECT app.release_allocation($1)', [a]));
    expect(await aging(c2.as('office'), '2025-03-31')).toEqual([row(c2.p.customer, { total: 30000, not_due: 30000, unallocated: 10000 })]);
  });
});

// ---------------------------------------------------------------------------------------------
// Fix 4 — cleared -> bounced
// ---------------------------------------------------------------------------------------------

describe('fix 4: a cleared cheque can still bounce (the bank reverses it)', () => {
  let c: InvoicingCo;
  let INV: string;
  let CH: string;

  beforeAll(async () => {
    c = await fresh();
    INV = await invoice(c, 3, '2025-03-02', '2025-04-01', true);
    CH = await payIn(c.as('office'), c.p.customer, 'cheque', 30000, '2025-03-10', {
      instrument: { number: 'CH-F4' },
      allocations: [{ document_id: INV, amount_centimes: 30000 }],
    });
    await setStatus(c.as('office'), CH, 'deposited', '2025-03-12');
    await setStatus(c.as('office'), CH, 'cleared', '2025-03-20');
  });

  it('cleared -> bounced on 2025-04-20 is allowed; allocation released; INV open again (30000)', async () => {
    await setStatus(c.as('office'), CH, 'bounced', '2025-04-20');
    const p = await t.asAdmin((q) => q<{ s: string; d: string }>('SELECT status::text AS s, status_changed_on::text AS d FROM payments WHERE id = $1', [CH]));
    expect(p).toEqual([{ s: 'bounced', d: '2025-04-20' }]);
    const a = await t.asAdmin((q) => q<{ r: boolean }>('SELECT released_at IS NOT NULL AS r FROM payment_allocations WHERE payment_id = $1', [CH]));
    expect(a).toEqual([{ r: true }]);
    expect(await documentOpen(c, INV)).toBe(30000);
  });

  it('history: 03-11 pending 30000; 03-25 paid (open 0, pending 0); 04-20 owed 30000, 19 days late', async () => {
    expect(await aging(c.as('office'), '2025-03-11')).toEqual([row(c.p.customer, { pending: 30000 })]);
    expect(await aging(c.as('office'), '2025-03-25')).toEqual([]);
    expect(await aging(c.as('office'), '2025-04-20')).toEqual([row(c.p.customer, { total: 30000, d1_30: 30000 })]);
  });

  it('the invoice takes a new payment for the full amount; bounced -> cleared stays refused; a bounce date before clearing -> invalid_date', async () => {
    const tr = await payIn(c.as('office'), c.p.customer, 'transfer', 30000, '2025-04-25');
    await t.asUser(c.as('office'), (q) => q('SELECT app.allocate_payment($1, $2, 30000)', [tr, INV]));
    await expect(setStatus(c.as('office'), CH, 'cleared', '2025-04-26')).rejects.toThrow('invalid_transition');
    const ch2 = await payIn(c.as('office'), c.p.customer, 'cheque', 1000, '2025-04-25', { instrument: { number: 'CH-F4b' } });
    await setStatus(c.as('office'), ch2, 'cleared', '2025-04-28');
    await expect(setStatus(c.as('office'), ch2, 'bounced', '2025-04-27')).rejects.toThrow('invalid_date');
    await expect(setStatus(c.as('office'), ch2, 'cancelled', '2025-04-29')).rejects.toThrow('invalid_transition');
    await expect(setStatus(c.as('office'), ch2, 'deposited', '2025-04-29')).rejects.toThrow('invalid_transition');
  });

  it('a cleared transfer still cannot bounce (invalid_transition)', async () => {
    const tr = await payIn(c.as('office'), c.p.customer, 'transfer', 1000, '2025-04-25');
    await expect(setStatus(c.as('office'), tr, 'bounced', '2025-04-26')).rejects.toThrow('invalid_transition');
  });
});

// ---------------------------------------------------------------------------------------------
// Fix 5 — credit notes on paid documents
// ---------------------------------------------------------------------------------------------

describe('fix 5: a credit note on a paid document shows as partner credit, never negative debt', () => {
  it('customer: INV 30000 paid in full, credit note 10000 -> open 0, customer credit 10000', async () => {
    const c = await fresh();
    const inv = await invoice(c, 3, '2025-03-02', '2025-04-01', true);
    await payIn(c.as('office'), c.p.customer, 'transfer', 30000, '2025-03-05', { allocations: [{ document_id: inv, amount_centimes: 30000 }] });
    await postCredit(c, await creditNote(c, inv, 1, '2025-03-10'));
    expect(await aging(c.as('office'), '2025-03-31')).toEqual([row(c.p.customer, { credit: 10000 })]);
    // Before the credit note: fully paid, nothing to show.
    expect(await aging(c.as('office'), '2025-03-09')).toEqual([]);
    // No allocation fits a document in credit.
    const p = await payIn(c.as('office'), c.p.customer, 'transfer', 100, '2025-03-11');
    await expect(t.asUser(c.as('office'), (q) => q('SELECT app.allocate_payment($1, $2, 100)', [p, inv]))).rejects.toThrow('over_allocated');
  });

  it('customer: a partly paid invoice credited below what is left -> just a lower open amount, no credit', async () => {
    const c = await fresh();
    const inv = await invoice(c, 3, '2025-03-02', '2025-04-01', true);
    await payIn(c.as('office'), c.p.customer, 'transfer', 10000, '2025-03-05', { allocations: [{ document_id: inv, amount_centimes: 10000 }] });
    await postCredit(c, await creditNote(c, inv, 1, '2025-03-10'));
    expect(await aging(c.as('office'), '2025-03-31')).toEqual([row(c.p.customer, { total: 10000, not_due: 10000 })]);
  });

  it('supplier: invoice 120000 paid in full, supplier credit note 12000 on it -> owed 0, supplier credit 12000', async () => {
    const c = await fresh();
    const admin = c.as('admin');
    const sinv = await val<string>(admin, `SELECT app.propose_supplier_invoice($1, 'test/f.jpg', NULL, $2::jsonb, $3::jsonb)::text AS v`, [
      crypto.randomUUID(),
      JSON.stringify({ supplier_id: c.p.supplier, supplier_ref: 'F-5', invoice_date: '2025-05-02', due_date: '2025-06-01', total_centimes: 120000, vat_centimes: 20000 }),
      JSON.stringify([{ description: 'Sous-traitance', line_total_centimes: 120000, vat_centimes: 20000, vat_rate_bp: 2000 }]),
    ]);
    await t.asUser(admin, (q) => q('SELECT app.confirm_supplier_invoice($1)', [sinv]));
    await payOut(admin, c.p.supplier, 'transfer', 120000, '2025-05-05', { allocations: [{ document_id: sinv, amount_centimes: 120000 }] });
    const scn = await val<string>(
      admin,
      `SELECT app.propose_supplier_invoice($1, 'test/av.jpg', NULL, $2::jsonb, $3::jsonb, 'credit_note')::text AS v`,
      [
        crypto.randomUUID(),
        JSON.stringify({ supplier_id: c.p.supplier, supplier_ref: 'AV-5', invoice_date: '2025-05-10', total_centimes: 12000, vat_centimes: 2000, corrects_id: sinv }),
        JSON.stringify([{ description: 'Remise', line_total_centimes: 12000, vat_centimes: 2000, vat_rate_bp: 2000 }]),
      ],
    );
    await t.asUser(admin, (q) => q('SELECT app.confirm_supplier_invoice($1)', [scn]));
    expect(await aging(admin, '2025-05-31', 'payables')).toEqual([row(c.p.supplier, { credit: 12000 })]);
  });
});

// ---------------------------------------------------------------------------------------------
// Fix 3 — cancel_expense
// ---------------------------------------------------------------------------------------------

interface ExpCo {
  co: SeededCompany;
  cat: SeededCatalog;
  p: SeededPartners;
  as: (role: Role) => UserCtx;
  register: string;
}

async function expenseCo(): Promise<ExpCo> {
  n += 1;
  const co = await seedCompany(t, `Atelier E${n}`);
  const as = (role: Role): UserCtx => ({ userId: co.userIds[role], companyId: co.companyId });
  const cat = await seedCatalog(t, co.companyId);
  const p = await seedPartners(t, co);
  const register = await val<string>(as('admin'), `SELECT app.create_cash_register('Caisse')::text AS v`);
  await t.asUser(as('admin'), (q) => q(`SELECT app.post_cash_movement($1, 'opening', 100000, '2025-01-01')`, [register]));
  return { co, cat, p, as, register };
}

async function confirmedExpense(c: ExpCo, fields: object): Promise<string> {
  const id = await val<string>(c.as('driver'), 'SELECT app.propose_expense($1, $2, NULL, $3::jsonb)::text AS v', [
    crypto.randomUUID(),
    'test/ticket.jpg',
    JSON.stringify({ total_centimes: 24000, vat_centimes: 4000 }),
  ]);
  await t.asUser(c.as('admin'), (q) => q('SELECT app.confirm_expense($1, $2::jsonb)', [id, JSON.stringify(fields)]));
  return id;
}

async function ledger(register: string): Promise<{ kind: string; amount: number; source_type: string; on: string }[]> {
  const rows = await t.asAdmin((q) =>
    q<{ kind: string; amount: string; source_type: string; on: string }>(
      'SELECT kind, amount_centimes::text AS amount, source_type, occurred_on::text AS on FROM cash_movements WHERE register_id = $1 ORDER BY seq',
      [register],
    ),
  );
  return rows.map((r) => ({ ...r, amount: Number(r.amount) }));
}

const cancelExpense = (c: UserCtx, id: string, reason: string | null): Promise<unknown> =>
  t.asUser(c, (q) => q('SELECT app.cancel_expense($1, $2)', [id, reason]));

const otherCosts = async (c: ExpCo, prj: string): Promise<string> =>
  (await t.asUser(c.as('owner'), (q) => q<{ o: string }>('SELECT (app.project_actuals($1)).other_centimes::text AS o', [prj])))[0]!.o;

describe('fix 3: cancel_expense', () => {
  let c: ExpCo;
  let PRJ: string;
  let EXP: string;

  beforeAll(async () => {
    c = await expenseCo();
    PRJ = await val<string>(c.as('owner'), `SELECT app.create_project('Chantier', 'test/p.jpg')::text AS v`);
    EXP = await confirmedExpense(c, { expense_date: '2025-03-10', paid_from: 'cash', cash_register_id: c.register, project_id: PRJ });
  });

  it('confirmed cash expense 24000 on PRJ: cash 76000, other costs 20000 HT (seed on ht since S4: the VAT is recovered) (baseline)', async () => {
    expect((await ledger(c.register)).map((r) => r.amount)).toEqual([100000, -24000]);
    expect(await otherCosts(c, PRJ)).toBe('20000');
  });

  it('office (no expenses.confirm) -> forbidden_role; blank / NULL reason -> invalid_event; unknown id -> not_found', async () => {
    await expect(cancelExpense(c.as('office'), EXP, 'doublon')).rejects.toThrow('forbidden_role');
    await expect(cancelExpense(c.as('admin'), EXP, '  ')).rejects.toThrow('invalid_event');
    await expect(cancelExpense(c.as('admin'), EXP, null)).rejects.toThrow('invalid_event');
    await expect(cancelExpense(c.as('admin'), crypto.randomUUID(), 'doublon')).rejects.toThrow('not_found');
  });

  it("admin cancels with 'doublon': status cancelled, reason kept, number kept; cash +24000 reversal; other costs 0", async () => {
    await cancelExpense(c.as('admin'), EXP, 'doublon');
    const e = await t.asAdmin((q) =>
      q<{ s: string; r: string; n: number; by: boolean }>(
        'SELECT status::text AS s, cancel_reason AS r, number AS n, cancelled_by IS NOT NULL AS by FROM expenses WHERE id = $1',
        [EXP],
      ),
    );
    expect(e).toEqual([{ s: 'cancelled', r: 'doublon', n: 1, by: true }]);
    const l = await ledger(c.register);
    expect(l.map((r) => [r.kind, r.amount, r.source_type])).toEqual([
      ['opening', 100000, 'manual'],
      ['expense', -24000, 'expense'],
      ['reversal', 24000, 'expense'],
    ]);
    expect(await otherCosts(c, PRJ)).toBe('0');
  });

  it('cancelling twice -> already_decided; a cancelled expense cannot move project (invalid_transition)', async () => {
    await expect(cancelExpense(c.as('admin'), EXP, 'encore')).rejects.toThrow('already_decided');
    const P2 = await val<string>(c.as('owner'), `SELECT app.create_project('Autre', 'test/p.jpg')::text AS v`);
    await expect(t.asUser(c.as('owner'), (q) => q(`SELECT app.assign_cost_to_project('expense', $1, $2)`, [EXP, P2]))).rejects.toThrow(
      'invalid_transition',
    );
  });

  it('a proposal (not confirmed) cannot be cancelled -> invalid_transition (it is rejected instead)', async () => {
    const id = await val<string>(c.as('driver'), 'SELECT app.propose_expense($1, $2, NULL, $3::jsonb)::text AS v', [
      crypto.randomUUID(),
      'test/t.jpg',
      JSON.stringify({ total_centimes: 1000, vat_centimes: 0 }),
    ]);
    await expect(cancelExpense(c.as('admin'), id, 'x')).rejects.toThrow('invalid_transition');
  });

  it('on a cancelled / closed project -> project_closed, nothing written', async () => {
    const P3 = await val<string>(c.as('owner'), `SELECT app.create_project('Fini', 'test/p.jpg')::text AS v`);
    const id = await confirmedExpense(c, { expense_date: '2025-03-11', paid_from: 'cash', cash_register_id: c.register, project_id: P3 });
    await t.asUser(c.as('owner'), (q) => q(`SELECT app.cancel_project($1, 'test')`, [P3]));
    const before = (await ledger(c.register)).length;
    await expect(cancelExpense(c.as('admin'), id, 'erreur')).rejects.toThrow('project_closed');
    expect((await ledger(c.register)).length).toBe(before);
    const s = await t.asAdmin((q) => q<{ s: string }>('SELECT status::text AS s FROM expenses WHERE id = $1', [id]));
    expect(s[0]!.s).toBe('confirmed');
  });

  it('a bank expense: cancelled with no cash row', async () => {
    const id = await confirmedExpense(c, { expense_date: '2025-03-12', paid_from: 'bank' });
    const before = (await ledger(c.register)).length;
    await cancelExpense(c.as('admin'), id, 'erreur');
    expect((await ledger(c.register)).length).toBe(before);
  });

  it('the reversal puts cash back, so it never fails on cash: register emptied to the bank, cancel still works', async () => {
    const id = await confirmedExpense(c, { expense_date: '2025-03-13', paid_from: 'cash', cash_register_id: c.register });
    const bal = (await ledger(c.register)).reduce((s, r) => s + r.amount, 0);
    await t.asUser(c.as('admin'), (q) => q(`SELECT app.post_cash_movement($1, 'to_bank', $2, '2025-03-14')`, [c.register, bal]));
    await cancelExpense(c.as('admin'), id, 'erreur');
    expect((await ledger(c.register)).reduce((s, r) => s + r.amount, 0)).toBe(24000);
  });

  it('as app_owner: confirmed -> cancelled by hand without the cancel columns, or cancelled -> confirmed -> immutable_row', async () => {
    const id = await confirmedExpense(c, { expense_date: '2025-03-15', paid_from: 'bank' });
    for (const [sql, target] of [
      [`UPDATE expenses SET status = 'cancelled' WHERE id = $1`, id],
      [`UPDATE expenses SET status = 'confirmed', cancelled_at = NULL, cancelled_by = NULL, cancel_reason = NULL WHERE id = $1`, EXP],
      [`UPDATE expenses SET cancel_reason = 'autre' WHERE id = $1`, EXP],
    ] as const) {
      await expect(
        t.asAdmin(async (q) => {
          await q('SET LOCAL ROLE app_owner');
          await q(sql, [target]);
        }),
      ).rejects.toThrow('immutable_row');
    }
  });
});

// ---------------------------------------------------------------------------------------------
// Fix 6 — invoicing_live switch
// ---------------------------------------------------------------------------------------------

describe('fix 6: invoicing_live (pilot safety switch)', () => {
  let c: InvoicingCo;
  let DRAFT: string;

  const setLive = (who: UserCtx, live: boolean | null): Promise<unknown> => t.asUser(who, (q) => q('SELECT app.set_invoicing_live($1)', [live]));

  beforeAll(async () => {
    c = await fresh(false);
    DRAFT = await draftInvoice(c, 3, '2025-03-02', '2025-04-01');
    await approveInvoiceText(t, c, DRAFT);
  });

  it('a new company starts with invoicing_live = false; post_invoice -> not_live, nothing numbered', async () => {
    const live = await t.asUser(c.as('office'), (q) => q<{ l: boolean }>('SELECT invoicing_live AS l FROM companies'));
    expect(live).toEqual([{ l: false }]);
    await expect(post(c, DRAFT)).rejects.toThrow('not_live');
    const inv = await t.asAdmin((q) => q<{ s: string; n: number | null }>('SELECT status::text AS s, number AS n FROM invoices WHERE id = $1', [DRAFT]));
    expect(inv).toEqual([{ s: 'draft', n: null }]);
  });

  it('owner switches on while a required mention rule is unverified -> mentions_unverified; admin -> forbidden_role', async () => {
    // 0630 verified every required rule; make one unverified again to test the gate.
    await t.asAdmin((q) => q("UPDATE invoice_mention_rules SET verified = false WHERE key = 'seller.ice'"));
    await expect(setLive(c.as('owner'), true)).rejects.toThrow('mentions_unverified');
    await expect(setLive(c.as('admin'), true)).rejects.toThrow('forbidden_role');
    await expect(setLive(c.as('owner'), null)).rejects.toThrow('invalid_event');
  });

  it('every required rule verified (this test database only) -> owner switches on; the invoice posts', async () => {
    await t.asAdmin((q) => q('UPDATE invoice_mention_rules SET verified = true WHERE required'));
    await setLive(c.as('owner'), true);
    await post(c, DRAFT);
    const s = await t.asAdmin((q) => q<{ s: string }>('SELECT status::text AS s FROM invoices WHERE id = $1', [DRAFT]));
    expect(s[0]!.s).toBe('posted');
  });

  it('owner switches off -> post_credit_note -> not_live; switching off needs no verified rules', async () => {
    const cn = await creditNote(c, DRAFT, 1, '2025-03-10');
    await expect(setLive(c.as('admin'), false)).rejects.toThrow('forbidden_role');
    await setLive(c.as('owner'), false);
    await expect(postCredit(c, cn)).rejects.toThrow('not_live');
    await setLive(c.as('owner'), true);
    await postCredit(c, cn);
  });

  it('app_user cannot write invoicing_live directly', async () => {
    await expect(t.asUser(c.as('owner'), (q) => q('UPDATE companies SET invoicing_live = true'))).rejects.toThrow(/permission denied/);
  });
});

// ---------------------------------------------------------------------------------------------
// Fix 7 — display_number
// ---------------------------------------------------------------------------------------------

describe('fix 7: printed number frozen at posting', () => {
  let c: InvoicingCo;
  let INV1: string;

  const display = async (id: string): Promise<string | null> =>
    (await t.asAdmin((q) => q<{ d: string | null }>('SELECT display_number AS d FROM invoices WHERE id = $1', [id])))[0]!.d;

  beforeAll(async () => {
    c = await fresh();
  });

  it('a draft has no display_number; posted invoice 2025-03-02 -> FA-2025-0001; credit note -> AV-2025-0001', async () => {
    const d = await draftInvoice(c, 3, '2025-03-02', '2025-04-01');
    expect(await display(d)).toBeNull();
    await approveInvoiceText(t, c, d);
    await post(c, d);
    INV1 = d;
    expect(await display(INV1)).toBe('FA-2025-0001');
    const cn = await creditNote(c, INV1, 1, '2025-03-10');
    await postCredit(c, cn);
    expect(await display(cn)).toBe('AV-2025-0001');
  });

  it('an opening balance has none', async () => {
    const o = await val<string>(c.as('office'), `SELECT app.set_customer_opening_balance($1, 1000, '2025-01-01')::text AS v`, [c.p.customer]);
    expect(await display(o)).toBeNull();
  });

  // 0036: the format is locked once invoicing is live (format_locked); setting it before going live
  // and the next invoice using it are covered in test/departments-and-pricing.test.ts.
  it('live company: a new format -> format_locked; later invoices keep the format; the earlier number stays as printed', async () => {
    await expect(t.asUser(c.as('owner'), (q) => q(`SELECT app.set_invoice_number_format('{kind_prefix}/{year}/{number:00000}')`))).rejects.toThrow(
      'format_locked',
    );
    const id = await invoice(c, 1, '2025-03-12', '2025-04-11', false);
    expect(await display(id)).toBe('FA-2025-0002');
    expect(await display(INV1)).toBe('FA-2025-0001');
  });

  it('a number wider than the padding is printed whole; {number} without padding works', async () => {
    const r = await t.asAdmin((q) =>
      q<{ a: string; b: string }>(
        `SELECT app._display_number('{kind_prefix}-{year}-{number:00}', 'invoice', 2026, 12345) AS a,
                app._display_number('{year}{kind_prefix}{number}', 'credit_note', 2026, 7) AS b`,
      ),
    );
    expect(r).toEqual([{ a: 'FA-2026-12345', b: '2026AV7' }]);
  });

  it('bad formats -> invalid_event (no number, no year, no prefix token, an unknown token, NULL); admin -> forbidden_role', async () => {
    for (const f of ['{kind_prefix}-{year}', '{kind_prefix}-{number}', '{year}-{number}', '{kind_prefix}-{year}-{number}-{month}', null]) {
      await expect(t.asUser(c.as('owner'), (q) => q('SELECT app.set_invoice_number_format($1)', [f]))).rejects.toThrow('invalid_event');
    }
    await expect(t.asUser(c.as('admin'), (q) => q(`SELECT app.set_invoice_number_format('{kind_prefix}{year}{number}')`))).rejects.toThrow(
      'forbidden_role',
    );
  });

  it('as app_owner: changing a posted display_number -> immutable_row', async () => {
    await expect(
      t.asAdmin(async (q) => {
        await q('SET LOCAL ROLE app_owner');
        await q(`UPDATE invoices SET display_number = 'FA-2025-9999' WHERE id = $1`, [INV1]);
      }),
    ).rejects.toThrow('immutable_row');
  });
});
