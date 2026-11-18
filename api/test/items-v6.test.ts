// Plan 4b V6 Produits, server side, through the API:
//   items.get     the stock.items row of one item + movesIn / movesOut / qtySold; unknown id and another
//                 company's id -> null; counts null (not 0) without stock.view_movements / sales.view;
//                 value null without stock_value.view; every member reads it, the shop phone does not
//   unitCostCentimes on stock.items and items.get: CMUP rounded, needs costs.view AND stock_value.view
//                 (decision V6: unit cost x qtyBase would give the total value away); null when no stock
//   counts        one statement: movements with qty > 0 / < 0 (a transfer counts on both sides, revaluations
//                 not at all); qtySold = base quantity of sales order lines whose order is not cancelled
//                 (open + closed), another company's orders never counted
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
const sql = <T>(text: string, params: unknown[] = []) => t.asAdmin((q) => q<T & Record<string, unknown>>(text, params));
const val = async <T>(c: InvoicingCo, text: string, params: unknown[]): Promise<T> =>
  (await t.asUser(c.as('owner'), (q) => q<{ v: T }>(text, params)))[0]!.v;
const order = (c: InvoicingCo, lines: object[]) =>
  val<string>(c, 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [c.p.customer, JSON.stringify(lines)]);
const woodLine = (c: InvoicingCo, qty: number) => ({ item_id: c.cat.wood, qty, unit_price_centimes: 1000, vat_rate_bp: 2000 });

type Item = {
  id: string;
  code: string;
  unitCode: string;
  qtyBase: string;
  usableQtyBase: string;
  belowMin: boolean;
  valueCentimes: number | null;
  unitCostCentimes: number | null;
  movesIn: number | null;
  movesOut: number | null;
  qtySold: string | null;
};
const get = (c: InvoicingCo, role: Role, itemId: string) => data<Item | null>('items.get', tok(c, role), { itemId });

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Atelier L');
  B = await seedInvoicing(t, 'Atelier B');
  const c = L.cat;
  // Wood: 10 for 100 000 + 3 for 33 335 -> 13 for 133 335, CMUP 10 256.54 -> 10 257. Then 3 to the van
  // and 1 to the damaged place: in = 2 receipts + 2 transfer-ins, out = 2 transfer-outs.
  await t.asUser(L.as('owner'), async (q) => {
    await q(`SELECT app.post_stock_movement($1, $2, NULL, 'receipt', 10, 100000, 'test', NULL)`, [c.wood, c.warehouse]);
    await q(`SELECT app.post_stock_movement($1, $2, NULL, 'receipt', 3, 33335, 'test', NULL)`, [c.wood, c.warehouse]);
    await q('SELECT app.transfer_stock($1, $2, $3, NULL, 3)', [c.wood, c.warehouse, c.vehicle]);
    await q('SELECT app.transfer_stock($1, $2, $3, NULL, 1)', [c.wood, c.warehouse, c.damaged]);
  });
  // Orders on wood: open 4, closed 1.5, cancelled 5 (not counted). Screw sold in boxes of 100: 2 boxes.
  await order(L, [woodLine(L, 4)]);
  const closed = await order(L, [woodLine(L, 1.5)]);
  await t.asUser(L.as('ventes'), (q) => q('SELECT app.close_sales_order($1)', [closed]));
  const cancelled = await order(L, [woodLine(L, 5)]);
  await t.asUser(L.as('ventes'), (q) => q('SELECT app.cancel_sales_order($1)', [cancelled]));
  await order(L, [{ item_id: L.cat.screw, unit_id: L.cat.box, qty: 2, unit_price_centimes: 5000, vat_rate_bp: 2000 }]);
  // Company B moves and sells its own wood: never in L's counts.
  await t.asUser(B.as('owner'), (q) => q(`SELECT app.post_stock_movement($1, $2, NULL, 'receipt', 7, 7000, 'test', NULL)`, [B.cat.wood, B.cat.warehouse]));
  await order(B, [woodLine(B, 9)]);
  // rep gets stock_value.view (+ its requirement) but not costs.view: value yes, unit cost no.
  await sql(`INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, 'purchase_prices.view'), ($1, $2, 'stock_value.view')`, [
    L.co.companyId,
    L.co.roleIds.rep,
  ]);

  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('items.get', () => {
  it('owner: the stock.items row + counts; numbers equal plain SQL', async () => {
    const g = await get(L, 'owner', L.cat.wood);
    expect(g).toMatchObject({
      id: L.cat.wood,
      code: 'WOOD',
      unitCode: 'piece',
      qtyBase: '13.000',
      usableQtyBase: '12.000',
      belowMin: false,
      valueCentimes: 133335,
      unitCostCentimes: 10257,
      movesIn: 4,
      movesOut: 2,
      qtySold: '5.500',
    });
    const m = await sql<{ i: number; o: number }>(
      'SELECT count(*) FILTER (WHERE qty_base > 0)::int AS i, count(*) FILTER (WHERE qty_base < 0)::int AS o FROM stock_movements WHERE item_id = $1',
      [L.cat.wood],
    );
    expect([g!.movesIn, g!.movesOut]).toEqual([m[0]!.i, m[0]!.o]);
    // Same row as stock.items (items.get only adds the three counts).
    const page = await data<{ rows: Item[] }>('stock.items', tok(L, 'owner'), { search: { field: 'code', text: 'WOOD' } });
    const { movesIn: _i, movesOut: _o, qtySold: _s, ...row } = g!;
    expect(page.rows[0]).toEqual(row);
  });

  it('qtySold is in the base unit: 2 boxes of 100 -> 200; nothing sold -> 0.000; no stock -> unit cost null', async () => {
    const screw = await get(L, 'owner', L.cat.screw);
    expect(screw).toMatchObject({ qtySold: '200.000', movesIn: 0, movesOut: 0, qtyBase: '0.000', valueCentimes: 0, unitCostCentimes: null });
  });

  it('company wall: unknown id and another company id -> null (same answer); B never counted in L', async () => {
    expect(await call('items.get', tok(L, 'owner'), { itemId: randomUUID() })).toEqual({ status: 200, body: { data: null } });
    expect(await call('items.get', tok(L, 'owner'), { itemId: B.cat.wood })).toEqual({ status: 200, body: { data: null } });
    expect(await get(B, 'owner', B.cat.wood)).toMatchObject({ qtyBase: '7.000', movesIn: 1, movesOut: 0, qtySold: '9.000' });
  });

  it('permission nulls: value, unit cost, moves and qtySold each null (not 0) without their code', async () => {
    const pick = (g: Item | null) => [g!.valueCentimes, g!.unitCostCentimes, g!.movesIn, g!.movesOut, g!.qtySold];
    // finance: costs.view + sales.view, no stock_value.view, no stock.view_movements
    expect(pick(await get(L, 'finance', L.cat.wood))).toEqual([null, null, null, null, '5.500']);
    // ventes: sales.view + stock.view_movements, no costs
    expect(pick(await get(L, 'ventes', L.cat.wood))).toEqual([null, null, 4, 2, '5.500']);
    // admin (0037): no stock value, no costs
    expect(pick(await get(L, 'admin', L.cat.wood))).toEqual([null, null, 4, 2, '5.500']);
    // rep + stock_value.view, no costs.view: the value, not the unit cost
    expect(pick(await get(L, 'rep', L.cat.wood))).toEqual([133335, null, null, null, null]);
    // worker: the row, every protected figure null
    const w = await get(L, 'worker', L.cat.wood);
    expect(w).toMatchObject({ id: L.cat.wood, qtyBase: '13.000' });
    expect(pick(w)).toEqual([null, null, null, null, null]);
  });

  it('the shop phone is refused; no session -> 401; a bad id -> 400', async () => {
    contexts.set('shop', { userId: L.co.userIds.owner, companyId: L.co.companyId, deviceId: L.co.deviceId, isShop: true });
    expect(await call('items.get', 'shop', { itemId: L.cat.wood })).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    expect((await call('items.get', 'nobody', { itemId: L.cat.wood })).status).toBe(401);
    expect((await call('items.get', tok(L, 'owner'), { itemId: 'x' })).status).toBe(400);
  });
});

