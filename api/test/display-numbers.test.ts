// W10c-3: displayNumber on quotes.list / quotes.get / quotes.calendar, orders.list, deliveries.list /
// deliveries.get (null for a draft), and the number search ('DV-2026-0211', '2026-211', '211', '0211').
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig } from './helpers.js';

let t: TestDb;
let L: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tok = (role: Role) => {
  const k = `${L.co.companyId}.${role}`;
  contexts.set(k, { userId: L.co.userIds[role], companyId: L.co.companyId, deviceId: L.co.deviceId, isShop: false });
  return k;
};
async function op<T = Record<string, unknown>>(name: string, payload: object = {}): Promise<T> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(tok('owner')), payload });
  expect([name, res.statusCode]).toEqual([name, 200]);
  return (res.json() as { data: T }).data;
}
type Page = { rows: { id: string; number: number | null; displayNumber: string | null }[] };
const LINE = { description: 'Pose', qty: 1, unitPriceCentimes: 1000, vatRateBp: 2000 };
const year = new Date().getFullYear();

let draft = '';
let sent = '';
let sentNumber = 0;
let order = '';

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Atelier D');
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions });
  await app.ready();
  draft = (await op<{ id: string }>('quotes.create', { customerId: L.p.customer, lines: [LINE] })).id;
  for (let i = 0; i < 11; i++) {
    const q = (await op<{ id: string }>('quotes.create', { customerId: L.p.customer, lines: [LINE] })).id;
    sentNumber = (await op<{ number: number }>('quotes.send', { quoteId: q })).number;
    sent = q;
  }
  order = (await op<{ orderId: string }>('quotes.accept', { quoteId: sent })).orderId;
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('displayNumber', () => {
  it('quotes.get / quotes.list / quotes.calendar: DV-YYYY-NNNN, a draft null', async () => {
    expect(sentNumber).toBe(11);
    const dv = `DV-${year}-0011`;
    expect((await op<{ displayNumber: string | null }>('quotes.get', { quoteId: sent })).displayNumber).toBe(dv);
    expect((await op<{ displayNumber: string | null }>('quotes.get', { quoteId: draft })).displayNumber).toBeNull();
    const list = await op<Page>('quotes.list', {});
    expect(list.rows.find((r) => r.id === sent)?.displayNumber).toBe(dv);
    expect(list.rows.find((r) => r.id === draft)?.displayNumber).toBeNull();
    const today = new Date().toISOString().slice(0, 10);
    const cal = await op<{ rows: { id: string; displayNumber: string | null }[] }>('quotes.calendar', { dateFrom: today, dateTo: today });
    expect(cal.rows.find((r) => r.id === sent)?.displayNumber).toBe(dv);
  });

  it('orders.list: BC-YYYY-NNNN', async () => {
    const list = await op<Page>('orders.list', {});
    expect(list.rows.find((r) => r.id === order)?.displayNumber).toBe(`BC-${year}-0001`);
  });

  it('deliveries.get / deliveries.list: BL-YYYY-NNNN once posted, null as a draft', async () => {
    await t.asUser(L.as('owner'), (q) => q(`SELECT app.post_stock_movement($1, $2, NULL, 'receipt', 100, 100000, 'test', NULL)`, [L.cat.wood, L.cat.warehouse]));
    const { id } = await op<{ id: string }>('deliveries.create', { customerId: L.p.customer, lines: [{ itemId: L.cat.wood, qty: 1 }], locationId: L.cat.warehouse });
    expect((await op<{ displayNumber: string | null }>('deliveries.get', { deliveryNoteId: id })).displayNumber).toBeNull();
    await op('deliveries.post', { deliveryNoteId: id });
    expect((await op<{ displayNumber: string | null }>('deliveries.get', { deliveryNoteId: id })).displayNumber).toBe(`BL-${year}-0001`);
    const hit = await op<Page>('deliveries.list', { search: { field: 'number', text: `BL-${year}-0001` } });
    expect(hit.rows.map((r) => r.id)).toEqual([id]);
    expect((await op<Page>('deliveries.list', { search: { field: 'number', text: `DV-${year}-0001` } })).rows).toEqual([]);
  });

  it("number search: 'DV-YYYY-0011', 'YYYY-11', '11', '0011' find quote 11 only; another prefix or year finds nothing", async () => {
    for (const text of [`DV-${year}-0011`, `dv-${year}-11`, `${year}-11`, `${year}-0011`, '11', '0011']) {
      const r = await op<Page>('quotes.list', { search: { field: 'number', text } });
      expect([text, r.rows.map((x) => x.id)]).toEqual([text, [sent]]);
    }
    for (const text of [`BC-${year}-0011`, `DV-${year - 1}-0011`, 'x11']) {
      expect([text, (await op<Page>('quotes.list', { search: { field: 'number', text } })).rows]).toEqual([text, []]);
    }
    const o = await op<Page>('orders.list', { search: { field: 'number', text: `BC-${year}-0001` } });
    expect(o.rows.map((x) => x.id)).toEqual([order]);
  });
});
