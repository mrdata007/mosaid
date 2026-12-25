// 0165 (wholesale G3, WARN ONLY, REVIEW STOP money): the customer's exposure, the V-46 warning and the
// colour. Company with prices INCLUDING VAT (seedInvoicing), so every amount below is TTC as typed.
// Every figure is worked out by hand. Test values only.
//
// Plan §8 case (warn only): limit 100 000 DH; invoice INV1 60 000 open; invoice INV2 30 000 paid by a
// cheque still 'recorded' (allocated to INV2); order O1 delivered, not invoiced, 5 000.
//   exposure = 60 000 + 30 000 (pending cheque) + 5 000 = 95 000 DH
//   an order of 6 000 -> 101 000 > 100 000 -> over; one of 5 000 -> 100 000 = limit -> NOT over (equal is not over).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { approveInvoiceText, seedInvoicing, serviceLine, type InvoicingCo } from './fixtures/invoicing.js';

const DH = 100;
let t: TestDb;
let c: InvoicingCo;
let other: InvoicingCo;
let K = '';
let INV1 = '';
let INV2 = '';
let CH = '';

async function val<T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(who, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}
const owner = () => c.as('owner');
let iceSeq = 100;
/** A customer that may be invoiced: legal details approved by the checker (as seedPartners does). */
async function newCustomer(name: string, co: InvoicingCo = c): Promise<string> {
  const ice = String(++iceSeq).padStart(15, '0');
  return t.asAdmin(async (q) => {
    const id = (
      await q<{ id: string }>(
        `INSERT INTO customers (company_id, name, photo_path, legal_name, ice, city, address, payment_terms_days, legal_rev, created_by)
         VALUES ($1, $2, 'test/partner.jpg', $3, $4, 'Casablanca', '3 rue Test', 30, 1, $5) RETURNING id::text AS id`,
        [co.co.companyId, name, `${name} SARL`, ice, co.co.userIds.owner],
      )
    )[0]!.id;
    await q(
      `INSERT INTO text_checks (company_id, subject_type, subject_id, subject_rev, snapshot, status, requested_by, decided_by, decided_at)
       VALUES ($1, 'customer', $2, 1, '{}'::jsonb, 'approved', $3, $4, now())`,
      [co.co.companyId, id, co.co.userIds.owner, co.co.userIds.checker],
    );
    return id;
  });
}

/** A posted invoice for customer `cu` (the first one of a customer gets its text approved). */
async function invoice(cu: string, amount: number, first: boolean): Promise<string> {
  const id = await val<string>(c.as('office'), 'SELECT app.create_invoice($1, $2::jsonb, NULL, NULL)::text AS v', [
    cu,
    JSON.stringify([serviceLine(amount)]),
  ]);
  if (first) await approveInvoiceText(t, c, id);
  await t.asUser(c.as('office'), (q) => q('SELECT app.post_invoice($1, $2)', [id, c.cat.warehouse]));
  return id;
}
const today = () => val<string>(owner(), 'SELECT app.today()::text AS v');
const cheque = (cu: string, amount: number, allocations: object[] = []) =>
  val<string>(
    c.as('office'),
    `SELECT app.record_customer_payment($1, 'cheque'::app.payment_method, $2, app.today(), $3::jsonb, NULL, $4::jsonb, NULL, NULL)::text AS v`,
    [cu, amount, JSON.stringify({ number: `CH-${randomUUID().slice(0, 6)}`, bank_name: 'Banque Test' }), JSON.stringify(allocations)],
  );
const setStatus = (payment: string, status: string) =>
  t.asUser(c.as('office'), (q) => q(`SELECT app.set_payment_status($1, $2::app.payment_status, app.today())`, [payment, status]));
async function order(cu: string, lines: object[]): Promise<{ id: string; lines: string[] }> {
  const id = await val<string>(owner(), 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [cu, JSON.stringify(lines)]);
  const rows = await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM sales_order_lines WHERE sales_order_id = $1 ORDER BY position', [id]));
  return { id, lines: rows.map((r) => r.id) };
}
async function deliver(cu: string, o: { id: string; lines: string[] }, qty: number): Promise<void> {
  const dn = await val<string>(c.as('ventes'), 'SELECT app.create_delivery_note($1, $2::jsonb, $3, NULL, $4)::text AS v', [
    cu,
    JSON.stringify([{ item_id: c.chair, qty, sales_order_line_id: o.lines[0] }]),
    o.id,
    c.cat.warehouse,
  ]);
  await t.asUser(c.as('ventes'), (q) => q('SELECT app.post_delivery_note($1)', [dn]));
}
const chairLine = (qty: number, ttc: number) => ({ item_id: c.chair, qty, unit_price_centimes: ttc, vat_rate_bp: 2000 });

