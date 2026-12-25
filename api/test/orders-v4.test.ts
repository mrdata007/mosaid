// Plan 4b verdict V4 §3, §4 and doubt (a) (Brief A), through the API:
//   §3 orders.calendar: ids = orders.list ids for a filter x search matrix over the same period; 93 days
//      refused; 501 orders -> 500 + truncated; '%' / '_' literal; forbidden without sales.view
//   §4 orders.cancel / orders.close: open -> cancelled / closed; second call invalid_transition; a posted
//      delivery note or a draft invoice -> document_linked; only draft delivery notes -> allowed and
//      the drafts are cancelled with the order (0058); other company -> not_found; sales.view only ->
//      403; shop phone -> 403; after cancel orders.list says nothing_to_invoice and keeps the BC number;
//      orders.aggregate leaves cancelled orders out with no status filter (0058), orders.list /
//      orders.calendar keep every status; what a CLOSED order still allows, pinned
//   (a) orders.get lines: deliveredLineQty / invoicedLineQty / toInvoiceLineQty in the line unit
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { approveInvoiceText, seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';
import { dbYearMonth, shiftDay, dbTodayAwayFromMidnight } from '../../db/test/fixtures/db-day.js';

let t: TestDb;
let L: InvoicingCo;
let B: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tok = (c: InvoicingCo, role: Role) => {
  const k = `${c.co.companyId}.${role}`;
  contexts.set(k, { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false });
  return k;
};
async function call(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await call(name, token, payload);
  if (r.status !== 200) throw new Error(`${name} ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}
// The database's day and year (set in beforeAll), not the machine clock's.
let todayDay = '';
let year = 0;
const today = () => todayDay;
const day = (offset: number) => shiftDay(todayDay, offset);
const OK = { status: 200, body: { data: { ok: true } } };
const err = (status: number, code: string) => ({ status, body: { code } });

type OrderLine = {
  id?: string;
  qty: string;
  orderedQty: string;
  deliveredQty: string | null;
  invoicedQty: string;
  toInvoiceQty: string;
  deliveredLineQty: string | null;
  invoicedLineQty: string;
  toInvoiceLineQty: string;
};
type Order = { id: string; status: string; displayNumber: string; invoiceStatus: string; lines: OrderLine[]; deliveries: { id: string; status: string }[] };
type Row = { id: string; status: string; displayNumber: string; invoiceStatus: string; htCentimes: number; ttcCentimes: number };
type Page = { rows: Row[]; total: number; totals: { count: number; htCentimes: number; ttcCentimes: number } };

const SERVICE = (price = 10000) => [{ description: 'Pose', qty: 1, unit_price_centimes: price, vat_rate_bp: 2000 }];
async function newOrder(c: InvoicingCo, lines: object[] = SERVICE(), customer = c.p.customer): Promise<string> {
  return (await t.asUser(c.as('owner'), (q) => q<{ v: string }>('SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [customer, JSON.stringify(lines)])))[0]!.v;
}
const woodOrder = (c: InvoicingCo, qty = 5) => newOrder(c, [{ item_id: c.cat.wood, qty, unit_price_centimes: 1000, vat_rate_bp: 2000 }]);
const orderLines = async (order: string) =>
  (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text AS id FROM sales_order_lines WHERE sales_order_id = $1 ORDER BY position', [order]))).map((r) => r.id);
const status = async (table: 'sales_orders' | 'delivery_notes' | 'invoices', id: string) =>
  (await t.asAdmin((q) => q<{ s: string }>(`SELECT status::text AS s FROM ${table === 'sales_orders' ? 'sales_orders' : table === 'delivery_notes' ? 'delivery_notes' : 'invoices'} WHERE id = $1`, [id])))[0]!.s;

async function draftDn(c: InvoicingCo, order: string, qty = 1): Promise<string> {
  const [line] = await orderLines(order);
  return (
    await data<{ id: string }>('deliveries.create', tok(c, 'owner'), {
      customerId: c.p.customer,
      salesOrderId: order,
      lines: [{ itemId: c.cat.wood, qty, salesOrderLineId: line }],
      locationId: c.cat.warehouse,
    })
  ).id;
}

beforeAll(async () => {
  t = await createTestDb();
  todayDay = await dbTodayAwayFromMidnight(t);
  year = (await dbYearMonth(t)).y;
  L = await seedInvoicing(t, 'Atelier L');
  B = await seedInvoicing(t, 'Atelier B');
  for (const c of [L, B]) {
    await t.asUser(c.as('owner'), (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 10000, 1000000, 'test', NULL)`, [c.cat.wood, c.cat.warehouse]));
  }
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

