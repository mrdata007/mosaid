// Plan 3 Task 12: payments (cash, cheque, transfer, LCN), allocation to invoices, who owes us / who
// we owe by age (design D7, decision 2026-11-17: an uncashed cheque / LCN counts the invoice as paid
// but shows apart as "waiting at the bank"; it is owed again if it bounces).
//   open amount of a document = TTC - posted credit notes that correct it - live allocations;
//   aging buckets by days past the due date at p_as_of: not due, 1-30, 31-60, 61-90, over 90.
// Company legal details and the customer approved (fixture), test rate 2000 bp (test value only).
// Fixed past dates.
//
// C1: opening balance 250000 due 2025-01-01; INV1 (CHAIR 3 at 10000) = 30000 due 2025-03-31;
//     INV2 (4 CHAIR at 57000) = 228000 due 2025-05-10.
//   aging 2025-06-15: 250000 is 165 days late (d90_plus), INV1 76 days (d61_90), INV2 36 (d31_60);
//   total 508000. Cash 30000 on INV1 -> 478000. LCN 228000 on INV2 -> 250000 open, 228000 pending.
//   LCN bounced 2025-08-02 -> INV2 open again, 84 days late (d61_90).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCatalog, seedCompany, seedPartners, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { approveInvoiceText, chairLine, seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
let B: SeededCompany;

beforeAll(async () => {
  t = await createTestDb();
  B = await seedCompany(t, 'Atelier B');
  await seedCatalog(t, B.companyId);
  await seedPartners(t, B);
});

afterAll(async () => {
  await t.db.close();
});

let n = 0;
async function fresh(): Promise<InvoicingCo> {
  n += 1;
  const c = await seedInvoicing(t, `Atelier P${n}`);
  await t.asUser(c.as('owner'), (q) =>
    q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'opening', 10, 380000, 'test', NULL)`, [c.chair, c.cat.warehouse]),
  );
  return c;
}

async function val<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(c, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}

/** A posted invoice of `lines`, dated `date`, due `due`; the first one of the customer gets its text approved. */
async function invoice(c: InvoicingCo, lines: object[], date: string, due: string, first: boolean, customer = c.p.customer): Promise<string> {
  const id = await val<string>(c.as('office'), 'SELECT app.create_invoice($1, $2::jsonb, $3::date, $4::date)::text AS v', [
    customer,
    JSON.stringify(lines),
    date,
    due,
  ]);
  if (first) await approveInvoiceText(t, c, id);
  await t.asUser(c.as('office'), (q) => q('SELECT app.post_invoice($1, $2)', [id, c.cat.warehouse]));
  return id;
}

const opening = (c: InvoicingCo, amount: number, asOf: string, due: string, customer = c.p.customer): Promise<string> =>
  val<string>(c.as('office'), 'SELECT app.set_customer_opening_balance($1, $2, $3::date, $4::date)::text AS v', [customer, amount, asOf, due]);

interface PayOpts {
  instrument?: object;
  register?: string | null;
  allocations?: { document_id: string; amount_centimes: number }[];
  ai?: string | null;
}
const payIn = (c: UserCtx, customer: string, method: string, amount: number, on: string, o: PayOpts = {}): Promise<string> =>
  val<string>(
    c,
    'SELECT app.record_customer_payment($1, $2::app.payment_method, $3, $4::date, $5::jsonb, $6, $7::jsonb, NULL, $8)::text AS v',
    [customer, method, amount, on, JSON.stringify(o.instrument ?? {}), o.register ?? null, JSON.stringify(o.allocations ?? []), o.ai ?? null],
  );
const payOut = (c: UserCtx, supplier: string, method: string, amount: number, on: string, o: PayOpts = {}): Promise<string> =>
  val<string>(
    c,
    'SELECT app.record_supplier_payment_once(gen_random_uuid(), $1, $2::app.payment_method, $3, $4::date, $5::jsonb, $6, $7::jsonb)::text AS v',
    [supplier, method, amount, on, JSON.stringify(o.instrument ?? {}), o.register ?? null, JSON.stringify(o.allocations ?? [])],
  );

const allocate = (c: UserCtx, payment: string, doc: string, amount: number): Promise<string> =>
  val<string>(c, 'SELECT app.allocate_payment($1, $2, $3)::text AS v', [payment, doc, amount]);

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
}
async function aging(c: UserCtx, asOf: string, side: 'receivables' | 'payables' = 'receivables'): Promise<Aging[]> {
  const key = side === 'receivables' ? 'customer_id' : 'supplier_id';
  const rows = await t.asUser(c, (q) =>
    q<Record<string, string>>(
      `SELECT ${key}::text AS partner, total_open_centimes::text AS total, not_due_centimes::text AS not_due,
              d1_30_centimes::text AS d1_30, d31_60_centimes::text AS d31_60, d61_90_centimes::text AS d61_90,
              d90_plus_centimes::text AS d90_plus, pending_instruments_centimes::text AS pending,
              unallocated_centimes::text AS unallocated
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
  ...o,
});

