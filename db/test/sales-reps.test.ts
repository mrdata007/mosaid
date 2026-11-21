// 0166 (wholesale G4, REVIEW STOP: new row rule, phone writes): sales reps.
//   - portfolio: customers.salesperson_user_id (sales.manage), quote / order salesperson at insert
//   - the row rule: rep A reads nothing of rep B's customers (customers, quotes, orders, notes, colour,
//     prices); scope 'all' (role or person setting, guard of set_discount_limit) sees every customer
//   - sales.own never returns a cost, an exposure amount or another customer's price
//   - rep drafts: create / update / submit to the office, replay-safe, in scope only; a rep never
//     numbers, sends or confirms; the discount limit of G2 applies
//   - delivery zones, visit note; company wall
// Test values only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { seedInvoicing, serviceLine, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
let c: InvoicingCo;
let other: InvoicingCo;
let repA: UserCtx;
let repB: UserCtx;
let CA = '';
let CB = '';
let CN = '';
let quoteB = '';
let orderB = '';

async function val<T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> {
  const rows = await t.asUser(who, (q) => q<{ v: T }>(sql, params));
  return rows[0]!.v;
}
const owner = () => c.as('owner');
const newCustomer = (name: string, co: InvoicingCo = c) =>
  val<string>(co.as('owner'), 'SELECT app.create_customer($1, $2)::text AS v', [name, `file:${randomUUID()}`]);
const setRep = (cu: string, user: string | null, who: UserCtx = c.as('ventes')) =>
  t.asUser(who, (q) => q('SELECT app.set_customer_salesperson($1, $2)', [cu, user]));
const setScope = (role: string | null, user: string | null, scope: string | null, who: UserCtx = c.as('admin')) =>
  t.asUser(who, (q) => q('SELECT app.set_rep_scope($1, $2, $3)', [role, user, scope]));

type Row = Record<string, unknown>;
const repCustomers = (who: UserCtx) => val<Row[]>(who, 'SELECT app.rep_customers() AS v');
const repQuotes = (who: UserCtx) => val<Row[]>(who, 'SELECT app.rep_quotes() AS v');
const repOrders = (who: UserCtx) => val<Row[]>(who, 'SELECT app.rep_orders() AS v');
const repQuote = (who: UserCtx, id: string) => val<Row | null>(who, 'SELECT app.rep_quote($1) AS v', [id]);
const ids = (rows: Row[]) => rows.map((r) => r.customerId ?? r.id).sort();

const createOnce = (who: UserCtx, ev: string, cu: string, lines: object[], deviceAt: string | null = '2026-11-19T08:00:00Z') =>
  val<string>(who, 'SELECT app.rep_create_quote_once($1, $2, $3::jsonb, $4::timestamptz)::text AS v', [ev, cu, JSON.stringify(lines), deviceAt]);
const updateOnce = (who: UserCtx, ev: string, q: string, lines: object[], deviceAt: string | null = '2026-11-19T08:05:00Z') =>
  val<string>(who, 'SELECT app.rep_update_quote_once($1, $2, $3::jsonb, $4::timestamptz)::text AS v', [ev, q, JSON.stringify(lines), deviceAt]);
const submitOnce = (who: UserCtx, ev: string, q: string, deviceAt: string | null = '2026-11-19T08:10:00Z') =>
  val<string>(who, 'SELECT app.rep_submit_quote_once($1, $2, $3::timestamptz)::text AS v', [ev, q, deviceAt]);
const quoteRow = async (id: string) =>
  (
    await t.asAdmin((q) =>
      q<Row>(
        `SELECT status::text, number, source, salesperson_user_id::text AS salesperson, created_by::text AS created_by,
                device_at IS NOT NULL AS has_device, submitted_at IS NOT NULL AS submitted, submitted_by::text AS submitted_by,
                ttc_centimes::int AS ttc
           FROM quotes WHERE id = $1`,
        [id],
      ),
    )
  )[0]!;