it('a copy opened HT refuses a change to TTC on both create routes, including false in the input', async () => {
  const company = await seedInvoicing(t, 'TEST copied prices');
  const sales = tok(company, 'ventes');
  const basis = (ttc: boolean) => t.asUser(company.as('owner'), q => q('SELECT app.set_company_prices_include_vat($1)', [ttc]));
  await basis(false);
  const lines = [{ description: 'Pose', qty: 2, unitPriceCentimes: 10000, vatRateBp: 2000 }];
  const preview = { customerId: company.p.customer, lines, expectedPricesIncludeVat: false };
  await basis(true);
  for (const op of ['quotes.create', 'invoices.create']) {
    const body = { ...preview, clientEventId: randomUUID() };
    expect(await call(op, sales, body)).toEqual(err(409, 'price_basis_changed'));
    const reviewed = { ...body, expectedPricesIncludeVat: true };
    const saved = await data<{ id: string }>(op, sales, reviewed);
    expect(await data(op, sales, reviewed)).toEqual(saved);
  }
});

describe('§4 orders.cancel / orders.close', () => {
  it('open -> cancelled; second call -> invalid_transition; BC number kept; orders.list says nothing_to_invoice; quote stays accepted', async () => {
    const k = tok(L, 'ventes');
    const { id: q } = await data<{ id: string }>('quotes.create', k, { customerId: L.p.customer, lines: [{ description: 'Pose', qty: 1, unitPriceCentimes: 5000, vatRateBp: 2000 }] });
    const { orderId } = await data<{ orderId: string }>('quotes.confirm', k, { quoteId: q });
    const before = (await data<Page>('orders.list', k, { limit: 80 })).rows.find((r) => r.id === orderId)!;
    expect(before).toMatchObject({ status: 'open', invoiceStatus: 'to_invoice' });
    expect(await call('orders.cancel', k, { orderId })).toEqual(OK);
    expect(await call('orders.cancel', k, { orderId })).toEqual(err(409, 'invalid_transition'));
    expect(await call('orders.close', k, { orderId })).toEqual(err(409, 'invalid_transition'));
    const after = (await data<Page>('orders.list', k, { limit: 80 })).rows.find((r) => r.id === orderId)!;
    expect(after).toMatchObject({ status: 'cancelled', invoiceStatus: 'nothing_to_invoice', displayNumber: before.displayNumber });
    expect(after.displayNumber).toMatch(/^BC-\d{4}-\d{4}$/);
    expect((await data<{ status: string }>('quotes.get', k, { quoteId: q })).status).toBe('accepted');
  });

  it('open -> closed; second call -> invalid_transition (close and cancel)', async () => {
    const k = tok(L, 'ventes');
    const o = await newOrder(L);
    expect(await call('orders.close', k, { orderId: o })).toEqual(OK);
    expect(await status('sales_orders', o)).toBe('closed');
    expect(await call('orders.close', k, { orderId: o })).toEqual(err(409, 'invalid_transition'));
    expect(await call('orders.cancel', k, { orderId: o })).toEqual(err(409, 'invalid_transition'));
  });

  it('cancel with a posted delivery note -> document_linked; with a draft invoice -> document_linked; the order stays open', async () => {
    const k = tok(L, 'ventes');
    const o1 = await woodOrder(L);
    const dn = await draftDn(L, o1);
    await data('deliveries.post', tok(L, 'owner'), { deliveryNoteId: dn });
    expect(await call('orders.cancel', k, { orderId: o1 })).toEqual(err(409, 'document_linked'));
    expect(await status('sales_orders', o1)).toBe('open');
    const o2 = await newOrder(L);
    const [line] = await orderLines(o2);
    await data('invoices.create', k, { clientEventId: randomUUID(),
      customerId: L.p.customer,
      salesOrderId: o2,
      lines: [{ description: 'Pose', qty: 1, unitPriceCentimes: 10000, vatRateBp: 2000, salesOrderLineId: line }],
    });
    expect(await call('orders.cancel', k, { orderId: o2 })).toEqual(err(409, 'document_linked'));
    expect(await status('sales_orders', o2)).toBe('open');
  });

  it('cancel with only DRAFT delivery notes -> allowed; the drafts are cancelled with the order (0058)', async () => {
    const k = tok(L, 'ventes');
    const o = await woodOrder(L);
    const dn = await draftDn(L, o);
    const dn2 = await draftDn(L, o);
    expect(await call('orders.cancel', k, { orderId: o })).toEqual(OK);
    expect(await status('delivery_notes', dn)).toBe('cancelled');
    expect(await status('delivery_notes', dn2)).toBe('cancelled');
    const got = (await data<Order>('orders.get', k, { orderId: o })).deliveries.map((d) => `${d.id}:${d.status}`).sort();
    expect(got).toEqual([`${dn}:cancelled`, `${dn2}:cancelled`].sort());
    // Nothing left to post or to cancel by hand.
    expect(await call('deliveries.post', tok(L, 'owner'), { deliveryNoteId: dn })).toEqual(err(409, 'already_decided'));
    expect(await call('deliveries.cancel', tok(L, 'owner'), { deliveryNoteId: dn, reason: 'x' })).toEqual(err(409, 'already_decided'));
  });

  it('close with a draft and a posted note -> the draft is cancelled, the posted note stays posted (0058)', async () => {
    const o = await woodOrder(L, 5);
    const posted = await draftDn(L, o, 2);
    await data('deliveries.post', tok(L, 'owner'), { deliveryNoteId: posted });
    const dn = await draftDn(L, o, 1);
    expect(await call('orders.close', tok(L, 'ventes'), { orderId: o })).toEqual(OK);
    expect(await status('delivery_notes', dn)).toBe('cancelled');
    expect(await status('delivery_notes', posted)).toBe('posted');
  });

  it('cancel with a posted note and a draft -> document_linked; nothing changed', async () => {
    const o = await woodOrder(L, 5);
    const posted = await draftDn(L, o, 1);
    await data('deliveries.post', tok(L, 'owner'), { deliveryNoteId: posted });
    const dn = await draftDn(L, o, 1);
    expect(await call('orders.cancel', tok(L, 'ventes'), { orderId: o })).toEqual(err(409, 'document_linked'));
    expect(await status('sales_orders', o)).toBe('open');
    expect(await status('delivery_notes', dn)).toBe('draft');
  });

  it('other company id -> not_found; sales.view only (checker, finance) -> 403; no sales role -> 403; shop phone -> 403', async () => {
    const o = await newOrder(L);
    for (const name of ['orders.cancel', 'orders.close']) {
      expect([name, await call(name, tok(B, 'owner'), { orderId: o })]).toEqual([name, err(404, 'not_found')]);
      for (const role of ['checker', 'finance', 'achats', 'worker'] as const) {
        expect([name, role, await call(name, tok(L, role), { orderId: o })]).toEqual([name, role, err(403, 'forbidden_role')]);
      }
      contexts.set('shop', { userId: L.co.userIds.owner, companyId: L.co.companyId, deviceId: L.co.deviceId, isShop: true });
      expect([name, await call(name, 'shop', { orderId: o })]).toEqual([name, err(403, 'forbidden_role')]);
    }
    expect(await status('sales_orders', o)).toBe('open');
  });

  it('orders.aggregate (0058): no status filter -> a cancelled order is OUT of count / HT / TTC / left to invoice; filter cancelled -> only it; list and calendar keep it', async () => {
    const C = await seedInvoicing(t, 'Atelier Agg');
    await newOrder(C, SERVICE(10000));
    const cancelled = await newOrder(C, SERVICE(30000));
    await t.asUser(C.as('owner'), (q) => q('SELECT app.cancel_sales_order($1)', [cancelled]));
    type Agg = {
      totals: { count: number; htCentimes: number; ttcCentimes: number; toInvoiceHtCentimes: number };
      cells: { rowKey: string; count: number }[];
    };
    const agg = (payload: object) => data<Agg>('orders.aggregate', tok(C, 'owner'), { rows: 'status', ...payload });
    const rows = (await data<Page>('orders.list', tok(C, 'owner'), {})).rows;
    const row = (id: string) => rows.find((r) => r.id === id)!;
    const openId = rows.find((r) => r.id !== cancelled)!.id;
    expect(row(cancelled).htCentimes).toBeGreaterThan(0);
    const all = await agg({});
    expect(all.totals).toMatchObject({
      count: 1,
      htCentimes: row(openId).htCentimes,
      ttcCentimes: row(openId).ttcCentimes,
      toInvoiceHtCentimes: row(openId).htCentimes,
    });
    expect(all.cells.map((c) => [c.rowKey, c.count])).toEqual([['open', 1]]);
    const onlyCancelled = await agg({ filters: ['cancelled'] });
    expect(onlyCancelled.totals).toMatchObject({ count: 1, htCentimes: row(cancelled).htCentimes, ttcCentimes: row(cancelled).ttcCentimes, toInvoiceHtCentimes: 0 });
    expect(onlyCancelled.cells.map((c) => [c.rowKey, c.count])).toEqual([['cancelled', 1]]);
    expect((await agg({ filters: ['open'] })).totals).toMatchObject({ count: 1, htCentimes: row(openId).htCentimes });
    // A filter that is not a status ('mine') still leaves it out.
    expect((await agg({ filters: ['mine'] })).totals.count).toBe(1);
    // orders.list and orders.calendar unchanged: every status.
    expect(rows.map((r) => r.id).sort()).toEqual([openId, cancelled].sort());
    const cal = await data<{ rows: { id: string }[] }>('orders.calendar', tok(C, 'owner'), { dateFrom: day(-1), dateTo: day(1) });
    expect(cal.rows.map((r) => r.id).sort()).toEqual([openId, cancelled].sort());
  });
});