async function payment(id: string): Promise<{ status: string; number: number; year: number; direction: string; changed: string }> {
  const rows = await t.asAdmin((q) =>
    q<{ status: string; number: number; year: number; direction: string; changed: string }>(
      'SELECT status::text, number, year, direction, status_changed_on::text AS changed FROM payments WHERE id = $1',
      [id],
    ),
  );
  return rows[0]!;
}

async function cashLedger(register: string): Promise<{ kind: string; amount: number; source_type: string }[]> {
  const rows = await t.asAdmin((q) =>
    q<{ kind: string; amount: string; source_type: string }>(
      'SELECT kind, amount_centimes::text AS amount, source_type FROM cash_movements WHERE register_id = $1 ORDER BY seq',
      [register],
    ),
  );
  return rows.map((r) => ({ ...r, amount: Number(r.amount) }));
}

const newRegister = (c: InvoicingCo): Promise<string> => val<string>(c.as('admin'), `SELECT app.create_cash_register('Caisse')::text AS v`);

describe('receivables: aging, cash, LCN, bounce, cancel', () => {
  let c: InvoicingCo;
  let OPEN: string;
  let INV1: string;
  let INV2: string;
  let reg: string;
  let CASH: string;
  let LCN: string;

  beforeAll(async () => {
    c = await fresh();
    OPEN = await opening(c, 250000, '2025-01-01', '2025-01-01');
    INV1 = await invoice(c, [chairLine(c, 3, 10000)], '2025-03-01', '2025-03-31', true);
    INV2 = await invoice(c, [chairLine(c, 4, 57000)], '2025-04-10', '2025-05-10', false);
    reg = await newRegister(c);
  });

  it("receivables_aging('2025-06-15') -> d90_plus 250000 (165 d), d61_90 30000 (76 d), d31_60 228000 (36 d), total 508000", async () => {
    expect(await aging(c.as('office'), '2025-06-15')).toEqual([
      row(c.p.customer, { total: 508000, d90_plus: 250000, d61_90: 30000, d31_60: 228000 }),
    ]);
  });

  it('aging before a document date leaves it out: 2025-02-01 -> only the opening (31 days late)', async () => {
    expect(await aging(c.as('office'), '2025-02-01')).toEqual([row(c.p.customer, { total: 250000, d31_60: 250000 })]);
  });

  it('cash 30000 on 2025-06-16 allocated to INV1 -> cleared, number 1, cash ledger +30000; aging 2025-06-16 -> 478000', async () => {
    CASH = await payIn(c.as('office'), c.p.customer, 'cash', 30000, '2025-06-16', {
      register: reg,
      allocations: [{ document_id: INV1, amount_centimes: 30000 }],
    });
    expect(await payment(CASH)).toEqual({ status: 'cleared', number: 1, year: 2025, direction: 'in', changed: '2025-06-16' });
    expect(await cashLedger(reg)).toEqual([{ kind: 'payment_in', amount: 30000, source_type: 'payment' }]);
    const a = await aging(c.as('office'), '2025-06-16');
    expect(a).toEqual([row(c.p.customer, { total: 478000, d90_plus: 250000, d31_60: 228000 })]);
  });

  it("LCN 228000 'LCN-1' due 2025-07-31 on INV2 -> recorded; total 250000, pending 228000; instruments_due -> 1 row", async () => {
    LCN = await payIn(c.as('office'), c.p.customer, 'lcn', 228000, '2025-06-16', {
      instrument: { number: 'LCN-1', bank_name: 'Banque Test', drawer_name: 'Client 1 SARL', due_date: '2025-07-31' },
      allocations: [{ document_id: INV2, amount_centimes: 228000 }],
    });
    expect(await payment(LCN)).toMatchObject({ status: 'recorded', number: 2 });
    expect(await aging(c.as('office'), '2025-06-16')).toEqual([
      row(c.p.customer, { total: 250000, d90_plus: 250000, pending: 228000 }),
    ]);
    const due = await t.asUser(c.as('office'), (q) =>
      q<{ id: string; direction: string; method: string; amount: string; due: string; status: string }>(
        `SELECT payment_id::text AS id, direction, method::text, amount_centimes::text AS amount, due_date::text AS due, status::text
           FROM app.instruments_due('2025-07-31')`,
      ),
    );
    expect(due).toEqual([{ id: LCN, direction: 'in', method: 'lcn', amount: '228000', due: '2025-07-31', status: 'recorded' }]);
    expect((await t.asUser(c.as('office'), (q) => q(`SELECT * FROM app.instruments_due('2025-07-30')`))).length).toBe(0);
  });

  it('an LCN without a due date / a cheque without a number -> invalid_event; an unknown instrument key -> invalid_event', async () => {
    await expect(payIn(c.as('office'), c.p.customer, 'lcn', 1000, '2025-06-16', { instrument: { number: 'LCN-2' } })).rejects.toThrow(
      'invalid_event',
    );
    await expect(payIn(c.as('office'), c.p.customer, 'cheque', 1000, '2025-06-16', { instrument: {} })).rejects.toThrow('invalid_event');
    await expect(
      payIn(c.as('office'), c.p.customer, 'cheque', 1000, '2025-06-16', { instrument: { number: 'CH-1', iban: 'x' } }),
    ).rejects.toThrow('invalid_event');
    await expect(payIn(c.as('office'), c.p.customer, 'cash', 1000, '2025-06-16')).rejects.toThrow('invalid_event');
    await expect(payIn(c.as('office'), c.p.customer, 'transfer', 1000, '2025-06-16', { register: reg })).rejects.toThrow('invalid_event');
    await expect(payIn(c.as('office'), c.p.customer, 'transfer', 0, '2025-06-16')).rejects.toThrow('invalid_amount');
    await expect(payIn(c.as('office'), c.p.customer, 'transfer', 1000, '2999-01-01')).rejects.toThrow('invalid_date');
  });

  it("set_payment_status(LCN, 'bounced', '2025-08-02') -> allocation released; aging 2025-08-02 -> INV2 back in d61_90 (84 d), pending 0", async () => {
    await setStatus(c.as('office'), LCN, 'bounced', '2025-08-02');
    expect(await payment(LCN)).toMatchObject({ status: 'bounced', changed: '2025-08-02' });
    const released = await t.asAdmin((q) =>
      q<{ r: boolean }>('SELECT released_at IS NOT NULL AS r FROM payment_allocations WHERE payment_id = $1', [LCN]),
    );
    expect(released).toEqual([{ r: true }]);
    expect(await aging(c.as('office'), '2025-08-02')).toEqual([
      row(c.p.customer, { total: 478000, d90_plus: 250000, d61_90: 228000 }),
    ]);
    // A bounced instrument takes no new allocation.
    await expect(allocate(c.as('office'), LCN, INV2, 1000)).rejects.toThrow('invalid_transition');
  });

  it('transitions: bounced -> cleared, cash cleared -> deposited -> invalid_transition; date before the payment -> invalid_date', async () => {
    await expect(setStatus(c.as('office'), LCN, 'cleared', '2025-08-03')).rejects.toThrow('invalid_transition');
    await expect(setStatus(c.as('office'), CASH, 'deposited', '2025-06-17')).rejects.toThrow('invalid_transition');
    await expect(setStatus(c.as('office'), CASH, 'cancelled', '2025-06-01')).rejects.toThrow('invalid_date');
  });

  it('cancelling the cash payment -> cash ledger -30000 (reversal), INV1 open again', async () => {
    await setStatus(c.as('office'), CASH, 'cancelled', '2025-06-20');
    expect(await cashLedger(reg)).toEqual([
      { kind: 'payment_in', amount: 30000, source_type: 'payment' },
      { kind: 'reversal', amount: -30000, source_type: 'payment' },
    ]);
    expect(await aging(c.as('office'), '2025-08-02')).toEqual([
      row(c.p.customer, { total: 508000, d90_plus: 280000, d61_90: 228000 }),
    ]);
    await expect(setStatus(c.as('office'), CASH, 'cancelled', '2025-06-21')).rejects.toThrow('invalid_transition');
  });

  // 0035 (lead decision 2026-11-17): a cleared cheque / LCN may still bounce (bank reversal); tested in
  // plan3-final-fixes.test.ts. Cleared -> deposited / cancelled stay refused.
  it('a cheque: recorded -> deposited -> cleared; cleared cheque -> deposited / cancelled are refused', async () => {
    const ch = await payIn(c.as('office'), c.p.customer, 'cheque', 30000, '2025-08-04', {
      instrument: { number: 'CH-77', bank_name: 'Banque Test' },
      allocations: [{ document_id: INV1, amount_centimes: 30000 }],
    });
    expect(await aging(c.as('office'), '2025-08-04')).toMatchObject([{ total: 478000, pending: 30000 }]);
    await setStatus(c.as('office'), ch, 'deposited', '2025-08-05');
    expect(await aging(c.as('office'), '2025-08-05')).toMatchObject([{ total: 478000, pending: 30000 }]);
    await setStatus(c.as('office'), ch, 'cleared', '2025-08-08');
    expect(await payment(ch)).toMatchObject({ status: 'cleared', changed: '2025-08-08' });
    expect(await aging(c.as('office'), '2025-08-08')).toMatchObject([{ total: 478000, pending: 0 }]);
    await expect(setStatus(c.as('office'), ch, 'deposited', '2025-08-09')).rejects.toThrow('invalid_transition');
    await expect(setStatus(c.as('office'), ch, 'cancelled', '2025-08-09')).rejects.toThrow('invalid_transition');
  });

  it('as app_owner: update payments amount / delete payments / update allocation amount -> immutable_row', async () => {
    for (const sql of [
      'UPDATE payments SET amount_centimes = 1 WHERE id = $1',
      'UPDATE payments SET paid_on = paid_on - 1 WHERE id = $1',
      'DELETE FROM payments WHERE id = $1',
      'UPDATE payment_allocations SET amount_centimes = 1 WHERE payment_id = $1',
      'UPDATE payment_allocations SET released_at = NULL WHERE payment_id = $1',
      'DELETE FROM payment_allocations WHERE payment_id = $1',
    ]) {
      await expect(
        t.asAdmin(async (q) => {
          await q('SET LOCAL ROLE app_owner');
          await q(sql, [LCN]);
        }),
      ).rejects.toThrow('immutable_row');
    }
  });

  it('the opening balance: a payment above it -> over_allocated', async () => {
    const tr = await payIn(c.as('office'), c.p.customer, 'transfer', 300000, '2025-08-10');
    await expect(allocate(c.as('office'), tr, OPEN, 300000)).rejects.toThrow('over_allocated');
    await allocate(c.as('office'), tr, OPEN, 250000);
    await expect(allocate(c.as('office'), tr, INV2, 50001)).rejects.toThrow('over_allocated');
  });
});

