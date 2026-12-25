// 0077 through the API (REVIEW STOP: money): the item invoice policy (like Odoo, per product) on
// items.save / items.list / stock.items / items.get, the orders' "to invoice" figures and filter by
// policy (orders.list / orders.get / orders.aggregate / orders.calendar), the ceiling on
// invoices.create / invoices.update / invoices.post, the company wall and the plan gate.
// Prices typed without VAT (company switched to HT), test values only.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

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
type Body = { data?: unknown; code?: string };
async function op(name: string, token: string, payload: object = {}): Promise<{ status: number; body: Body }> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as Body };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await op(name, token, payload);
  if (r.status !== 200) throw new Error(`${name}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}
const sql = <T>(text: string, params: unknown[] = []) => t.asAdmin((q) => q<T & Record<string, unknown>>(text, params));

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Atelier Politique API', { live: true });
  B = await seedInvoicing(t, 'Atelier Voisin API', { live: true });
  for (const c of [L, B]) await t.asUser(c.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
  await t.asUser(L.as('owner'), (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'opening', 50, 1900000, 'test', NULL)`, [L.chair, L.cat.warehouse]));
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

type OrderGet = {
  invoiceStatus: string;
  toInvoiceQty: string;
  toInvoiceHtCentimes: number;
  lines: { invoicePolicy: string | null; orderedQty: string; deliveredQty: string | null; invoicedQty: string; toInvoiceQty: string; toInvoiceLineQty: string }[];
};

const setPolicy = (c: InvoicingCo, item: string, invoicePolicy: string) => op('items.save', tok(c, 'owner'), { id: item, invoicePolicy });

async function newOrder(qty: number, extra: object[] = []): Promise<{ id: string; line: string }> {
  const id = await t.asUser(L.as('ventes'), async (q) =>
    (
      await q<{ v: string }>('SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [
        L.p.customer,
        JSON.stringify([{ item_id: L.chair, qty, unit_price_centimes: 40000, vat_rate_bp: 2000 }, ...extra]),
      ])
    )[0]!.v,
  );
  const line = (await sql<{ id: string }>('SELECT id::text FROM sales_order_lines WHERE sales_order_id = $1 ORDER BY position LIMIT 1', [id]))[0]!.id;
  return { id, line };
}
async function deliver(order: string, line: string, qty: number): Promise<string> {
  return t.asUser(L.as('ventes'), async (q) => {
    const dn = (
      await q<{ v: string }>('SELECT app.create_delivery_note($1, $2::jsonb, $3, NULL, $4)::text AS v', [
        L.p.customer,
        JSON.stringify([{ item_id: L.chair, qty, sales_order_line_id: line }]),
        order,
        L.cat.warehouse,
      ])
    )[0]!.v;
    await q('SELECT app.post_delivery_note($1)', [dn]);
    return dn;
  });
}
const chairLine = (line: string, qty: number) => ({ itemId: L.chair, qty, unitPriceCentimes: 40000, vatRateBp: 2000, salesOrderLineId: line });
const create = (order: string, lines: object[], who: InvoicingCo = L) =>
  op('invoices.create', tok(who, 'ventes'), { clientEventId: randomUUID(), customerId: who.p.customer, lines, salesOrderId: order });

