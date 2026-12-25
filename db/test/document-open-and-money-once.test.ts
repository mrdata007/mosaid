// 0074 (REVIEW STOP: money): app.document_open per document, and the replay-safe wrappers
// create_invoice_once, create_invoice_from_delivery_notes_once, allocate_payment_once,
// release_allocation_once.
//
// Hand-computed (test rate 2000 bp, prices typed with VAT, test values only), customer C:
//   OPEN  opening 250000, dated / due 2025-01-01.
//   INV1  30000 (service), 2025-03-01, due 2025-03-31. Transfer 12000 on 2025-04-02 -> open 18000, partial.
//   INV3  3 x 10000 = 30000, 2025-03-01, due 2025-03-31. Credit note 1 x 10000 (2025-03-05).
//         Cheque 20000 on 2025-04-15 -> open 0, pending 20000 (in_payment); bounced 2025-04-20 ->
//         open 20000, partial (the credit note counts).
//   INV4  10000, 2025-03-02, due 2025-04-01. Transfer 10000 on 2025-03-03, credit note 10000
//         (2025-03-10) -> open -10000: open 0, credit 10000, paid.
//   INV2  228000, 2025-04-10, due 2025-05-10. LCN 228000 on 2025-04-15 -> in_payment.
//   At 2025-06-15: OPEN 250000 (165 days late), INV1 18000 (76), INV3 20000 (76), INV2 0, INV4 0.
//   Aging total 288000, credit 10000, pending 228000 = the sums of document_open.
// Supplier side: bill 120000 (due 2025-06-01), supplier credit note 20000 on it, payment 50000 ->
//   open 50000 partial, 14 days late at 2025-06-15.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { approveInvoiceText, chairLine, seedInvoicing, serviceLine, type InvoicingCo } from './fixtures/invoicing.js';
import { dbTodayAwayFromMidnight } from './fixtures/db-day.js';

let t: TestDb;

beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.db.close();
});