describe('§4 what a CLOSED order still allows (pinned, not changed)', () => {
  it('no new delivery note (create refused; an older draft is cancelled by the close, 0058); invoices: create and post still allowed', async () => {
    const k = tok(L, 'owner');
    // An order of 5 wood: 3 delivered (posted), one draft note of 1 left, then closed.
    const o = await woodOrder(L, 5);
    const posted = await draftDn(L, o, 3);
    await data('deliveries.post', k, { deliveryNoteId: posted });
    const older = await draftDn(L, o, 1);
    expect(await call('orders.close', tok(L, 'ventes'), { orderId: o })).toEqual(OK);
    // Deliveries: refused.
    const [line] = await orderLines(o);
    expect(
      await call('deliveries.create', k, { customerId: L.p.customer, salesOrderId: o, lines: [{ itemId: L.cat.wood, qty: 1, salesOrderLineId: line }], locationId: L.cat.warehouse }),
    ).toEqual(err(409, 'invalid_transition'));
    // The draft made before the close was cancelled by it (0058).
    expect(await status('delivery_notes', older)).toBe('cancelled');
    expect(await call('deliveries.post', k, { deliveryNoteId: older })).toEqual(err(409, 'already_decided'));
    expect(await status('delivery_notes', posted)).toBe('posted');
    // Invoices: still allowed (only a CANCELLED order refuses an invoice, 0029), from its posted notes ...
    const inv = (await data<{ id: string }>('invoices.create_from_deliveries', tok(L, 'ventes'), { clientEventId: randomUUID(), deliveryNoteIds: [posted] })).id;
    await approveInvoiceText(t, L, inv);
    expect((await call('invoices.post', tok(L, 'ventes'), { invoiceId: inv })).status).toBe(200);
    expect(await status('invoices', inv)).toBe('posted');
    // ... and by hand on the order.
    expect((await call('invoices.create', tok(L, 'ventes'), { clientEventId: randomUUID(), customerId: L.p.customer, salesOrderId: o, lines: [{ description: 'Frais', qty: 1, unitPriceCentimes: 500, vatRateBp: 2000 }] })).status).toBe(200);
    const g = await data<Order>('orders.get', k, { orderId: o });
    expect(g).toMatchObject({ status: 'closed' });
    const stored = await t.asAdmin((q) => q<{ basis: boolean }>('SELECT prices_include_vat AS basis FROM sales_orders WHERE id = $1 AND company_id = $2', [o, L.co.companyId]));
    expect(g).toMatchObject({ pricesIncludeVat: stored[0]!.basis });
    expect(g.lines[0]).toMatchObject({ orderedQty: '5.000', deliveredQty: '3.000', invoicedQty: '3.000', toInvoiceQty: '0.000' });
  });
});