beforeAll(async () => {
  t = await createTestDb();
  c = await seedInvoicing(t, 'Grossiste Reps');
  other = await seedInvoicing(t, 'Grossiste Voisin Reps');
  repA = c.as('rep');
  // A second rep on the rep role.
  const b = await t.asAdmin(async (q) => {
    const u = (await q<{ id: string }>(`INSERT INTO users (display_name) VALUES ('Rep B') RETURNING id::text AS id`))[0]!.id;
    await q('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [c.co.companyId, u, c.co.roleIds.rep]);
    return u;
  });
  repB = { userId: b, companyId: c.co.companyId };
  CA = await newCustomer('Client du rep A');
  CB = await newCustomer('Client du rep B');
  CN = await newCustomer('Client sans rep');
  await setRep(CA, repA.userId);
  await setRep(CB, repB.userId);
  // the office writes a quote and an order for B's customer
  quoteB = await val<string>(c.as('ventes'), 'SELECT app.create_quote($1, $2::jsonb)::text AS v', [CB, JSON.stringify([serviceLine(10000)])]);
  orderB = await val<string>(owner(), 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [CB, JSON.stringify([serviceLine(20000)])]);
  await t.asUser(owner(), (q) => q('SELECT app.save_item($1::jsonb)', [JSON.stringify({ id: c.chair, sale_price_centimes: 50000, sale_vat_rate_bp: 2000 })]));
});
afterAll(async () => {
  await t.db.close();
});

describe('template and portfolio', () => {
  it('rep role holds sales.own and sale_prices.view (and still chatter.post)', async () => {
    const has = (code: string) => val<boolean>(repA, 'SELECT app.has_permission($1) AS v', [code]);
    expect(await has('sales.own')).toBe(true);
    expect(await has('sale_prices.view')).toBe(true);
    expect(await has('chatter.post')).toBe(true);
    expect(await has('sales.view')).toBe(false);
    expect(await has('costs.view')).toBe(false);
    expect(await has('payments.view')).toBe(false);
  });

  it('set_customer_salesperson: sales.manage; unknown person / other company -> not_found; rep cannot', async () => {
    await expect(setRep(CN, repA.userId, repA)).rejects.toThrow('forbidden_role');
    await expect(setRep(CN, randomUUID())).rejects.toThrow('not_found');
    await expect(setRep(CN, other.co.userIds.rep)).rejects.toThrow('not_found');
    await expect(setRep(CA, repA.userId, other.as('ventes'))).rejects.toThrow('not_found');
  });

  it('a quote takes its customer\'s rep, else its author; an order takes its quote\'s, else the customer\'s, else its author', async () => {
    expect(await quoteRow(quoteB)).toMatchObject({ salesperson: repB.userId, source: 'office', created_by: c.co.userIds.ventes });
    const qn = await val<string>(c.as('ventes'), 'SELECT app.create_quote($1, $2::jsonb)::text AS v', [CN, JSON.stringify([serviceLine(100)])]);
    expect(await quoteRow(qn)).toMatchObject({ salesperson: c.co.userIds.ventes });
    const sp = async (o: string) =>
      (await t.asAdmin((q) => q<{ v: string }>('SELECT salesperson_user_id::text AS v FROM sales_orders WHERE id = $1', [o])))[0]!.v;
    expect(await sp(orderB)).toBe(repB.userId);
    const on = await val<string>(owner(), 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [CN, JSON.stringify([serviceLine(100)])]);
    expect(await sp(on)).toBe(c.co.userIds.owner);
    // the quote's salesperson wins over the customer's (the customer changed hands meanwhile)
    const qa = await val<string>(c.as('ventes'), 'SELECT app.create_quote($1, $2::jsonb)::text AS v', [CA, JSON.stringify([serviceLine(100)])]);
    await setRep(CA, repB.userId);
    const oa = await val<string>(c.as('ventes'), 'SELECT app.confirm_quote($1)::text AS v', [qa]);
    expect(await sp(oa)).toBe(repA.userId);
    await setRep(CA, repA.userId);
  });
});

describe('the row rule (own customers only by default)', () => {
  it('rep A sees only his customers, quotes and orders; rep B only his', async () => {
    expect((await repCustomers(repA)).map((r) => r.id)).toEqual([CA]);
    expect((await repCustomers(repB)).map((r) => r.id)).toEqual([CB]);
    expect((await repQuotes(repA)).filter((r) => r.customerId !== CA)).toEqual([]);
    expect((await repQuotes(repB)).map((r) => r.id)).toContain(quoteB);
    expect(await repOrders(repA)).toEqual(expect.not.arrayContaining([expect.objectContaining({ id: orderB })]));
    expect((await repOrders(repA)).filter((r) => r.customerId !== CA)).toEqual([]);
    expect((await repOrders(repB)).map((r) => r.id)).toContain(orderB);
    expect(await repQuote(repA, quoteB)).toBeNull();
    expect(await repQuote(repB, quoteB)).toMatchObject({ id: quoteB, customerId: CB, status: 'draft' });
  });

  it('rep A gets no note, no colour and no price of B\'s customer', async () => {
    await expect(val(repA, `SELECT app.chatter_summary('customer', $1) AS v`, [CB])).rejects.toThrow('forbidden_role');
    await expect(val(repA, `SELECT app.chatter_summary('quote', $1) AS v`, [quoteB])).rejects.toThrow('forbidden_role');
    await expect(val(repA, 'SELECT app.customer_credit_colour($1) AS v', [CB])).rejects.toThrow('forbidden_role');
    await expect(val(repA, 'SELECT (app.price_for($1, $2, NULL, 1)).price_centimes AS v', [CB, c.chair])).rejects.toThrow('not_found');
    expect(await val(repA, 'SELECT (app.price_for($1, $2, NULL, 1)).price_centimes::int AS v', [CA, c.chair])).toBe(50000);
    expect(await val(repA, 'SELECT (app.price_for(NULL, $1, NULL, 1)).price_centimes::int AS v', [c.chair])).toBe(50000);
    // customer prices: B's own price is invisible to rep A (RLS), visible to the office
    await t.asUser(owner(), (q) =>
      q('SELECT app.save_customer_price($1::jsonb)', [JSON.stringify({ customer_id: CB, item_id: c.chair, price_centimes: 45000 })]),
    );
    await t.asUser(owner(), (q) =>
      q('SELECT app.save_customer_price($1::jsonb)', [JSON.stringify({ customer_id: CA, item_id: c.chair, price_centimes: 48000 })]),
    );
    const seen = (who: UserCtx) => val<string[]>(who, 'SELECT coalesce(array_agg(customer_id::text ORDER BY customer_id), $1) AS v FROM customer_item_prices', ['{}']);
    expect(await seen(repA)).toEqual([CA]);
    expect((await seen(c.as('ventes'))).sort()).toEqual([CA, CB].sort());
    // and none of the raw sales tables
    expect(await val<number>(repA, 'SELECT count(*)::int AS v FROM quotes')).toBe(0);
    expect(await val<number>(repA, 'SELECT count(*)::int AS v FROM customers')).toBe(0);
  });

  it('rep_customers: colour and open balance, never an exposure amount or a cost', async () => {
    const [row] = await repCustomers(repA);
    expect(Object.keys(row!).sort()).toEqual(
      ['city', 'colour', 'id', 'name', 'openBalanceCentimes', 'phone', 'photoPath', 'salespersonUserId', 'visitNote', 'zoneId', 'zoneName'].sort(),
    );
    expect(row).toMatchObject({ id: CA, colour: 'green', openBalanceCentimes: 0 });
    // a red customer shows red, still without the figure
    await t.asUser(c.as('finance'), (q) => q('SELECT app.set_customer_credit($1, 0, NULL)', [CA]));
    const o = await val<string>(owner(), 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [CA, JSON.stringify([serviceLine(5000)])]);
    expect((await repCustomers(repA))[0]).toMatchObject({ colour: 'red' });
    expect(JSON.stringify(await repCustomers(repA))).not.toMatch(/exposure|cost|limit/i);
    await t.asUser(owner(), (q) => q('SELECT app.cancel_sales_order($1)', [o])).catch(() => undefined);
    await t.asUser(c.as('finance'), (q) => q('SELECT app.set_customer_credit($1, NULL, NULL)', [CA]));
  });

  it('scope all (person or role setting) sees every customer; the person row beats the role row', async () => {
    await setScope(null, repA.userId, 'all');
    expect(ids(await repCustomers(repA))).toEqual([CA, CB, CN, c.p.customer].sort());
    expect((await repQuotes(repA)).map((r) => r.id)).toContain(quoteB);
    expect(await repQuote(repA, quoteB)).toMatchObject({ id: quoteB });
    expect(await val(repA, 'SELECT (app.price_for($1, $2, NULL, 1)).price_centimes::int AS v', [CB, c.chair])).toBe(45000);
    await setScope(null, repA.userId, null);
    expect(ids(await repCustomers(repA))).toEqual([CA]);
    // role 'all', person 'own'
    await setScope(c.co.roleIds.rep, null, 'all');
    expect(ids(await repCustomers(repB))).toEqual([CA, CB, CN, c.p.customer].sort());
    await setScope(null, repB.userId, 'own');
    expect(ids(await repCustomers(repB))).toEqual([CB]);
    expect(ids(await repCustomers(repA))).toEqual([CA, CB, CN, c.p.customer].sort());
    await setScope(c.co.roleIds.rep, null, null);
    await setScope(null, repB.userId, null);
    expect(ids(await repCustomers(repA))).toEqual([CA]);
  });

  it('set_rep_scope: guard of set_discount_limit; overview', async () => {
    await expect(setScope(null, repA.userId, 'all', c.as('ventes'))).rejects.toThrow('forbidden_role');
    await expect(setScope(null, repA.userId, 'all', repA)).rejects.toThrow('forbidden_role');
    await expect(setScope(c.co.roleIds.owner, null, 'all')).rejects.toThrow('owner_role_locked');
    await expect(setScope(c.co.roleIds.admin, null, 'all')).rejects.toThrow('forbidden_role');
    await expect(setScope(null, c.co.userIds.admin, 'all')).rejects.toThrow('forbidden_role');
    await expect(setScope(null, repA.userId, 'some')).rejects.toThrow('invalid_event');
    await expect(setScope(repA.userId, repA.userId, 'all')).rejects.toThrow('invalid_event');
    await expect(setScope(null, repA.userId, 'all', other.as('admin'))).rejects.toThrow('not_found');
    await setScope(c.co.roleIds.rep, null, 'all', owner());
    const ov = await t.asUser(c.as('admin'), (q) => q<Row>('SELECT kind, user_id::text AS user_id, role_id::text AS role_id, scope, effective FROM app.rep_scopes_overview()'));
    expect(ov.find((r) => r.kind === 'role' && r.role_id === c.co.roleIds.rep)).toMatchObject({ scope: 'all', effective: 'all' });
    expect(ov.find((r) => r.kind === 'person' && r.user_id === repB.userId)).toMatchObject({ scope: null, effective: 'all' });
    expect(ov.find((r) => r.kind === 'person' && r.user_id === c.co.userIds.ventes)).toMatchObject({ effective: 'all' });
    await setScope(c.co.roleIds.rep, null, null, owner());
    await expect(t.asUser(repA, (q) => q('SELECT * FROM app.rep_scopes_overview()'))).rejects.toThrow('forbidden_role');
    expect(await val(repA, 'SELECT app.my_rep_scope() AS v')).toBe('own');
    expect(await val(c.as('ventes'), 'SELECT app.my_rep_scope() AS v')).toBe('all');
  });

  it('the shop account and other roles get nothing', async () => {
    for (const role of ['worker', 'magasin', 'production'] as const) {
      await expect(repCustomers(c.as(role))).rejects.toThrow('forbidden_role');
      await expect(repQuotes(c.as(role))).rejects.toThrow('forbidden_role');
    }
    // another company's rep sees none of ours
    expect(await repCustomers(other.as('rep'))).toEqual([]);
  });
});

describe('rep drafts', () => {
  let q = '';
  const ev = randomUUID();

  it('create (replay-safe): a draft, source rep, device time + server time, his customer\'s salesperson; no number', async () => {
    q = await createOnce(repA, ev, CA, [serviceLine(12000)]);
    expect(await createOnce(repA, ev, CA, [serviceLine(12000)])).toBe(q);
    await expect(createOnce(repA, ev, CA, [serviceLine(13000)])).rejects.toThrow('invalid_event');
    expect(await val<number>(owner(), `SELECT count(*)::int AS v FROM quotes WHERE customer_id = $1 AND source = 'rep'`, [CA])).toBe(1);
    expect(await quoteRow(q)).toMatchObject({
      status: 'draft',
      number: null,
      source: 'rep',
      salesperson: repA.userId,
      created_by: repA.userId,
      has_device: true,
      submitted: false,
      ttc: 12000,
    });
    expect(await repQuote(repA, q)).toMatchObject({ id: q, source: 'rep', deviceAt: expect.any(String), lines: [expect.objectContaining({ unitPriceCentimes: 12000 })] });
  });

  it('out of scope -> not_found; the discount limit of G2 applies to the rep (0 % by default)', async () => {
    await expect(createOnce(repA, randomUUID(), CB, [serviceLine(100)])).rejects.toThrow('not_found');
    await expect(createOnce(repA, randomUUID(), randomUUID(), [serviceLine(100)])).rejects.toThrow('not_found');
    await expect(createOnce(repA, randomUUID(), CA, [{ item_id: c.chair, qty: 1, unit_price_centimes: 40000, vat_rate_bp: 2000 }])).rejects.toThrow(
      'discount_over_limit',
    );
    // at his customer's own price (48 000): accepted
    const ok = await createOnce(repA, randomUUID(), CA, [{ item_id: c.chair, qty: 1, unit_price_centimes: 48000, vat_rate_bp: 2000 }]);
    expect(await quoteRow(ok)).toMatchObject({ ttc: 48000 });
  });

  it('update (replay-safe) replaces the lines; out of scope / office quote -> refused', async () => {
    const u = randomUUID();
    expect(await updateOnce(repA, u, q, [serviceLine(15000), serviceLine(500, 'Transport')])).toBe(q);
    expect(await updateOnce(repA, u, q, [serviceLine(15000), serviceLine(500, 'Transport')])).toBe(q);
    expect(await quoteRow(q)).toMatchObject({ ttc: 15500 });
    await expect(updateOnce(repA, u, q, [serviceLine(1)])).rejects.toThrow('invalid_event');
    await expect(updateOnce(repA, randomUUID(), quoteB, [serviceLine(1)])).rejects.toThrow('not_found');
    // an office draft of his own customer is not a rep draft
    const office = await val<string>(c.as('ventes'), 'SELECT app.create_quote($1, $2::jsonb)::text AS v', [CA, JSON.stringify([serviceLine(100)])]);
    await expect(updateOnce(repA, randomUUID(), office, [serviceLine(1)])).rejects.toThrow('already_decided');
  });

  it('a rep never numbers, sends or confirms', async () => {
    await expect(t.asUser(repA, (x) => x('SELECT app.send_quote($1)', [q]))).rejects.toThrow('forbidden_role');
    await expect(t.asUser(repA, (x) => x('SELECT app.confirm_quote($1)', [q]))).rejects.toThrow('forbidden_role');
    await expect(t.asUser(repA, (x) => x('SELECT app.create_quote($1, $2::jsonb)', [CA, JSON.stringify([serviceLine(1)])]))).rejects.toThrow('forbidden_role');
    await expect(t.asUser(repA, (x) => x('SELECT app.update_quote($1, $2::jsonb, NULL)', [q, JSON.stringify([serviceLine(1)])]))).rejects.toThrow('forbidden_role');
  });

  it('submit to the office (replay-safe): submitted, still a draft without a number; then locked for the rep', async () => {
    const empty = await createOnce(repA, randomUUID(), CA, []);
    await expect(submitOnce(repA, randomUUID(), empty)).rejects.toThrow('empty_document');
    const s = randomUUID();
    expect(await submitOnce(repA, s, q)).toBe(q);
    expect(await submitOnce(repA, s, q)).toBe(q);
    expect(await quoteRow(q)).toMatchObject({ status: 'draft', number: null, submitted: true, submitted_by: repA.userId });
    await expect(submitOnce(repA, randomUUID(), q)).rejects.toThrow('already_decided');
    await expect(updateOnce(repA, randomUUID(), q, [serviceLine(1)])).rejects.toThrow('already_decided');
    await expect(submitOnce(repB, randomUUID(), q)).rejects.toThrow('not_found');
    // the office confirms with the normal op: the order keeps the rep as salesperson
    const order = await val<string>(c.as('ventes'), 'SELECT app.confirm_quote($1)::text AS v', [q]);
    expect(await quoteRow(q)).toMatchObject({ status: 'accepted', submitted: true });
    expect(
      (await t.asAdmin((x) => x<{ v: string }>('SELECT salesperson_user_id::text AS v FROM sales_orders WHERE id = $1', [order])))[0]!.v,
    ).toBe(repA.userId);
    expect((await repOrders(repA)).map((r) => r.id)).toContain(order);
  });

  it('every rep write needs sales.own', async () => {
    await expect(createOnce(c.as('ventes'), randomUUID(), CA, [serviceLine(1)])).rejects.toThrow('forbidden_role');
    await expect(createOnce(c.as('worker'), randomUUID(), CA, [serviceLine(1)])).rejects.toThrow('forbidden_role');
  });

  it('replay with advancing deviceAt succeeds for create/update/submit while payload conflict still throws invalid_event (T21-001)', async () => {
    const evCreate = randomUUID();
    const q1 = await createOnce(repA, evCreate, CA, [serviceLine(7000)], '2026-11-20T22:18:00.000Z');
    // Same business payload, newer deviceAt (or null) -> idempotent replay
    expect(await createOnce(repA, evCreate, CA, [serviceLine(7000)], '2026-11-20T22:18:02.000Z')).toBe(q1);
    expect(await createOnce(repA, evCreate, CA, [serviceLine(7000)], null)).toBe(q1);
    // Different business payload (lines or customer) -> invalid_event
    await expect(createOnce(repA, evCreate, CA, [serviceLine(7500)], '2026-11-20T22:18:02.000Z')).rejects.toThrow('invalid_event');
    await expect(createOnce(repA, evCreate, CB, [serviceLine(7000)], '2026-11-20T22:18:02.000Z')).rejects.toThrow('invalid_event');

    const evUpdate = randomUUID();
    expect(await updateOnce(repA, evUpdate, q1, [serviceLine(8000)], '2026-11-20T22:19:00.000Z')).toBe(q1);
    expect(await updateOnce(repA, evUpdate, q1, [serviceLine(8000)], '2026-11-20T22:19:03.000Z')).toBe(q1);
    await expect(updateOnce(repA, evUpdate, q1, [serviceLine(8500)], '2026-11-20T22:19:03.000Z')).rejects.toThrow('invalid_event');

    const q2 = await createOnce(repA, randomUUID(), CA, [serviceLine(9000)], '2026-11-20T22:19:10.000Z');
    const evSubmit = randomUUID();
    expect(await submitOnce(repA, evSubmit, q1, '2026-11-20T22:20:00.000Z')).toBe(q1);
    expect(await submitOnce(repA, evSubmit, q1, '2026-11-20T22:20:04.000Z')).toBe(q1);
    expect(await submitOnce(repA, evSubmit, q1, null)).toBe(q1);
    await expect(submitOnce(repA, evSubmit, q2, '2026-11-20T22:20:04.000Z')).rejects.toThrow('invalid_event');
  });
});

describe('delivery zones and visit note', () => {
  it('partners.edit writes; every member reads; rep sees them on his customer; company wall', async () => {
    const z = await val<string>(c.as('ventes'), 'SELECT app.save_delivery_zone($1::jsonb)::text AS v', [JSON.stringify({ name: 'Ain Sebaa', position: 2 })]);
    expect(await val<string>(c.as('ventes'), 'SELECT app.save_delivery_zone($1::jsonb)::text AS v', [JSON.stringify({ id: z, name: 'Aïn Sebaâ' })])).toBe(z);
    await expect(val(repA, 'SELECT app.save_delivery_zone($1::jsonb)::text AS v', [JSON.stringify({ name: 'X' })])).rejects.toThrow('forbidden_role');
    await expect(val(c.as('ventes'), 'SELECT app.save_delivery_zone($1::jsonb)::text AS v', [JSON.stringify({ name: '' })])).rejects.toThrow();
    await t.asUser(c.as('ventes'), (x) => x('SELECT app.set_customer_visit($1, $2, $3)', [CA, z, 'Passer le mardi matin']));
    await expect(t.asUser(c.as('ventes'), (x) => x('SELECT app.set_customer_visit($1, $2, NULL)', [CA, randomUUID()]))).rejects.toThrow('not_found');
    await expect(t.asUser(c.as('ventes'), (x) => x('SELECT app.set_customer_visit($1, NULL, $2)', [CA, 'x'.repeat(501)]))).rejects.toThrow('invalid_event');
    expect((await repCustomers(repA))[0]).toMatchObject({ zoneId: z, zoneName: 'Aïn Sebaâ', visitNote: 'Passer le mardi matin' });
    expect(await val<number>(c.as('worker'), 'SELECT count(*)::int AS v FROM delivery_zones')).toBe(1);
    expect(await val<number>(other.as('owner'), 'SELECT count(*)::int AS v FROM delivery_zones')).toBe(0);
    await expect(t.asUser(other.as('owner'), (x) => x('SELECT app.set_customer_visit($1, NULL, NULL)', [CA]))).rejects.toThrow('not_found');
    await expect(val(other.as('owner'), 'SELECT app.save_delivery_zone($1::jsonb)::text AS v', [JSON.stringify({ id: z, name: 'Y' })])).rejects.toThrow('not_found');
  });
});

// 0169 (QA finding 2): a limited rep reads only the default list and the lists of his own customers.
describe('price lists for a limited rep (0169)', () => {
  let base = '';
  let listA = '';
  let listB = '';
  const saveList = (p: object) => val<string>(owner(), 'SELECT app.save_price_list($1::jsonb)::text AS v', [JSON.stringify(p)]);
  const saveRule = (p: object) => val<string>(owner(), 'SELECT app.save_price_list_rule($1::jsonb)::text AS v', [JSON.stringify(p)]);
  const lists = (who: UserCtx) => val<string[]>(who, 'SELECT coalesce(array_agg(id::text ORDER BY id), $1) AS v FROM price_lists', ['{}']);
  const ruleLists = (who: UserCtx) =>
    val<string[]>(who, 'SELECT coalesce(array_agg(DISTINCT price_list_id::text ORDER BY price_list_id::text), $1) AS v FROM price_list_rules', ['{}']);
  const preview = (who: UserCtx, list: string) =>
    val<number>(who, 'SELECT count(*)::int AS v FROM app.price_list_preview($1)', [list]);
  const sorted = (a: string[]) => [...a].sort();

  beforeAll(async () => {
    base = await saveList({ name: 'Base' });
    await saveList({ id: base, is_default: true });
    listA = await saveList({ name: 'Spéciale A' });
    listB = await saveList({ name: 'Spéciale B' });
    for (const l of [base, listA, listB]) await saveRule({ price_list_id: l, item_id: c.chair, discount_bp: 500 });
    await t.asUser(owner(), (q) => q('SELECT app.set_customer_price_list($1, $2)', [CA, listA]));
    await t.asUser(owner(), (q) => q('SELECT app.set_customer_price_list($1, $2)', [CB, listB]));
  });

  it('rep A: default + his customer\'s list (lists, rules, preview); B\'s list is not found', async () => {
    expect(await lists(repA)).toEqual(sorted([base, listA]));
    expect(await ruleLists(repA)).toEqual(sorted([base, listA]));
    expect(await preview(repA, base)).toBe(1);
    expect(await preview(repA, listA)).toBe(1);
    await expect(preview(repA, listB)).rejects.toThrow('not_found');
    expect(await lists(repB)).toEqual(sorted([base, listB]));
    await expect(preview(repB, listA)).rejects.toThrow('not_found');
  });

  it('unchanged for the office (sales.view), pricelists.manage, and a rep with scope all', async () => {
    const all = sorted([base, listA, listB]);
    expect(await lists(c.as('ventes'))).toEqual(all);
    expect(await ruleLists(c.as('ventes'))).toEqual(all);
    expect(await preview(c.as('ventes'), listB)).toBe(1);
    expect(await lists(c.as('admin'))).toEqual(all);
    // scope all
    await setScope(null, repA.userId, 'all');
    expect(await lists(repA)).toEqual(all);
    expect(await preview(repA, listB)).toBe(1);
    await setScope(null, repA.userId, null);
    expect(await lists(repA)).toEqual(sorted([base, listA]));
    // the rep role given pricelists.manage: every list
    await t.asAdmin((q) =>
      q(`INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, 'pricelists.manage')`, [c.co.companyId, c.co.roleIds.rep]),
    );
    try {
      expect(await lists(repA)).toEqual(all);
      expect(await preview(repA, listB)).toBe(1);
    } finally {
      await t.asAdmin((q) => q(`DELETE FROM role_permissions WHERE role_id = $1 AND permission_code = 'pricelists.manage'`, [c.co.roleIds.rep]));
    }
    // moving B's customer to rep A opens list B to him
    await setRep(CB, repA.userId);
    expect(await lists(repA)).toEqual(all);
    await setRep(CB, repB.userId);
    expect(await lists(repA)).toEqual(sorted([base, listA]));
  });
});
