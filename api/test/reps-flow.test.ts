// Wholesale G4 (0166) through the API: customers.set_salesperson, rep.* reads (own customers only, colour,
// never an amount of exposure or a cost), rep.quote_create / update / submit (replay-safe, in scope only),
// a rep never confirms, the shop phone gets nothing, rep_scopes.*, delivery_zones.*, customers.set_visit,
// orders.aggregate by salesperson (V-14). Test values only.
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
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let repB = '';
let CA = '';
let CB = '';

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
async function call(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await call(name, token, payload);
  if (r.status !== 200) throw new Error(`${name} ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}
const line = (price: number) => ({ description: 'Pose', qty: 1, unitPriceCentimes: price, vatRateBp: 2000 });

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Grossiste Reps API');
  repB = await t.asAdmin(async (q) => {
    const u = (await q<{ id: string }>(`INSERT INTO users (display_name) VALUES ('Rep B') RETURNING id::text AS id`))[0]!.id;
    await q('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [L.co.companyId, u, L.co.roleIds.rep]);
    return u;
  });
  contexts.set('repB', { userId: repB, companyId: L.co.companyId, deviceId: L.co.deviceId, isShop: false });
  contexts.set('shop', { userId: L.co.userIds.worker, companyId: L.co.companyId, deviceId: L.co.deviceId, isShop: true });
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
  ({ id: CA } = await data<{ id: string }>('customers.create', tok('ventes'), { name: 'Client A' }));
  ({ id: CB } = await data<{ id: string }>('customers.create', tok('ventes'), { name: 'Client B' }));
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('G4 reps through the API', () => {
  it('portfolio: sales.manage sets the rep; a rep cannot', async () => {
    expect(await call('customers.set_salesperson', tok('ventes'), { customerId: CA, userId: L.co.userIds.rep })).toEqual({ status: 200, body: { data: { ok: true } } });
    await data('customers.set_salesperson', tok('ventes'), { customerId: CB, userId: repB });
    expect(await call('customers.set_salesperson', tok('rep'), { customerId: CB, userId: L.co.userIds.rep })).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    expect(await call('customers.set_salesperson', tok('ventes'), { customerId: CA, userId: randomUUID() })).toEqual({ status: 404, body: { code: 'not_found' } });
  });

  it('rep.customers: own only, colour and open balance, no exposure figure', async () => {
    const a = await data<Record<string, unknown>[]>('rep.customers', tok('rep'));
    expect(a.map((r) => r.id)).toEqual([CA]);
    expect(a[0]).toMatchObject({ colour: 'green', openBalanceCentimes: 0 });
    expect(JSON.stringify(a)).not.toMatch(/exposure|cost|limit/i);
    expect((await data<{ id: string }[]>('rep.customers', 'repB')).map((r) => r.id)).toEqual([CB]);
    // the office ops stay closed to the rep
    for (const op of ['customers.list', 'quotes.list', 'orders.list', 'customers.exposure', 'customers.credit_colour']) {
      const body = op.endsWith('.list') ? {} : { customerId: CA };
      expect([op, (await call(op, tok('rep'), body)).status]).toEqual([op, op.endsWith('.list') ? 403 : 403]);
    }
    expect(await call('prices.for_line', tok('rep'), { customerId: CB, pricesIncludeVat: false, lines: [{ itemId: L.chair, qty: 1 }] })).toEqual({ status: 404, body: { code: 'not_found' } });
    expect((await call('prices.for_line', tok('rep'), { customerId: CA, lines: [{ itemId: L.chair, qty: 1 }] })).status).toBe(200);
  });

  it('rep draft: create (replay), update, submit; out of scope 404; a rep never confirms; the office confirms', async () => {
    const ev = randomUUID();
    const body = { clientEventId: ev, customerId: CA, lines: [line(10000)], deviceAt: '2026-11-19T09:00:00+01:00' };
    const { id: q } = await data<{ id: string }>('rep.quote_create', tok('rep'), body);
    expect(await data('rep.quote_create', tok('rep'), body)).toEqual({ id: q });
    expect(await data('rep.quote_get', tok('rep'), { quoteId: q })).toMatchObject({ lines: [{ unitPriceCentimes: 10000, priceSource: 'manual' }] });
    expect(await call('rep.quote_create', tok('rep'), { ...body, lines: [line(1)] })).toEqual({ status: 400, body: { code: 'invalid_event' } });
    expect(await call('rep.quote_create', tok('rep'), { ...body, clientEventId: randomUUID(), customerId: CB })).toEqual({ status: 404, body: { code: 'not_found' } });
    const { id: itemId } = await data<{ id: string }>('items.save', tok('owner'), {
      name: 'Panneau rep', baseUnitId: L.cat.piece, salePriceCentimes: 8000, saleVatRateBp: 2000,
    });
    await data('rep.quote_update', tok('rep'), { clientEventId: randomUUID(), quoteId: q, lines: [{ itemId, qty: 2, vatRateBp: 2000 }] });
    expect(await data('rep.quote_get', tok('rep'), { quoteId: q })).toMatchObject({ lines: [{ unitPriceCentimes: 8000, priceSource: 'catalog' }] });
    expect(await data('rep.quote_update', tok('rep'), { clientEventId: randomUUID(), quoteId: q, lines: [{ ...line(12000), priceSource: 'manual' }] })).toEqual({ id: q });
    expect(await data('rep.quote_get', tok('rep'), { quoteId: q })).toMatchObject({ id: q, status: 'draft', source: 'rep', ttcCentimes: 12000, submittedAt: null, lines: [{ priceSource: 'manual', listPriceCentimes: 12000 }] });
    expect(await data('rep.quote_get', 'repB', { quoteId: q })).toBeNull();
    expect(await call('quotes.confirm', tok('rep'), { quoteId: q })).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    expect(await call('quotes.send', tok('rep'), { quoteId: q })).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    const s = { clientEventId: randomUUID(), quoteId: q, deviceAt: null };
    expect(await data('rep.quote_submit', tok('rep'), s)).toEqual({ id: q });
    expect(await data('rep.quote_submit', tok('rep'), s)).toEqual({ id: q });
    expect(await call('rep.quote_submit', tok('rep'), { ...s, clientEventId: randomUUID() })).toEqual({ status: 409, body: { code: 'already_decided' } });
    const got = await data<{ status: string; displayNumber: string | null; submittedAt: string | null }>('rep.quote_get', tok('rep'), { quoteId: q });
    expect(got).toMatchObject({ status: 'draft', displayNumber: null, submittedAt: expect.any(String) });
    expect((await data<{ id: string }[]>('rep.quotes', tok('rep'))).map((r) => r.id)).toContain(q);
    expect((await data<{ id: string }[]>('rep.quotes', 'repB')).map((r) => r.id)).not.toContain(q);
    const { orderId } = await data<{ orderId: string }>('quotes.confirm', tok('ventes'), { quoteId: q });
    expect((await data<{ id: string }[]>('rep.orders', tok('rep'))).map((r) => r.id)).toEqual([orderId]);
    expect(await data('rep.orders', 'repB')).toEqual([]);
  });

  it('rep.quote_get keeps the saved 120 DH manual piece price after updating its quantity by line id', async () => {
    const customerId = CB;
    await data('customers.set_salesperson', tok('ventes'), { customerId, userId: repB });
    const { id: itemId } = await data<{ id: string }>('items.save', tok('owner'), {
      name: 'Pièce au tarif convenu', baseUnitId: L.cat.piece, salePriceCentimes: 10000, saleVatRateBp: 0,
    });
    const rep = 'repB';
    const fields = { itemId, unitId: L.cat.piece, description: 'Pièce au tarif convenu', vatRateBp: 0 };
    const { id: quoteId } = await data<{ id: string }>('rep.quote_create', rep, {
      clientEventId: randomUUID(), customerId, lines: [{ ...fields, qty: 1, priceSource: 'manual', unitPriceCentimes: 12000, listPriceCentimes: 12000, discountBp: null }],
    });
    const read = () => data<{ lines: { quoteLineId: string; qty: string; unitPriceCentimes: number }[] }>('rep.quote_get', rep, { quoteId });
    const original = (await read()).lines[0]!;
    expect(original).toMatchObject({ quoteLineId: expect.any(String), qty: '1.000', unitPriceCentimes: 12000, priceSource: 'manual', discountBp: null });
    expect(await data('prices.for_line', rep, { customerId, pricesIncludeVat: false, lines: [{ itemId, unitId: L.cat.piece, qty: 2 }] }))
      .toMatchObject({ lines: [{ priceCentimes: 10000 }] });
    await data('rep.quote_update', rep, {
      clientEventId: randomUUID(), quoteId, lines: [{ ...fields, quoteLineId: original.quoteLineId, qty: 2 }],
    });
    expect((await read()).lines).toMatchObject([{ quoteLineId: original.quoteLineId, itemId, unitId: L.cat.piece, qty: '2.000',
      unitPriceCentimes: 12000, listPriceCentimes: 12000, discountBp: null, priceSource: 'manual' }]);
  });

  it('orders.aggregate by salesperson (V-14)', async () => {
    const agg = await data<{ cells: { rowKey: string; rowLabel: string; count: number; ttcCentimes: number }[] }>('orders.aggregate', tok('ventes'), {
      rows: 'salesperson',
    });
    expect(agg.cells).toEqual([expect.objectContaining({ rowKey: L.co.userIds.rep, count: 1, ttcCentimes: 12000 })]);
  });

  it('the shop phone gets nothing; scope and zones', async () => {
    for (const op of ['rep.customers', 'rep.quotes', 'rep.orders', 'delivery_zones.list']) {
      expect([op, await call(op, 'shop')]).toEqual([op, { status: 403, body: { code: 'forbidden_role' } }]);
    }
    expect(await call('rep_scopes.set', tok('admin'), { userId: L.co.userIds.rep, scope: 'all' })).toEqual({ status: 200, body: { data: { ok: true } } });
    expect((await data<unknown[]>('rep.customers', tok('rep'))).length).toBeGreaterThanOrEqual(2);
    const sc = await data<{ people: { userId: string; scope: string | null; effective: string }[] }>('rep_scopes.list', tok('admin'));
    expect(sc.people.find((p) => p.userId === L.co.userIds.rep)).toMatchObject({ scope: 'all', effective: 'all' });
    expect(await call('rep_scopes.set', tok('ventes'), { userId: L.co.userIds.rep, scope: null })).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    await data('rep_scopes.set', tok('admin'), { userId: L.co.userIds.rep, scope: null });
    expect((await data<unknown[]>('rep.customers', tok('rep'))).length).toBe(1);
    const { id: z } = await data<{ id: string }>('delivery_zones.save', tok('ventes'), { name: 'Maârif', position: 1 });
    await data('customers.set_visit', tok('ventes'), { customerId: CA, zoneId: z, visitNote: 'Fermé le vendredi' });
    expect(await data('delivery_zones.list', tok('rep'))).toEqual([{ id: z, name: 'Maârif', position: 1, active: true }]);
    expect((await data<Record<string, unknown>[]>('rep.customers', tok('rep')))[0]).toMatchObject({ zoneName: 'Maârif', visitNote: 'Fermé le vendredi' });
    expect(await call('delivery_zones.save', tok('rep'), { name: 'X' })).toEqual({ status: 403, body: { code: 'forbidden_role' } });
  });

  it('GW3 reads: customers.get / quotes.get / orders.get carry the Vendeur', async () => {
    expect(await data('customers.get', tok('ventes'), { customerId: CA })).toMatchObject({
      salespersonUserId: L.co.userIds.rep,
      salespersonName: expect.any(String),
      zoneName: 'Maârif',
      zoneId: expect.any(String),
      visitNote: 'Fermé le vendredi',
    });
    expect(await data('customers.get', tok('ventes'), { customerId: CB })).toMatchObject({ salespersonUserId: repB, salespersonName: 'Rep B', zoneId: null, zoneName: null, visitNote: null });
    const [q] = await data<{ id: string }[]>('rep.quotes', tok('rep'));
    expect(await data('quotes.get', tok('ventes'), { quoteId: q!.id })).toMatchObject({ salespersonUserId: L.co.userIds.rep, source: 'rep', submittedAt: expect.any(String) });
    const [o] = await data<{ id: string }[]>('rep.orders', tok('rep'));
    expect(await data('orders.get', tok('ventes'), { orderId: o!.id })).toMatchObject({ salespersonUserId: L.co.userIds.rep, salespersonName: expect.any(String) });
  });

  it('rep quote replay with advancing deviceAt succeeds while payload conflict returns 400 invalid_event (T21-001)', async () => {
    const evCreate = randomUUID();
    const { id: q1 } = await data<{ id: string }>('rep.quote_create', tok('rep'), {
      clientEventId: evCreate,
      customerId: CA,
      lines: [line(10000)],
      deviceAt: '2026-11-20T22:18:00.000Z',
    });
    expect(
      await data('rep.quote_create', tok('rep'), {
        clientEventId: evCreate,
        customerId: CA,
        lines: [line(10000)],
        deviceAt: '2026-11-20T22:18:02.000Z',
      }),
    ).toEqual({ id: q1 });
    expect(
      await call('rep.quote_create', tok('rep'), {
        clientEventId: evCreate,
        customerId: CA,
        lines: [line(11000)],
        deviceAt: '2026-11-20T22:18:02.000Z',
      }),
    ).toEqual({ status: 400, body: { code: 'invalid_event' } });

    const evUpdate = randomUUID();
    expect(
      await data('rep.quote_update', tok('rep'), {
        clientEventId: evUpdate,
        quoteId: q1,
        lines: [line(12000)],
        deviceAt: '2026-11-20T22:19:00.000Z',
      }),
    ).toEqual({ id: q1 });
    expect(
      await data('rep.quote_update', tok('rep'), {
        clientEventId: evUpdate,
        quoteId: q1,
        lines: [line(12000)],
        deviceAt: '2026-11-20T22:19:03.000Z',
      }),
    ).toEqual({ id: q1 });
    expect(
      await call('rep.quote_update', tok('rep'), {
        clientEventId: evUpdate,
        quoteId: q1,
        lines: [line(13000)],
        deviceAt: '2026-11-20T22:19:03.000Z',
      }),
    ).toEqual({ status: 400, body: { code: 'invalid_event' } });

    const { id: q2 } = await data<{ id: string }>('rep.quote_create', tok('rep'), {
      clientEventId: randomUUID(),
      customerId: CA,
      lines: [line(5000)],
      deviceAt: '2026-11-20T22:19:10.000Z',
    });
    const evSubmit = randomUUID();
    expect(
      await data('rep.quote_submit', tok('rep'), {
        clientEventId: evSubmit,
        quoteId: q1,
        deviceAt: '2026-11-20T22:20:00.000Z',
      }),
    ).toEqual({ id: q1 });
    expect(
      await data('rep.quote_submit', tok('rep'), {
        clientEventId: evSubmit,
        quoteId: q1,
        deviceAt: '2026-11-20T22:20:04.000Z',
      }),
    ).toEqual({ id: q1 });
    expect(
      await call('rep.quote_submit', tok('rep'), {
        clientEventId: evSubmit,
        quoteId: q2,
        deviceAt: '2026-11-20T22:20:04.000Z',
      }),
    ).toEqual({ status: 400, body: { code: 'invalid_event' } });
  });
});
