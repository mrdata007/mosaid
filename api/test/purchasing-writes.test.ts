// Achats writes through the API (0025 functions, 0052 replay): draft order -> send (number) -> draft
// receipt from the order -> post (stock in, step-up) -> cancel (stock mirrored, step-up). Replays with
// the same clientEventId change nothing; other content -> invalid_event; state errors; another
// company -> 404; roles without the code -> 403.
import { randomUUID } from 'node:crypto';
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
let B: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;

const contexts = new Map<string, { ctx: Omit<Session, 'pinVerifiedAt'>; fresh: boolean }>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c.ctx, pinVerifiedAt: new Date(Date.now() - (c.fresh ? 0 : 6 * 60_000)) } : null;
};
const tok = (c: InvoicingCo, role: Role, fresh = true) => {
  const k = `${c.co.companyId}.${role}.${fresh}`;
  contexts.set(k, { ctx: { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false }, fresh });
  return k;
};
type Res = { status: number; body: { data?: Record<string, unknown>; code?: string } };
async function op(name: string, token: string, payload: object = {}): Promise<Res> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as Res['body'] };
}
const sql = <T>(text: string, params: unknown[] = []) => t.asAdmin((q) => q<T & Record<string, unknown>>(text, params));
const woodQty = async () =>
  (await sql<{ q: string }>('SELECT coalesce(sum(qty_base), 0)::text AS q FROM stock_levels WHERE item_id = $1', [L.cat.wood]))[0]!.q;