describe('stock.items unitCostCentimes', () => {
  const unitCost = async (role: Role) =>
    (await data<{ rows: Item[] }>('stock.items', tok(L, role), { search: { field: 'code', text: 'WOOD' } })).rows[0]!.unitCostCentimes;

  it('= round(item_costs total / total quantity) with costs.view AND stock_value.view; null for everyone else', async () => {
    const ic = await sql<{ v: string }>('SELECT round(total_value_centimes / total_qty_base)::text AS v FROM item_costs WHERE item_id = $1', [L.cat.wood]);
    expect(await unitCost('owner')).toBe(Number(ic[0]!.v));
    expect(await unitCost('owner')).toBe(10257);
    for (const role of ['finance', 'rep', 'admin', 'ventes', 'worker'] as const) expect([role, await unitCost(role)]).toEqual([role, null]);
  });
});

describe('items.save (unchanged here)', () => {
  it('create without a photo is still refused by the database; a worker cannot save', async () => {
    const r = await call('items.save', tok(L, 'owner'), { name: 'Sans photo', baseUnitId: L.cat.piece });
    expect(r.status).toBeGreaterThanOrEqual(400);
    expect(r.status).toBeLessThan(500);
    expect(await call('items.save', tok(L, 'worker'), { name: 'X', baseUnitId: L.cat.piece, photoPath: `file:${randomUUID()}` })).toEqual({
      status: 403,
      body: { code: 'forbidden_role' },
    });
  });
});
