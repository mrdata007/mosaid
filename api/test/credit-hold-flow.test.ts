// 0186 (REVIEW STOP money) through the API: customers.set_credit_hold (credit.manage, fresh PIN, replay-safe,
// reason required), customers.credit_hold, and the 409 credit_hold on quotes.confirm / deliveries.post while
// quotes.create stays allowed. Another company: 404. A rep cannot lift. Test values only.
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
let K = '';

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'> & { fresh: boolean }>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: c.fresh ? new Date() : new Date(Date.now() - 61 * 60_000) } : null;
};
const tok = (c: InvoicingCo, role: Role, fresh = true) => {
  const k = `${c.co.companyId}.${role}.${fresh}`;
  contexts.set(k, { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false, fresh });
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
const chair = (qty: number) => ({ itemId: L.chair, qty, unitPriceCentimes: 40000, vatRateBp: 2000 });

/** An order of 4 chairs (made before the hold) and a draft note of 2 of them. */
async function orderAndDraft(): Promise<string> {
  const order = (
    await t.asUser(L.as('ventes'), (q) =>
      q<{ v: string }>('SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [
        K,
        JSON.stringify([{ item_id: L.chair, qty: 4, unit_price_centimes: 40000, vat_rate_bp: 2000 }]),
      ]),
    )
  )[0]!.v;
  const ol = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM sales_order_lines WHERE sales_order_id = $1', [order])))[0]!.id;
  const { id } = await data<{ id: string }>('deliveries.create', tok(L, 'ventes'), {
    clientEventId: randomUUID(),
    customerId: K,
    salesOrderId: order,
    locationId: L.cat.warehouse,
    lines: [{ itemId: L.chair, qty: 2, salesOrderLineId: ol }],
  });
  return id;
}

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Grossiste Blocage API');
  B = await seedInvoicing(t, 'Grossiste Voisin Blocage API');
  K = L.p.customer;
  await t.asUser(L.as('owner'), (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'opening', 100, 3800000, 'test', NULL)`, [L.chair, L.cat.warehouse]));
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('0186 credit hold through the API', () => {
  let draft = '';

  it('put on hold: no PIN (2026-12-04: only lifting asks it), reason required, then the read shows it', async () => {
    draft = await orderAndDraft();
    const body = { clientEventId: randomUUID(), customerId: K, onHold: true, reason: 'Chèque impayé' };
    expect((await call('customers.set_credit_hold', tok(L, 'finance'), { ...body, reason: '  ' })).status).toBe(400);
    expect(await data('customers.set_credit_hold', tok(L, 'finance', false), body)).toEqual({ id: K });
    expect(await data('customers.set_credit_hold', tok(L, 'finance'), body)).toEqual({ id: K });
    const h = await data<{ onHold: boolean; reason: string; since: string; byName: string }>('customers.credit_hold', tok(L, 'ventes'), { customerId: K });
    expect(h).toMatchObject({ customerId: K, onHold: true, reason: 'Chèque impayé' });
    expect(h.since).toBeTruthy();
    expect(h.byName).toBeTruthy();
  });

  it('quotes.create stays allowed; quotes.confirm and deliveries.post answer 409 credit_hold', async () => {
    const { id: q } = await data<{ id: string }>('quotes.create', tok(L, 'ventes'), { customerId: K, lines: [chair(1)] });
    expect(await call('quotes.confirm', tok(L, 'ventes'), { quoteId: q })).toEqual({ status: 409, body: expect.objectContaining({ code: 'credit_hold' }) });
    expect(await call('deliveries.post', tok(L, 'ventes'), { clientEventId: randomUUID(), deliveryNoteId: draft })).toEqual({
      status: 409,
      body: expect.objectContaining({ code: 'credit_hold' }),
    });
  });

  it('a rep and ventes cannot lift (403); another company gets 404 on read and write', async () => {
    const lift = { clientEventId: randomUUID(), customerId: K, onHold: false, reason: 'essai' };
    expect((await call('customers.set_credit_hold', tok(L, 'rep'), lift)).status).toBe(403);
    expect((await call('customers.set_credit_hold', tok(L, 'ventes'), lift)).status).toBe(403);
    expect((await call('customers.set_credit_hold', tok(B, 'finance'), lift)).status).toBe(404);
    expect((await call('customers.credit_hold', tok(B, 'owner'), { customerId: K })).status).toBe(404);
    expect((await data<{ onHold: boolean }>('customers.credit_hold', tok(L, 'owner'), { customerId: K })).onHold).toBe(true);
  });

  it('the owner lifts it (PIN, reason): the note posts and the quote confirms', async () => {
    // PIN reduction 2026-12-04 (WHEN): lifting a hold still asks the PIN; nothing changes without it
    expect(await call('customers.set_credit_hold', tok(L, 'owner', false), { clientEventId: randomUUID(), customerId: K, onHold: false, reason: 'Réglé en espèces' }))
      .toEqual({ status: 401, body: { code: 'pin_required' } });
    expect((await data<{ onHold: boolean }>('customers.credit_hold', tok(L, 'owner'), { customerId: K })).onHold).toBe(true);
    expect(await data('customers.set_credit_hold', tok(L, 'owner'), { clientEventId: randomUUID(), customerId: K, onHold: false, reason: 'Réglé en espèces' })).toEqual({
      id: K,
    });
    expect(await data('customers.credit_hold', tok(L, 'ventes'), { customerId: K })).toEqual({ customerId: K, onHold: false, reason: null, since: null, byName: null });
    await data('deliveries.post', tok(L, 'ventes'), { clientEventId: randomUUID(), deliveryNoteId: draft });
    const { id: q } = await data<{ id: string }>('quotes.create', tok(L, 'ventes'), { customerId: K, lines: [chair(1)] });
    expect((await data<{ orderId: string }>('quotes.confirm', tok(L, 'ventes'), { quoteId: q })).orderId).toBeTruthy();
  });

  it('Ali 2026-11-20: the rep reads rep.credit_holds for his own customer; the single read works for his own customer', async () => {
    await t.asUser(L.as('owner'), (q) => q('SELECT app.set_customer_salesperson($1, $2)', [K, L.co.userIds.rep]));
    expect(await data('rep.credit_holds', tok(L, 'rep'))).toEqual([]);
    await data('customers.set_credit_hold', tok(L, 'finance'), { clientEventId: randomUUID(), customerId: K, onHold: true, reason: 'Traite impayée' });
    const list = await data<{ customerId: string; reason: string; since: string }[]>('rep.credit_holds', tok(L, 'rep'));
    expect(list.map((r) => [r.customerId, r.reason])).toEqual([[K, 'Traite impayée']]);
    // his own customer: the single read is allowed too (the database checks the rep's scope)
    expect((await data<{ onHold: boolean; reason: string }>('customers.credit_hold', tok(L, 'rep'), { customerId: K }))).toMatchObject({ onHold: true, reason: 'Traite impayée' });
    expect((await call('rep.credit_holds', tok(L, 'ventes'))).status).toBe(403);
    expect(await data('rep.credit_holds', tok(B, 'rep'))).toEqual([]);
  });
});