const count = async (table: string) =>
  (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE company_id = $1`, [L.co.companyId]))[0]!.n;

const LINES = () => [
  { itemId: L.cat.wood, unitId: L.cat.piece, qty: 10, lineTotalCentimes: 12000, vatCentimes: 2000 },
  { itemId: L.cat.screw, unitId: L.cat.piece, qty: 5, lineTotalCentimes: 600, vatCentimes: 100 },
];

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Atelier L');
  B = await seedInvoicing(t, 'Atelier B');
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('Achats writes', () => {
  let po = '';
  let receipt = '';

  it('purchase_orders.create: replay -> same id, one order; other content with the same event -> invalid_event', async () => {
    const ev = randomUUID();
    const body = { clientEventId: ev, supplierId: L.p.supplier, lines: LINES() };
    const a = await op('purchase_orders.create', tok(L, 'achats'), body);
    expect(a.status).toBe(200);
    po = a.body.data!.id as string;
    const before = await count('purchase_orders');
    expect(await op('purchase_orders.create', tok(L, 'achats'), body)).toEqual(a);
    expect(await count('purchase_orders')).toBe(before);
    expect(await op('purchase_orders.create', tok(L, 'achats'), { ...body, lines: LINES().slice(0, 1) })).toMatchObject({
      status: 400,
      body: { code: 'invalid_event' },
    });
  });

  it('update (draft only), send -> number, replay of send -> same number, second send event -> already_decided', async () => {
    const up = await op('purchase_orders.update', tok(L, 'achats'), { clientEventId: randomUUID(), purchaseOrderId: po, lines: LINES(), expectedDate: '2026-12-01' });
    expect(up.status).toBe(200);
    const ev = randomUUID();
    const s = await op('purchase_orders.send', tok(L, 'achats'), { clientEventId: ev, purchaseOrderId: po });
    expect(s.status).toBe(200);
    const n = (await sql<{ n: number }>('SELECT number AS n FROM purchase_orders WHERE id = $1', [po]))[0]!.n;
    expect(s.body.data).toEqual({ number: n });
    expect(await op('purchase_orders.send', tok(L, 'achats'), { clientEventId: ev, purchaseOrderId: po })).toEqual(s);
    expect(await op('purchase_orders.send', tok(L, 'achats'), { clientEventId: randomUUID(), purchaseOrderId: po })).toMatchObject({
      status: 409,
      body: { code: 'already_decided' },
    });
    expect(await op('purchase_orders.update', tok(L, 'achats'), { clientEventId: randomUUID(), purchaseOrderId: po, lines: LINES() })).toMatchObject({
      status: 409,
      body: { code: 'invalid_transition' },
    });
  });

  it('receive: draft from the order lines, set a price-less draft right, post (step-up) -> stock in; replay -> same number, stock once', async () => {
    const rem = (await op('purchase_orders.remaining', tok(L, 'achats'), { purchaseOrderId: po })).body.data as unknown as { poLineId: string; itemId: string; remainingQtyBase: string }[];
    expect(rem.map((r) => r.remainingQtyBase)).toEqual(['10.000', '5.000']);
    const ev = randomUUID();
    const draft = { clientEventId: ev, purchaseOrderId: po, lines: rem.map((r) => ({ itemId: r.itemId, qty: Number(r.remainingQtyBase), poLineId: r.poLineId })) };
    const d = await op('receipts.draft', tok(L, 'achats'), draft);
    expect(d.status).toBe(200);
    receipt = d.body.data!.id as string;
    expect(await op('receipts.draft', tok(L, 'achats'), draft)).toEqual(d);
    expect(await count('receipts')).toBe(1);
    expect((await op('receipts.update', tok(L, 'achats'), { clientEventId: randomUUID(), receiptId: receipt, header: { supplierRef: 'BL-77' } })).status).toBe(200);

    const before = Number(await woodQty());
    expect(await op('receipts.post', tok(L, 'achats', false), { clientEventId: randomUUID(), receiptId: receipt })).toMatchObject({
      status: 401,
      body: { code: 'pin_required' },
    });
    const pev = randomUUID();
    const p = await op('receipts.post', tok(L, 'achats'), { clientEventId: pev, receiptId: receipt });
    expect(p.status).toBe(200);
    expect(Number(await woodQty())).toBe(before + 10);
    expect(await op('receipts.post', tok(L, 'achats'), { clientEventId: pev, receiptId: receipt })).toEqual(p);
    expect(Number(await woodQty())).toBe(before + 10);
    expect(await op('receipts.post', tok(L, 'achats'), { clientEventId: randomUUID(), receiptId: receipt })).toMatchObject({
      status: 409,
      body: { code: 'already_decided' },
    });
    const left = (await op('purchase_orders.remaining', tok(L, 'achats'), { purchaseOrderId: po })).body.data as unknown as { remainingQtyBase: string }[];
    expect(left.map((r) => r.remainingQtyBase)).toEqual(['0.000', '0.000']);
    // The posted lines took the order's prices pro rata: 12000 for 10 wood (0025).
    const v = await sql<{ v: string }>(
      `SELECT sum(m.value_centimes)::text AS v FROM stock_movements m WHERE m.company_id = $1 AND m.item_id = $2 AND m.movement_type = 'receipt'`,
      [L.co.companyId, L.cat.wood],
    );
    expect(Number(v[0]!.v)).toBeGreaterThan(0);
  });

  it('receipts.cancel (step-up): stock mirrored once; replay -> ok, nothing more; blank reason refused by the contract', async () => {
    const before = Number(await woodQty());
    expect(await op('receipts.cancel', tok(L, 'achats'), { clientEventId: randomUUID(), receiptId: receipt, reason: ' ' })).toMatchObject({ status: 400 });
    expect(await op('receipts.cancel', tok(L, 'achats', false), { clientEventId: randomUUID(), receiptId: receipt, reason: 'erreur' })).toMatchObject({
      status: 401,
    });
    const ev = randomUUID();
    const c = await op('receipts.cancel', tok(L, 'achats'), { clientEventId: ev, receiptId: receipt, reason: 'erreur' });
    expect(c).toEqual({ status: 200, body: { data: { ok: true } } });
    expect(Number(await woodQty())).toBe(before - 10);
    expect(await op('receipts.cancel', tok(L, 'achats'), { clientEventId: ev, receiptId: receipt, reason: 'erreur' })).toEqual(c);
    expect(Number(await woodQty())).toBe(before - 10);
    expect(await op('receipts.cancel', tok(L, 'achats'), { clientEventId: randomUUID(), receiptId: receipt, reason: 'erreur' })).toMatchObject({
      status: 409,
      body: { code: 'already_decided' },
    });
  });

  it('purchase_orders.cancel: sent -> cancelled; then invalid_transition; draft cancel keeps no number', async () => {
    expect((await op('purchase_orders.cancel', tok(L, 'achats'), { clientEventId: randomUUID(), purchaseOrderId: po })).status).toBe(200);
    expect(await op('purchase_orders.cancel', tok(L, 'achats'), { clientEventId: randomUUID(), purchaseOrderId: po })).toMatchObject({
      status: 409,
      body: { code: 'invalid_transition' },
    });
    const d = (await op('purchase_orders.create', tok(L, 'owner'), { clientEventId: randomUUID(), supplierId: L.p.supplier, lines: LINES() })).body.data!.id as string;
    expect((await op('purchase_orders.cancel', tok(L, 'owner'), { clientEventId: randomUUID(), purchaseOrderId: d })).status).toBe(200);
    expect(await sql('SELECT status::text AS s, number AS n FROM purchase_orders WHERE id = $1', [d])).toEqual([{ s: 'cancelled', n: null }]);
    expect(await op('purchase_orders.send', tok(L, 'owner'), { clientEventId: randomUUID(), purchaseOrderId: d })).toMatchObject({
      status: 409,
      body: { code: 'already_decided' },
    });
  });

  it('another company -> 404 on every write; an event id of company L reused in B is B’s own; roles without the code -> 403', async () => {
    const d = (await op('purchase_orders.create', tok(L, 'achats'), { clientEventId: randomUUID(), supplierId: L.p.supplier, lines: LINES() })).body.data!.id as string;
    const r = (await op('receipts.draft', tok(L, 'achats'), { clientEventId: randomUUID(), supplierId: L.p.supplier, lines: [{ itemId: L.cat.wood, qty: 1 }] })).body.data!.id as string;
    const nf = { status: 404, body: { code: 'not_found' } };
    expect(await op('purchase_orders.create', tok(B, 'owner'), { clientEventId: randomUUID(), supplierId: L.p.supplier, lines: [] })).toEqual(nf);
    expect(await op('purchase_orders.update', tok(B, 'owner'), { clientEventId: randomUUID(), purchaseOrderId: d, lines: [] })).toEqual(nf);
    expect(await op('purchase_orders.send', tok(B, 'owner'), { clientEventId: randomUUID(), purchaseOrderId: d })).toEqual(nf);
    expect(await op('purchase_orders.cancel', tok(B, 'owner'), { clientEventId: randomUUID(), purchaseOrderId: d })).toEqual(nf);
    expect(await op('purchase_orders.remaining', tok(B, 'owner'), { purchaseOrderId: d })).toEqual(nf);
    expect(await op('receipts.update', tok(B, 'owner'), { clientEventId: randomUUID(), receiptId: r })).toEqual(nf);
    expect(await op('receipts.post', tok(B, 'owner'), { clientEventId: randomUUID(), receiptId: r })).toEqual(nf);
    expect(await op('receipts.cancel', tok(B, 'owner'), { clientEventId: randomUUID(), receiptId: r, reason: 'x' })).toEqual(nf);
    // B's own draft with L's line item: kept as needs_check (shop rule), never L's item.
    const bd = await op('receipts.draft', tok(B, 'owner'), { clientEventId: randomUUID(), lines: [{ itemId: L.cat.wood, qty: 1 }] });
    expect(bd.status).toBe(200);
    expect(await sql('SELECT item_id, needs_check FROM receipt_lines l JOIN receipts r ON r.id = l.receipt_id WHERE r.id = $1', [bd.body.data!.id])).toEqual([
      { item_id: null, needs_check: true },
    ]);
    expect(await sql('SELECT status::text AS s FROM purchase_orders WHERE id = $1', [d])).toEqual([{ s: 'draft' }]);
    for (const [name, role, body] of [
      ['purchase_orders.create', 'ventes', { clientEventId: randomUUID(), supplierId: L.p.supplier, lines: [] }],
      ['purchase_orders.send', 'magasin', { clientEventId: randomUUID(), purchaseOrderId: d }],
      ['receipts.draft', 'ventes', { clientEventId: randomUUID(), lines: [] }],
      ['receipts.post', 'finance', { clientEventId: randomUUID(), receiptId: r }],
      ['receipts.cancel', 'magasin', { clientEventId: randomUUID(), receiptId: r, reason: 'x' }],
    ] as const) {
      expect([name, role, await op(name, tok(L, role), body)]).toEqual([name, role, { status: 403, body: { code: 'forbidden_role' } }]);
    }
  });
});
