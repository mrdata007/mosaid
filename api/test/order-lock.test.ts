// 0059 (plan 4b verdict, Brief L) through the API:
//   orders.lock / orders.unlock: OK, second call invalid_transition, cancelled / closed refused, other
//   company not_found, sales.view only / no sales role / shop phone -> 403; orders.get.locked;
//   a locked order: delivery note created AND posted, invoices.create_from_deliveries + post work,
//   orders.cancel / orders.close -> invalid_transition (draft note stays), after unlock cancel works;
//   orders.list / orders.calendar / orders.aggregate ids and totals unchanged by a lock;
//   me.company.lockConfirmedOrders and company.set_lock_confirmed_orders (company.edit, born locked).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { approveInvoiceText, seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';
import { shiftDay, dbTodayAwayFromMidnight } from '../../db/test/fixtures/db-day.js';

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
let todayDay = ''; // the database's day (set in beforeAll), not the machine clock's
const day = (offset: number) => shiftDay(todayDay, offset);
const OK = { status: 200, body: { data: { ok: true } } };
const err = (status: number, code: string) => ({ status, body: { code } });

async function woodOrder(c: InvoicingCo, qty = 5): Promise<string> {
  return (
    await t.asUser(c.as('owner'), (q) =>
      q<{ v: string }>('SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [
        c.p.customer,
        JSON.stringify([{ item_id: c.cat.wood, qty, unit_price_centimes: 1000, vat_rate_bp: 2000 }]),
      ]),
    )
  )[0]!.v;
}
const firstLine = async (order: string) =>
  (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text AS id FROM sales_order_lines WHERE sales_order_id = $1 ORDER BY position', [order])))[0]!.id;
const status = async (table: 'sales_orders' | 'delivery_notes' | 'invoices', id: string) =>
  (await t.asAdmin((q) => q<{ s: string }>(`SELECT status::text AS s FROM ${table} WHERE id = $1`, [id])))[0]!.s;
async function draftDn(c: InvoicingCo, order: string, qty = 1): Promise<string> {
  return (
    await data<{ id: string }>('deliveries.create', tok(c, 'owner'), {
      customerId: c.p.customer,
      salesOrderId: order,
      lines: [{ itemId: c.cat.wood, qty, salesOrderLineId: await firstLine(order) }],
      locationId: c.cat.warehouse,
    })
  ).id;
}
const locked = async (c: InvoicingCo, orderId: string) => (await data<{ locked: boolean }>('orders.get', tok(c, 'ventes'), { orderId })).locked;

beforeAll(async () => {
  t = await createTestDb();
  todayDay = await dbTodayAwayFromMidnight(t);
  L = await seedInvoicing(t, 'Atelier Lock');
  B = await seedInvoicing(t, 'Atelier Lock B');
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

describe('orders.lock / orders.unlock', () => {
  it('open -> locked (orders.get.locked true, status still open) -> unlocked; second calls -> invalid_transition', async () => {
    const k = tok(L, 'ventes');
    const o = await woodOrder(L);
    expect(await locked(L, o)).toBe(false);
    expect(await call('orders.lock', k, { orderId: o })).toEqual(OK);
    expect(await locked(L, o)).toBe(true);
    expect(await status('sales_orders', o)).toBe('open');
    expect(await call('orders.lock', k, { orderId: o })).toEqual(err(409, 'invalid_transition'));
    expect(await call('orders.unlock', k, { orderId: o })).toEqual(OK);
    expect(await locked(L, o)).toBe(false);
    expect(await call('orders.unlock', k, { orderId: o })).toEqual(err(409, 'invalid_transition'));
  });

  it('cancelled or closed order -> lock invalid_transition', async () => {
    const k = tok(L, 'ventes');
    const a = await woodOrder(L);
    await data('orders.cancel', k, { orderId: a });
    const b = await woodOrder(L);
    await data('orders.close', k, { orderId: b });
    for (const o of [a, b]) expect(await call('orders.lock', k, { orderId: o })).toEqual(err(409, 'invalid_transition'));
  });

  it('other company -> not_found; checker / finance / achats / worker -> 403; shop phone -> 403', async () => {
    const o = await woodOrder(L);
    await data('orders.lock', tok(L, 'owner'), { orderId: o });
    contexts.set('shop', { userId: L.co.userIds.owner, companyId: L.co.companyId, deviceId: L.co.deviceId, isShop: true });
    for (const name of ['orders.lock', 'orders.unlock']) {
      expect([name, await call(name, tok(B, 'owner'), { orderId: o })]).toEqual([name, err(404, 'not_found')]);
      for (const role of ['checker', 'finance', 'achats', 'worker'] as const) {
        expect([name, role, await call(name, tok(L, role), { orderId: o })]).toEqual([name, role, err(403, 'forbidden_role')]);
      }
      expect([name, await call(name, 'shop', { orderId: o })]).toEqual([name, err(403, 'forbidden_role')]);
    }
    expect(await locked(L, o)).toBe(true);
  });
});

describe('a locked order', () => {
  it('delivery note created and posted; invoice from it created and posted; cancel / close refused (a draft stays a draft); after unlock, cancel works and cancels the draft', async () => {
    const k = tok(L, 'ventes');
    const o = await woodOrder(L, 5);
    await data('orders.lock', k, { orderId: o });
    const dn = await draftDn(L, o, 2);
    expect((await call('deliveries.post', tok(L, 'owner'), { deliveryNoteId: dn })).status).toBe(200);
    expect(await status('delivery_notes', dn)).toBe('posted');
    const inv = (await data<{ id: string }>('invoices.create_from_deliveries', k, { clientEventId: randomUUID(), deliveryNoteIds: [dn] })).id;
    await approveInvoiceText(t, L, inv);
    expect((await call('invoices.post', k, { invoiceId: inv })).status).toBe(200);
    expect(await status('invoices', inv)).toBe('posted');
    expect(await call('orders.cancel', k, { orderId: o })).toEqual(err(409, 'invalid_transition'));
    expect(await call('orders.close', k, { orderId: o })).toEqual(err(409, 'invalid_transition'));
    expect(await locked(L, o)).toBe(true);

    const o2 = await woodOrder(L, 5);
    await data('orders.lock', k, { orderId: o2 });
    const draft = await draftDn(L, o2, 1);
    expect(await call('orders.cancel', k, { orderId: o2 })).toEqual(err(409, 'invalid_transition'));
    expect(await call('orders.close', k, { orderId: o2 })).toEqual(err(409, 'invalid_transition'));
    expect(await status('sales_orders', o2)).toBe('open');
    expect(await status('delivery_notes', draft)).toBe('draft');
    expect(await call('orders.unlock', k, { orderId: o2 })).toEqual(OK);
    expect(await call('orders.cancel', k, { orderId: o2 })).toEqual(OK);
    expect(await status('sales_orders', o2)).toBe('cancelled');
    expect(await status('delivery_notes', draft)).toBe('cancelled');
  });

  it('orders.list / orders.calendar / orders.aggregate: ids and totals unchanged by a lock', async () => {
    const C = await seedInvoicing(t, 'Atelier Lock Lists');
    await t.asUser(C.as('owner'), (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 10000, 1000000, 'test', NULL)`, [C.cat.wood, C.cat.warehouse]));
    const a = await woodOrder(C, 3);
    await woodOrder(C, 4);
    const cancelled = await woodOrder(C, 2);
    await data('orders.cancel', tok(C, 'ventes'), { orderId: cancelled });
    const k = tok(C, 'owner');
    const snap = async () => {
      const out: unknown[] = [];
      for (const filters of [[], ['open'], ['to_invoice'], ['mine'], ['cancelled']]) {
        const list = await data<{ rows: { id: string }[]; total: number; totals: unknown }>('orders.list', k, { filters, limit: 80 });
        const cal = await data<{ rows: { id: string }[] }>('orders.calendar', k, { dateFrom: day(-1), dateTo: day(1), filters });
        const agg = await data<{ totals: unknown; cells: unknown }>('orders.aggregate', k, { rows: 'status', filters });
        out.push([filters, list.rows.map((r) => r.id).sort(), list.total, list.totals, cal.rows.map((r) => r.id).sort(), agg.totals, agg.cells]);
      }
      return out;
    };
    const before = await snap();
    await data('orders.lock', tok(C, 'ventes'), { orderId: a });
    expect(await snap()).toEqual(before);
  });
});

describe('the setting "Verrouiller les ventes confirmées"', () => {
  it('me.company.lockConfirmedOrders false by default; company.set_lock_confirmed_orders needs company.edit; on -> orders born locked (quotes.confirm), older ones unchanged; company wall', async () => {
    const C = await seedInvoicing(t, 'Atelier Lock Setting');
    const D = await seedInvoicing(t, 'Atelier Lock Setting D');
    const flag = async (c: InvoicingCo, role: Role = 'worker') => (await data<{ lockConfirmedOrders: boolean }>('me.company', tok(c, role))).lockConfirmedOrders;
    expect(await flag(C)).toBe(false);
    const older = await woodOrder(C);
    expect(await call('company.set_lock_confirmed_orders', tok(C, 'ventes'), { on: true })).toEqual(err(403, 'forbidden_role'));
    expect(await call('company.set_lock_confirmed_orders', tok(C, 'owner'), { on: 'yes' })).toMatchObject({ status: 400, body: { code: 'invalid_input' } });
    expect(await call('company.set_lock_confirmed_orders', tok(C, 'owner'), { on: true })).toEqual(OK);
    expect(await flag(C)).toBe(true);
    expect(await flag(D)).toBe(false);
    const k = tok(C, 'ventes');
    const { id: q } = await data<{ id: string }>('quotes.create', k, { customerId: C.p.customer, lines: [{ description: 'Pose', qty: 1, unitPriceCentimes: 5000, vatRateBp: 2000 }] });
    const { orderId } = await data<{ orderId: string }>('quotes.confirm', k, { quoteId: q });
    expect(await locked(C, orderId)).toBe(true);
    expect(await locked(C, older)).toBe(false);
    expect(await call('orders.cancel', k, { orderId })).toEqual(err(409, 'invalid_transition'));
    expect(await call('company.set_lock_confirmed_orders', tok(C, 'owner'), { on: false })).toEqual(OK);
    expect(await flag(C)).toBe(false);
    expect(await locked(C, orderId)).toBe(true);
  });
});