describe('allocation rules', () => {
  let c: InvoicingCo;
  let INV1: string;
  let OTHER: string;
  let customer2: string;

  beforeAll(async () => {
    c = await fresh();
    INV1 = await invoice(c, [chairLine(c, 3, 10000)], '2025-03-01', '2025-03-31', true);
    customer2 = (
      await t.asAdmin((q) =>
        q<{ id: string }>(
          `INSERT INTO customers (company_id, name, photo_path, legal_name, ice, city, legal_rev, created_by)
           VALUES ($1, 'Client 2', 'test/c2.jpg', 'Client 2 SARL', '000000000000009', 'Rabat', 1, $2) RETURNING id::text AS id`,
          [c.co.companyId, c.co.userIds.owner],
        ),
      )
    )[0]!.id;
    OTHER = await opening(c, 90000, '2025-01-01', '2025-01-01', customer2);
  });

  it('payment 10000, allocate 10001 -> over_allocated; to another customer\'s document -> partner_mismatch', async () => {
    const p = await payIn(c.as('office'), c.p.customer, 'transfer', 10000, '2025-04-01');
    await expect(allocate(c.as('office'), p, INV1, 10001)).rejects.toThrow('over_allocated');
    await expect(allocate(c.as('office'), p, OTHER, 5000)).rejects.toThrow('partner_mismatch');
    await expect(allocate(c.as('office'), p, INV1, 0)).rejects.toThrow('invalid_amount');
    const a1 = await allocate(c.as('office'), p, INV1, 6000);
    await expect(allocate(c.as('office'), p, INV1, 4001)).rejects.toThrow('over_allocated');
    await allocate(c.as('office'), p, INV1, 4000);
    // Releasing gives the amount back to the payment and to the invoice.
    await t.asUser(c.as('office'), (q) => q('SELECT app.release_allocation($1)', [a1]));
    await expect(t.asUser(c.as('office'), (q) => q('SELECT app.release_allocation($1)', [a1]))).rejects.toThrow('already_decided');
    await allocate(c.as('office'), p, INV1, 6000);
  });

  it('allocations given at recording are checked the same way (the whole recording rolls back)', async () => {
    await expect(
      payIn(c.as('office'), c.p.customer, 'transfer', 50000, '2025-04-02', {
        allocations: [{ document_id: OTHER, amount_centimes: 1000 }],
      }),
    ).rejects.toThrow('partner_mismatch');
    await expect(
      payIn(c.as('office'), c.p.customer, 'transfer', 1000, '2025-04-02', {
        allocations: [{ document_id: INV1, amount_centimes: 2000 }],
      }),
    ).rejects.toThrow('over_allocated');
    await expect(
      payIn(c.as('office'), c.p.customer, 'transfer', 1000, '2025-04-02', {
        allocations: [{ document_id: INV1, amount: 1000 }] as never,
      }),
    ).rejects.toThrow('invalid_event');
    const count = await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM payments WHERE company_id = $1', [c.co.companyId]));
    expect(count[0]!.n).toBe(1);
  });

  it('transfer 50000 with no allocation -> unallocated 50000, total_open unchanged', async () => {
    const before = await aging(c.as('office'), '2025-04-10');
    await payIn(c.as('office'), customer2, 'transfer', 50000, '2025-04-10');
    const after = await aging(c.as('office'), '2025-04-10');
    const c2Before = before.find((r) => r.partner === customer2)!;
    const c2After = after.find((r) => r.partner === customer2)!;
    expect(c2After.unallocated - c2Before.unallocated).toBe(50000);
    expect(c2After.total).toBe(c2Before.total);
    expect(c2After).toEqual(row(customer2, { total: 90000, d90_plus: 90000, unallocated: 50000 }));
  });

  it('a posted credit note of 10000 on INV1 -> INV1 open 20000; a credit note takes no allocation', async () => {
    const c2 = await fresh();
    const inv = await invoice(c2, [chairLine(c2, 3, 10000)], '2025-03-01', '2025-03-31', true);
    const line = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1', [inv])))[0]!.id;
    const cn = await val<string>(c2.as('office'), `SELECT app.create_credit_note($1, $2::jsonb, '2025-03-05')::text AS v`, [
      inv,
      JSON.stringify([{ invoice_line_id: line, qty: 1 }]),
    ]);
    await t.asUser(c2.as('office'), (q) => q('SELECT app.post_credit_note_once(gen_random_uuid(), $1)', [cn]));
    expect(await aging(c2.as('office'), '2025-04-01')).toEqual([row(c2.p.customer, { total: 20000, d1_30: 20000 })]);
    const p = await payIn(c2.as('office'), c2.p.customer, 'transfer', 30000, '2025-04-02');
    await expect(allocate(c2.as('office'), p, cn, 1000)).rejects.toThrow('invalid_event');
    await expect(allocate(c2.as('office'), p, inv, 20001)).rejects.toThrow('over_allocated');
    await allocate(c2.as('office'), p, inv, 20000);
    expect(await aging(c2.as('office'), '2025-04-02')).toEqual([row(c2.p.customer, { unallocated: 10000 })]);
  });

  it('a draft invoice takes no allocation (invalid_transition)', async () => {
    const draft = await val<string>(c.as('office'), 'SELECT app.create_invoice($1, $2::jsonb)::text AS v', [
      c.p.customer,
      JSON.stringify([chairLine(c, 1, 1000)]),
    ]);
    const p = await payIn(c.as('office'), c.p.customer, 'transfer', 1000, '2025-04-03');
    await expect(allocate(c.as('office'), p, draft, 1000)).rejects.toThrow('invalid_transition');
  });

  it('recording a photo-read cheque confirms its AI proposal; the same proposal twice -> document_linked', async () => {
    const ai = await val<string>(c.as('office'), `SELECT app.log_ai_proposal('cheque', NULL, 'test-model', 1, 1, 0, '{}'::jsonb)::text AS v`);
    await payIn(c.as('office'), c.p.customer, 'cheque', 1000, '2025-04-04', { instrument: { number: 'CH-1' }, ai });
    const st = await t.asAdmin((q) => q<{ s: string }>('SELECT status::text AS s FROM ai_proposals WHERE id = $1', [ai]));
    expect(st[0]!.s).toBe('confirmed');
    await expect(
      payIn(c.as('office'), c.p.customer, 'cheque', 1000, '2025-04-04', { instrument: { number: 'CH-2' }, ai }),
    ).rejects.toThrow('document_linked');
  });
});