let n = 0;
async function fresh(): Promise<InvoicingCo> {
  n += 1;
  const c = await seedInvoicing(t, `Atelier O${n}`);
  await t.asUser(c.as('owner'), (q) =>
    q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'opening', 20, 760000, 'test', NULL)`, [c.chair, c.cat.warehouse]),
  );
  return c;
}

async function val<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(c, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}

async function invoice(c: InvoicingCo, lines: object[], date: string, due: string, first = false): Promise<string> {
  const id = await val<string>(c.as('office'), 'SELECT app.create_invoice($1, $2::jsonb, $3::date, $4::date)::text AS v', [
    c.p.customer,
    JSON.stringify(lines),
    date,
    due,
  ]);
  if (first) await approveInvoiceText(t, c, id);
  await t.asUser(c.as('office'), (q) => q('SELECT app.post_invoice($1, NULL)', [id]));
  return id;
}

async function creditNote(c: InvoicingCo, inv: string, qty: number, date: string): Promise<string> {
  const line = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1', [inv])))[0]!.id;
  const cn = await val<string>(c.as('office'), 'SELECT app.create_credit_note($1, $2::jsonb, $3::date)::text AS v', [
    inv,
    JSON.stringify([{ invoice_line_id: line, qty }]),
    date,
  ]);
  await t.asUser(c.as('office'), (q) => q('SELECT app.post_credit_note_once(gen_random_uuid(), $1)', [cn]));
  return cn;
}

const payIn = (c: InvoicingCo, method: string, amount: number, on: string, alloc: { document_id: string; amount_centimes: number }[], instrument: object = {}) =>
  val<string>(
    c.as('office'),
    'SELECT app.record_customer_payment($1, $2::app.payment_method, $3, $4::date, $5::jsonb, NULL, $6::jsonb)::text AS v',
    [c.p.customer, method, amount, on, JSON.stringify(instrument), JSON.stringify(alloc)],
  );

interface Open {
  id: string;
  partner: string;
  open: number;
  credit: number;
  credited: number;
  paid: number;
  pending: number;
  state: string;
  overdue: number | null;
}
async function docOpen(who: UserCtx, dir: 'in' | 'out', asOf: string, ids: string[] | null = null): Promise<Open[]> {
  const rows = await t.asUser(who, (q) =>
    q<Record<string, string | number | null>>(
      `SELECT document_id::text AS id, partner_id::text AS partner, open_centimes::text AS open, credit_centimes::text AS credit,
              credited_centimes::text AS credited, paid_centimes::text AS paid, pending_centimes::text AS pending, state, overdue_days AS overdue
         FROM app.document_open($1, $2::uuid[], $3::date) ORDER BY document_id`,
      [dir, ids, asOf],
    ),
  );
  return rows.map((r) => ({
    id: String(r.id),
    partner: String(r.partner),
    open: Number(r.open),
    credit: Number(r.credit),
    credited: Number(r.credited),
    paid: Number(r.paid),
    pending: Number(r.pending),
    state: String(r.state),
    overdue: r.overdue === null ? null : Number(r.overdue),
  }));
}

/** Per partner: sums of document_open vs the aging row, at one date. */
async function sameAsAging(who: UserCtx, dir: 'in' | 'out', asOf: string): Promise<void> {
  const fn = dir === 'in' ? 'receivables_aging' : 'payables_aging';
  const key = dir === 'in' ? 'customer_id' : 'supplier_id';
  const credit = dir === 'in' ? 'customer_credit_centimes' : 'supplier_credit_centimes';
  const aging = await t.asUser(who, (q) =>
    q<{ partner: string; total: string; credit: string; pending: string }>(
      `SELECT ${key}::text AS partner, total_open_centimes::text AS total, ${credit}::text AS credit,
              pending_instruments_centimes::text AS pending FROM app.${fn}($1::date)`,
      [asOf],
    ),
  );
  const docs = await docOpen(who, dir, asOf);
  const partners = new Set([...aging.map((a) => a.partner), ...docs.map((d) => d.partner)]);
  for (const p of partners) {
    const a = aging.find((x) => x.partner === p);
    const mine = docs.filter((d) => d.partner === p);
    const sum = (f: (d: Open) => number) => mine.reduce((s, d) => s + f(d), 0);
    expect({ p, asOf, total: sum((d) => d.open), credit: sum((d) => d.credit), pending: sum((d) => d.pending) }).toEqual({
      p,
      asOf,
      total: Number(a?.total ?? 0),
      credit: Number(a?.credit ?? 0),
      pending: Number(a?.pending ?? 0),
    });
  }
}

describe('app.document_open: receivables', () => {
  let c: InvoicingCo;
  let OPEN = '';
  let INV1 = '';
  let INV2 = '';
  let INV3 = '';
  let INV4 = '';
  let CHQ = '';

  beforeAll(async () => {
    c = await fresh();
    OPEN = await val<string>(c.as('office'), `SELECT app.set_customer_opening_balance($1, 250000, '2025-01-01', '2025-01-01')::text AS v`, [c.p.customer]);
    INV1 = await invoice(c, [serviceLine(30000)], '2025-03-01', '2025-03-31', true);
    INV3 = await invoice(c, [serviceLine(10000, 'Pose', { qty: 3 })], '2025-03-01', '2025-03-31');
    INV4 = await invoice(c, [serviceLine(10000)], '2025-03-02', '2025-04-01');
    await payIn(c, 'transfer', 10000, '2025-03-03', [{ document_id: INV4, amount_centimes: 10000 }]);
    await creditNote(c, INV3, 1, '2025-03-05');
    await creditNote(c, INV4, 1, '2025-03-10');
    await payIn(c, 'transfer', 12000, '2025-04-02', [{ document_id: INV1, amount_centimes: 12000 }]);
    INV2 = await invoice(c, [serviceLine(228000)], '2025-04-10', '2025-05-10');
    CHQ = await payIn(c, 'cheque', 20000, '2025-04-15', [{ document_id: INV3, amount_centimes: 20000 }], { number: 'CHQ-1' });
    await payIn(c, 'lcn', 228000, '2025-04-15', [{ document_id: INV2, amount_centimes: 228000 }], { number: 'LCN-1', due_date: '2025-07-31' });
    await t.asUser(c.as('office'), (q) => q(`SELECT app.set_payment_status($1, 'bounced', '2025-04-20')`, [CHQ]));
  });

  it('2025-06-15: open, state and days late per document, to the centime', async () => {
    const rows = await docOpen(c.as('ventes'), 'in', '2025-06-15');
    const by = (id: string) => rows.find((r) => r.id === id);
    expect(rows).toHaveLength(5);
    expect(by(OPEN)).toMatchObject({ open: 250000, credit: 0, paid: 0, state: 'not_paid', overdue: 165 });
    expect(by(INV1)).toMatchObject({ open: 18000, paid: 12000, credited: 0, state: 'partial', overdue: 76 });
    expect(by(INV3)).toMatchObject({ open: 20000, paid: 0, credited: 10000, pending: 0, state: 'partial', overdue: 76 });
    expect(by(INV4)).toMatchObject({ open: 0, credit: 10000, paid: 10000, credited: 10000, state: 'paid', overdue: null });
    expect(by(INV2)).toMatchObject({ open: 0, paid: 228000, pending: 228000, state: 'in_payment', overdue: null });
  });

  it('2025-04-16 (before the bounce): INV3 covered by a cheque at the bank -> in_payment', async () => {
    const [r] = await docOpen(c.as('ventes'), 'in', '2025-04-16', [INV3]);
    expect(r).toMatchObject({ open: 0, pending: 20000, state: 'in_payment', overdue: null });
  });

  it('a document dated after as_of is not listed; p_ids limits the rows', async () => {
    expect((await docOpen(c.as('ventes'), 'in', '2025-03-01')).map((r) => r.id).sort()).toEqual([OPEN, INV1, INV3].sort());
    expect(await docOpen(c.as('ventes'), 'in', '2025-06-15', [INV1, randomUUID()])).toHaveLength(1);
  });

  it('ids given = the same figures as the whole-company call; an empty array -> no row', async () => {
    for (const d of ['2025-04-16', '2025-06-15']) {
      const all = await docOpen(c.as('ventes'), 'in', d);
      for (const r of all) expect(await docOpen(c.as('ventes'), 'in', d, [r.id])).toEqual([r]);
      expect(await docOpen(c.as('ventes'), 'in', d, all.map((r) => r.id))).toEqual(all);
    }
    expect(await docOpen(c.as('ventes'), 'in', '2025-06-15', [])).toEqual([]);
  });

  it('per customer, the sums equal receivables_aging (total, credit, pending) at five dates', async () => {
    for (const d of ['2025-01-15', '2025-03-04', '2025-04-16', '2025-04-20', '2025-06-15']) await sameAsAging(c.as('finance'), 'in', d);
  });

  it('a draft, a credit note and an unknown id give no row', async () => {
    const draft = await val<string>(c.as('office'), 'SELECT app.create_invoice($1, $2::jsonb)::text AS v', [c.p.customer, JSON.stringify([serviceLine(1000)])]);
    const cn = (await t.asAdmin((q) => q<{ id: string }>(`SELECT id::text FROM invoices WHERE corrects_invoice_id = $1`, [INV3])))[0]!.id;
    expect(await docOpen(c.as('ventes'), 'in', '2025-06-15', [draft, cn, randomUUID()])).toEqual([]);
  });

  it('without payments.view (checker, achats) or sales.view: no rows, no error; another company: no rows', async () => {
    expect(await docOpen(c.as('checker'), 'in', '2025-06-15')).toEqual([]);
    expect(await docOpen(c.as('achats'), 'in', '2025-06-15')).toEqual([]);
    expect(await docOpen(c.as('worker'), 'in', '2025-06-15')).toEqual([]);
    const other = await fresh();
    expect(await docOpen(other.as('owner'), 'in', '2025-06-15', [OPEN, INV1, INV2, INV3, INV4])).toEqual([]);
  });

  it('bad direction -> invalid_event; NULL date -> invalid_date', async () => {
    await expect(t.asUser(c.as('ventes'), (q) => q(`SELECT * FROM app.document_open('both', NULL, '2025-01-01')`))).rejects.toThrow('invalid_event');
    await expect(t.asUser(c.as('ventes'), (q) => q(`SELECT * FROM app.document_open('in', NULL, NULL)`))).rejects.toThrow('invalid_date');
  });
});

describe('app.document_open: payables', () => {
  it('bill 120000, supplier credit note 20000, payment 50000 -> open 50000 partial, 14 days late; equals payables_aging', async () => {
    const c = await fresh();
    const admin = c.as('admin');
    const propose = (kind: string, header: object, lines: object[]) =>
      val<string>(admin, `SELECT app.propose_supplier_invoice($1, 'test/f.jpg', NULL, $2::jsonb, $3::jsonb, $4::app.payable_kind)::text AS v`, [
        randomUUID(),
        JSON.stringify(header),
        JSON.stringify(lines),
        kind,
      ]);
    const bill = await propose(
      'invoice',
      { supplier_id: c.p.supplier, supplier_ref: 'F-1', invoice_date: '2025-05-02', due_date: '2025-06-01', total_centimes: 120000, vat_centimes: 20000 },
      [{ description: 'Sous-traitance', line_total_centimes: 120000, vat_centimes: 20000, vat_rate_bp: 2000 }],
    );
    await t.asUser(admin, (q) => q('SELECT app.confirm_supplier_invoice($1)', [bill]));
    const scn = await propose(
      'credit_note',
      { supplier_id: c.p.supplier, supplier_ref: 'AV-1', invoice_date: '2025-05-10', total_centimes: 20000, vat_centimes: 0, corrects_id: bill },
      [{ description: 'Remise', line_total_centimes: 20000, vat_centimes: 0 }],
    );
    await t.asUser(admin, (q) => q('SELECT app.confirm_supplier_invoice($1)', [scn]));
    await val<string>(
      admin,
      `SELECT app.record_supplier_payment_once(gen_random_uuid(), $1, 'transfer', 50000, '2025-05-20', '{}'::jsonb, NULL, $2::jsonb)::text AS v`,
      [c.p.supplier, JSON.stringify([{ document_id: bill, amount_centimes: 50000 }])],
    );
    const rows = await docOpen(c.as('achats'), 'out', '2025-06-15');
    expect(rows).toEqual([
      { id: bill, partner: c.p.supplier, open: 50000, credit: 0, credited: 20000, paid: 50000, pending: 0, state: 'partial', overdue: 14 },
    ]);
    for (const d of ['2025-05-05', '2025-05-15', '2025-06-15']) await sameAsAging(c.as('finance'), 'out', d);
    // ventes has neither supplier_payments.view nor purchases.view.
    expect(await docOpen(c.as('ventes'), 'out', '2025-06-15')).toEqual([]);
  });
});

describe('create_invoice_once / create_invoice_from_delivery_notes_once', () => {
  let c: InvoicingCo;
  const lines = () => [chairLine(c, 1, 50000)];
  const create = (who: UserCtx, ev: string, l: object[], due: string | null = null) =>
    val<string>(who, 'SELECT app.create_invoice_once($1, $2, $3::jsonb, NULL, $4::date, NULL)::text AS v', [ev, c.p.customer, JSON.stringify(l), due]);
  const count = async () =>
    (await t.asAdmin((q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM invoices WHERE company_id = $1 AND kind = 'invoice'`, [c.co.companyId])))[0]!.n;

  beforeAll(async () => {
    c = await fresh();
  });

  it('same event + same content -> the same draft, one row; other content -> invalid_event, nothing written', async () => {
    const before = await count();
    const ev = randomUUID();
    const a = await create(c.as('ventes'), ev, lines());
    expect(await create(c.as('ventes'), ev, lines())).toBe(a);
    // Key order inside a line does not matter (jsonb).
    expect(await create(c.as('ventes'), ev, [{ vat_rate_bp: 2000, unit_price_centimes: 50000, qty: 1, item_id: c.chair }])).toBe(a);
    await expect(create(c.as('ventes'), ev, [chairLine(c, 2, 50000)])).rejects.toThrow('invalid_event');
    await expect(create(c.as('ventes'), ev, lines(), '2099-01-01')).rejects.toThrow('invalid_event');
    expect(await count()).toBe(before + 1);
    const tot = await t.asAdmin((q) => q<{ ttc: string }>('SELECT ttc_centimes::text AS ttc FROM invoices WHERE id = $1', [a]));
    expect(Number(tot[0]!.ttc)).toBe(50000);
  });

  it('an event used for a payment -> invalid_event; no sales.manage (checker, finance) -> forbidden_role before the event', async () => {
    const ev = randomUUID();
    await val<string>(c.as('office'), `SELECT app.record_customer_payment_once($1, $2, 'transfer', 100, '2025-01-02', '{}'::jsonb, NULL, '[]'::jsonb)::text AS v`, [
      ev,
      c.p.customer,
    ]);
    await expect(create(c.as('ventes'), ev, lines())).rejects.toThrow('invalid_event');
    await expect(create(c.as('checker'), randomUUID(), lines())).rejects.toThrow('forbidden_role');
    await expect(create(c.as('finance'), randomUUID(), lines())).rejects.toThrow('forbidden_role');
    await expect(create(c.as('ventes'), null as unknown as string, lines())).rejects.toThrow('invalid_event');
  });

  it("another company: its own event space; A's customer -> not_found, nothing written", async () => {
    const other = await fresh();
    const before = await count();
    await expect(
      val<string>(other.as('ventes'), 'SELECT app.create_invoice_once($1, $2, $3::jsonb, NULL, NULL, NULL)::text AS v', [
        randomUUID(),
        c.p.customer,
        JSON.stringify([serviceLine(1000)]),
      ]),
    ).rejects.toThrow('not_found');
    expect(await count()).toBe(before);
  });

  it('from delivery notes: same set in another order -> same invoice; other date -> invalid_event; a new event on the same notes -> document_linked', async () => {
    const order = await val<string>(c.as('ventes'), 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [
      c.p.customer,
      JSON.stringify([chairLine(c, 2, 40000)]),
    ]);
    const dn = async () => {
      const id = await val<string>(c.as('ventes'), 'SELECT app.create_delivery_note($1, $2::jsonb, $3, NULL, $4)::text AS v', [
        c.p.customer,
        JSON.stringify([{ item_id: c.chair, qty: 1 }]),
        order,
        c.cat.warehouse,
      ]);
      await t.asUser(c.as('ventes'), (q) => q('SELECT app.post_delivery_note($1)', [id]));
      return id;
    };
    const d1 = await dn();
    const d2 = await dn();
    const fromDn = (ev: string, ids: string[], date: string | null = null) =>
      val<string>(c.as('ventes'), 'SELECT app.create_invoice_from_delivery_notes_once($1, $2::uuid[], $3::date)::text AS v', [ev, ids, date]);
    const ev = randomUUID();
    const a = await fromDn(ev, [d1, d2]);
    expect(await fromDn(ev, [d2, d1])).toBe(a);
    await expect(fromDn(ev, [d1, d2], '2025-01-01')).rejects.toThrow('invalid_event');
    const ttc = await t.asAdmin((q) => q<{ ttc: string }>('SELECT ttc_centimes::text AS ttc FROM invoices WHERE id = $1', [a]));
    expect(Number(ttc[0]!.ttc)).toBe(80000);
    await expect(fromDn(randomUUID(), [d1])).rejects.toThrow('document_linked');
    const n = await t.asAdmin((q) =>
      q<{ n: number }>(`SELECT count(DISTINCT il.invoice_id)::int AS n FROM invoice_lines il JOIN delivery_note_lines dl ON dl.id = il.delivery_note_line_id WHERE dl.delivery_note_id = ANY ($1::uuid[])`, [[d1, d2]]),
    );
    expect(n[0]!.n).toBe(1);
  });
});