describe('(a) orders.get line-unit quantities', () => {
  let C: InvoicingCo;
  let pack = '';
  beforeAll(async () => {
    C = await seedInvoicing(t, 'Atelier Pack');
    pack = await t.asAdmin(async (q) => {
      const u = (await q<{ id: string }>(`INSERT INTO units (company_id, code, icon) VALUES ($1, 'pack12', 'icons/box.svg') RETURNING id::text AS id`, [C.co.companyId]))[0]!.id;
      await q(`INSERT INTO item_unit_conversions (company_id, item_id, unit_id, factor_to_base) VALUES ($1, $2, $3, 12)`, [C.co.companyId, C.cat.wood, u]);
      return u;
    });
    await t.asUser(C.as('owner'), (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 10000, 1000000, 'test', NULL)`, [C.cat.wood, C.cat.warehouse]));
    // 0077: these figures are written for "invoice what is delivered" (the default is now 'order').
    await t.asUser(C.as('owner'), (q) => q('SELECT app.save_item($1::jsonb)', [JSON.stringify({ id: C.cat.wood, invoice_policy: 'delivery' })]));
  });

  it('10 packs of 12 ordered, 6 packs delivered and invoiced: line figures 6 / 6 / 0, base figures 72 / 72 / 0; line x 12 = base', async () => {
    const o = await newOrder(C, [{ item_id: C.cat.wood, unit_id: pack, qty: 10, unit_price_centimes: 12000, vat_rate_bp: 2000 }]);
    const [line] = await orderLines(o);
    const dn = (
      await data<{ id: string }>('deliveries.create', tok(C, 'owner'), {
        customerId: C.p.customer,
        salesOrderId: o,
        lines: [{ itemId: C.cat.wood, unitId: pack, qty: 6, salesOrderLineId: line }],
        locationId: C.cat.warehouse,
      })
    ).id;
    await data('deliveries.post', tok(C, 'owner'), { deliveryNoteId: dn });
    let l = (await data<Order>('orders.get', tok(C, 'ventes'), { orderId: o })).lines[0]!;
    expect(l).toMatchObject({ qty: '10.000', orderedQty: '120.000', deliveredQty: '72.000', deliveredLineQty: '6.000', invoicedLineQty: '0.000', toInvoiceLineQty: '6.000', toInvoiceQty: '72.000' });
    await data('invoices.create_from_deliveries', tok(C, 'ventes'), { clientEventId: randomUUID(), deliveryNoteIds: [dn] });
    l = (await data<Order>('orders.get', tok(C, 'ventes'), { orderId: o })).lines[0]!;
    expect(l).toMatchObject({ deliveredQty: '72.000', invoicedQty: '72.000', toInvoiceQty: '0.000', deliveredLineQty: '6.000', invoicedLineQty: '6.000', toInvoiceLineQty: '0.000' });
    // Sum check: line figure x factor = base figure.
    expect(Number(l.deliveredLineQty) * 12).toBe(Number(l.deliveredQty));
    expect(Number(l.invoicedLineQty) * 12).toBe(Number(l.invoicedQty));
  });

  it('rounding at 3 decimals: 5 pieces delivered on a pack-of-12 line -> 0.417', async () => {
    const o = await newOrder(C, [{ item_id: C.cat.wood, unit_id: pack, qty: 1, unit_price_centimes: 12000, vat_rate_bp: 2000 }]);
    const [line] = await orderLines(o);
    const dn = (
      await data<{ id: string }>('deliveries.create', tok(C, 'owner'), {
        customerId: C.p.customer,
        salesOrderId: o,
        lines: [{ itemId: C.cat.wood, qty: 5, salesOrderLineId: line }],
        locationId: C.cat.warehouse,
      })
    ).id;
    await data('deliveries.post', tok(C, 'owner'), { deliveryNoteId: dn });
    const l = (await data<Order>('orders.get', tok(C, 'ventes'), { orderId: o })).lines[0]!;
    expect(l).toMatchObject({ orderedQty: '12.000', deliveredQty: '5.000', deliveredLineQty: '0.417', toInvoiceQty: '5.000', toInvoiceLineQty: '0.417' });
  });

  it('a service line (no base quantity): line figures = base figures; deliveredLineQty null where deliveredQty is null', async () => {
    const o = await newOrder(C, [{ description: 'Pose', qty: 2.5, unit_price_centimes: 1000, vat_rate_bp: 2000 }]);
    const l = (await data<Order>('orders.get', tok(C, 'ventes'), { orderId: o })).lines[0]!;
    expect(l).toMatchObject({ qty: '2.500', orderedQty: '2.500', deliveredQty: null, deliveredLineQty: null, invoicedLineQty: '0.000', toInvoiceQty: '2.500', toInvoiceLineQty: '2.500' });
  });
});

describe('§3 orders.calendar', () => {
  let C: InvoicingCo;
  const names: Record<string, string> = {};
  beforeAll(async () => {
    // Own company: customers whose names hold % and _ (with twins a LIKE wildcard would match).
    C = await seedInvoicing(t, 'Atelier Cal');
    const customer = async (name: string, ice: string) =>
      t.asAdmin(async (q) => {
        const id = (
          await q<{ id: string }>(
            `INSERT INTO customers (company_id, name, photo_path, legal_name, ice, city, legal_rev, created_by)
             VALUES ($1, $2, 'test/partner.jpg', $2, $3, 'Rabat', 1, $4) RETURNING id::text AS id`,
            [C.co.companyId, name, ice, C.co.userIds.owner],
          )
        )[0]!.id;
        await q(
          `INSERT INTO text_checks (company_id, subject_type, subject_id, subject_rev, snapshot, status, requested_by, decided_by, decided_at)
           VALUES ($1, 'customer', $2, 1, '{}'::jsonb, 'approved', $3, $4, now())`,
          [C.co.companyId, id, C.co.userIds.owner, C.co.userIds.checker],
        );
        return id;
      });
    const custs: [string, string][] = [
      ['Bois 100% Atlas', '000000000000081'],
      ['Bois 1000 Atlas', '000000000000082'],
      ['Fer_Forge Nord', '000000000000083'],
      ['Ferxforge Sud', '000000000000084'],
    ];
    const ids: string[] = [];
    for (const [name, ice] of custs) {
      const id = await customer(name, ice);
      ids.push(id);
      names[id] = name;
    }
    // Orders made by owner and ventes; one closed, one cancelled, one fully invoiced, one wood order not delivered.
    const asVentes = async (customer: string, price: number) =>
      (await t.asUser(C.as('ventes'), (q) => q<{ v: string }>('SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [customer, JSON.stringify(SERVICE(price))])))[0]!.v;
    await newOrder(C, SERVICE(1000), ids[0]);
    await asVentes(ids[1]!, 2000);
    const closed = await newOrder(C, SERVICE(3000), ids[2]);
    await t.asUser(C.as('owner'), (q) => q('SELECT app.close_sales_order($1)', [closed]));
    const cancelled = await asVentes(ids[3]!, 4000);
    await t.asUser(C.as('owner'), (q) => q('SELECT app.cancel_sales_order($1)', [cancelled]));
    const invoiced = await newOrder(C, SERVICE(5000), ids[0]);
    const [line] = await orderLines(invoiced);
    await data('invoices.create', tok(C, 'ventes'), { clientEventId: randomUUID(),
      customerId: ids[0],
      salesOrderId: invoiced,
      lines: [{ description: 'Pose', qty: 1, unitPriceCentimes: 5000, vatRateBp: 2000, salesOrderLineId: line }],
    });
    await newOrder(C, [{ item_id: C.cat.wood, qty: 2, unit_price_centimes: 1000, vat_rate_bp: 2000 }], ids[1]);
  });

  it('for every filter x search pair, calendar ids = orders.list ids over the same period (and the same invoiceStatus)', async () => {
    const k = tok(C, 'ventes');
    const searches = [
      null,
      { field: 'customer', text: 'bois' },
      { field: 'customer', text: 'FER_' },
      { field: 'customer', text: 'zz-none' },
      { field: 'number', text: '1' },
      { field: 'number', text: `BC-${year}-0003` },
    ];
    const filtersList = [[], ['mine'], ['open'], ['closed'], ['cancelled'], ['to_invoice'], ['mine', 'open'], ['open', 'cancelled', 'to_invoice'], ['closed', 'to_invoice']];
    let nonEmpty = 0;
    for (const filters of filtersList) {
      for (const search of searches) {
        const label = JSON.stringify({ filters, search });
        const list = await data<Page>('orders.list', k, { filters, search, limit: 80 });
        const cal = await data<{ rows: Row[]; truncated: boolean }>('orders.calendar', k, { dateFrom: day(-1), dateTo: day(1), filters, search });
        expect(cal.truncated, label).toBe(false);
        expect(cal.rows.map((r) => [r.id, r.invoiceStatus, r.displayNumber, r.status]).sort(), label).toEqual(
          list.rows.map((r) => [r.id, r.invoiceStatus, r.displayNumber, r.status]).sort(),
        );
        if (list.rows.length > 0) nonEmpty++;
      }
    }
    expect(nonEmpty).toBeGreaterThan(20);
    // Spot checks: the three invoice states exist, and the period is applied.
    const all = await data<{ rows: Row[] }>('orders.calendar', k, { dateFrom: today(), dateTo: today() });
    expect(new Set(all.rows.map((r) => r.invoiceStatus))).toEqual(new Set(['to_invoice', 'nothing_to_invoice', 'fully_invoiced']));
    expect((await data<{ rows: Row[] }>('orders.calendar', k, { dateFrom: day(-40), dateTo: day(-2) })).rows).toEqual([]);
  });

  it('search text with % and _ matches literally', async () => {
    const k = tok(C, 'ventes');
    const cases: [string, string[]][] = [
      ['100%', ['Bois 100% Atlas', 'Bois 100% Atlas']],
      ['%', ['Bois 100% Atlas', 'Bois 100% Atlas']],
      ['fer_forge', ['Fer_Forge Nord']],
      ['_', ['Fer_Forge Nord']],
      ['%atlas', []],
    ];
    for (const [text, expected] of cases) {
      const rows = (await data<{ rows: { customerName: string }[] }>('orders.calendar', k, { dateFrom: today(), dateTo: today(), search: { field: 'customer', text } })).rows;
      expect([text, rows.map((r) => r.customerName).sort()]).toEqual([text, expected]);
    }
  });

  it('93 days refused, 92 accepted; a bad filter -> 400; without sales.view -> 403; another company sees none of them', async () => {
    const k = tok(C, 'ventes');
    expect((await call('orders.calendar', k, { dateFrom: '2026-01-01', dateTo: '2026-04-04' })).status).toBe(400);
    expect((await call('orders.calendar', k, { dateFrom: '2026-01-01', dateTo: '2026-04-03' })).status).toBe(200);
    expect((await call('orders.calendar', k, { dateFrom: today(), dateTo: today(), filters: ['draft'] })).status).toBe(400);
    for (const role of ['worker', 'achats', 'rh'] as const) {
      expect([role, await call('orders.calendar', tok(C, role), { dateFrom: today(), dateTo: today() })]).toEqual([role, err(403, 'forbidden_role')]);
    }
    const ours = (await data<{ rows: { id: string }[] }>('orders.calendar', k, { dateFrom: today(), dateTo: today() })).rows.map((r) => r.id);
    expect(ours.length).toBe(6);
    const other = await data<{ rows: { id: string; customerName: string }[] }>('orders.calendar', tok(B, 'owner'), { dateFrom: today(), dateTo: today() });
    expect(other.rows.some((r) => ours.includes(r.id) || Object.values(names).includes(r.customerName))).toBe(false);
  });

  it('501 orders in the period -> 500 rows + truncated: true', async () => {
    const D = await seedInvoicing(t, 'Atelier Masse');
    await t.asUser(D.as('owner'), async (q) => {
      for (let i = 0; i < 501; i++) await q('SELECT app.create_sales_order($1, $2::jsonb)', [D.p.customer, JSON.stringify(SERVICE(100))]);
    });
    const r = await data<{ rows: Row[]; truncated: boolean }>('orders.calendar', tok(D, 'ventes'), { dateFrom: today(), dateTo: today() });
    expect([r.rows.length, r.truncated]).toEqual([500, true]);
  });
});

it('allocates a draft delivery against the order, releases it once and keeps delivered quantities unchanged', async () => {
  const company = await seedInvoicing(t, 'TEST sales draft allocation');
  const sales = tok(company, 'ventes');
  const orderId = await woodOrder(company, 10);
  const id = await draftDn(company, orderId, 6);
  const note = () => data('deliveries.get', sales, { deliveryNoteId: id });
  const order = () => data('orders.get', sales, { orderId });
  expect(await note()).toMatchObject({ allocationReleased: false, allocationVersion: 0, lines: [{ allocatedQtyBase: '6.000' }] });
  expect(await order()).toMatchObject({ lines: [{ deliveredLineQty: '0.000', availableLineQty: '4.000' }] });
  const release = { clientEventId: randomUUID(), drafts: [{ id, version: 0 }], allocate: false };
  expect((await call('deliveries.set_allocation', tok(company, 'worker'), release)).status).toBe(403);
  expect(await data('deliveries.set_allocation', sales, release)).toEqual({ id });
  expect(await data('deliveries.set_allocation', sales, release)).toEqual({ id });
  expect(await note()).toMatchObject({ status: 'draft', allocationReleased: true, allocationVersion: 1 });
  expect(await order()).toMatchObject({ lines: [{ deliveredLineQty: '0.000', availableLineQty: '10.000' }] });
  expect(await data('deliveries.set_allocation', sales, {
    clientEventId: randomUUID(), drafts: [{ id, version: 1 }], allocate: true,
  })).toEqual({ id });
  expect(await note()).toMatchObject({ allocationReleased: false, allocationVersion: 2 });
});