type Exposure = Record<string, string | number | boolean | null>;
const exposure = (cu: string, who: UserCtx = owner()): Promise<Exposure> =>
  t
    .asUser(who, (q) =>
      q<Exposure>(
        `SELECT invoices_open_centimes::int AS open, pending_instruments_centimes::int AS pending, on_account_centimes::int AS on_account,
                receivable_centimes::int AS receivable, delivered_not_invoiced_centimes::int AS dni, open_orders_centimes::int AS orders,
                exposure_centimes::int AS exposure, oldest_overdue_days AS oldest, bounced_count AS bounced_n,
                bounced_centimes::int AS bounced, bounced_unsettled, colour, credit_limit_centimes::int AS lim, warn_pct
           FROM app.customer_exposure($1)`,
        [cu],
      ),
    )
    .then((r) => r[0]!);
const check = (cu: string, extra: number, exclude: string | null = null, who: UserCtx = owner()) =>
  t
    .asUser(who, (q) =>
      q<Exposure>(
        `SELECT exposure_centimes::int AS exposure, total_after_centimes::int AS total, over_limit, over_days, warn, colour
           FROM app.credit_check($1, $2, $3)`,
        [cu, extra, exclude],
      ),
    )
    .then((r) => r[0]!);
const colour = (cu: string, who: UserCtx = owner()) => val<string>(who, 'SELECT app.customer_credit_colour($1) AS v', [cu]);
const setCredit = (cu: string, limit: number | null, days: number | null, who: UserCtx = c.as('finance')) =>
  val<string>(who, 'SELECT app.set_customer_credit($1, $2, $3)::text AS v', [cu, limit, days]);

