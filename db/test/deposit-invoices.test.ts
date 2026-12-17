// 1568 (REVIEW STOP: money): deposit invoices (facture d'acompte) and their deduction on the later invoices of the order.
// Design: deposit-invoice-design.md (lead, 2026-12-17), "A: database". Companies with prices INCLUDING VAT
// (seedInvoicing), ledger on. Every figure is worked out by hand below. Test values only.
//
// VAT per rate on a TTC amount T at rate r (basis points): VAT = round(T x r / (10000 + r)), HT = T - VAT.
//   20 %:  360 000 -> 60 000 / 300 000;  200 000 -> 33 333 / 166 667;  600 000 -> 100 000 / 500 000;
//          400 000 -> 66 667 / 333 333;  800 000 -> 133 333 / 666 667; 1 200 000 -> 200 000 / 1 000 000.
//   10 %:  100 000 -> 9 091 / 90 909;    300 000 -> 27 273 / 272 727;  400 000 -> 36 364 / 363 636.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, expectLedgerClean, ledgerOn, type TestDb, type UserCtx } from '../src/testing.js';
import { addZeroRateEvidence, approveInvoiceText, postInvoice, seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
let C: InvoicingCo; // main company: VAT regime encaissement (default), ledger on
let D: InvoicingCo; // VAT regime débit, ledger on
let X: InvoicingCo; // another company (isolation)

interface Money {
  ht: number;
  vat: number;
  ttc: number;
}
interface LineRow extends Money {
  rate: number;
  description: string;
  deducts: string | null;
}

async function val<T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(who, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}
const admin = <T extends object>(sql: string, params: unknown[] = []): Promise<T[]> => t.asAdmin((q) => q<T>(sql, params));
const office = (c: InvoicingCo = C): UserCtx => c.as('office');
const owner = (c: InvoicingCo = C): UserCtx => c.as('owner');

let iceSeq = 500;
/** A customer that may be invoiced (legal details approved), so each case has its own balances. */
async function newCustomer(c: InvoicingCo, name: string): Promise<string> {
  const ice = String(++iceSeq).padStart(15, '0');
  return t.asAdmin(async (q) => {
    const id = (
      await q<{ id: string }>(
        `INSERT INTO customers (company_id, name, photo_path, legal_name, ice, city, address, payment_terms_days, legal_rev, created_by)
         VALUES ($1, $2, 'test/partner.jpg', $3, $4, 'Casablanca', '3 rue Test', 30, 1, $5) RETURNING id::text AS id`,
        [c.co.companyId, name, `${name} SARL`, ice, c.co.userIds.owner],
      )
    )[0]!.id;
    await q(
      `INSERT INTO text_checks (company_id, subject_type, subject_id, subject_rev, snapshot, status, requested_by, decided_by, decided_at)
       VALUES ($1, 'customer', $2, 1, '{}'::jsonb, 'approved', $3, $4, now())`,
      [c.co.companyId, id, c.co.userIds.owner, c.co.userIds.checker],
    );
    return id;
  });
}

interface Order {
  id: string;
  customer: string;
  lines: string[];
}
/** An open order of service lines (TTC unit prices). */
async function order(c: InvoicingCo, customer: string, lines: { rate: number; price: number; qty?: number }[]): Promise<Order> {
  const id = await val<string>(owner(c), 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [
    customer,
    JSON.stringify(lines.map((l) => ({ description: `Prestation ${l.rate}`, qty: l.qty ?? 1, unit_price_centimes: l.price, vat_rate_bp: l.rate }))),
  ]);
  const rows = await admin<{ id: string }>('SELECT id::text FROM sales_order_lines WHERE sales_order_id = $1 ORDER BY position', [id]);
  return { id, customer, lines: rows.map((r) => r.id) };
}

const deposit = (
  c: InvoicingCo,
  o: Order,
  mode: 'percent' | 'amount',
  value: number,
  event: string = randomUUID(),
  who: UserCtx = office(c),
): Promise<string> =>
  val<string>(who, 'SELECT app.create_deposit_invoice_once($1, $2, $3, $4, $5, NULL)::text AS v', [
    event,
    o.id,
    mode,
    mode === 'percent' ? value : null,
    mode === 'amount' ? value : null,
  ]);

/** Draft invoice of the order: one line per (order line index, qty). */
const finalInvoice = (c: InvoicingCo, o: Order, picks: { line: number; qty: number; price: number; rate: number }[]): Promise<string> =>
  val<string>(office(c), 'SELECT app.create_invoice($1, $2::jsonb, NULL, NULL, $3)::text AS v', [
    o.customer,
    JSON.stringify(picks.map((p) => ({ description: `Prestation ${p.rate}`, qty: p.qty, unit_price_centimes: p.price, vat_rate_bp: p.rate, sales_order_line_id: o.lines[p.line] }))),
    o.id,
  ]);

/** Zero-rate evidence (when needed), Checker approval, then post. Returns the invoice number. */
async function approveAndPost(c: InvoicingCo, invoice: string): Promise<number> {
  await addZeroRateEvidence(t, office(c), invoice);
  await approveInvoiceText(t, c, invoice);
  return postInvoice(t, office(c), invoice);
}

const header = async (invoice: string): Promise<Money & { is_deposit: boolean; status: string; kind: string; number: number | null }> =>
  (
    await admin<Money & { is_deposit: boolean; status: string; kind: string; number: number | null }>(
      `SELECT ht_centimes::int AS ht, vat_centimes::int AS vat, ttc_centimes::int AS ttc, is_deposit, status::text, kind::text, number
         FROM invoices WHERE id = $1`,
      [invoice],
    )
  )[0]!;
const lines = (invoice: string): Promise<LineRow[]> =>
  admin<LineRow>(
    `SELECT vat_rate_bp AS rate, ht_centimes::int AS ht, vat_centimes::int AS vat, ttc_centimes::int AS ttc, description,
            deducts_invoice_id::text AS deducts
       FROM invoice_lines WHERE invoice_id = $1 ORDER BY position`,
    [invoice],
  );
const deductions = async (invoice: string): Promise<LineRow[]> => (await lines(invoice)).filter((l) => l.deducts !== null);
const totals = async (o: Order, c: InvoicingCo = C): Promise<{ order: number; deposits: number; available: number }> =>
  (
    await t.asUser(owner(c), (q) =>
      q<{ order: number; deposits: number; available: number }>(
        'SELECT order_ttc_centimes::int AS "order", deposits_ttc_centimes::int AS deposits, available_ttc_centimes::int AS available FROM app.order_deposit_totals($1)',
        [o.id],
      ),
    )
  )[0]!;
const creditNote = (c: InvoicingCo, invoice: string, picks: { line: string; qty: number }[]): Promise<string> =>
  val<string>(office(c), 'SELECT app.create_credit_note_once($1, $2, $3::jsonb, NULL)::text AS v', [
    randomUUID(),
    invoice,
    JSON.stringify(picks.map((p) => ({ invoice_line_id: p.line, qty: p.qty }))),
  ]);
const postCredit = (c: InvoicingCo, cn: string): Promise<unknown> => val(office(c), 'SELECT app.post_credit_note($1) AS v', [cn]);
const lineIds = async (invoice: string): Promise<string[]> =>
  (await admin<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1 ORDER BY position', [invoice])).map((r) => r.id);
/** Ledger balance (debit - credit) of the accounts starting with `prefix`, over the entries of these documents. */
async function booked(c: InvoicingCo, docs: string[], prefix: string): Promise<number> {
  const r = await admin<{ n: string }>(
    `SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0)::text AS n
       FROM ledger_lines l
       JOIN ledger_entries e ON e.id = l.entry_id
       JOIN ledger_accounts a ON a.id = l.account_id
      WHERE l.company_id = $1 AND e.source_type = 'invoice' AND e.source_id = ANY ($2::uuid[]) AND a.code LIKE $3`,
    [c.co.companyId, docs, `${prefix}%`],
  );
  return Number(r[0]!.n);
}
async function customerAdvances(c: InvoicingCo, customer: string): Promise<number> {
  const r = await admin<{ n: string }>(
    `SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0)::text AS n
       FROM ledger_lines l JOIN ledger_accounts a ON a.id = l.account_id
      WHERE l.company_id = $1 AND a.code = '4421' AND l.customer_id = $2`,
    [c.co.companyId, customer],
  );
  return Number(r[0]!.n);
}
async function salesChecksClean(c: InvoicingCo): Promise<void> {
  const rows = await t.asUser(owner(c), (q) =>
    q<{ code: string; diff: string }>('SELECT code, diff_centimes::text AS diff FROM app._ledger_checks_sales(NULL)'),
  );
  expect(rows.length).toBeGreaterThan(0);
  expect(rows.filter((r) => r.diff !== '0')).toEqual([]);
  const partners = await t.asUser(owner(c), (q) =>
    q<{ diff: string }>(`SELECT diff_centimes::text AS diff FROM app.ledger_checks_by_partner('customer', NULL)`),
  );
  expect(partners.filter((r) => r.diff !== '0')).toEqual([]);
  await expectLedgerClean(t, owner(c));
}

beforeAll(async () => {
  t = await createTestDb();
  C = await seedInvoicing(t, 'Atelier Acompte');
  D = await seedInvoicing(t, 'Atelier Acompte Debit');
  X = await seedInvoicing(t, 'Atelier Voisin Acompte');
  await ledgerOn(t, C.co.companyId);
  await ledgerOn(t, D.co.companyId);
  await t.asUser(owner(D), (q) => q('SELECT app.save_ledger_settings($1::jsonb)', [JSON.stringify({ vat_regime: 'debit' })]));
});
afterAll(async () => {
  await t?.db.close();
});

describe('deposit creation', () => {
  it('percent, one rate: 30 % of 12 000 DH TTC = 3 600 DH, one TTC line, draft, flagged, order cited', async () => {
    const cu = await newCustomer(C, 'Client Pourcent');
    const o = await order(C, cu, [{ rate: 2000, price: 400_000, qty: 3 }]);
    const dep = await deposit(C, o, 'percent', 3000);
    expect(await header(dep)).toMatchObject({ is_deposit: true, status: 'draft', kind: 'invoice', ht: 300_000, vat: 60_000, ttc: 360_000 });
    const l = await lines(dep);
    expect(l.map(({ rate, ht, vat, ttc, deducts }) => ({ rate, ht, vat, ttc, deducts }))).toEqual([
      { rate: 2000, ht: 300_000, vat: 60_000, ttc: 360_000, deducts: null },
    ]);
    expect(l[0]!.description).toMatch(/^Acompte de 30 % sur la commande BC-\d{4}-\d{4,} du \d{2}\/\d{2}\/\d{4} \(TVA 20 %\)$/);
    const inv = (await admin<{ incl: boolean; rounding: string; order: string; customer: string }>(
      'SELECT prices_include_vat AS incl, vat_rounding AS rounding, sales_order_id::text AS "order", customer_id::text AS customer FROM invoices WHERE id = $1',
      [dep],
    ))[0]!;
    expect(inv).toEqual({ incl: true, rounding: 'rate', order: o.id, customer: cu });
    expect(await totals(o)).toEqual({ order: 1_200_000, deposits: 360_000, available: 0 }); // a draft deducts nothing yet
  });

  it('amount, three rates: 3 333,33 DH split pro rata to the order TTC per rate, parts sum exactly (largest remainder)', async () => {
    const cu = await newCustomer(C, 'Client Trois Taux');
    // TTC 6 000 (20 %) + 3 000 (10 %) + 1 000 (0 %) = 10 000 DH. 333 333 x 0.6 / 0.3 / 0.1 = 199 999.8 / 99 999.9 / 33 333.3:
    // floors 199 999 + 99 999 + 33 333 = 333 331, the 2 spare centimes go to the largest remainders (0.9 -> 10 %, 0.8 -> 20 %).
    const o = await order(C, cu, [{ rate: 2000, price: 600_000 }, { rate: 1000, price: 300_000 }, { rate: 0, price: 100_000 }]);
    const dep = await deposit(C, o, 'amount', 333_333);
    expect((await lines(dep)).map(({ rate, ht, vat, ttc }) => ({ rate, ht, vat, ttc }))).toEqual([
      { rate: 2000, ht: 166_667, vat: 33_333, ttc: 200_000 },
      { rate: 1000, ht: 90_909, vat: 9_091, ttc: 100_000 },
      { rate: 0, ht: 33_333, vat: 0, ttc: 33_333 },
    ]);
    expect(await header(dep)).toMatchObject({ ht: 290_909, vat: 42_424, ttc: 333_333 });
    expect((await lines(dep))[0]!.description).toMatch(/^Acompte sur la commande BC-\d{4}-\d{4,} du .* \(TVA 20 %\)$/);
    expect((await lines(dep))[2]!.description).toMatch(/\(TVA 0 %\)$/);
  });

  it('strictly under the order TTC: two deposits fine, one reaching the total refused, one centime under accepted', async () => {
    const cu = await newCustomer(C, 'Client Plafond');
    const o = await order(C, cu, [{ rate: 2000, price: 1_000_000 }]);
    await deposit(C, o, 'amount', 400_000);
    await expect(deposit(C, o, 'amount', 600_000)).rejects.toThrow('deposit_over_order');
    await deposit(C, o, 'amount', 599_999); // 999 999 < 1 000 000
    await expect(deposit(C, o, 'percent', 1)).rejects.toThrow('deposit_over_order'); // + 100 -> 1 000 099
    expect(await totals(o)).toEqual({ order: 1_000_000, deposits: 999_999, available: 0 });
    await expect(deposit(C, o, 'percent', 10_000)).rejects.toThrow('invalid_amount');
    await expect(deposit(C, o, 'amount', 0)).rejects.toThrow('invalid_amount');
    await expect(
      val(office(), `SELECT app.create_deposit_invoice_once($1, $2, 'percent', 1000, 5000, NULL) AS v`, [randomUUID(), o.id]),
    ).rejects.toThrow('invalid_event');
    await expect(
      val(office(), `SELECT app.create_deposit_invoice_once($1, $2, 'acompte', 1000, NULL, NULL) AS v`, [randomUUID(), o.id]),
    ).rejects.toThrow('invalid_event');
  });

  it('only on an open, unlocked order of the company (invalid_transition / not_found); sales.manage needed', async () => {
    const cu = await newCustomer(C, 'Client Etats');
    const closed = await order(C, cu, [{ rate: 2000, price: 100_000 }]);
    await t.asUser(owner(), (q) => q('SELECT app.close_sales_order($1)', [closed.id]));
    await expect(deposit(C, closed, 'percent', 1000)).rejects.toThrow('invalid_transition');
    const cancelled = await order(C, cu, [{ rate: 2000, price: 100_000 }]);
    await t.asUser(owner(), (q) => q('SELECT app.cancel_sales_order($1)', [cancelled.id]));
    await expect(deposit(C, cancelled, 'percent', 1000)).rejects.toThrow('invalid_transition');
    const locked = await order(C, cu, [{ rate: 2000, price: 100_000 }]);
    await t.asUser(owner(), (q) => q('SELECT app.lock_sales_order($1)', [locked.id]));
    await expect(deposit(C, locked, 'percent', 1000)).rejects.toThrow('invalid_transition');
    const open = await order(C, cu, [{ rate: 2000, price: 100_000 }]);
    await expect(deposit(X, open, 'percent', 1000)).rejects.toThrow('not_found'); // another company's order
    await expect(t.asUser(owner(X), (q) => q('SELECT * FROM app.order_deposit_totals($1)', [open.id]))).rejects.toThrow('not_found');
    await expect(deposit(C, open, 'percent', 1000, randomUUID(), C.as('worker'))).rejects.toThrow();
    expect((await admin<{ n: number }>('SELECT count(*)::int AS n FROM invoices WHERE sales_order_id = $1', [open.id]))[0]!.n).toBe(0);
  });

  it('replay: the same event and content give the same draft; the same event with other content -> invalid_event', async () => {
    const cu = await newCustomer(C, 'Client Rejeu');
    const o = await order(C, cu, [{ rate: 2000, price: 500_000 }]);
    const ev = randomUUID();
    const a = await deposit(C, o, 'percent', 2000, ev);
    const b = await deposit(C, o, 'percent', 2000, ev);
    expect(b).toBe(a);
    await expect(deposit(C, o, 'percent', 2500, ev)).rejects.toThrow('invalid_event');
    expect((await admin<{ n: number }>('SELECT count(*)::int AS n FROM invoices WHERE sales_order_id = $1', [o.id]))[0]!.n).toBe(1);
    const ce = await admin<{ kind: string; result: string }>(
      'SELECT kind, result_id::text AS result FROM client_events WHERE company_id = $1 AND client_event_id = $2',
      [C.co.companyId, ev],
    );
    expect(ce).toEqual([{ kind: 'deposit_invoice', result: a }]);
  });

  it("posting takes the next sales_invoice number; the deposit's lines cannot be rewritten", async () => {
    const cu = await newCustomer(C, 'Client Numero');
    const plain = await val<string>(office(), 'SELECT app.create_invoice($1, $2::jsonb, NULL, NULL)::text AS v', [
      cu,
      JSON.stringify([{ description: 'Pose', qty: 1, unit_price_centimes: 12_000, vat_rate_bp: 2000 }]),
    ]);
    const n = await approveAndPost(C, plain);
    const o = await order(C, cu, [{ rate: 2000, price: 500_000 }]);
    const dep = await deposit(C, o, 'percent', 2000);
    await expect(
      t.asUser(office(), (q) =>
        q("SELECT app.update_invoice_draft($1, '{}', $2::jsonb, NULL)", [dep, JSON.stringify([{ description: 'x', qty: 1, unit_price_centimes: 1, vat_rate_bp: 2000 }])]),
      ),
    ).rejects.toThrow('document_linked');
    expect(await approveAndPost(C, dep)).toBe(n + 1);
    const h = (await admin<{ y: number; dn: string }>('SELECT year AS y, display_number AS dn FROM invoices WHERE id = $1', [dep]))[0]!;
    const p = (await admin<{ y: number; dn: string }>('SELECT year AS y, display_number AS dn FROM invoices WHERE id = $1', [plain]))[0]!;
    expect(h.y).toBe(p.y);
    expect(h.dn).not.toBe(p.dn);
    expect(h.dn.slice(0, 3)).toBe(p.dn.slice(0, 3)); // same series and prefix as any invoice
  });
});

describe('deduction on the final invoice', () => {
  it('three rates: the final invoice nets the deposit exactly per rate (deduction = the deposit lines negated)', async () => {
    const cu = await newCustomer(C, 'Client Final Trois');
    const o = await order(C, cu, [{ rate: 2000, price: 600_000 }, { rate: 1000, price: 300_000 }, { rate: 0, price: 100_000 }]);
    const dep = await deposit(C, o, 'amount', 333_333);
    await approveAndPost(C, dep);
    expect(await totals(o)).toEqual({ order: 1_000_000, deposits: 333_333, available: 333_333 });
    const fin = await finalInvoice(C, o, [
      { line: 0, qty: 1, price: 600_000, rate: 2000 },
      { line: 1, qty: 1, price: 300_000, rate: 1000 },
      { line: 2, qty: 1, price: 100_000, rate: 0 },
    ]);
    expect((await deductions(fin)).map(({ rate, ht, vat, ttc, deducts }) => ({ rate, ht, vat, ttc, deducts }))).toEqual([
      { rate: 2000, ht: -166_667, vat: -33_333, ttc: -200_000, deducts: dep },
      { rate: 1000, ht: -90_909, vat: -9_091, ttc: -100_000, deducts: dep },
      { rate: 0, ht: -33_333, vat: 0, ttc: -33_333, deducts: dep },
    ]);
    // Order: 20 % 600 000 = 500 000 + 100 000; 10 % 300 000 = 272 727 + 27 273; 0 % 100 000. HT 872 727, VAT 127 273.
    expect(await header(fin)).toMatchObject({ ht: 872_727 - 290_909, vat: 127_273 - 42_424, ttc: 1_000_000 - 333_333 });
    const perRate = await admin<{ rate: number; ht: number; vat: number; ttc: number }>(
      `SELECT vat_rate_bp AS rate, sum(ht_centimes)::int AS ht, sum(vat_centimes)::int AS vat, sum(ttc_centimes)::int AS ttc
         FROM invoice_lines WHERE invoice_id = $1 GROUP BY 1 ORDER BY 1 DESC`,
      [fin],
    );
    expect(perRate).toEqual([
      { rate: 2000, ht: 333_333, vat: 66_667, ttc: 400_000 },
      { rate: 1000, ht: 181_818, vat: 18_182, ttc: 200_000 },
      { rate: 0, ht: 66_667, vat: 0, ttc: 66_667 },
    ]);
    expect((await deductions(fin))[0]!.description).toMatch(/^Acompte .+ du \d{2}\/\d{2}\/\d{4} \(TVA 20 %\)$/);
    await approveAndPost(C, fin);
    expect(await totals(o)).toEqual({ order: 1_000_000, deposits: 333_333, available: 0 });
    // Revenue once (full order HT), customer advances back to zero, VAT booked = order VAT.
    expect(await booked(C, [dep, fin], '7')).toBe(-872_727);
    expect(await customerAdvances(C, cu)).toBe(0);
    expect(await booked(C, [dep, fin], '4455')).toBe(-127_273);
    expect(await booked(C, [dep, fin], '3421')).toBe(1_000_000);
    await salesChecksClean(C);
  });

  it('partial invoices: the first takes part of the deposit (re-split), the next takes the exact rest', async () => {
    const cu = await newCustomer(C, 'Client Partiel');
    const o = await order(C, cu, [{ rate: 2000, price: 400_000, qty: 3 }]); // 1 200 000 = 1 000 000 HT + 200 000 VAT
    const dep = await deposit(C, o, 'percent', 5000); // 600 000 = 500 000 + 100 000
    await approveAndPost(C, dep);
    const a = await finalInvoice(C, o, [{ line: 0, qty: 1, price: 400_000, rate: 2000 }]);
    expect((await deductions(a)).map(({ ht, vat, ttc }) => ({ ht, vat, ttc }))).toEqual([{ ht: -333_333, vat: -66_667, ttc: -400_000 }]);
    expect(await header(a)).toMatchObject({ ht: 0, vat: 0, ttc: 0 });
    await approveAndPost(C, a);
    expect((await totals(o)).available).toBe(200_000);
    const b = await finalInvoice(C, o, [{ line: 0, qty: 2, price: 400_000, rate: 2000 }]);
    // What is left: 500 000 - 333 333 = 166 667 HT, 100 000 - 66 667 = 33 333 VAT (not re-rounded from 200 000).
    expect((await deductions(b)).map(({ ht, vat, ttc }) => ({ ht, vat, ttc }))).toEqual([{ ht: -166_667, vat: -33_333, ttc: -200_000 }]);
    expect(await header(b)).toMatchObject({ ht: 666_667 - 166_667, vat: 133_333 - 33_333, ttc: 600_000 });
    await approveAndPost(C, b);
    expect((await totals(o)).available).toBe(0);
    expect(await booked(C, [dep, a, b], '7')).toBe(-1_000_000);
    expect(await customerAdvances(C, cu)).toBe(0);
    expect(await booked(C, [dep, a, b], '4455')).toBe(-200_000);
    await salesChecksClean(C);
  });

  it('a draft reserves the deposit; a stale draft cannot post (deposit_changed) until saved again', async () => {
    const cu = await newCustomer(C, 'Client Brouillon');
    const o = await order(C, cu, [{ rate: 2000, price: 300_000, qty: 2 }]);
    const dep = await deposit(C, o, 'amount', 120_000); // 100 000 + 20 000
    const early = await finalInvoice(C, o, [{ line: 0, qty: 1, price: 300_000, rate: 2000 }]); // deposit still a draft
    expect(await deductions(early)).toEqual([]);
    await approveAndPost(C, dep);
    await approveInvoiceText(t, C, early);
    await expect(postInvoice(t, office(), early)).rejects.toThrow('deposit_changed');
    const rev = (await admin<{ r: number }>('SELECT text_rev AS r FROM invoices WHERE id = $1', [early]))[0]!.r;
    await t.asUser(office(), (q) => q("SELECT app.update_invoice_draft($1, '{}', NULL, NULL)", [early]));
    expect((await deductions(early)).map((l) => l.ttc)).toEqual([-120_000]);
    expect((await admin<{ r: number }>('SELECT text_rev AS r FROM invoices WHERE id = $1', [early]))[0]!.r).toBe(rev + 1);
    // A second draft finds nothing left while the first holds it; cancelling the first frees it.
    const second = await finalInvoice(C, o, [{ line: 0, qty: 1, price: 300_000, rate: 2000 }]);
    expect(await deductions(second)).toEqual([]);
    await t.asUser(office(), (q) => q('SELECT app.cancel_draft_invoice($1)', [early]));
    await approveInvoiceText(t, C, second);
    await expect(postInvoice(t, office(), second)).rejects.toThrow('deposit_changed');
    await t.asUser(office(), (q) => q("SELECT app.update_invoice_draft($1, '{}', NULL, NULL)", [second]));
    expect((await deductions(second)).map((l) => l.ttc)).toEqual([-120_000]);
    await approveAndPost(C, second);
    expect(await header(second)).toMatchObject({ ttc: 180_000, status: 'posted' });
  });

  it('an invoice made from delivery notes deducts the deposit too', async () => {
    const cu = await newCustomer(C, 'Client Livraison');
    await t.asUser(owner(), (q) => q(`SELECT app.post_stock_movement($1, $2, NULL, 'opening', 10, 1900000, 'test', NULL)`, [C.chair, C.cat.warehouse]));
    const id = await val<string>(owner(), 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [
      cu,
      JSON.stringify([{ item_id: C.chair, qty: 2, unit_price_centimes: 240_000, vat_rate_bp: 2000 }]),
    ]);
    const ol = (await admin<{ id: string }>('SELECT id::text FROM sales_order_lines WHERE sales_order_id = $1', [id]))[0]!.id;
    const dep = await deposit(C, { id, customer: cu, lines: [ol] }, 'percent', 2500); // 120 000 = 100 000 + 20 000
    await approveAndPost(C, dep);
    const dn = await val<string>(C.as('ventes'), 'SELECT app.create_delivery_note($1, $2::jsonb, $3, NULL, $4)::text AS v', [
      cu,
      JSON.stringify([{ item_id: C.chair, qty: 2, sales_order_line_id: ol }]),
      id,
      C.cat.warehouse,
    ]);
    await t.asUser(C.as('ventes'), (q) => q('SELECT app.post_delivery_note($1)', [dn]));
    const inv = await val<string>(office(), 'SELECT app.create_invoice_from_delivery_notes($1::uuid[], NULL)::text AS v', [[dn]]);
    expect((await deductions(inv)).map(({ ht, vat, ttc, deducts }) => ({ ht, vat, ttc, deducts }))).toEqual([
      { ht: -100_000, vat: -20_000, ttc: -120_000, deducts: dep },
    ]);
    expect(await header(inv)).toMatchObject({ ht: 300_000, vat: 60_000, ttc: 360_000 });
    await approveAndPost(C, inv);
    expect(await customerAdvances(C, cu)).toBe(0);
  });
});

describe('credit notes and order cancel', () => {
  it('a live deposit blocks the order cancel; credited in full, the order may be cancelled', async () => {
    const cu = await newCustomer(C, 'Client Annulation');
    const o = await order(C, cu, [{ rate: 2000, price: 500_000 }]);
    const dep = await deposit(C, o, 'amount', 120_000);
    await expect(t.asUser(owner(), (q) => q('SELECT app.cancel_sales_order($1)', [o.id]))).rejects.toThrow('document_linked');
    await approveAndPost(C, dep);
    await expect(t.asUser(owner(), (q) => q('SELECT app.cancel_sales_order($1)', [o.id]))).rejects.toThrow('document_linked');
    const [line] = await lineIds(dep);
    const half = await creditNote(C, dep, [{ line: line!, qty: 0.5 }]);
    expect(await header(half)).toMatchObject({ ttc: 60_000, vat: 10_000, ht: 50_000 });
    await postCredit(C, half);
    await expect(t.asUser(owner(), (q) => q('SELECT app.cancel_sales_order($1)', [o.id]))).rejects.toThrow('document_linked');
    const rest = await creditNote(C, dep, [{ line: line!, qty: 0.5 }]);
    expect(await header(rest)).toMatchObject({ ttc: 60_000, vat: 10_000, ht: 50_000 });
    await postCredit(C, rest);
    expect(await totals(o)).toEqual({ order: 500_000, deposits: 0, available: 0 });
    await t.asUser(owner(), (q) => q('SELECT app.cancel_sales_order($1)', [o.id]));
    expect((await admin<{ s: string }>('SELECT status::text AS s FROM sales_orders WHERE id = $1', [o.id]))[0]!.s).toBe('cancelled');
    expect(await customerAdvances(C, cu)).toBe(0);
    await salesChecksClean(C);
  });

  it('credit notes on the final invoice: net ceiling, deduction credited whole, the deposit opens again', async () => {
    const cu = await newCustomer(C, 'Client Avoir Final');
    const o = await order(C, cu, [{ rate: 2000, price: 300_000, qty: 2 }]); // 600 000
    const dep = await deposit(C, o, 'amount', 240_000); // 200 000 + 40 000
    await approveAndPost(C, dep);
    const fin = await finalInvoice(C, o, [{ line: 0, qty: 2, price: 300_000, rate: 2000 }]);
    await approveAndPost(C, fin); // 600 000 - 240 000 = 360 000
    const [goods, ded] = await lineIds(fin);
    const [depLine] = await lineIds(dep);
    // The deposit is all deducted: nothing of it can be credited.
    await expect(creditNote(C, dep, [{ line: depLine!, qty: 1 }])).rejects.toThrow('over_credit');
    // The goods alone (600 000) pass the invoice's net 360 000; the deduction alone is negative; a part of it is refused.
    await expect(creditNote(C, fin, [{ line: goods!, qty: 2 }])).rejects.toThrow('over_credit');
    await expect(creditNote(C, fin, [{ line: ded!, qty: 1 }])).rejects.toThrow('over_credit');
    await expect(creditNote(C, fin, [{ line: goods!, qty: 2 }, { line: ded!, qty: 0.5 }])).rejects.toThrow('invalid_quantity');
    // A part of the goods alone is fine (within the net).
    const part = await creditNote(C, fin, [{ line: goods!, qty: 1 }]);
    expect(await header(part)).toMatchObject({ ttc: 300_000, vat: 50_000, ht: 250_000 });
    await t.asUser(office(), (q) => q('SELECT app.cancel_draft_invoice($1)', [part]));
    // Goods and deduction together: 360 000; posted, the deposit opens again.
    const full = await creditNote(C, fin, [{ line: goods!, qty: 2 }, { line: ded!, qty: 1 }]);
    expect(await header(full)).toMatchObject({ ht: 300_000, vat: 60_000, ttc: 360_000 });
    expect((await lines(full)).map(({ ttc, deducts }) => ({ ttc, deducts }))).toEqual([
      { ttc: 600_000, deducts: null },
      { ttc: -240_000, deducts: dep },
    ]);
    expect((await totals(o)).available).toBe(0); // a draft credit note does not open it
    await postCredit(C, full);
    expect((await totals(o)).available).toBe(240_000);
    expect(await customerAdvances(C, cu)).toBe(-200_000); // back on 4421
    // Now the deposit itself can be credited (it was not deducted any more).
    const back = await creditNote(C, dep, [{ line: depLine!, qty: 1 }]);
    expect(await header(back)).toMatchObject({ ht: 200_000, vat: 40_000, ttc: 240_000 });
    await postCredit(C, back);
    expect(await customerAdvances(C, cu)).toBe(0);
    expect(await booked(C, [dep, fin, full, back], '7')).toBe(0);
    expect(await booked(C, [dep, fin, full, back], '4455')).toBe(0);
    await salesChecksClean(C);
  });

  it('a credit note on the final invoice taken in two notes stays within the net', async () => {
    const cu = await newCustomer(C, 'Client Deux Avoirs');
    const o = await order(C, cu, [{ rate: 2000, price: 300_000, qty: 2 }]);
    const dep = await deposit(C, o, 'amount', 240_000);
    await approveAndPost(C, dep);
    const fin = await finalInvoice(C, o, [{ line: 0, qty: 2, price: 300_000, rate: 2000 }]);
    await approveAndPost(C, fin);
    const [goods] = await lineIds(fin);
    const one = await creditNote(C, fin, [{ line: goods!, qty: 1 }]); // 300 000 <= 360 000
    await expect(creditNote(C, fin, [{ line: goods!, qty: 1 }])).rejects.toThrow('over_credit'); // 600 000 > 360 000
    await postCredit(C, one);
    await salesChecksClean(C);
  });
});

describe('credit exposure', () => {
  it('a posted deposit is counted once: in the receivable, not again in the open order', async () => {
    const cu = await newCustomer(C, 'Client Encours');
    const o = await order(C, cu, [{ rate: 2000, price: 1_000_000 }]);
    type Exp = { open: number; orders: number; dni: number; exposure: number };
    const exp = async (): Promise<Exp> =>
      (
        await t.asUser(owner(), (q) =>
          q<Exp>(
            `SELECT invoices_open_centimes::int AS open, open_orders_centimes::int AS orders,
                    delivered_not_invoiced_centimes::int AS dni, exposure_centimes::int AS exposure
               FROM app.customer_exposure($1)`,
            [cu],
          ),
        )
      )[0]!;
    expect(await exp()).toEqual({ open: 0, orders: 1_000_000, dni: 0, exposure: 1_000_000 });
    const dep = await deposit(C, o, 'percent', 3000);
    expect(await exp()).toEqual({ open: 0, orders: 1_000_000, dni: 0, exposure: 1_000_000 }); // a draft: as before
    await approveAndPost(C, dep);
    expect(await exp()).toEqual({ open: 300_000, orders: 700_000, dni: 0, exposure: 1_000_000 });
    const fin = await finalInvoice(C, o, [{ line: 0, qty: 1, price: 1_000_000, rate: 2000 }]);
    await approveAndPost(C, fin);
    expect(await exp()).toEqual({ open: 1_000_000, orders: 0, dni: 0, exposure: 1_000_000 });
  });
});

describe('VAT return: the order VAT is declared once, in both regimes', () => {
  async function scenario(c: InvoicingCo, name: string): Promise<{ dep: string; fin: string; cu: string }> {
    const cu = await newCustomer(c, name);
    // 20 %: 600 000 = 500 000 + 100 000; 10 %: 400 000 = 363 636 + 36 364. VAT 136 364.
    const o = await order(c, cu, [{ rate: 2000, price: 600_000 }, { rate: 1000, price: 400_000 }]);
    const dep = await deposit(c, o, 'percent', 3000); // 300 000: 20 % 180 000 (30 000), 10 % 120 000 (10 909)
    expect((await lines(dep)).map(({ rate, vat, ttc }) => ({ rate, vat, ttc }))).toEqual([
      { rate: 2000, vat: 30_000, ttc: 180_000 },
      { rate: 1000, vat: 10_909, ttc: 120_000 },
    ]);
    await approveAndPost(c, dep);
    const fin = await finalInvoice(c, o, [
      { line: 0, qty: 1, price: 600_000, rate: 2000 },
      { line: 1, qty: 1, price: 400_000, rate: 1000 },
    ]);
    await approveAndPost(c, fin);
    // Paid in full: the deposit, then the rest.
    for (const [doc, amount] of [[dep, 300_000], [fin, 700_000]] as const) {
      await t.asUser(office(c), (q) =>
        q(
          `SELECT app.record_customer_payment($1, 'transfer'::app.payment_method, $2, app.today(), '{}'::jsonb, NULL, $3::jsonb, NULL, NULL)`,
          [cu, amount, JSON.stringify([{ document_id: doc, amount_centimes: amount }])],
        ),
      );
    }
    return { dep, fin, cu };
  }
  async function salesVat(c: InvoicingCo): Promise<{ rate: number; base: number; vat: number }[]> {
    return admin<{ rate: number; base: number; vat: number }>(
      `SELECT r_rate AS rate, sum(r_base)::int AS base, sum(r_vat)::int AS vat FROM app._ledger_vat_sales($1, app.today())
        WHERE r_line = 'sales' GROUP BY r_rate ORDER BY r_rate DESC`,
      [c.co.companyId],
    );
  }

  it('débit: deposit VAT in its month, the final invoice nets it; total = the order VAT per rate', async () => {
    const { dep, fin, cu } = await scenario(D, 'Client Debit');
    const vat = await salesVat(D);
    expect(vat.map(({ rate, vat }) => ({ rate, vat }))).toEqual([
      { rate: 2000, vat: 100_000 },
      { rate: 1000, vat: 36_364 },
    ]);
    expect(vat.map((r) => r.base)).toEqual([500_000, 363_636]);
    expect(await booked(D, [dep, fin], '7')).toBe(-863_636);
    expect(await customerAdvances(D, cu)).toBe(0);
    await salesChecksClean(D);
  });

  it('encaissement: VAT due as each document is paid; total = the order VAT per rate', async () => {
    const before = await salesVat(C);
    const { cu } = await scenario(C, 'Client Encaissement');
    const after = await salesVat(C);
    const delta = (rate: number): number =>
      (after.find((r) => r.rate === rate)?.vat ?? 0) - (before.find((r) => r.rate === rate)?.vat ?? 0);
    expect([delta(2000), delta(1000)]).toEqual([100_000, 36_364]);
    expect(await customerAdvances(C, cu)).toBe(0);
    await salesChecksClean(C);
  });
});

describe('unchanged without a deposit', () => {
  it('an order invoiced without a deposit: no deduction line, no flag, totals as before', async () => {
    const cu = await newCustomer(C, 'Client Sans Acompte');
    const o = await order(C, cu, [{ rate: 2000, price: 600_000 }]);
    const fin = await finalInvoice(C, o, [{ line: 0, qty: 1, price: 600_000, rate: 2000 }]);
    expect(await deductions(fin)).toEqual([]);
    expect(await header(fin)).toMatchObject({ is_deposit: false, ht: 500_000, vat: 100_000, ttc: 600_000 });
    await t.asUser(office(), (q) => q("SELECT app.update_invoice_draft($1, '{}', NULL, NULL)", [fin]));
    await approveAndPost(C, fin);
    expect(await totals(o)).toEqual({ order: 600_000, deposits: 0, available: 0 });
    await salesChecksClean(C);
  });
});
