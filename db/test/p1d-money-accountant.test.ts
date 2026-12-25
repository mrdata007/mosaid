// Block D (D3, D4, D5) database tests:
// - 0780: app.order_line_invoicing — credit note WITH return lowers delivered + invoiced (and basis);
//         credit note WITHOUT return lowers invoiced only.
// - 0781: app.vat_settled_opening_range — counts cleared payments on opening customer invoices and
//         opening supplier bills while vat_settled_summary_range stays 0 VAT.
// - 0782: app._buyer_legal — defaults company customer legal_name to name when blank/NULL.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { approveInvoiceText, chairLine, seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
let c: InvoicingCo;

beforeAll(async () => {
  t = await createTestDb();
  c = await seedInvoicing(t, 'Atelier Bloc D', { live: true });
  await t.asUser(c.as('owner'), (q) =>
    q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'opening', 200, 7600000, 'test', NULL)`, [c.chair, c.cat.warehouse]),
  );
});

afterAll(async () => {
  await t.db.close();
});

async function val<T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  return (await t.asUser(who, (q) => q<{ v: T }>(sql, params)))[0]!.v;
}
const admin = <R>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<R>(sql, params));
const setPolicy = (policy: 'order' | 'delivery') =>
  val<string>(c.as('owner'), 'SELECT app.save_item($1::jsonb)::text AS v', [JSON.stringify({ id: c.chair, invoice_policy: policy })]);

async function createOrder(qty: number): Promise<{ id: string; line: string }> {
  const id = await val<string>(c.as('ventes'), 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [
    c.p.customer,
    JSON.stringify([{ item_id: c.chair, qty, unit_price_centimes: 40000, vat_rate_bp: 2000 }]),
  ]);
  const line = (await admin<{ id: string }>('SELECT id::text FROM sales_order_lines WHERE sales_order_id = $1', [id]))[0]!.id;
  return { id, line };
}

async function deliver(o: { id: string; line: string }, qty: number): Promise<string> {
  const dn = await val<string>(c.as('ventes'), 'SELECT app.create_delivery_note($1, $2::jsonb, $3, NULL, $4)::text AS v', [
    c.p.customer,
    JSON.stringify([{ item_id: c.chair, qty, sales_order_line_id: o.line }]),
    o.id,
    c.cat.warehouse,
  ]);
  await t.asUser(c.as('ventes'), (q) => q('SELECT app.post_delivery_note($1)', [dn]));
  return dn;
}

let firstApproved = false;
async function invoiceOrder(o: { id: string; line: string }, qty: number, post = true): Promise<string> {
  const inv = await val<string>(c.as('ventes'), 'SELECT app.create_invoice($1, $2::jsonb, NULL, NULL, $3)::text AS v', [
    c.p.customer,
    JSON.stringify([{ item_id: c.chair, qty, unit_price_centimes: 40000, vat_rate_bp: 2000, sales_order_line_id: o.line }]),
    o.id,
  ]);
  if (post) {
    if (!firstApproved) {
      await approveInvoiceText(t, c, inv);
      firstApproved = true;
    }
    await t.asUser(c.as('office'), (q) => q('SELECT app.post_invoice($1, NULL)', [inv]));
  }
  return inv;
}

async function credit(inv: string, qty: number, returnTo: 'stock' | 'damaged' | null, post = true): Promise<string> {
  const line = (await admin<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1 ORDER BY position', [inv]))[0]!.id;
  const cn = await val<string>(c.as('office'), 'SELECT app.create_credit_note($1, $2::jsonb, NULL)::text AS v', [
    inv,
    JSON.stringify([{ invoice_line_id: line, qty, ...(returnTo ? { return_to: returnTo } : {}) }]),
  ]);
  if (post) await t.asUser(c.as('office'), (q) => q('SELECT app.post_credit_note_once(gen_random_uuid(), $1)', [cn]));
  return cn;
}

type Fig = { delivered: string | null; invoiced: string; basis: string; to_invoice: string };
const figures = async (line: string): Promise<Fig> =>
  (
    await t.asUser(c.as('ventes'), (q) =>
      q<Fig>(
        `SELECT delivered::numeric(14,3)::text AS delivered, invoiced::numeric(14,3)::text AS invoiced,
                basis::numeric(14,3)::text AS basis, to_invoice::numeric(14,3)::text AS to_invoice
           FROM app.order_line_invoicing(ARRAY[$1::uuid])`,
        [line],
      ),
    )
  )[0]!;

describe('D3 / 0780: app.order_line_invoicing credit-note return rule', () => {
  for (const policy of ['delivery', 'order'] as const) {
    it(`policy '${policy}': deliver 3, invoice 3, credit 1 WITH return -> delivered 2, invoiced 2, basis 2, to_invoice 0; ceiling blocks re-invoicing`, async () => {
      await setPolicy(policy);
      const o = await createOrder(3);
      await deliver(o, 3);
      const inv = await invoiceOrder(o, 3);
      expect(await figures(o.line)).toEqual({ delivered: '3.000', invoiced: '3.000', basis: '3.000', to_invoice: '0.000' });

      // Draft credit note with return does not alter figures until posted
      const cn = await credit(inv, 1, 'stock', false);
      expect(await figures(o.line)).toEqual({ delivered: '3.000', invoiced: '3.000', basis: '3.000', to_invoice: '0.000' });

      await t.asUser(c.as('office'), (q) => q('SELECT app.post_credit_note_once(gen_random_uuid(), $1)', [cn]));
      expect(await figures(o.line)).toEqual({ delivered: '2.000', invoiced: '2.000', basis: '2.000', to_invoice: '0.000' });
      await expect(invoiceOrder(o, 1, false)).rejects.toThrow('over_invoiced');
    });

    it(`policy '${policy}': deliver 3, invoice 3, credit 1 WITHOUT return -> delivered 3, invoiced 2, basis 3, to_invoice 1; ceiling allows 1, refuses 2`, async () => {
      await setPolicy(policy);
      const o = await createOrder(3);
      await deliver(o, 3);
      const inv = await invoiceOrder(o, 3);
      await credit(inv, 1, null, true);

      expect(await figures(o.line)).toEqual({ delivered: '3.000', invoiced: '2.000', basis: '3.000', to_invoice: '1.000' });
      await expect(invoiceOrder(o, 2, false)).rejects.toThrow('over_invoiced');
      await invoiceOrder(o, 1, false);
      expect(await figures(o.line)).toEqual({ delivered: '3.000', invoiced: '3.000', basis: '3.000', to_invoice: '0.000' });
    });
  }

  it('partial delivery (3 of 5) + mix of credit with return (1) and credit without return (1)', async () => {
    await setPolicy('delivery');
    const o = await createOrder(5);
    await deliver(o, 3);
    const inv = await invoiceOrder(o, 3);
    await credit(inv, 1, 'damaged', true);
    expect(await figures(o.line)).toEqual({ delivered: '2.000', invoiced: '2.000', basis: '2.000', to_invoice: '0.000' });

    await credit(inv, 1, null, true);
    expect(await figures(o.line)).toEqual({ delivered: '2.000', invoiced: '1.000', basis: '2.000', to_invoice: '1.000' });

    // Deliver the remaining 2 units -> net delivered = 4, invoiced = 1, to_invoice = 3
    await deliver(o, 2);
    expect(await figures(o.line)).toEqual({ delivered: '4.000', invoiced: '1.000', basis: '4.000', to_invoice: '3.000' });
    await expect(invoiceOrder(o, 4, false)).rejects.toThrow('over_invoiced');
    await invoiceOrder(o, 3, false);
    expect(await figures(o.line)).toEqual({ delivered: '4.000', invoiced: '4.000', basis: '4.000', to_invoice: '0.000' });
  });

  it('extra D3 (1): draft and cancelled credit notes (with or without return) have zero effect on order_line_invoicing', async () => {
    await setPolicy('delivery');
    const o = await createOrder(3);
    await deliver(o, 3);
    const inv = await invoiceOrder(o, 3);
    expect(await figures(o.line)).toEqual({ delivered: '3.000', invoiced: '3.000', basis: '3.000', to_invoice: '0.000' });

    const cnDraftRet = await credit(inv, 1, 'stock', false);
    const cnDraftNoRet = await credit(inv, 1, null, false);
    expect(await figures(o.line)).toEqual({ delivered: '3.000', invoiced: '3.000', basis: '3.000', to_invoice: '0.000' });

    await t.asUser(c.as('office'), (q) => q('SELECT app.cancel_draft_invoice($1)', [cnDraftRet]));
    await t.asUser(c.as('office'), (q) => q('SELECT app.cancel_draft_invoice($1)', [cnDraftNoRet]));
    expect(await figures(o.line)).toEqual({ delivered: '3.000', invoiced: '3.000', basis: '3.000', to_invoice: '0.000' });
  });

  it('extra D3 (2): one invoice covering two orders + posted credit note with return reflects each order line accurately', async () => {
    await setPolicy('delivery');
    const o1 = await createOrder(3);
    const o2 = await createOrder(4);
    const dn1 = await deliver(o1, 3);
    const dn2 = await deliver(o2, 4);
    const inv = await val<string>(c.as('office'), 'SELECT app.create_invoice_from_delivery_notes(ARRAY[$1::uuid, $2::uuid])::text AS v', [dn1, dn2]);
    await t.asUser(c.as('office'), (q) => q('SELECT app.post_invoice($1, NULL)', [inv]));

    const invLines = await admin<{ id: string; sales_order_line_id: string }>(
      'SELECT id::text, sales_order_line_id::text FROM invoice_lines WHERE invoice_id = $1 ORDER BY position',
      [inv],
    );
    const l1 = invLines.find((l) => l.sales_order_line_id === o1.line)!;
    const l2 = invLines.find((l) => l.sales_order_line_id === o2.line)!;

    // Credit 1 WITH return on order 1, and 1 WITHOUT return on order 2, in the same credit note
    const cn = await val<string>(c.as('office'), 'SELECT app.create_credit_note($1, $2::jsonb, NULL)::text AS v', [
      inv,
      JSON.stringify([
        { invoice_line_id: l1.id, qty: 1, return_to: 'stock' },
        { invoice_line_id: l2.id, qty: 1 },
      ]),
    ]);
    await t.asUser(c.as('office'), (q) => q('SELECT app.post_credit_note_once(gen_random_uuid(), $1)', [cn]));

    expect(await figures(o1.line)).toEqual({ delivered: '2.000', invoiced: '2.000', basis: '2.000', to_invoice: '0.000' });
    expect(await figures(o2.line)).toEqual({ delivered: '4.000', invoiced: '3.000', basis: '4.000', to_invoice: '1.000' });
  });

  it('extra D3 (3): bon de retour + credit note with return on the same line never drops delivered below 0 and keeps over_credit / over_delivered ceilings', async () => {
    await setPolicy('delivery');
    const o = await createOrder(3);
    const dn = await deliver(o, 3);

    // Bon de retour for 1 unit (before invoicing; returning an already-invoiced delivery raises return_invoiced)
    const dnl = (await admin<{ id: string }>('SELECT id::text FROM delivery_note_lines WHERE delivery_note_id = $1', [dn]))[0]!.id;
    const ret = await val<string>(c.as('ventes'), `SELECT app.create_delivery_return($1, $2::jsonb, 'abime')::text AS v`, [
      dn,
      JSON.stringify([{ delivery_note_line_id: dnl, qty: 1, return_to: 'stock' }]),
    ]);
    await t.asUser(c.as('ventes'), (q) => q('SELECT app.post_delivery_return($1)', [ret]));
    expect(await figures(o.line)).toEqual({ delivered: '2.000', invoiced: '0.000', basis: '2.000', to_invoice: '2.000' });

    // Invoice the remaining 2 units (trying to invoice 3 hits over_invoiced)
    await expect(invoiceOrder(o, 3, false)).rejects.toThrow('over_invoiced');
    const inv = await invoiceOrder(o, 2);
    expect(await figures(o.line)).toEqual({ delivered: '2.000', invoiced: '2.000', basis: '2.000', to_invoice: '0.000' });

    // Over-credit ceiling: BR (1) + CN return (3) > delivered (3) -> over_credit
    await expect(credit(inv, 3, 'stock', false)).rejects.toThrow('over_credit');

    // Credit all 2 invoiced units with return -> BR (1) + CN return (2) = 3 -> delivered = 0 (never negative)
    await credit(inv, 2, 'stock', true);
    expect(await figures(o.line)).toEqual({ delivered: '0.000', invoiced: '0.000', basis: '0.000', to_invoice: '0.000' });

    // Over-credit ceiling: no invoiced qty left -> over_credit
    await expect(credit(inv, 1, 'stock', false)).rejects.toThrow('over_credit');
    // Over-delivery ceiling still holds (gross delivered 3 == ordered 3 -> posting 1 more fails over_delivered)
    await expect(deliver(o, 1)).rejects.toThrow('over_delivered');
    // Over-invoice ceiling still holds (basis 0, invoiced 0 -> to_invoice 0)
    await expect(invoiceOrder(o, 1, false)).rejects.toThrow('over_invoiced');
  });
});

describe('D4 / 0781: app.vat_settled_opening_range', () => {
  it('returns count and total for cleared payments on opening customer invoices and opening supplier bills, while settled VAT stays 0', async () => {
    const office = c.as('office');
    const adminUser = c.as('admin');
    const custOpen = await val<string>(office, `SELECT app.set_customer_opening_balance($1, 250000, '2025-01-10')::text AS v`, [c.p.customer]);
    const suppOpen = await val<string>(adminUser, `SELECT app.set_supplier_opening_balance($1, 400000, '2025-01-10')::text AS v`, [c.p.supplier]);

    // Cleared transfer on customer opening (1500 DH) + uncleared cheque (500 DH, should NOT count)
    await t.asUser(office, (q) =>
      q(`SELECT app.record_customer_payment($1, 'transfer', 150000, '2025-05-10', '{}'::jsonb, NULL, $2::jsonb)`, [
        c.p.customer,
        JSON.stringify([{ document_id: custOpen, amount_centimes: 150000 }]),
      ]),
    );
    await t.asUser(office, (q) =>
      q(`SELECT app.record_customer_payment($1, 'cheque', 50000, '2025-05-12', '{"number":"CH-OPEN"}'::jsonb, NULL, $2::jsonb)`, [
        c.p.customer,
        JSON.stringify([{ document_id: custOpen, amount_centimes: 50000 }]),
      ]),
    );
    // Cleared transfer on supplier opening (2000 DH)
    await t.asUser(adminUser, (q) =>
      q(`SELECT app.record_supplier_payment_once(gen_random_uuid(), $1, 'transfer', 200000, '2025-05-15', '{}'::jsonb, NULL, $2::jsonb)`, [
        c.p.supplier,
        JSON.stringify([{ document_id: suppOpen, amount_centimes: 200000 }]),
      ]),
    );

    const vatSettled = await t.asUser(c.as('owner'), (q) =>
      q<{ side: string; vat_centimes: string }>(`SELECT side, vat_centimes::text FROM app.vat_settled_summary_range('2025-05-01', '2025-05-31')`),
    );
    expect(vatSettled).toEqual([]);

    const opening = await t.asUser(c.as('owner'), (q) =>
      q<{ side: string; payment_count: number; total_centimes: string }>(
        `SELECT side, payment_count, total_centimes::text FROM app.vat_settled_opening_range('2025-05-01', '2025-05-31')`,
      ),
    );
    expect(opening).toEqual([
      { side: 'collected', payment_count: 1, total_centimes: '150000' },
      { side: 'deductible', payment_count: 1, total_centimes: '200000' },
    ]);

    // Cancelled/bounced in same month nets out to 0 -> omitted
    const pay2 = await val<string>(office, `SELECT app.record_customer_payment($1, 'transfer', 20000, '2025-06-05', '{}'::jsonb, NULL, $2::jsonb)::text AS v`, [
      c.p.customer,
      JSON.stringify([{ document_id: custOpen, amount_centimes: 20000 }]),
    ]);
    await t.asUser(office, (q) => q(`SELECT app.set_payment_status($1, 'cancelled', '2025-06-10')`, [pay2]));
    const june = await t.asUser(c.as('owner'), (q) =>
      q(`SELECT * FROM app.vat_settled_opening_range('2025-06-01', '2025-06-30')`),
    );
    expect(june).toEqual([]);

    // Permission and range guards
    await expect(t.asUser(c.as('worker'), (q) => q(`SELECT * FROM app.vat_settled_opening_range('2025-05-01', '2025-05-31')`))).rejects.toThrow('forbidden_role');
    await expect(t.asUser(c.as('owner'), (q) => q(`SELECT * FROM app.vat_settled_opening_range('2025-05-31', '2025-05-01')`))).rejects.toThrow('invalid_event');
  });
});

describe('D5 / 0782: app._buyer_legal company customer legal_name fallback', () => {
  it('falls back to customer name when a company customer has NULL or blank legal_name, allowing the first invoice to post', async () => {
    const owner = c.as('owner');
    const cid = await val<string>(owner, `SELECT app.create_customer($1, 'test/c.jpg', $2::jsonb)::text AS v`, [
      'Menuiserie Atlas',
      JSON.stringify({ is_company: true, ice: '001122334000088', address: '12 rue Atlas', city: 'Casablanca', payment_terms_days: 30 }),
    ]);
    // Approve the new customer's legal check
    const chk = (await admin<{ id: string }>(`SELECT id::text FROM text_checks WHERE subject_type = 'customer' AND subject_id = $1 AND status = 'waiting'`, [cid]))[0]!.id;
    await t.asUser(c.as('checker'), (q) => q('SELECT app.decide_text_check($1, true)', [chk]));

    // Create and post first invoice for this company customer whose legal_name is NULL
    const inv = await val<string>(owner, 'SELECT app.create_invoice($1, $2::jsonb)::text AS v', [
      cid,
      JSON.stringify([chairLine(c, 1, 10000)]),
    ]);
    const missing = await val<string[]>(owner, 'SELECT app.invoice_missing_mentions($1) AS v', [inv]);
    expect(missing).not.toContain('buyer.legal_name');
    expect(missing).toEqual([]);

    await approveInvoiceText(t, c, inv);
    await t.asUser(owner, (q) => q('SELECT app.post_invoice($1, $2)', [inv, c.cat.warehouse]));

    const snap = (await admin<{ buyer_legal: { legal_name: string } }>('SELECT buyer_legal FROM invoices WHERE id = $1', [inv]))[0]!.buyer_legal;
    expect(snap.legal_name).toBe('Menuiserie Atlas');
  });
});
