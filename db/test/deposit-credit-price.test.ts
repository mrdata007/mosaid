// 1571 (REVIEW STOP: money): a credit note line on a deposit invoice carries a unit price that matches its own amount.
// Tryout bug (2026-12-18): an order at 20 % and 10 %, a 30 % deposit, a final invoice for part of the order, then
// "Avoir" on the deposit: the 20 % line read 1 x 1 800,00 (the deposit line's own unit price) while its amounts were
// HT 500 / TTC 600 (what was left of it). The totals were right; the line did not add up on screen or on the PDF.
// Rule checked here: on every credit-note line that corrects a deposit line, qty x unit price = the line's primary
// amount (a deposit is priced TTC: unit price x qty = line TTC), at every VAT rate; HT + VAT = TTC; the header is the sum
// of the lines; the customer advances account (4421) moves by the line HT, exactly as before. Test values only.
//
// VAT on a TTC amount T at rate r (bp): VAT = round(T x r / (10000 + r)), HT = T - VAT.
//   Order (the tryout's, x 100): 20 % 5 Planches x 120 000 = 600 000; 10 % 1 x 600 000. 30 % deposit = 360 000, split
//   180 000 (20 %) + 180 000 (10 %). 180 000 at 20 % -> 30 000 / 150 000; at 10 % -> 16 364 / 163 636.
//   A final invoice for 1 Planche (120 000 at 20 %) deducts 120 000 of the 20 % line: 60 000 left = 10 000 / 50 000.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, expectLedgerClean, ledgerOn, type TestDb, type UserCtx } from '../src/testing.js';
import { addZeroRateEvidence, approveInvoiceText, postInvoice, seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
let C: InvoicingCo; // prices including VAT, ledger on
let H: InvoicingCo; // prices before VAT, ledger on

interface NoteLine {
  rate: number;
  qty: number;
  unit: number;
  ht: number;
  vat: number;
  ttc: number;
  corrects: string;
}

async function val<T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(who, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}
const admin = <T extends object>(sql: string, params: unknown[] = []): Promise<T[]> => t.asAdmin((q) => q<T>(sql, params));
const office = (c: InvoicingCo): UserCtx => c.as('office');
const owner = (c: InvoicingCo): UserCtx => c.as('owner');

let iceSeq = 900;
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
async function order(c: InvoicingCo, customer: string, lines: { rate: number; price: number; qty?: number }[]): Promise<Order> {
  const id = await val<string>(owner(c), 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [
    customer,
    JSON.stringify(lines.map((l) => ({ description: `Planche ${l.rate}`, qty: l.qty ?? 1, unit_price_centimes: l.price, vat_rate_bp: l.rate }))),
  ]);
  const rows = await admin<{ id: string }>('SELECT id::text FROM sales_order_lines WHERE sales_order_id = $1 ORDER BY position', [id]);
  return { id, customer, lines: rows.map((r) => r.id) };
}
const deposit = (c: InvoicingCo, o: Order, percentBp: number): Promise<string> =>
  val<string>(office(c), 'SELECT app.create_deposit_invoice_once($1, $2, $3, $4, $5, NULL)::text AS v', [randomUUID(), o.id, 'percent', percentBp, null]);
const finalInvoice = (c: InvoicingCo, o: Order, picks: { line: number; qty: number; price: number; rate: number }[]): Promise<string> =>
  val<string>(office(c), 'SELECT app.create_invoice($1, $2::jsonb, NULL, NULL, $3)::text AS v', [
    o.customer,
    JSON.stringify(picks.map((p) => ({ description: `Planche ${p.rate}`, qty: p.qty, unit_price_centimes: p.price, vat_rate_bp: p.rate, sales_order_line_id: o.lines[p.line] }))),
    o.id,
  ]);
async function approveAndPost(c: InvoicingCo, invoice: string): Promise<void> {
  await addZeroRateEvidence(t, office(c), invoice);
  await approveInvoiceText(t, c, invoice);
  await postInvoice(t, office(c), invoice);
}
const creditNote = (c: InvoicingCo, invoice: string, picks: { line: string; qty: number }[]): Promise<string> =>
  val<string>(office(c), 'SELECT app.create_credit_note_once($1, $2, $3::jsonb, NULL)::text AS v', [
    randomUUID(),
    invoice,
    JSON.stringify(picks.map((p) => ({ invoice_line_id: p.line, qty: p.qty }))),
  ]);
const postCredit = (c: InvoicingCo, cn: string): Promise<unknown> => val(office(c), 'SELECT app.post_credit_note_once(gen_random_uuid(), $1) AS v', [cn]);
const lineIds = async (invoice: string): Promise<string[]> =>
  (await admin<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1 ORDER BY position', [invoice])).map((r) => r.id);
const noteLines = (cn: string): Promise<NoteLine[]> =>
  admin<NoteLine>(
    `SELECT vat_rate_bp AS rate, qty::float8 AS qty, unit_price_centimes::int AS unit, ht_centimes::int AS ht,
            vat_centimes::int AS vat, ttc_centimes::int AS ttc, corrects_line_id::text AS corrects
       FROM invoice_lines WHERE invoice_id = $1 ORDER BY position`,
    [cn],
  );
const header = async (id: string): Promise<{ ht: number; vat: number; ttc: number; inc: boolean }> =>
  (
    await admin<{ ht: number; vat: number; ttc: number; inc: boolean }>(
      'SELECT ht_centimes::int AS ht, vat_centimes::int AS vat, ttc_centimes::int AS ttc, prices_include_vat AS inc FROM invoices WHERE id = $1',
      [id],
    )
  )[0]!;
/** What is left of one deposit line now (app._deposit_line_left, internal: read as admin). */
const left = async (c: InvoicingCo, line: string): Promise<{ ht: number; vat: number; ttc: number }> =>
  (await admin<{ ht: number; vat: number; ttc: number }>('SELECT ht::int, vat::int, ttc::int FROM app._deposit_line_left($1, $2, NULL)', [c.co.companyId, line]))[0]!;
/** app.deposit_credit_left as the office user (the read invoices.get uses). */
const creditLeft = (c: InvoicingCo, invoice: string | null): Promise<{ line: string; ht: number; vat: number; ttc: number }[]> =>
  t.asUser(office(c), (q) =>
    q<{ line: string; ht: number; vat: number; ttc: number }>(
      'SELECT invoice_line_id::text AS line, ht_centimes::int AS ht, vat_centimes::int AS vat, ttc_centimes::int AS ttc FROM app.deposit_credit_left($1)',
      [invoice],
    ),
  );
async function customerAdvances(c: InvoicingCo, customer: string): Promise<number> {
  const r = await admin<{ n: string }>(
    `SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0)::text AS n
       FROM ledger_lines l JOIN ledger_accounts a ON a.id = l.account_id
      WHERE l.company_id = $1 AND a.code = '4421' AND l.customer_id = $2`,
    [c.co.companyId, customer],
  );
  return Number(r[0]!.n);
}
/** VAT booked (4455, debit - credit) by one document's entries. */
async function vatBooked(c: InvoicingCo, doc: string): Promise<number> {
  const r = await admin<{ n: string }>(
    `SELECT coalesce(sum(l.debit_centimes - l.credit_centimes), 0)::text AS n
       FROM ledger_lines l
       JOIN ledger_entries e ON e.id = l.entry_id
       JOIN ledger_accounts a ON a.id = l.account_id
      WHERE l.company_id = $1 AND e.source_type = 'invoice' AND e.source_id = $2 AND a.code LIKE '4455%'`,
    [c.co.companyId, doc],
  );
  return Number(r[0]!.n);
}

/** The rule: every line adds up (qty x unit = TTC, the deposit's primary amount; HT + VAT = TTC), header = sum. */
async function expectLinesAddUp(cn: string): Promise<NoteLine[]> {
  const ls = await noteLines(cn);
  expect(ls.length).toBeGreaterThan(0);
  for (const l of ls) {
    expect(Math.round(l.qty * l.unit)).toBe(l.ttc);
    expect(l.ht + l.vat).toBe(l.ttc);
    expect(l.ht).toBeGreaterThan(0);
    expect(l.vat).toBeGreaterThanOrEqual(0);
  }
  const h = await header(cn);
  expect(h.inc).toBe(true); // a deposit (and its credit notes) is priced TTC
  expect({ ht: h.ht, vat: h.vat, ttc: h.ttc }).toEqual({
    ht: ls.reduce((s, l) => s + l.ht, 0),
    vat: ls.reduce((s, l) => s + l.vat, 0),
    ttc: ls.reduce((s, l) => s + l.ttc, 0),
  });
  return ls;
}

/** Posts the note and checks the ledger moved by its line amounts: 4421 by the HT, 4455 by the VAT (both debit). */
async function postAndCheckLedger(c: InvoicingCo, customer: string, cn: string, ls: NoteLine[]): Promise<void> {
  const before = await customerAdvances(c, customer);
  await postCredit(c, cn);
  expect((await customerAdvances(c, customer)) - before).toBe(ls.reduce((s, l) => s + l.ht, 0));
  expect(await vatBooked(c, cn)).toBe(ls.reduce((s, l) => s + l.vat, 0));
}

beforeAll(async () => {
  t = await createTestDb();
  C = await seedInvoicing(t, 'Atelier Avoir Acompte');
  H = await seedInvoicing(t, 'Atelier Avoir Acompte HT');
  await admin('UPDATE companies SET prices_include_vat = false WHERE id = $1', [H.co.companyId]);
  await ledgerOn(t, C.co.companyId);
  await ledgerOn(t, H.co.companyId);
});
afterAll(async () => {
  await t?.db.close();
});

describe('credit note on a deposit: qty x unit price = the line amount, at every rate', () => {
  it('full credit, nothing deducted: two rates, each line 1 x its own TTC; totals as before', async () => {
    const cu = await newCustomer(C, 'Client Avoir Plein');
    const o = await order(C, cu, [
      { rate: 2000, price: 120_000, qty: 5 },
      { rate: 1000, price: 600_000 },
    ]);
    const dep = await deposit(C, o, 3000);
    await approveAndPost(C, dep);
    const [l20, l10] = await lineIds(dep);
    const cn = await creditNote(C, dep, [
      { line: l20!, qty: 1 },
      { line: l10!, qty: 1 },
    ]);
    const ls = await expectLinesAddUp(cn);
    expect(ls.map(({ rate, qty, unit, ht, vat, ttc }) => ({ rate, qty, unit, ht, vat, ttc }))).toEqual([
      { rate: 2000, qty: 1, unit: 180_000, ht: 150_000, vat: 30_000, ttc: 180_000 },
      { rate: 1000, qty: 1, unit: 180_000, ht: 163_636, vat: 16_364, ttc: 180_000 },
    ]);
    expect(await header(cn)).toMatchObject({ ht: 313_636, vat: 46_364, ttc: 360_000 });
    await postAndCheckLedger(C, cu, cn, ls);
    expect(await customerAdvances(C, cu)).toBe(0);
    await expectLedgerClean(t, owner(C));
  });

  it('tryout repro: final invoice for 1 Planche, then Avoir on the deposit: the unit price is what is credited', async () => {
    const cu = await newCustomer(C, 'Client Avoir Partiel');
    const o = await order(C, cu, [
      { rate: 2000, price: 120_000, qty: 5 },
      { rate: 1000, price: 600_000 },
    ]);
    const dep = await deposit(C, o, 3000);
    await approveAndPost(C, dep);
    const fin = await finalInvoice(C, o, [{ line: 0, qty: 1, price: 120_000, rate: 2000 }]);
    await approveAndPost(C, fin);
    const [l20, l10] = await lineIds(dep);
    const left20 = await left(C, l20!);
    const left10 = await left(C, l10!);
    expect(left20).toEqual({ ht: 50_000, vat: 10_000, ttc: 60_000 }); // 120 000 of the 20 % line deducted
    expect(left10).toEqual({ ht: 163_636, vat: 16_364, ttc: 180_000 });
    // the read the Avoir dialog states (sales.view): the same figures, per deposit line
    expect(await creditLeft(C, dep)).toEqual([
      { line: l20!, ht: 50_000, vat: 10_000, ttc: 60_000 },
      { line: l10!, ht: 163_636, vat: 16_364, ttc: 180_000 },
    ]);
    expect(await creditLeft(C, fin)).toEqual([]); // not a deposit: no row
    expect(await creditLeft(C, null)).toEqual([]); // NULL (invoices.get on any other document): no row
    const cn = await creditNote(C, dep, [
      { line: l20!, qty: 1 },
      { line: l10!, qty: 1 },
    ]);
    expect((await creditLeft(C, dep)).map((r) => r.ttc)).toEqual([0, 0]); // a draft note holds it
    await expect(creditLeft(H, dep)).rejects.toThrow('not_found'); // another company
    const ls = await expectLinesAddUp(cn);
    // what is credited = exactly what was left of each line (totals unchanged by the fix)
    expect(ls.map(({ rate, qty, unit, ht, vat, ttc }) => ({ rate, qty, unit, ht, vat, ttc }))).toEqual([
      { rate: 2000, qty: 1, unit: 60_000, ht: 50_000, vat: 10_000, ttc: 60_000 }, // was 1 x 180 000 for 60 000
      { rate: 1000, qty: 1, unit: 180_000, ht: 163_636, vat: 16_364, ttc: 180_000 },
    ]);
    expect(await header(cn)).toMatchObject({ ht: 213_636, vat: 26_364, ttc: 240_000 });
    await postAndCheckLedger(C, cu, cn, ls);
    expect(await left(C, l20!)).toEqual({ ht: 0, vat: 0, ttc: 0 });
    await expectLedgerClean(t, owner(C));
  });

  it('a second partial credit: a share first, then the rest; each line adds up, the two sum to the deposit line', async () => {
    const cu = await newCustomer(C, 'Client Avoir Deux');
    const o = await order(C, cu, [
      { rate: 2000, price: 120_000, qty: 5 },
      { rate: 1000, price: 600_000 },
    ]);
    const dep = await deposit(C, o, 3000);
    await approveAndPost(C, dep);
    const [l20, l10] = await lineIds(dep);
    const first = await creditNote(C, dep, [
      { line: l20!, qty: 0.3 },
      { line: l10!, qty: 0.25 },
    ]);
    const a = await expectLinesAddUp(first);
    expect(a.map(({ rate, ttc }) => ({ rate, ttc }))).toEqual([
      { rate: 2000, ttc: 54_000 }, // 180 000 x 0,3
      { rate: 1000, ttc: 45_000 }, // 180 000 x 0,25
    ]);
    await postAndCheckLedger(C, cu, first, a);
    // a final invoice then takes part of what is left; a second note takes the rest of each line
    const fin = await finalInvoice(C, o, [{ line: 0, qty: 1, price: 120_000, rate: 2000 }]);
    await approveAndPost(C, fin);
    const left20 = await left(C, l20!);
    const left10 = await left(C, l10!);
    expect([left20.ttc, left10.ttc]).toEqual([6_000, 135_000]); // 180 000 - 54 000 - 120 000; 180 000 - 45 000
    const second = await creditNote(C, dep, [
      { line: l20!, qty: 1 },
      { line: l10!, qty: 1 },
    ]);
    const b = await expectLinesAddUp(second);
    expect(b.map(({ rate, ht, vat, ttc }) => ({ rate, ht, vat, ttc }))).toEqual([
      { rate: 2000, ...left20 },
      { rate: 1000, ...left10 },
    ]);
    await postAndCheckLedger(C, cu, second, b);
    expect(await left(C, l20!)).toEqual({ ht: 0, vat: 0, ttc: 0 });
    expect(await left(C, l10!)).toEqual({ ht: 0, vat: 0, ttc: 0 });
    await expectLedgerClean(t, owner(C));
  });

  it('two partial credit notes in a row, no deduction between: each line adds up, then the exact rest', async () => {
    const cu = await newCustomer(C, 'Client Avoir Suite');
    const o = await order(C, cu, [
      { rate: 2000, price: 120_000, qty: 5 },
      { rate: 1000, price: 600_000 },
    ]);
    const dep = await deposit(C, o, 3000); // 180 000 + 180 000
    await approveAndPost(C, dep);
    const [l20, l10] = await lineIds(dep);
    const first = await creditNote(C, dep, [
      { line: l20!, qty: 0.3 },
      { line: l10!, qty: 0.3 },
    ]);
    const a = await expectLinesAddUp(first);
    expect(a.map(({ rate, qty, unit, ht, vat, ttc }) => ({ rate, qty, unit, ht, vat, ttc }))).toEqual([
      { rate: 2000, qty: 1, unit: 54_000, ht: 45_000, vat: 9_000, ttc: 54_000 }, // 180 000 x 0,3
      { rate: 1000, qty: 1, unit: 54_000, ht: 49_091, vat: 4_909, ttc: 54_000 }, // round(54 000 x 10 / 110) = 4 909
    ]);
    await postAndCheckLedger(C, cu, first, a);
    // the second share right after (a draft and the posted first both counted): 0,3 of the line again
    const second = await creditNote(C, dep, [
      { line: l20!, qty: 0.3 },
      { line: l10!, qty: 0.3 },
    ]);
    const b = await expectLinesAddUp(second);
    expect(b.map(({ ttc }) => ttc)).toEqual([54_000, 54_000]);
    await postAndCheckLedger(C, cu, second, b);
    expect((await left(C, l20!)).ttc).toBe(72_000);
    expect((await left(C, l10!)).ttc).toBe(72_000);
    // the rest: exactly what is left (HT / VAT as left, not re-split)
    const left20 = await left(C, l20!);
    const left10 = await left(C, l10!);
    const rest = await creditNote(C, dep, [
      { line: l20!, qty: 1 },
      { line: l10!, qty: 1 },
    ]);
    const r = await expectLinesAddUp(rest);
    expect(r.map(({ rate, qty, unit, ht, vat, ttc }) => ({ rate, qty, unit, ht, vat, ttc }))).toEqual([
      { rate: 2000, qty: 1, unit: 72_000, ...left20 },
      { rate: 1000, qty: 1, unit: 72_000, ...left10 },
    ]);
    await postAndCheckLedger(C, cu, rest, r);
    expect(await customerAdvances(C, cu)).toBe(0);
    await expectLedgerClean(t, owner(C));
  });

  it('a company with prices before VAT: the deposit is TTC, its credit note line too (1 x what is left, TTC)', async () => {
    const cu = await newCustomer(H, 'Client Avoir HT');
    const o = await order(H, cu, [{ rate: 2000, price: 100_000, qty: 3 }]); // 360 000 TTC
    const dep = await deposit(H, o, 5000); // 180 000 TTC
    await approveAndPost(H, dep);
    const fin = await finalInvoice(H, o, [{ line: 0, qty: 1, price: 100_000, rate: 2000 }]); // deducts 120 000 TTC
    await approveAndPost(H, fin);
    const [l] = await lineIds(dep);
    const cn = await creditNote(H, dep, [{ line: l!, qty: 1 }]);
    const ls = await expectLinesAddUp(cn);
    expect(ls.map(({ qty, unit, ht, vat, ttc }) => ({ qty, unit, ht, vat, ttc }))).toEqual([{ qty: 1, unit: 60_000, ht: 50_000, vat: 10_000, ttc: 60_000 }]);
    await postAndCheckLedger(H, cu, cn, ls);
    expect(await customerAdvances(H, cu)).toBe(0);
    await expectLedgerClean(t, owner(H));
  });
});