describe('payables', () => {
  let c: InvoicingCo;
  let SINV: string;
  let reg: string;

  beforeAll(async () => {
    c = await fresh();
    const admin = c.as('admin');
    SINV = await val<string>(
      admin,
      `SELECT app.propose_supplier_invoice($1, 'test/f.jpg', NULL, $2::jsonb, $3::jsonb)::text AS v`,
      [
        crypto.randomUUID(),
        JSON.stringify({
          supplier_id: c.p.supplier,
          supplier_ref: 'F-1',
          invoice_date: '2025-05-02',
          due_date: '2025-06-01',
          total_centimes: 120000,
          vat_centimes: 20000,
        }),
        JSON.stringify([{ description: 'Sous-traitance', line_total_centimes: 120000, vat_centimes: 20000, vat_rate_bp: 2000 }]),
      ],
    );
    await t.asUser(admin, (q) => q('SELECT app.confirm_supplier_invoice($1)', [SINV]));
    await t.asUser(admin, (q) => q(`SELECT app.set_supplier_opening_balance($1, 500000, '2025-01-01', '2025-02-01')`, [c.p.supplier]));
    reg = await newRegister(c);
    await t.asUser(admin, (q) => q(`SELECT app.post_cash_movement($1, 'opening', 100000, '2025-01-01')`, [reg]));
  });

  it('supplier invoice 120000 (due 2025-06-01) + opening 500000 (due 2025-02-01) -> payables_aging 2025-06-15 total 620000', async () => {
    expect(await aging(c.as('admin'), '2025-06-15', 'payables')).toEqual([
      row(c.p.supplier, { total: 620000, d1_30: 120000, d90_plus: 500000 }),
    ]);
  });

  it('cheque out 120000 allocated -> total 500000, pending 120000; number from payment_out', async () => {
    const ch = await payOut(c.as('admin'), c.p.supplier, 'cheque', 120000, '2025-06-15', {
      instrument: { number: 'CH-OUT-1', bank_name: 'Notre banque' },
      allocations: [{ document_id: SINV, amount_centimes: 120000 }],
    });
    expect(await payment(ch)).toMatchObject({ status: 'recorded', number: 1, direction: 'out' });
    expect(await aging(c.as('admin'), '2025-06-15', 'payables')).toEqual([
      row(c.p.supplier, { total: 500000, d90_plus: 500000, pending: 120000 }),
    ]);
  });

  it('cash out above the register balance -> insufficient_cash (nothing recorded); within it -> ledger -40000', async () => {
    await expect(payOut(c.as('admin'), c.p.supplier, 'cash', 100001, '2025-06-16', { register: reg })).rejects.toThrow('insufficient_cash');
    const p = await payOut(c.as('admin'), c.p.supplier, 'cash', 40000, '2025-06-16', { register: reg });
    expect(await payment(p)).toMatchObject({ status: 'cleared', number: 2 });
    expect(await cashLedger(reg)).toEqual([
      { kind: 'opening', amount: 100000, source_type: 'manual' },
      { kind: 'payment_out', amount: -40000, source_type: 'payment' },
    ]);
    expect(await aging(c.as('admin'), '2025-06-16', 'payables')).toEqual([
      row(c.p.supplier, { total: 500000, d90_plus: 500000, pending: 120000, unallocated: 40000 }),
    ]);
  });

  it('a supplier payment allocated to a customer invoice -> not_found (a document of the other direction)', async () => {
    const inv = await invoice(c, [chairLine(c, 1, 1000)], '2025-03-01', '2025-03-31', true);
    const p = await payOut(c.as('admin'), c.p.supplier, 'transfer', 1000, '2025-06-16');
    await expect(allocate(c.as('admin'), p, inv, 1000)).rejects.toThrow('not_found');
  });
});