describe('allocate_payment_once / release_allocation_once', () => {
  let c: InvoicingCo;
  let inv = '';
  let pay = '';
  let today = ''; // the database's day (app.today()), read in beforeAll: never the machine clock
  const allocate = (who: UserCtx, ev: string, dir: string, payment: string, doc: string, amount: number) =>
    val<string>(who, 'SELECT app.allocate_payment_once($1, $2, $3, $4, $5)::text AS v', [ev, dir, payment, doc, amount]);
  const release = (who: UserCtx, ev: string, dir: string, alloc: string) =>
    val<string>(who, 'SELECT app.release_allocation_once($1, $2, $3)::text AS v', [ev, dir, alloc]);
  const open = async () => (await docOpen(c.as('finance'), 'in', today, [inv]))[0]!;
  const allocs = async () =>
    (await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM payment_allocations WHERE payment_id = $1 AND released_at IS NULL', [pay])))[0]!.n;

  beforeAll(async () => {
    today = await dbTodayAwayFromMidnight(t);
    c = await fresh();
    inv = await invoice(c, [serviceLine(100000)], today, today, true);
    pay = await payIn(c, 'transfer', 70000, today, []);
  });

  it('allocate 300.01 MAD (30001 centimes) -> exactly that off the open amount; replay -> same allocation; other amount -> invalid_event', async () => {
    const ev = randomUUID();
    const a = await allocate(c.as('ventes'), ev, 'in', pay, inv, 30001);
    expect(await allocate(c.as('ventes'), ev, 'in', pay, inv, 30001)).toBe(a);
    await expect(allocate(c.as('ventes'), ev, 'in', pay, inv, 30002)).rejects.toThrow('invalid_event');
    expect(await allocs()).toBe(1);
    expect(await open()).toMatchObject({ open: 69999, paid: 30001, state: 'partial' });
  });

  it('over the payment free amount -> over_allocated; another direction -> not_found; no supplier_payments.record -> forbidden_role', async () => {
    await expect(allocate(c.as('ventes'), randomUUID(), 'in', pay, inv, 40000)).rejects.toThrow('over_allocated');
    await expect(allocate(c.as('finance'), randomUUID(), 'out', pay, inv, 1)).rejects.toThrow('not_found');
    await expect(allocate(c.as('ventes'), randomUUID(), 'out', pay, inv, 1)).rejects.toThrow('forbidden_role');
    await expect(allocate(c.as('checker'), randomUUID(), 'in', pay, inv, 1)).rejects.toThrow('forbidden_role');
    await expect(allocate(c.as('ventes'), randomUUID(), 'sideways', pay, inv, 1)).rejects.toThrow('invalid_event');
    const other = await fresh();
    await expect(allocate(other.as('owner'), randomUUID(), 'in', pay, inv, 1)).rejects.toThrow('not_found');
    expect(await allocs()).toBe(1);
  });

  it('release: replay -> same id; a second release with another event -> already_decided; the invoice is owed again in full', async () => {
    const a = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM payment_allocations WHERE payment_id = $1 AND released_at IS NULL', [pay])))[0]!.id;
    await expect(release(c.as('finance'), randomUUID(), 'out', a)).rejects.toThrow('not_found');
    const ev = randomUUID();
    expect(await release(c.as('ventes'), ev, 'in', a)).toBe(a);
    expect(await release(c.as('ventes'), ev, 'in', a)).toBe(a);
    await expect(release(c.as('ventes'), randomUUID(), 'in', a)).rejects.toThrow('already_decided');
    await expect(release(c.as('ventes'), ev, 'in', randomUUID())).rejects.toThrow('invalid_event');
    expect(await allocs()).toBe(0);
    expect(await open()).toMatchObject({ open: 100000, paid: 0, state: 'not_paid' });
    const other = await fresh();
    await expect(release(other.as('owner'), randomUUID(), 'in', a)).rejects.toThrow('not_found');
  });

  // The steps the credit note's "Enregistrer un paiement" window gives (web/src/apps/ventes/credit-payment.tsx), as the
  // person does them: undo the matching, then "Affecter" the amount its window proposes (the smaller of what the
  // invoice owes and what is left of the payment). Prices with VAT; invoice 3 x 40000 = 120000 paid by one transfer.
  it.each([
    { credited: 1, credit: 40000, owes: 80000, says: 'part of the invoice: what it still owes is given back first' },
    { credited: 3, credit: 120000, owes: 0, says: 'the whole invoice: it owes nothing, all goes to the other one' },
  ])('a credit left by a credit note pays another invoice of the customer ($says)', async ({ credited, credit, owes }) => {
    const one = async (id: string) => (await docOpen(c.as('finance'), 'in', today, [id]))[0]!;
    const old = await invoice(c, [serviceLine(40000, 'Pose', { qty: 3 })], today, today);
    const next = await invoice(c, [serviceLine(150000)], today, today);
    const paid = await payIn(c, 'transfer', 120000, today, [{ document_id: old, amount_centimes: 120000 }]);
    await creditNote(c, old, credited, today);
    expect(await one(old)).toMatchObject({ open: 0, credit, state: 'paid' });
    // the credit sits in the matching: nothing of the payment is free before it is undone
    await expect(allocate(c.as('ventes'), randomUUID(), 'in', paid, next, 1)).rejects.toThrow('over_allocated');

    const matching = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM payment_allocations WHERE payment_id = $1 AND released_at IS NULL', [paid])))[0]!.id;
    await release(c.as('ventes'), randomUUID(), 'in', matching);
    expect(await one(old)).toMatchObject({ open: owes, credit: 0 });
    if (owes > 0) await allocate(c.as('ventes'), randomUUID(), 'in', paid, old, owes);
    await allocate(c.as('ventes'), randomUUID(), 'in', paid, next, credit);

    expect(await one(old)).toMatchObject({ open: 0, credit: 0, state: 'paid' });
    expect(await one(next)).toMatchObject({ open: 150000 - credit, paid: credit, credit: 0, state: 'partial' });
  });
});
