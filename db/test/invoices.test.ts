// Plan 3 Task 10: invoices and credit notes — immutability after posting, arithmetic, required
// mentions (provisional list, [Verify]), the Checker gate (D6), legal snapshots, goods delivered with
// the invoice, invoices from delivery notes, credit notes (remaining amounts, no drift), customer
// opening balances, UBL-ready fields. Numbering and dates: test/invoice-numbering.test.ts.
// Company legal details and the customer are approved (fixture); test rate 2000 bp (test value only).
//
// Hand-computed numbers (prices with VAT inside):
//   CHAIR 3 at 10000 -> ttc 30000, vat round(30000 x 2000 / 12000) = 5000, ht 25000.
//   4 CHAIR at 57000 -> ttc 228000, vat 38000, ht 190000.
//   credit 1 of the 3 CHAIR -> _line_amounts(1, 10000) = ttc 10000, vat round(1666.67) = 1667, ht 8333;
//   then the remaining 2 -> what is left of the line: ttc 20000, vat 3333, ht 16667 (sum = the invoice).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCatalog, seedCompany, seedPartners, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { approveInvoiceText, chairLine, createInvoice, postInvoice, seedInvoicing, serviceLine, type InvoicingCo } from './fixtures/invoicing.js';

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
async function fresh(withChairs = true): Promise<InvoicingCo> {
  n += 1;
  const c = await seedInvoicing(t, `Atelier I${n}`);
  if (withChairs) {
    await t.asUser(c.as('owner'), (q) =>
      q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'opening', 10, 380000, 'test', NULL)`, [c.chair, c.cat.warehouse]),
    );
  }
  return c;
}

async function val<T>(c: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(c, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}

async function adminRows<T>(sql: string, params: unknown[] = []): Promise<T[]> {
  return t.asAdmin((q) => q<T>(sql, params));
}

async function totals(id: string): Promise<[number, number, number]> {
  const r = (
    await adminRows<{ ht: string; vat: string; ttc: string }>(
      'SELECT ht_centimes::text AS ht, vat_centimes::text AS vat, ttc_centimes::text AS ttc FROM invoices WHERE id = $1',
      [id],
    )
  )[0]!;
  return [Number(r.ht), Number(r.vat), Number(r.ttc)];
}

async function level(item: string): Promise<string> {
  return (await adminRows<{ q: string }>('SELECT coalesce(sum(qty_base), 0)::text AS q FROM stock_levels WHERE item_id = $1', [item]))[0]!.q;
}

/** A posted first invoice of the customer: CHAIR 3 at 10000, delivered from the warehouse. */
async function postedChairInvoice(c: InvoicingCo): Promise<string> {
  const inv = await createInvoice(t, c.as('office'), c.p.customer, [chairLine(c, 3, 10000)]);
  await approveInvoiceText(t, c, inv);
  await postInvoice(t, c.as('office'), inv, c.cat.warehouse);
  return inv;
}

const lineIds = async (invoice: string): Promise<string[]> =>
  (await adminRows<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1 ORDER BY position', [invoice])).map((r) => r.id);

const createCredit = (c: InvoicingCo, invoice: string, lines: object[]): Promise<string> =>
  val<string>(c.as('office'), 'SELECT app.create_credit_note($1, $2::jsonb)::text AS v', [invoice, JSON.stringify(lines)]);

const postCredit = (c: InvoicingCo, cn: string): Promise<number> => t.asUser(c.as('office'), async (q) => {
    // 1593: the body is no longer callable by app_user; the wrapper returns the id, the number is read back.
    await q('SELECT app.post_credit_note_once(gen_random_uuid(), $1)', [cn]);
    return (await q<{ v: number }>('SELECT number AS v FROM public.invoices WHERE id = $1', [cn]))[0]!.v;
  });

describe('immutability and arithmetic', () => {
  let c: InvoicingCo;
  let posted: string;

  beforeAll(async () => {
    c = await fresh();
    posted = await postedChairInvoice(c);
  });

  it('CHAIR 3 at 10000 -> 25000 / 5000 / 30000; invoice_vat_totals -> (2000, 25000, 5000)', async () => {
    expect(await totals(posted)).toEqual([25000, 5000, 30000]);
    const v = await t.asUser(c.as('office'), (q) =>
      q<{ rate: number; ht: string; vat: string }>(
        'SELECT vat_rate_bp AS rate, ht_centimes::text AS ht, vat_centimes::text AS vat FROM invoice_vat_totals WHERE invoice_id = $1',
        [posted],
      ),
    );
    expect(v).toEqual([{ rate: 2000, ht: '25000', vat: '5000' }]);
  });

  it('posted, as app_owner: update invoices / update invoice_lines / delete invoice_lines -> immutable_row; update_invoice -> already_decided', async () => {
    for (const sql of [
      `UPDATE invoices SET due_date = due_date + 1 WHERE id = $1`,
      `UPDATE invoice_lines SET description = 'x' WHERE invoice_id = $1`,
      `DELETE FROM invoice_lines WHERE invoice_id = $1`,
      `DELETE FROM invoices WHERE id = $1`,
    ]) {
      await expect(
        t.asAdmin(async (q) => {
          await q('SET LOCAL ROLE app_owner');
          await q(sql, [posted]);
        }),
      ).rejects.toThrow('immutable_row');
    }
    await expect(
      t.asAdmin(async (q) => {
        await q('SET LOCAL ROLE app_owner');
        await q(`INSERT INTO invoice_lines (company_id, invoice_id, position, description, qty, unit_price_centimes, vat_rate_bp,
                                            ht_centimes, vat_centimes, ttc_centimes)
                 VALUES ($1, $2, 9, 'x', 1, 1, 0, 1, 0, 1)`, [c.co.companyId, posted]);
      }),
    ).rejects.toThrow('immutable_row');
    await expect(
      t.asUser(c.as('office'), (q) => q(`SELECT app.update_invoice_draft($1, '{}'::jsonb, NULL)`, [posted])),
    ).rejects.toThrow('already_decided');
    await expect(postInvoice(t, c.as('office'), posted)).rejects.toThrow('already_decided');
  });

  it('a draft whose stored ttc_centimes was set to 30001 by the admin -> totals_mismatch', async () => {
    const d = await createInvoice(t, c.as('office'), c.p.customer, [serviceLine(30000)]);
    await t.asAdmin((q) => q('UPDATE invoices SET ttc_centimes = 30001, ht_centimes = 25001 WHERE id = $1', [d]));
    await expect(postInvoice(t, c.as('office'), d)).rejects.toThrow('totals_mismatch');
  });

  it('a rate deactivated after the draft -> invalid_rate; an empty draft -> empty_document', async () => {
    const d = await createInvoice(t, c.as('office'), c.p.customer, [serviceLine(100)]);
    await t.asUser(c.as('owner'), (q) => q(`SELECT app.set_vat_rate(2000, 'test', false)`));
    try {
      await expect(postInvoice(t, c.as('office'), d)).rejects.toThrow('invalid_rate');
    } finally {
      await t.asUser(c.as('owner'), (q) => q(`SELECT app.set_vat_rate(2000, 'test', true)`));
    }
    const e = await createInvoice(t, c.as('office'), c.p.customer, []);
    await expect(postInvoice(t, c.as('office'), e)).rejects.toThrow('empty_document');
  });

  it('UBL-ready fields: currency MAD, seller / buyer snapshots, dates, unit code on the unit', async () => {
    const h = (
      await adminRows<{ currency: string; seller: string; buyer: string; due: string; delivery: string | null; kind: string }>(
        `SELECT currency, seller_legal ->> 'ice' AS seller, buyer_legal ->> 'ice' AS buyer,
                to_char(due_date - invoice_date, 'FM999') AS due, to_char(delivery_date, 'YYYY-MM-DD') AS delivery, kind::text
           FROM invoices WHERE id = $1`,
        [posted],
      )
    )[0]!;
    expect(h).toMatchObject({ currency: 'MAD', seller: '000000000000001', buyer: '000000000000002', due: '30', kind: 'invoice' });
    expect(h.delivery).not.toBeNull();
    await expect(t.asAdmin((q) => q(`INSERT INTO invoices (company_id, kind, customer_id, prices_include_vat, currency, created_by)
                                      VALUES ($1, 'invoice', $2, true, 'EUR', $3)`, [c.co.companyId, c.p.customer, c.co.userIds.owner]))).rejects.toThrow(
      /check constraint/,
    );
  });
});

describe('mentions (confirmed by Ali 2026-11-26, migration 0630)', () => {
  it('every REQUIRED rule is verified; CNSS and share capital are optional (printed when filled)', async () => {
    const rows = await adminRows<{ key: string; required: boolean; verified: boolean }>('SELECT key, required, verified FROM invoice_mention_rules ORDER BY key');
    expect(rows.map((r) => r.key)).toEqual([
      'buyer.address',
      'buyer.ice',
      'buyer.legal_name',
      'document.due_date',
      'seller.address',
      'seller.capital_text',
      'seller.cnss_number',
      'seller.ice',
      'seller.legal_form',
      'seller.legal_name',
      'seller.professional_tax',
      'seller.tax_id',
      'seller.trade_register',
    ]);
    expect(rows.filter((r) => !r.required).map((r) => r.key)).toEqual(['seller.capital_text', 'seller.cnss_number']);
    expect(rows.filter((r) => r.required && !r.verified)).toEqual([]);
  });

  it('company legal without ICE -> missing_mentions; invoice_missing_mentions = {seller.ice}', async () => {
    const c = await fresh(false);
    const d = await createInvoice(t, c.as('office'), c.p.customer, [serviceLine(100)]);
    expect(await val<string[]>(c.as('checker'), 'SELECT app.invoice_missing_mentions($1) AS v', [d])).toEqual([]);
    await t.asAdmin((q) => q('UPDATE company_legal_details SET ice = NULL WHERE company_id = $1', [c.co.companyId]));
    expect(await val<string[]>(c.as('checker'), 'SELECT app.invoice_missing_mentions($1) AS v', [d])).toEqual(['seller.ice']);
    await approveInvoiceText(t, c, d);
    await expect(postInvoice(t, c.as('office'), d)).rejects.toThrow('missing_mentions');
  });

  it('buyer ICE is asked only of a business customer; no due date and no payment terms -> document.due_date', async () => {
    const c = await fresh(false);
    await t.asAdmin((q) => q('UPDATE customers SET ice = NULL, payment_terms_days = NULL WHERE id = $1', [c.p.customer]));
    const d = await createInvoice(t, c.as('office'), c.p.customer, [serviceLine(100)]);
    expect(await val<string[]>(c.as('office'), 'SELECT app.invoice_missing_mentions($1) AS v', [d])).toEqual(['buyer.ice', 'document.due_date']);
    await t.asAdmin((q) => q('UPDATE customers SET is_company = false WHERE id = $1', [c.p.customer]));
    expect(await val<string[]>(c.as('office'), 'SELECT app.invoice_missing_mentions($1) AS v', [d])).toEqual(['document.due_date']);
  });
});

describe('Checker gate (D6)', () => {
  let c: InvoicingCo;

  beforeAll(async () => {
    c = await fresh(false);
  });

  it('first invoice of a customer without an approved invoice check -> check_required; request + approval -> posts', async () => {
    const d = await createInvoice(t, c.as('office'), c.p.customer, [serviceLine(12000, 'Pose cuisine')]);
    await expect(postInvoice(t, c.as('office'), d)).rejects.toThrow('check_required');
    const check = await val<string>(c.as('office'), 'SELECT app.request_invoice_check($1)::text AS v', [d]);
    // Asking again at the same revision gives the same check.
    expect(await val<string>(c.as('office'), 'SELECT app.request_invoice_check($1)::text AS v', [d])).toBe(check);
    const snap = (await adminRows<{ s: { lines: { description: string }[] } }>('SELECT snapshot AS s FROM text_checks WHERE id = $1', [check]))[0]!.s;
    expect(snap.lines.map((l) => l.description)).toEqual(['Pose cuisine']);
    await expect(postInvoice(t, c.as('office'), d)).rejects.toThrow('check_required');
    await t.asUser(c.as('checker'), (q) => q('SELECT app.decide_text_check($1, true)', [check]));
    expect(await postInvoice(t, c.as('office'), d)).toBeGreaterThanOrEqual(1);
  });

  it('a description edited after approval (text_rev 2) -> check_required again (on another first-invoice customer)', async () => {
    const other = await val<string>(c.as('office'), `SELECT app.create_customer('Client 2', 'test/c2.jpg', $1::jsonb)::text AS v`, [
      JSON.stringify({ legal_name: 'Client 2 SARL', ice: '000000000000009', address: '3 rue', city: 'Rabat', payment_terms_days: 0 }),
    ]);
    const cust = (await adminRows<{ id: string }>(`SELECT id::text FROM text_checks WHERE subject_id = $1 AND status = 'waiting'`, [other]))[0]!.id;
    await t.asUser(c.as('checker'), (q) => q('SELECT app.decide_text_check($1, true)', [cust]));
    const d = await createInvoice(t, c.as('office'), other, [serviceLine(12000, 'Pose')]);
    await approveInvoiceText(t, c, d);
    // Quantity / price change: no new revision.
    await t.asUser(c.as('office'), (q) => q('SELECT app.update_invoice_draft($1, NULL, $2::jsonb)', [d, JSON.stringify([serviceLine(13000, 'Pose')])]));
    expect((await adminRows<{ r: number }>('SELECT text_rev AS r FROM invoices WHERE id = $1', [d]))[0]!.r).toBe(1);
    // Description change: revision 2, the approval of revision 1 no longer counts.
    await t.asUser(c.as('office'), (q) =>
      q('SELECT app.update_invoice_draft($1, NULL, $2::jsonb)', [d, JSON.stringify([serviceLine(13000, 'Pose et réglage')])]),
    );
    expect((await adminRows<{ r: number }>('SELECT text_rev AS r FROM invoices WHERE id = $1', [d]))[0]!.r).toBe(2);
    await expect(postInvoice(t, c.as('office'), d)).rejects.toThrow('check_required');
    await approveInvoiceText(t, c, d);
    expect(await postInvoice(t, c.as('office'), d)).toBeGreaterThanOrEqual(1);
  });

  it('second invoice of the customer -> no invoice check needed', async () => {
    const d = await createInvoice(t, c.as('office'), c.p.customer, [serviceLine(500, 'Autre texte jamais vu')]);
    expect(await postInvoice(t, c.as('office'), d)).toBeGreaterThanOrEqual(1);
  });

  it("the customer's legal_name changes -> check_required until approved; same after a company legal change", async () => {
    await t.asUser(c.as('office'), (q) => q(`SELECT app.update_customer($1, '{"legal_name": "Client 1 SA"}'::jsonb)`, [c.p.customer]));
    const d = await createInvoice(t, c.as('office'), c.p.customer, [serviceLine(500)]);
    await expect(postInvoice(t, c.as('office'), d)).rejects.toThrow('check_required');
    const w = (await t.asUser(c.as('checker'), (q) => q<{ id: string }>('SELECT id::text FROM app.waiting_checks()')))[0]!.id;
    await t.asUser(c.as('checker'), (q) => q('SELECT app.decide_text_check($1, true)', [w]));
    await postInvoice(t, c.as('office'), d);

    await t.asUser(c.as('owner'), (q) => q(`SELECT app.set_company_legal_details('{"phone": "0522000000"}'::jsonb)`));
    const e = await createInvoice(t, c.as('office'), c.p.customer, [serviceLine(500)]);
    await expect(postInvoice(t, c.as('office'), e)).rejects.toThrow('check_required');
    const w2 = (await t.asUser(c.as('checker'), (q) => q<{ id: string }>('SELECT id::text FROM app.waiting_checks()')))[0]!.id;
    await t.asUser(c.as('checker'), (q) => q('SELECT app.decide_text_check($1, true)', [w2]));
    await postInvoice(t, c.as('office'), e);
  });

  it('snapshot: after posting, the legal name changed and approved -> the posted invoice keeps the old one', async () => {
    const d = await createInvoice(t, c.as('office'), c.p.customer, [serviceLine(500)]);
    await postInvoice(t, c.as('office'), d);
    await t.asUser(c.as('office'), (q) => q(`SELECT app.update_customer($1, '{"legal_name": "Client 1 Groupe"}'::jsonb)`, [c.p.customer]));
    const w = (await t.asUser(c.as('checker'), (q) => q<{ id: string }>('SELECT id::text FROM app.waiting_checks()')))[0]!.id;
    await t.asUser(c.as('checker'), (q) => q('SELECT app.decide_text_check($1, true)', [w]));
    const r = (await adminRows<{ n: string }>(`SELECT buyer_legal ->> 'legal_name' AS n FROM invoices WHERE id = $1`, [d]))[0]!.n;
    expect(r).toBe('Client 1 SA');
  });

  it('access: checker cannot post (forbidden_role); worker reads 0 rows; B -> not_found', async () => {
    const d = await createInvoice(t, c.as('office'), c.p.customer, [serviceLine(500)]);
    await expect(postInvoice(t, c.as('checker'), d)).rejects.toThrow('forbidden_role');
    await expect(createInvoice(t, c.as('checker'), c.p.customer, [serviceLine(500)])).rejects.toThrow('forbidden_role');
    expect((await t.asUser(c.as('worker'), (q) => q('SELECT id FROM invoices'))).length).toBe(0);
    expect((await t.asUser(c.as('worker'), (q) => q('SELECT invoice_id FROM invoice_vat_totals'))).length).toBe(0);
    const bAdmin = { userId: B.userIds.admin, companyId: B.companyId };
    await expect(postInvoice(t, bAdmin, d)).rejects.toThrow('not_found');
    await expect(val(bAdmin, 'SELECT app.invoice_missing_mentions($1) AS v', [d])).rejects.toThrow('not_found');
    await expect(val(bAdmin, 'SELECT app.request_invoice_check($1)::text AS v', [d])).rejects.toThrow('not_found');
    await expect(t.asUser(bAdmin, (q) => q('SELECT app.cancel_draft_invoice($1)', [d]))).rejects.toThrow('not_found');
    await expect(createInvoice(t, bAdmin, c.p.customer, [serviceLine(500)])).rejects.toThrow('not_found');
    expect((await t.asUser(bAdmin, (q) => q('SELECT id FROM invoices WHERE id = $1', [d]))).length).toBe(0);
  });
});

describe('goods on an invoice', () => {
  let c: InvoicingCo;

  beforeAll(async () => {
    c = await fresh();
    // First invoice out of the way (service line).
    const first = await createInvoice(t, c.as('office'), c.p.customer, [serviceLine(100)]);
    await approveInvoiceText(t, c, first);
    await postInvoice(t, c.as('office'), first);
  });

  it('item line CHAIR 2, no delivery note: without a location -> delivery_required; with one -> a posted delivery note and a -2 movement', async () => {
    const d = await createInvoice(t, c.as('office'), c.p.customer, [chairLine(c, 2, 10000)]);
    await expect(postInvoice(t, c.as('office'), d)).rejects.toThrow('delivery_required');
    expect(await level(c.chair)).toBe('10.000');
    await postInvoice(t, c.as('office'), d, c.cat.warehouse);
    expect(await level(c.chair)).toBe('8.000');
    const dn = await adminRows<{ status: string; number: number; lines: number }>(
      `SELECT d.status::text, d.number, (SELECT count(*)::int FROM delivery_note_lines l WHERE l.delivery_note_id = d.id) AS lines
         FROM delivery_notes d WHERE d.company_id = $1`,
      [c.co.companyId],
    );
    expect(dn).toEqual([{ status: 'posted', number: 1, lines: 1 }]);
    const linked = await adminRows<{ dnl: string | null }>('SELECT delivery_note_line_id::text AS dnl FROM invoice_lines WHERE invoice_id = $1', [d]);
    expect(linked[0]!.dnl).not.toBeNull();
    const m = await adminRows<{ type: string; qty: string; st: string }>(
      `SELECT movement_type::text AS type, qty_base::text AS qty, source_type AS st FROM stock_movements
        WHERE company_id = $1 AND item_id = $2 AND movement_type = 'delivery'`,
      [c.co.companyId, c.chair],
    );
    expect(m).toEqual([{ type: 'delivery', qty: '-2.000', st: 'delivery_note_line' }]);
  });

  it('from a delivery note of 4 CHAIR at order price 57000 -> 190000 / 38000 / 228000; the same note again -> document_linked', async () => {
    const order = await val<string>(c.as('office'), 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [
      c.p.customer,
      JSON.stringify([chairLine(c, 6, 57000)]),
    ]);
    const dn = await val<string>(c.as('office'), 'SELECT app.create_delivery_note($1, $2::jsonb, $3)::text AS v', [
      c.p.customer,
      JSON.stringify([{ item_id: c.chair, qty: 4 }]),
      order,
    ]);
    await val(c.as('office'), 'SELECT app.post_delivery_note($1) AS v', [dn]);
    const inv = await val<string>(c.as('office'), 'SELECT app.create_invoice_from_delivery_notes(ARRAY[$1]::uuid[])::text AS v', [dn]);
    expect(await totals(inv)).toEqual([190000, 38000, 228000]);
    await expect(val(c.as('office'), 'SELECT app.create_invoice_from_delivery_notes(ARRAY[$1]::uuid[])::text AS v', [dn])).rejects.toThrow(
      'document_linked',
    );
    // An invoiced note cannot be cancelled.
    await expect(t.asUser(c.as('office'), (q) => q(`SELECT app.cancel_delivery_note_once(NULL, $1, 'x')`, [dn]))).rejects.toThrow('document_linked');
    // Posting needs no location: the goods already left with the note.
    const before = await level(c.chair);
    await postInvoice(t, c.as('office'), inv);
    expect(await level(c.chair)).toBe(before);
    const prog = await t.asUser(c.as('office'), (q) =>
      q<{ d: string; i: string }>('SELECT delivered_qty_base::text AS d, invoiced_qty::text AS i FROM app.order_progress($1)', [order]),
    );
    expect(prog.map((r) => [Number(r.d), Number(r.i)])).toEqual([[4, 4]]);
    await expect(t.asUser(c.as('office'), (q) => q('SELECT app.cancel_sales_order($1)', [order]))).rejects.toThrow('document_linked');
  });

  it('a delivery note without an order -> price_required; a draft note -> invalid_transition', async () => {
    const dn = await val<string>(c.as('office'), 'SELECT app.create_delivery_note($1, $2::jsonb)::text AS v', [
      c.p.customer,
      JSON.stringify([{ item_id: c.chair, qty: 1 }]),
    ]);
    await expect(val(c.as('office'), 'SELECT app.create_invoice_from_delivery_notes(ARRAY[$1]::uuid[])::text AS v', [dn])).rejects.toThrow(
      'invalid_transition',
    );
    await val(c.as('office'), 'SELECT app.post_delivery_note($1) AS v', [dn]);
    await expect(val(c.as('office'), 'SELECT app.create_invoice_from_delivery_notes(ARRAY[$1]::uuid[])::text AS v', [dn])).rejects.toThrow(
      'price_required',
    );
  });
});

describe('credit note mail', () => {
  it('only a posted note of this company can be prepared for sending', async () => {
    const c = await fresh();
    const inv = await postedChairInvoice(c);
    const cn = await createCredit(c, inv, [{ invoice_line_id: (await lineIds(inv))[0], qty: 1 }]);
    const prepare = (company: InvoicingCo) =>
      val<string>(company.as('office'), "SELECT app.sales_send_prepare('invoice', $1)->>'status' AS v", [cn]);
    await expect(prepare(c)).rejects.toThrow('invalid_transition');
    await postCredit(c, cn);
    expect(await prepare(c)).toBe('posted');
    await expect(prepare(await fresh())).rejects.toThrow('not_found');
    await expect(val(c.as('office'), "SELECT customer_id AS v FROM app._sales_send_doc('invoice', $1)", [cn])).rejects.toThrow(/permission denied/);
  });
});

describe('credit notes', () => {
  let c: InvoicingCo;
  let inv: string;
  let line: string;

  beforeAll(async () => {
    c = await fresh();
    inv = await postedChairInvoice(c);
    line = (await lineIds(inv))[0]!;
  });

  it("1 of the 3 CHAIR -> 8333 / 1667 / 10000, series sales_credit_note number 1, return_to 'stock' -> +1 CHAIR", async () => {
    expect(await level(c.chair)).toBe('7.000');
    const cn = await createCredit(c, inv, [{ invoice_line_id: line, qty: 1, return_to: 'stock' }]);
    expect(await totals(cn)).toEqual([8333, 1667, 10000]);
    expect(await postCredit(c, cn)).toBe(1);
    const h = (
      await adminRows<{ kind: string; number: number; corrects: string; buyer: string }>(
        `SELECT kind::text, number, corrects_invoice_id::text AS corrects, buyer_legal ->> 'legal_name' AS buyer FROM invoices WHERE id = $1`,
        [cn],
      )
    )[0]!;
    expect(h).toEqual({ kind: 'credit_note', number: 1, corrects: inv, buyer: 'Client 1 SARL' });
    expect(await level(c.chair)).toBe('8.000');
    const m = await adminRows<{ type: string; qty: string; st: string; project: string | null }>(
      `SELECT movement_type::text AS type, qty_base::text AS qty, source_type AS st, project_id::text AS project
         FROM stock_movements WHERE company_id = $1 AND movement_type = 'customer_return'`,
      [c.co.companyId],
    );
    expect(m).toEqual([{ type: 'customer_return', qty: '1.000', st: 'invoice_line', project: null }]);
    const g = await adminRows<{ d: string }>(`SELECT doc_type AS d FROM document_date_guards WHERE company_id = $1 ORDER BY 1`, [c.co.companyId]);
    expect(g.map((r) => r.d)).toEqual(['sales_credit_note', 'sales_invoice']);
  });

  it('then the remaining 2 -> 16667 / 3333 / 20000 (sum = the invoice exactly); one more -> over_credit', async () => {
    const cn = await createCredit(c, inv, [{ invoice_line_id: line, qty: 2 }]);
    expect(await totals(cn)).toEqual([16667, 3333, 20000]);
    expect(await postCredit(c, cn)).toBe(2);
    const sum = await adminRows<{ ht: string; vat: string; ttc: string }>(
      `SELECT sum(ht_centimes)::text AS ht, sum(vat_centimes)::text AS vat, sum(ttc_centimes)::text AS ttc
         FROM invoices WHERE corrects_invoice_id = $1 AND status = 'posted'`,
      [inv],
    );
    expect(sum).toEqual([{ ht: '25000', vat: '5000', ttc: '30000' }]);
    await expect(createCredit(c, inv, [{ invoice_line_id: line, qty: 1 }])).rejects.toThrow('over_credit');
  });

  it('credit note on a draft invoice -> invalid_transition; bad return_to -> invalid_event; posted credit note immutable', async () => {
    const d = await createInvoice(t, c.as('office'), c.p.customer, [serviceLine(100)]);
    await expect(createCredit(c, d, [{ invoice_line_id: (await lineIds(d))[0], qty: 1 }])).rejects.toThrow('invalid_transition');
    const other = await createInvoice(t, c.as('office'), c.p.customer, [serviceLine(600)]);
    await postInvoice(t, c.as('office'), other);
    const ol = (await lineIds(other))[0]!;
    await expect(createCredit(c, other, [{ invoice_line_id: ol, qty: 1, return_to: 'stock' }])).rejects.toThrow('invalid_event');
    await expect(createCredit(c, other, [{ invoice_line_id: ol, qty: 1, return_to: 'bin' }])).rejects.toThrow('invalid_event');
    await expect(createCredit(c, other, [{ invoice_line_id: line, qty: 1 }])).rejects.toThrow('invalid_event');
    const cn = await createCredit(c, other, [{ invoice_line_id: ol, qty: 1 }]);
    await postCredit(c, cn);
    await expect(postCredit(c, cn)).rejects.toThrow('already_decided');
    await expect(
      t.asAdmin(async (q) => {
        await q('SET LOCAL ROLE app_owner');
        await q('UPDATE invoices SET ttc_centimes = 0, ht_centimes = 0 WHERE id = $1', [cn]);
      }),
    ).rejects.toThrow('immutable_row');
  });
});

describe('customer opening balance', () => {
  it("set_customer_opening_balance(C1, 250000, '2025-01-01') -> posted, number NULL, VAT 0, no row in invoice_vat_totals; again -> already_decided", async () => {
    const c = await fresh(false);
    const id = await val<string>(c.as('office'), `SELECT app.set_customer_opening_balance($1, 250000, '2025-01-01')::text AS v`, [c.p.customer]);
    const h = (
      await adminRows<{ kind: string; status: string; number: number | null; vat: string; ttc: string }>(
        'SELECT kind::text, status::text, number, vat_centimes::text AS vat, ttc_centimes::text AS ttc FROM invoices WHERE id = $1',
        [id],
      )
    )[0]!;
    expect(h).toEqual({ kind: 'opening', status: 'posted', number: null, vat: '0', ttc: '250000' });
    expect((await t.asUser(c.as('office'), (q) => q('SELECT * FROM invoice_vat_totals WHERE invoice_id = $1', [id]))).length).toBe(0);
    await expect(val(c.as('office'), `SELECT app.set_customer_opening_balance($1, 1, '2025-01-01')::text AS v`, [c.p.customer])).rejects.toThrow(
      'already_decided',
    );
    await expect(val(c.as('checker'), `SELECT app.set_customer_opening_balance($1, 1, '2025-01-01')::text AS v`, [c.p.customer])).rejects.toThrow(
      'forbidden_role',
    );
  });

  it('audit rows for invoices, invoice_lines and document_date_guards', async () => {
    const c = await fresh(false);
    const d = await createInvoice(t, c.as('office'), c.p.customer, [serviceLine(100)]);
    await approveInvoiceText(t, c, d);
    await postInvoice(t, c.as('office'), d);
    const rows = await adminRows<{ tbl: string }>(
      `SELECT DISTINCT table_name AS tbl FROM audit_log WHERE company_id = $1
          AND table_name IN ('invoices', 'invoice_lines', 'document_date_guards') ORDER BY 1`,
      [c.co.companyId],
    );
    expect(rows.map((r) => r.tbl)).toEqual(['document_date_guards', 'invoice_lines', 'invoices']);
  });
});