describe('access', () => {
  let c: InvoicingCo;
  let pin: string;
  let pout: string;

  beforeAll(async () => {
    c = await fresh();
    pin = await payIn(c.as('office'), c.p.customer, 'transfer', 1000, '2025-04-01');
    pout = await payOut(c.as('admin'), c.p.supplier, 'transfer', 2000, '2025-04-01');
  });

  it('office records a customer payment; record_supplier_payment -> forbidden_role; payables_aging -> forbidden_role; sees only "in" rows', async () => {
    await expect(payOut(c.as('office'), c.p.supplier, 'transfer', 1000, '2025-04-01')).rejects.toThrow('forbidden_role');
    await expect(t.asUser(c.as('office'), (q) => q(`SELECT * FROM app.payables_aging('2025-04-01')`))).rejects.toThrow('forbidden_role');
    await expect(setStatus(c.as('office'), pout, 'cancelled', '2025-04-02')).rejects.toThrow('forbidden_role');
    const rows = await t.asUser(c.as('office'), (q) => q<{ id: string; d: string }>('SELECT id::text, direction AS d FROM payments'));
    expect(rows).toEqual([{ id: pin, d: 'in' }]);
    const admin = await t.asUser(c.as('admin'), (q) => q<{ d: string }>('SELECT direction AS d FROM payments ORDER BY direction'));
    expect(admin.map((r) => r.d)).toEqual(['in', 'out']);
  });

  it('checker: 0 payment rows, 0 allocation rows, aging -> forbidden_role; worker records nothing', async () => {
    expect((await t.asUser(c.as('checker'), (q) => q('SELECT id FROM payments'))).length).toBe(0);
    expect((await t.asUser(c.as('checker'), (q) => q('SELECT id FROM payment_allocations'))).length).toBe(0);
    await expect(t.asUser(c.as('checker'), (q) => q(`SELECT * FROM app.receivables_aging('2025-04-01')`))).rejects.toThrow('forbidden_role');
    await expect(t.asUser(c.as('checker'), (q) => q(`SELECT * FROM app.instruments_due('2025-04-01')`))).rejects.toThrow('forbidden_role');
    await expect(payIn(c.as('worker'), c.p.customer, 'transfer', 1000, '2025-04-01')).rejects.toThrow('forbidden_role');
  });

  it("B's office / admin on A's partner or payment -> not_found; B sees none of A's payments", async () => {
    const bOffice: UserCtx = { userId: B.userIds.office, companyId: B.companyId };
    const bAdmin: UserCtx = { userId: B.userIds.admin, companyId: B.companyId };
    await expect(payIn(bOffice, c.p.customer, 'transfer', 1000, '2025-04-01')).rejects.toThrow('not_found');
    await expect(payOut(bAdmin, c.p.supplier, 'transfer', 1000, '2025-04-01')).rejects.toThrow('not_found');
    await expect(setStatus(bAdmin, pin, 'cancelled', '2025-04-02')).rejects.toThrow('not_found');
    await expect(t.asUser(bAdmin, (q) => q('SELECT app.release_allocation($1)', [crypto.randomUUID()]))).rejects.toThrow('not_found');
    expect((await t.asUser(bAdmin, (q) => q('SELECT id FROM payments'))).length).toBe(0);
    expect(await aging(bAdmin, '2025-04-01')).toEqual([]);
  });
});