beforeAll(async () => {
  t = await createTestDb();
  c = await seedInvoicing(t, 'Grossiste Crédit');
  other = await seedInvoicing(t, 'Grossiste Voisin Crédit');
  await t.asUser(owner(), (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'opening', 50, 1900000, 'test', NULL)`, [c.chair, c.cat.warehouse]));
  K = await newCustomer('Client Crédit');
  INV1 = await invoice(K, 60_000 * DH, true);
  INV2 = await invoice(K, 30_000 * DH, false);
  CH = await cheque(K, 30_000 * DH, [{ document_id: INV2, amount_centimes: 30_000 * DH }]);
  const o1 = await order(K, [chairLine(1, 5_000 * DH)]);
  await deliver(K, o1, 1);
});
afterAll(async () => {
  await t.db.close();
});

describe('exposure, hand-checked (plan §8, warn only)', () => {
  it('no limit typed: figures shown, colour green, no warning (today\'s behaviour)', async () => {
    expect(await exposure(K)).toMatchObject({
      open: 60_000 * DH,
      pending: 30_000 * DH,
      on_account: 0,
      receivable: 90_000 * DH,
      dni: 5_000 * DH,
      orders: 0,
      exposure: 95_000 * DH,
      oldest: null,
      bounced_n: 0,
      bounced_unsettled: false,
      colour: 'green',
      lim: null,
      warn_pct: 80,
    });
    expect(await check(K, 1_000_000 * DH)).toMatchObject({ over_limit: false, over_days: false, warn: false, colour: 'green' });
  });

  it('limit 100 000: 6 000 more is over, 5 000 more is exactly the limit and NOT over; 95 % -> orange', async () => {
    await setCredit(K, 100_000 * DH, null);
    expect(await check(K, 6_000 * DH)).toEqual({
      exposure: 95_000 * DH,
      total: 101_000 * DH,
      over_limit: true,
      over_days: false,
      warn: true,
      colour: 'red',
    });
    expect(await check(K, 5_000 * DH)).toEqual({
      exposure: 95_000 * DH,
      total: 100_000 * DH,
      over_limit: false,
      over_days: false,
      warn: false,
      colour: 'orange',
    });
    expect(await exposure(K)).toMatchObject({ exposure: 95_000 * DH, colour: 'orange', lim: 100_000 * DH });
    expect(await colour(K, c.as('ventes'))).toBe('orange');
  });

  it('an open order counts (not delivered); the order being looked at is not counted twice', async () => {
    const o2 = await order(K, [chairLine(2, 1_000 * DH)]);
    expect(await exposure(K)).toMatchObject({ orders: 2_000 * DH, exposure: 97_000 * DH });
    expect(await check(K, 2_000 * DH, o2.id)).toMatchObject({ exposure: 95_000 * DH, total: 97_000 * DH, over_limit: false });
    // half delivered: 1 000 delivered not invoiced, 1 000 still to deliver
    await deliver(K, o2, 1);
    expect(await exposure(K)).toMatchObject({ dni: 6_000 * DH, orders: 1_000 * DH, exposure: 97_000 * DH });
    // closing the order drops what will not be delivered
    await t.asUser(owner(), (q) => q('SELECT app.close_sales_order($1)', [o2.id]));
    expect(await exposure(K)).toMatchObject({ dni: 6_000 * DH, orders: 0, exposure: 96_000 * DH });
    // another customer's order cannot be excluded
    const L = await newCustomer('Client L');
    const oL = await order(L, [chairLine(1, 100 * DH)]);
    await expect(check(K, 0, oL.id)).rejects.toThrow('not_found');
    await expect(check(K, -1)).rejects.toThrow('invalid_amount');
  });

  it('a pending cheque counts ONCE, allocated or not', async () => {
    // same figures with the cheque NOT allocated: INV3 30 000 stays open, cheque 30 000 on account
    const U = await newCustomer('Client Non Alloué');
    await invoice(U, 60_000 * DH, true);
    await invoice(U, 30_000 * DH, false);
    const ch = await cheque(U, 30_000 * DH);
    expect(await exposure(U)).toMatchObject({ open: 90_000 * DH, pending: 30_000 * DH, on_account: 30_000 * DH, receivable: 90_000 * DH });
    // clearing it lowers the receivable by 30 000 (it now pays nothing in particular: on account)
    await setStatus(ch, 'cleared');
    expect(await exposure(U)).toMatchObject({ open: 90_000 * DH, pending: 0, on_account: 30_000 * DH, receivable: 60_000 * DH });
  });

  it('clearing the allocated cheque lowers the exposure by 30 000', async () => {
    const before = (await exposure(K)).exposure as number;
    await setStatus(CH, 'deposited');
    expect((await exposure(K)).exposure).toBe(before);
    await setStatus(CH, 'cleared');
    expect(await exposure(K)).toMatchObject({ pending: 0, exposure: before - 30_000 * DH });
  });

  it('a bounced cheque: shown apart, not added twice (the invoice is open again), colour red', async () => {
    const before = (await exposure(K)).exposure as number;
    await setStatus(CH, 'bounced');
    const e = await exposure(K);
    // INV2 is open again: + 30 000, the cheque is shown apart
    expect(e).toMatchObject({ open: 90_000 * DH, pending: 0, bounced_n: 1, bounced: 30_000 * DH, bounced_unsettled: true, colour: 'red' });
    expect(e.exposure).toBe(before + 30_000 * DH);
    // paid in cash afterwards: settled, back to the limit rule
    await val<string>(
      c.as('office'),
      `SELECT app.record_customer_payment($1, 'transfer'::app.payment_method, $2, app.today(), '{}'::jsonb, NULL, $3::jsonb, NULL, NULL)::text AS v`,
      [K, 30_000 * DH, JSON.stringify([{ document_id: INV2, amount_centimes: 30_000 * DH }])],
    );
    expect(await exposure(K)).toMatchObject({ bounced_n: 1, bounced_unsettled: false, exposure: before });
  });

  it('days late: an invoice 40 days past due is over a 30-day maximum -> red and warn', async () => {
    const D = await newCustomer('Client Retard');
    const d = await today();
    const minus = (n: number) => val<string>(owner(), `SELECT ($1::date - $2::int)::text AS v`, [d, n]);
    // an opening balance (kind 'opening', counted like an invoice) dated 70 days ago, due 40 days ago
    await val<string>(c.as('office'), 'SELECT app.set_customer_opening_balance($1, $2, $3::date, $4::date)::text AS v', [
      D,
      1_000 * DH,
      await minus(70),
      await minus(40),
    ]);
    expect(await exposure(D)).toMatchObject({ oldest: 40, colour: 'green' });
    await setCredit(D, null, 30);
    expect(await check(D, 0)).toMatchObject({ over_limit: false, over_days: true, warn: true, colour: 'red' });
    await setCredit(D, null, 40);
    expect(await check(D, 0)).toMatchObject({ over_days: false, warn: false, colour: 'green' });
    // an unrelated INV1 untouched
    expect(INV1).toBeTruthy();
  });
});

describe('rights and writes', () => {
  it('reads: exposure / credit_check need payments.view; the colour needs sales.view or payments.view; company wall', async () => {
    await expect(exposure(K, c.as('checker'))).rejects.toThrow('forbidden_role');
    await expect(check(K, 0, null, c.as('checker'))).rejects.toThrow('forbidden_role');
    expect(await colour(K, c.as('checker'))).toBeTruthy(); // checker holds sales.view
    await expect(colour(K, c.as('production'))).rejects.toThrow('forbidden_role');
    await expect(colour(K, c.as('rep'))).rejects.toThrow('forbidden_role');
    await expect(exposure(K, other.as('owner'))).rejects.toThrow('not_found');
    await expect(colour(K, other.as('owner'))).rejects.toThrow('not_found');
  });

  it('set_customer_credit: credit.manage only (finance, admin, owner; not ventes); bounds; unknown customer', async () => {
    await expect(setCredit(K, 1, null, c.as('ventes'))).rejects.toThrow('forbidden_role');
    await expect(setCredit(K, 1, null, c.as('checker'))).rejects.toThrow('forbidden_role');
    expect(await setCredit(K, 200_000 * DH, null, c.as('admin'))).toBe(K);
    expect(await setCredit(K, 100_000 * DH, null, owner())).toBe(K);
    await expect(setCredit(K, -1, null)).rejects.toThrow('invalid_amount');
    await expect(setCredit(K, 1_000_000_000_001, null)).rejects.toThrow('invalid_amount');
    await expect(setCredit(K, null, 3651)).rejects.toThrow('invalid_event');
    await expect(setCredit(randomUUID(), 1, null)).rejects.toThrow('not_found');
    await expect(setCredit(K, 1, null, other.as('owner'))).rejects.toThrow('not_found');
  });

  it('customers.update cannot write the credit fields', async () => {
    for (const key of ['credit_limit_centimes', 'max_overdue_days']) {
      await expect(
        t.asUser(owner(), (q) => q('SELECT app.update_customer($1, $2::jsonb)', [K, JSON.stringify({ [key]: 1 })])),
      ).rejects.toThrow('invalid_event');
    }
    expect(await exposure(K)).toMatchObject({ lim: 100_000 * DH });
  });

  it('the change is audited', async () => {
    const rows = await t.asAdmin((q) =>
      q<{ n: number }>(
        `SELECT count(*)::int AS n FROM audit_log WHERE table_name = 'customers' AND row_id = $1 AND (new_row ->> 'credit_limit_centimes') IS NOT NULL`,
        [K],
      ),
    );
    expect(rows[0]!.n).toBeGreaterThan(0);
  });

  it('set_customer_credit_once: a replay returns the first result, other content -> invalid_event', async () => {
    const ev = randomUUID();
    const once = (limit: number | null) =>
      val<string>(c.as('finance'), 'SELECT app.set_customer_credit_once($1, $2, $3, NULL)::text AS v', [ev, K, limit]);
    expect(await once(150_000 * DH)).toBe(K);
    await setCredit(K, 100_000 * DH, null);
    expect(await once(150_000 * DH)).toBe(K);
    // the replay did not run again
    expect(await exposure(K)).toMatchObject({ lim: 100_000 * DH });
    await expect(once(1)).rejects.toThrow('invalid_event');
    await expect(
      val<string>(c.as('ventes'), 'SELECT app.set_customer_credit_once($1, $2, 1, NULL)::text AS v', [randomUUID(), K]),
    ).rejects.toThrow('forbidden_role');
  });

  it('warning %: credit.manage, 1..100; 99 % turns the 95 % customer green', async () => {
    const setPct = (p: number, who: UserCtx = c.as('finance')) => t.asUser(who, (q) => q('SELECT app.set_credit_warn_pct($1)', [p]));
    await expect(setPct(50, c.as('ventes'))).rejects.toThrow('forbidden_role');
    await expect(setPct(0)).rejects.toThrow('invalid_event');
    await expect(setPct(101)).rejects.toThrow('invalid_event');
    const e = await exposure(K);
    await setPct(100);
    const pct = ((e.exposure as number) * 100) / (e.lim as number);
    expect(await colour(K)).toBe(pct > 100 ? 'red' : 'green');
    await setPct(80);
  });
});

// 0169 (QA finding 1): a posted bon de retour lowers "delivered not invoiced"; open orders use ordered - returned.
describe('exposure net of bons de retour (G3 x G6, 0169)', () => {
  async function deliverNote(cu: string, o: { id: string; lines: string[] }, qty: number): Promise<{ dn: string; dnl: string }> {
    const dn = await val<string>(c.as('ventes'), 'SELECT app.create_delivery_note($1, $2::jsonb, $3, NULL, $4)::text AS v', [
      cu,
      JSON.stringify([{ item_id: c.chair, qty, sales_order_line_id: o.lines[0] }]),
      o.id,
      c.cat.warehouse,
    ]);
    await t.asUser(c.as('ventes'), (q) => q('SELECT app.post_delivery_note($1)', [dn]));
    const rows = await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM delivery_note_lines WHERE delivery_note_id = $1', [dn]));
    return { dn, dnl: rows[0]!.id };
  }
  async function returnPosted(n: { dn: string; dnl: string }, qty: number): Promise<void> {
    const br = await val<string>(c.as('ventes'), 'SELECT app.create_delivery_return($1, $2::jsonb, $3, NULL, NULL, NULL)::text AS v', [
      n.dn,
      JSON.stringify([{ delivery_note_line_id: n.dnl, qty }]),
      'refus',
    ]);
    await t.asUser(c.as('ventes'), (q) => q('SELECT app.post_delivery_return($1)', [br]));
  }
  const setPolicy = (policy: 'order' | 'delivery') =>
    val<string>(owner(), 'SELECT app.save_item($1::jsonb)::text AS v', [JSON.stringify({ id: c.chair, invoice_policy: policy })]);

  it('10 x 400.00 delivered, BR of 3 posted -> 2 800.00; the 7 invoiced -> 2 800.00 in total (not 4 000.00)', async () => {
    const R = await newCustomer('Client Retour Crédit');
    const o = await order(R, [chairLine(10, 400 * DH)]);
    const n = await deliverNote(R, o, 10);
    expect(await exposure(R)).toMatchObject({ dni: 4_000 * DH, orders: 0, exposure: 4_000 * DH });
    await returnPosted(n, 3);
    expect(await exposure(R)).toMatchObject({ open: 0, dni: 2_800 * DH, orders: 0, exposure: 2_800 * DH });
    const inv = await val<string>(c.as('ventes'), 'SELECT app.create_invoice_from_delivery_notes($1::uuid[])::text AS v', [[n.dn]]);
    await approveInvoiceText(t, c, inv);
    await t.asUser(c.as('office'), (q) => q('SELECT app.post_invoice($1, NULL)', [inv]));
    expect(await exposure(R)).toMatchObject({ open: 2_800 * DH, dni: 0, orders: 0, exposure: 2_800 * DH });
  });

  it('partly delivered then partly returned: open = ordered - returned - (delivered - returned), both policies', async () => {
    for (const policy of ['order', 'delivery'] as const) {
      await setPolicy(policy);
      const P = await newCustomer(`Client Retour Partiel ${policy}`);
      const o = await order(P, [chairLine(10, 400 * DH)]);
      const n = await deliverNote(P, o, 5);
      await returnPosted(n, 2);
      // delivered net 3 (1 200.00) + still to deliver 5 (2 000.00); the 2 returned count nowhere
      expect(await exposure(P)).toMatchObject({ dni: 1_200 * DH, orders: 2_000 * DH, exposure: 3_200 * DH });
      await t.asUser(owner(), (q) => q('SELECT app.close_sales_order($1)', [o.id]));
      expect(await exposure(P)).toMatchObject({ dni: 1_200 * DH, orders: 0, exposure: 1_200 * DH });
    }
    await setPolicy('order');
  });
});