describe('items: invoicePolicy on save and every read', () => {
  it("default 'order'; items.save sets 'delivery'; items.list, stock.items and items.get show it", async () => {
    const { id } = await data<{ id: string }>('items.save', tok(L, 'owner'), { name: 'Buffet', baseUnitId: L.cat.piece });
    const list = await data<{ id: string; invoicePolicy: string }[]>('items.list', tok(L, 'owner'));
    expect(list.find((x) => x.id === id)?.invoicePolicy).toBe('order');
    expect((await setPolicy(L, id, 'delivery')).status).toBe(200);
    const page = await data<{ rows: { id: string; invoicePolicy: string }[] }>('stock.items', tok(L, 'owner'), { search: { field: 'name', text: 'Buffet' } });
    expect(page.rows.map((r) => r.invoicePolicy)).toEqual(['delivery']);
    const one = await data<{ invoicePolicy: string }>('items.get', tok(L, 'owner'), { itemId: id });
    expect(one.invoicePolicy).toBe('delivery');
  });

  it('items.get: batchMismatch only when some stock does not fit the batch setting (1606); items.save then switches it', async () => {
    const who = tok(L, 'owner');
    const { id } = await data<{ id: string }>('items.save', who, { name: 'Commode', baseUnitId: L.cat.piece });
    const flag = async () => (await data<{ batchMismatch?: boolean }>('items.get', who, { itemId: id })).batchMismatch;
    const dn = await t.asUser(L.as('owner'), async (q) => {
      await q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'opening', 5, 50000, 'test', NULL)`, [id, L.cat.warehouse]);
      const v = (await q<{ v: string }>('SELECT app.create_delivery_note($1, $2::jsonb, NULL, NULL, $3)::text AS v', [L.p.customer, JSON.stringify([{ item_id: id, qty: 5 }]), L.cat.warehouse]))[0]!.v;
      await q('SELECT app.post_delivery_note($1)', [v]);
      return v;
    });
    expect((await op('items.save', who, { id, tracksBatches: true })).status).toBe(200);
    expect(await flag()).toBeUndefined();
    await t.asUser(L.as('owner'), (q) => q(`SELECT app.cancel_delivery_note_once(NULL, $1, 'erreur')`, [dn]));
    expect(await flag()).toBe(true);
    expect((await op('items.save', who, { id, tracksBatches: false })).status).toBe(200);
    expect(await flag()).toBeUndefined();
    expect(await op('items.save', who, { id, tracksBatches: true })).toEqual({ status: 409, body: { code: 'invalid_transition' } });
  });

  it('a bad value -> 400 (contract); without catalog.edit -> 403; another company -> 404', async () => {
    expect((await setPolicy(L, L.chair, 'ordered')).status).toBe(400);
    expect((await op('items.save', tok(L, 'checker'), { id: L.chair, invoicePolicy: 'delivery' })).status).toBe(403);
    expect(await op('items.save', tok(B, 'owner'), { id: L.chair, invoicePolicy: 'delivery' })).toEqual({ status: 404, body: { code: 'not_found' } });
    expect((await sql<{ p: string }>('SELECT invoice_policy AS p FROM items WHERE id = $1', [L.chair]))[0]!.p).toBe('order');
  });

  it('plan gate: a read-only company (trial ended) cannot change it nor create an invoice; reads still work', async () => {
    const o = await newOrder(1);
    await sql(`UPDATE companies SET plan_state = 'trial', trial_ends_on = app._casablanca_day(now()) - 1 WHERE id = $1`, [L.co.companyId]);
    try {
      expect(await setPolicy(L, L.chair, 'delivery')).toEqual({ status: 403, body: { code: 'account_read_only' } });
      expect(await create(o.id, [chairLine(o.line, 1)])).toEqual({ status: 403, body: { code: 'account_read_only' } });
      expect((await op('orders.get', tok(L, 'ventes'), { orderId: o.id })).status).toBe(200);
    } finally {
      await sql(`UPDATE companies SET plan_state = 'active' WHERE id = $1`, [L.co.companyId]);
    }
    expect((await sql<{ p: string }>('SELECT invoice_policy AS p FROM items WHERE id = $1', [L.chair]))[0]!.p).toBe('order');
  });
});

describe('orders follow the policy; the ceiling on create / update / post', () => {
  it("'order': nothing delivered, all 4 to invoice (to_invoice filter keeps it); 4 drafted -> fully; a 5th -> 400 over_invoiced, no draft", async () => {
    await setPolicy(L, L.chair, 'order');
    const o = await newOrder(4);
    const g = await data<OrderGet>('orders.get', tok(L, 'ventes'), { orderId: o.id });
    expect(g).toMatchObject({ invoiceStatus: 'to_invoice', toInvoiceQty: '4.000', toInvoiceHtCentimes: 160000 });
    expect(g.lines[0]).toMatchObject({ invoicePolicy: 'order', orderedQty: '4.000', deliveredQty: '0.000', toInvoiceQty: '4.000', toInvoiceLineQty: '4.000' });
    const listed = await data<{ rows: { id: string; toInvoiceQty: string }[] }>('orders.list', tok(L, 'ventes'), { filters: ['to_invoice'] });
    expect(listed.rows.find((r) => r.id === o.id)?.toInvoiceQty).toBe('4.000');

    expect((await create(o.id, [chairLine(o.line, 4)])).status).toBe(200);
    expect(await create(o.id, [chairLine(o.line, 1)])).toEqual({ status: 400, body: { code: 'over_invoiced' } });
    expect((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM invoices WHERE sales_order_id = $1`, [o.id]))[0]!.n).toBe(1);
    const after = await data<OrderGet>('orders.get', tok(L, 'ventes'), { orderId: o.id });
    expect(after).toMatchObject({ invoiceStatus: 'fully_invoiced', toInvoiceQty: '0.000' });
    const listed2 = await data<{ rows: { id: string }[] }>('orders.list', tok(L, 'ventes'), { filters: ['to_invoice'] });
    expect(listed2.rows.some((r) => r.id === o.id)).toBe(false);
  });

  it("'delivery': nothing delivered -> nothing to invoice and create refused; 2 delivered -> 2; update above -> 400", async () => {
    await setPolicy(L, L.chair, 'delivery');
    try {
      const o = await newOrder(4);
      const g = await data<OrderGet>('orders.get', tok(L, 'ventes'), { orderId: o.id });
      expect(g).toMatchObject({ invoiceStatus: 'nothing_to_invoice', toInvoiceQty: '0.000' });
      expect(g.lines[0]).toMatchObject({ invoicePolicy: 'delivery', toInvoiceQty: '0.000' });
      expect(await create(o.id, [chairLine(o.line, 1)])).toEqual({ status: 400, body: { code: 'over_invoiced' } });

      await deliver(o.id, o.line, 2);
      const g2 = await data<OrderGet>('orders.get', tok(L, 'ventes'), { orderId: o.id });
      expect(g2).toMatchObject({ invoiceStatus: 'to_invoice', toInvoiceQty: '2.000', toInvoiceHtCentimes: 80000 });
      const agg = await data<{ totals: { toInvoiceHtCentimes: number } }>('orders.aggregate', tok(L, 'ventes'), { rows: 'customer', filters: ['to_invoice'] });
      expect(agg.totals.toInvoiceHtCentimes).toBeGreaterThanOrEqual(80000);

      const r = await create(o.id, [chairLine(o.line, 2)]);
      expect(r.status).toBe(200);
      const id = (r.body.data as { id: string }).id;
      expect(await op('invoices.update', tok(L, 'ventes'), { invoiceId: id, lines: [chairLine(o.line, 3)] })).toEqual({ status: 400, body: { code: 'over_invoiced' } });
      expect((await op('invoices.update', tok(L, 'ventes'), { invoiceId: id, lines: [chairLine(o.line, 1)] })).status).toBe(200);
    } finally {
      await setPolicy(L, L.chair, 'order');
    }
  });

  it('invoices.post: 400 over_invoiced after a delivery note was cancelled; the draft stays a draft', async () => {
    await setPolicy(L, L.chair, 'delivery');
    try {
      const o = await newOrder(4);
      await deliver(o.id, o.line, 1);
      const dn = await deliver(o.id, o.line, 1);
      const r = await create(o.id, [chairLine(o.line, 2)]);
      const id = (r.body.data as { id: string }).id;
      const { checkId } = await data<{ checkId: string }>('invoices.request_check', tok(L, 'ventes'), { invoiceId: id });
      await data('checks.decide', tok(L, 'checker'), { checkId, approve: true });
      await t.asUser(L.as('office'), (q) => q('SELECT app.cancel_delivery_note_once(NULL, $1, $2)', [dn, 'erreur']));
      expect(await op('invoices.post', tok(L, 'office'), { invoiceId: id, deliverLocationId: L.cat.warehouse })).toEqual({
        status: 400,
        body: { code: 'over_invoiced' },
      });
      expect((await sql<{ s: string }>('SELECT status::text AS s FROM invoices WHERE id = $1', [id]))[0]!.s).toBe('draft');
    } finally {
      await setPolicy(L, L.chair, 'order');
    }
  });

  it("company wall: another company's order -> 404 on create; its orders.get -> null", async () => {
    const o = await newOrder(1);
    expect(await create(o.id, [chairLine(o.line, 1)], B)).toEqual({ status: 404, body: { code: 'not_found' } });
    expect(await data('orders.get', tok(B, 'ventes'), { orderId: o.id })).toBeNull();
  });
});

describe('deliveries toInvoice follows the policy (Verdict 0077 point 3)', () => {
  it('a posted note of an order line already drafted in full by the order is not "à facturer" (get and list filter)', async () => {
    await setPolicy(L, L.chair, 'order');
    const o = await newOrder(4);
    const dn = await deliver(o.id, o.line, 2);
    const flag = async () => (await data<{ toInvoice: boolean }>('deliveries.get', tok(L, 'ventes'), { deliveryNoteId: dn })).toInvoice;
    const listed = async () =>
      (await data<{ rows: { id: string; toInvoice: boolean }[] }>('deliveries.list', tok(L, 'ventes'), { filters: ['to_invoice'] })).rows.some((r) => r.id === dn);
    expect(await flag()).toBe(true);
    expect(await listed()).toBe(true);
    const r = await create(o.id, [chairLine(o.line, 4)]);
    expect(r.status).toBe(200);
    expect(await flag()).toBe(false);
    expect(await listed()).toBe(false);
    await data('invoices.cancel_draft', tok(L, 'ventes'), { invoiceId: (r.body.data as { id: string }).id });
    expect(await flag()).toBe(true);
  });
});

describe('line ids for the V5 screens: orders.get orderLineId, invoices.get lineId', () => {
  it('orders.get gives each line its id; invoices.create links a SERVICE line with it; invoices.get lineId feeds credit_notes.create', async () => {
    const o = await newOrder(1, [{ description: 'Pose', qty: 2, unit_price_centimes: 10000, vat_rate_bp: 2000 }]);
    const g = await data<{ lines: { orderLineId: string; itemId: string | null }[] }>('orders.get', tok(L, 'ventes'), { orderId: o.id });
    const ids = await sql<{ id: string }>('SELECT id::text FROM sales_order_lines WHERE sales_order_id = $1 ORDER BY position', [o.id]);
    expect(g.lines.map((l) => l.orderLineId)).toEqual(ids.map((r) => r.id));
    const svc = g.lines.find((l) => l.itemId === null)!;
    const svcLine = (qty: number) => ({ description: 'Pose', qty, unitPriceCentimes: 10000, vatRateBp: 2000, salesOrderLineId: svc.orderLineId });
    expect(await create(o.id, [svcLine(3)])).toEqual({ status: 400, body: { code: 'over_invoiced' } });
    const r = await create(o.id, [svcLine(2)]);
    expect(r.status).toBe(200);
    const id = (r.body.data as { id: string }).id;
    const { checkId } = await data<{ checkId: string }>('invoices.request_check', tok(L, 'ventes'), { invoiceId: id });
    await data('checks.decide', tok(L, 'checker'), { checkId, approve: true });
    await data('invoices.post', tok(L, 'office'), { invoiceId: id });

    const inv = await data<{ lines: { lineId: string; salesOrderLineId: string | null }[] }>('invoices.get', tok(L, 'ventes'), { invoiceId: id });
    const stored = await sql<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1 ORDER BY position', [id]);
    expect(inv.lines.map((l) => l.lineId)).toEqual(stored.map((x) => x.id));
    expect(inv.lines[0]!.salesOrderLineId).toBe(svc.orderLineId);
    const cn = await op('credit_notes.create', tok(L, 'office'), { clientEventId: randomUUID(), invoiceId: id, lines: [{ invoiceLineId: inv.lines[0]!.lineId, qty: 1 }] });
    expect(cn.status).toBe(200);
  });
});
