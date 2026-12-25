// Plan 4b V6 Produits, server side, through the API:
//   items.get     the stock.items row of one item + movesIn / movesOut / qtySold; unknown id and another
//                 company's id -> null; counts null (not 0) without stock.view_movements / sales.view;
//                 value null without stock_value.view; every member reads it, the shop phone does not
//   unitCostCentimes on stock.items and items.get: CMUP rounded, needs costs.view AND stock_value.view
//                 (decision V6: unit cost x qtyBase would give the total value away); null when no stock
//   counts        one statement: movements with qty > 0 / < 0 (a transfer counts on both sides, revaluations
//                 not at all); qtySold = base quantity of sales order lines whose order is not cancelled
//                 (open + closed), another company's orders never counted
//   0061          items.save without a photo -> placeholder:web; a sent photo must be file:<uuid>; the item
//                 sale price (catalog.edit + sale_prices.view, one call, null deletes, invalid_rate, company
//                 wall, read in the company's current mode, null without sale_prices.view / on the shop
//                 phone, audited, no direct write, refused in a read-only company)
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PHOTO_PLACEHOLDER_WEB } from '@erp/contract';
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
  name: string;
  photoPath: string;
  salePriceCentimes: number | null;
  saleVatRateBp: number | null;
  unitCode: string;
  qtyBase: string;
  usableQtyBase: string;
  belowMin: boolean;
  valueCentimes: number | null;
  unitCostCentimes: number | null;
  movesIn: number | null;
  movesOut: number | null;
  qtySold: string | null;
  costCentimes?: number | null;
  category?: string | null;
  itemType?: string | null;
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
    await q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 10, 100000, 'test', NULL)`, [c.wood, c.warehouse]);
    await q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 3, 33335, 'test', NULL)`, [c.wood, c.warehouse]);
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
  await t.asUser(B.as('owner'), (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 7, 7000, 'test', NULL)`, [B.cat.wood, B.cat.warehouse]));
  await order(B, [woodLine(B, 9)]);
  // rep gets stock_value.view (+ its requirement) but not costs.view: value yes, unit cost no.
  await sql(`INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, 'purchase_prices.view'), ($1, $2, 'stock_value.view')`, [
    L.co.companyId,
    L.co.roleIds.rep,
  ]);

  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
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
    const { movesIn: _i, movesOut: _o, qtySold: _s, costCentimes: _c, category: _g, itemType: _t, ...row } = g!;
    expect(page.rows[0]).toEqual(row);
  });

  it('BUG-002: costCentimes (costs.view only), category and itemType come back, as items.list sends them', async () => {
    await sql(`UPDATE items SET category = 'Ameublement', item_type = 'consumable' WHERE id = $1`, [L.cat.screw]);
    await sql(`INSERT INTO item_catalog_costs (company_id, item_id, cost_centimes) VALUES ($1, $2, 34759) ON CONFLICT (company_id, item_id) DO UPDATE SET cost_centimes = 34759`, [L.co.companyId, L.cat.screw]);
    const pick = (g: Item | null) => [g!.costCentimes, g!.category, g!.itemType];
    // The screw has no stock, so the server unit cost (CMUP) is null: the catalogue cost is the only cost it has.
    expect((await get(L, 'owner', L.cat.screw))!.unitCostCentimes).toBeNull();
    expect(pick(await get(L, 'owner', L.cat.screw))).toEqual([34759, 'Ameublement', 'consumable']);
    expect(pick(await get(L, 'finance', L.cat.screw))).toEqual([34759, 'Ameublement', 'consumable']);
    // ventes holds no costs.view: no cost, but category and type are plain catalogue facts
    expect(pick(await get(L, 'ventes', L.cat.screw))).toEqual([null, 'Ameublement', 'consumable']);
    // the same values items.list gives the owner
    const list = await data<{ id: string; costCentimes: number | null; category: string | null; itemType: string | null }[]>('items.list', tok(L, 'owner'));
    expect(list.find((x) => x.id === L.cat.screw)).toMatchObject({ costCentimes: 34759, category: 'Ameublement', itemType: 'consumable' });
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
    // finance: costs.view + sales.view + (0230, with ledger.view) stock_value.view, no stock.view_movements:
    // sees value and unit cost like the owner, no move counts
    const own = pick(await get(L, 'owner', L.cat.wood));
    expect(pick(await get(L, 'finance', L.cat.wood))).toEqual([own[0], own[1], null, null, '5.500']);
    expect(own[0]).not.toBeNull();
    // ventes: sales.view + stock.view_movements, no costs
    expect(pick(await get(L, 'ventes', L.cat.wood))).toEqual([null, null, 4, 2, '5.500']);
    // admin (0037): no stock value, no costs
    expect(pick(await get(L, 'admin', L.cat.wood))).toEqual([null, null, 4, 2, '5.500']);
    // rep + stock_value.view, no costs.view: the value, not the unit cost
    expect(pick(await get(L, 'rep', L.cat.wood))).toEqual([133335, null, null, null, null]);
    // worker (0402 / X1-005): refused on items.get (cannot browse company stock)
    expect(await call('items.get', tok(L, 'worker'), { itemId: L.cat.wood })).toEqual({ status: 403, body: { code: 'forbidden_role' } });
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
    // finance holds stock_value.view since 0230 (ledger.view requires it, plan D8): it sees the cost like the owner.
    expect(await unitCost('finance')).toBe(10257);
    // 0410: the worker reads stock.items again (quantities), the unit cost stays null.
    for (const role of ['rep', 'admin', 'ventes', 'magasin', 'worker'] as const) expect([role, await unitCost(role)]).toEqual([role, null]);
  });
});

describe('0061 product without a photo', () => {
  it('create without photoPath -> placeholder:web (PHOTO_PLACEHOLDER_WEB), readable by items.get', async () => {
    const { id } = await data<{ id: string }>('items.save', tok(L, 'owner'), { name: 'Sans photo', baseUnitId: L.cat.piece });
    expect(PHOTO_PLACEHOLDER_WEB).toBe('placeholder:web');
    expect(await get(L, 'owner', id)).toMatchObject({ id, name: 'Sans photo', photoPath: PHOTO_PLACEHOLDER_WEB });
  });

  it('a photo sent must be file:<uuid>: empty / placeholder -> 400 on create and update; the photo stays', async () => {
    const file = `file:${randomUUID()}`;
    const { id } = await data<{ id: string }>('items.save', tok(L, 'owner'), { name: 'Avec photo', baseUnitId: L.cat.piece, photoPath: file });
    for (const photoPath of ['', 'placeholder:web', 'placeholder:odoo-import', 'file:not-a-uuid']) {
      expect([photoPath, (await call('items.save', tok(L, 'owner'), { id, photoPath })).status]).toEqual([photoPath, 400]);
      expect([photoPath, (await call('items.save', tok(L, 'owner'), { name: 'X', baseUnitId: L.cat.piece, photoPath })).status]).toEqual([photoPath, 400]);
    }
    expect((await get(L, 'owner', id))!.photoPath).toBe(file);
  });

  it('a worker cannot save', async () => {
    expect(await call('items.save', tok(L, 'worker'), { name: 'X', baseUnitId: L.cat.piece })).toEqual({ status: 403, body: { code: 'forbidden_role' } });
  });
});

describe('0061 item sale price', () => {
  type Row = { price_centimes: string; vat_rate_bp: number; price_includes_vat: boolean };
  const stored = async (itemId: string) =>
    sql<Row>('SELECT price_centimes::text, vat_rate_bp, price_includes_vat FROM item_sale_prices WHERE item_id = $1', [itemId]);
  const audits = async (itemId: string, action: string) =>
    (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM audit_log WHERE table_name = 'item_sale_prices' AND row_id = $1 AND action = $2`, [itemId, action]))[0]!.n;
  const setMode = (c: InvoicingCo, on: boolean) => t.asUser(c.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat($1)', [on]));
  type Sale = { salePriceCentimes: number | null; saleVatRateBp: number | null };
  const listRow = async (_c: InvoicingCo, token: string, id: string) =>
    (await data<(Sale & { id: string })[]>('items.list', token)).find((r) => r.id === id)!;
  const stockRow = async (c: InvoicingCo, role: Role, code: string) =>
    (await data<{ rows: Sale[] }>('stock.items', tok(c, role), { search: { field: 'code', text: code } })).rows[0]!;
  let shopTok = '';

  beforeAll(async () => {
    await setMode(L, false);
    // A real shop account (draft_only worker role: it can never hold sale_prices.view).
    const u = (await sql<{ id: string }>(`INSERT INTO users (display_name, is_shop_account) VALUES ('shop L', true) RETURNING id::text AS id`))[0]!.id;
    await sql('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [L.co.companyId, u, L.co.roleIds.worker]);
    shopTok = 'shop-account';
    contexts.set(shopTok, { userId: u, companyId: L.co.companyId, deviceId: L.co.deviceId, isShop: true });
    // production + catalog.edit, without sale_prices.view
    await sql(`INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, 'catalog.edit')`, [L.co.companyId, L.co.roleIds.production]);
    await sql(`INSERT INTO vat_rates (company_id, rate_bp, label, active) VALUES ($1, 1000, 'old', false)
                ON CONFLICT (company_id, rate_bp) DO UPDATE SET label = excluded.label, active = false`, [L.co.companyId]);
  });

  it('owner writes it with the item in one call; stored per base unit with the company mode; audited; read on items.get, stock.items, items.list', async () => {
    const { id } = await data<{ id: string }>('items.save', tok(L, 'owner'), {
      code: 'PRIX-1', name: 'Avec prix', baseUnitId: L.cat.piece, salePriceCentimes: 12000, saleVatRateBp: 2000,
    });
    expect(await stored(id)).toEqual([{ price_centimes: '12000', vat_rate_bp: 2000, price_includes_vat: false }]);
    expect(await audits(id, 'insert')).toBe(1);
    expect(await get(L, 'owner', id)).toMatchObject({ salePriceCentimes: 12000, saleVatRateBp: 2000 });
    expect(await stockRow(L, 'owner', 'PRIX-1')).toMatchObject({ salePriceCentimes: 12000, saleVatRateBp: 2000 });
    expect(await listRow(L, tok(L, 'owner'), id)).toMatchObject({ salePriceCentimes: 12000, saleVatRateBp: 2000 });
    // ventes (sale_prices.view, no catalog.edit) reads it; admin (catalog.edit + sale_prices.view) may change it
    expect(await get(L, 'ventes', id)).toMatchObject({ salePriceCentimes: 12000 });
    await data('items.save', tok(L, 'admin'), { id, salePriceCentimes: 13000, saleVatRateBp: 2000 });
    expect((await stored(id))[0]!.price_centimes).toBe('13000');
    expect(await audits(id, 'update')).toBe(1);
  });

  it('read is null (not 0) without sale_prices.view: production (all 3), worker (stock.items + items.list; 403 on items.get), rh (403 on items.get/stock.items, null on items.list); shop gets null on items.list', async () => {
    const id = (await sql<{ id: string }>(`SELECT id::text FROM items WHERE company_id = $1 AND code = 'PRIX-1'`, [L.co.companyId]))[0]!.id;
    expect(await get(L, 'production', id)).toMatchObject({ salePriceCentimes: null, saleVatRateBp: null });
    expect(await stockRow(L, 'production', 'PRIX-1')).toMatchObject({ salePriceCentimes: null, saleVatRateBp: null });
    expect(await listRow(L, tok(L, 'production'), id)).toMatchObject({ salePriceCentimes: null, saleVatRateBp: null });
    expect(await stockRow(L, 'worker', 'PRIX-1')).toMatchObject({ salePriceCentimes: null, saleVatRateBp: null });
    for (const role of ['worker', 'rh'] as const) {
      expect([role, (await call('items.get', tok(L, role), { itemId: id })).status]).toEqual([role, 403]);
      if (role === 'rh') expect([role, (await call('stock.items', tok(L, role), { search: { field: 'code', text: 'PRIX-1' } })).status]).toEqual([role, 403]);
      expect([role, await listRow(L, tok(L, role), id)]).toEqual([role, expect.objectContaining({ salePriceCentimes: null, saleVatRateBp: null })]);
    }
    expect(await listRow(L, shopTok, id)).toMatchObject({ salePriceCentimes: null, saleVatRateBp: null });
    expect((await call('items.get', shopTok, { itemId: id })).status).toBe(403);
  });

  it('catalog.edit alone -> 403 and nothing of the call saved (item fields neither)', async () => {
    const id = (await sql<{ id: string }>(`SELECT id::text FROM items WHERE company_id = $1 AND code = 'PRIX-1'`, [L.co.companyId]))[0]!.id;
    expect(await call('items.save', tok(L, 'production'), { id, name: 'Renommé', salePriceCentimes: 1, saleVatRateBp: 2000 })).toEqual({
      status: 403,
      body: { code: 'forbidden_role' },
    });
    expect(await call('items.save', tok(L, 'production'), { name: 'Neuf', code: 'PRIX-NEW', baseUnitId: L.cat.piece, salePriceCentimes: null })).toEqual({
      status: 403,
      body: { code: 'forbidden_role' },
    });
    expect((await sql<{ name: string }>('SELECT name FROM items WHERE id = $1', [id]))[0]!.name).toBe('Avec prix');
    expect(await sql(`SELECT 1 FROM items WHERE company_id = $1 AND code = 'PRIX-NEW'`, [L.co.companyId])).toEqual([]);
    expect((await stored(id))[0]!.price_centimes).toBe('13000');
    // the same role without the price keys still saves the item (catalog.edit)
    await data('items.save', tok(L, 'production'), { id, name: 'Avec prix' });
  });

  it('inactive or unknown rate -> invalid_rate; a price without a rate -> invalid_rate; a rate alone -> invalid_event; nothing saved', async () => {
    const id = (await sql<{ id: string }>(`SELECT id::text FROM items WHERE company_id = $1 AND code = 'PRIX-1'`, [L.co.companyId]))[0]!.id;
    for (const [payload, code] of [
      [{ salePriceCentimes: 500, saleVatRateBp: 1000 }, 'invalid_rate'],
      [{ salePriceCentimes: 500, saleVatRateBp: 1234 }, 'invalid_rate'], // 0217 seeds 700: an unknown rate is 1234
      [{ salePriceCentimes: 500 }, 'invalid_rate'],
      [{ saleVatRateBp: 2000 }, 'invalid_event'],
    ] as const) {
      const r = await call('items.save', tok(L, 'owner'), { id, name: 'Changé', ...payload });
      expect([payload, r.body.code]).toEqual([payload, code]);
    }
    expect((await call('items.save', tok(L, 'owner'), { id, salePriceCentimes: -1, saleVatRateBp: 2000 })).status).toBe(400);
    expect((await call('items.save', tok(L, 'owner'), { id, salePriceCentimes: 1_000_000_000_001, saleVatRateBp: 2000 })).status).toBe(400);
    expect((await sql<{ name: string }>('SELECT name FROM items WHERE id = $1', [id]))[0]!.name).toBe('Avec prix');
    expect((await stored(id))[0]!.price_centimes).toBe('13000');
  });

  it("company wall: another company's item id -> not_found, its price untouched", async () => {
    await data('items.save', tok(B, 'owner'), { id: B.cat.wood, salePriceCentimes: 900, saleVatRateBp: 2000 });
    const r = await call('items.save', tok(L, 'owner'), { id: B.cat.wood, salePriceCentimes: 1, saleVatRateBp: 2000 });
    expect(r.body.code).toBe('not_found');
    expect((await stored(B.cat.wood))[0]!.price_centimes).toBe('900');
    expect(await get(L, 'owner', B.cat.wood)).toBeNull();
  });

  it('flip prices_include_vat: reads answer the converted price, the stored row unchanged', async () => {
    const id = (await sql<{ id: string }>(`SELECT id::text FROM items WHERE company_id = $1 AND code = 'PRIX-1'`, [L.co.companyId]))[0]!.id;
    const before = await stored(id); // 13000 HT at 20 %
    await setMode(L, true);
    expect(await get(L, 'owner', id)).toMatchObject({ salePriceCentimes: 15600, saleVatRateBp: 2000 });
    expect(await stockRow(L, 'owner', 'PRIX-1')).toMatchObject({ salePriceCentimes: 15600 });
    expect(await listRow(L, tok(L, 'owner'), id)).toMatchObject({ salePriceCentimes: 15600 });
    expect(await stored(id)).toEqual(before);
    // written now in TTC mode: stored with VAT inside; read back in HT mode as ttc - round(ttc x r / (10000 + r))
    await data('items.save', tok(L, 'owner'), { id, salePriceCentimes: 999, saleVatRateBp: 2000 });
    expect(await stored(id)).toEqual([{ price_centimes: '999', vat_rate_bp: 2000, price_includes_vat: true }]);
    await setMode(L, false);
    expect((await get(L, 'owner', id))!.salePriceCentimes).toBe(999 - Math.round((999 * 2000) / 12000));
    expect((await get(L, 'owner', id))!.salePriceCentimes).toBe(832);
  });

  it('null deletes the row (one audit line); a second null changes nothing', async () => {
    const id = (await sql<{ id: string }>(`SELECT id::text FROM items WHERE company_id = $1 AND code = 'PRIX-1'`, [L.co.companyId]))[0]!.id;
    await data('items.save', tok(L, 'owner'), { id, salePriceCentimes: null });
    expect(await stored(id)).toEqual([]);
    expect(await audits(id, 'delete')).toBe(1);
    await data('items.save', tok(L, 'owner'), { id, salePriceCentimes: null });
    expect(await audits(id, 'delete')).toBe(1);
    expect(await get(L, 'owner', id)).toMatchObject({ salePriceCentimes: null, saleVatRateBp: null });
  });

  it('app_user cannot write the table directly', async () => {
    const id = (await sql<{ id: string }>(`SELECT id::text FROM items WHERE company_id = $1 AND code = 'PRIX-1'`, [L.co.companyId]))[0]!.id;
    await expect(
      t.asUser(L.as('owner'), (q) =>
        q(`INSERT INTO item_sale_prices (company_id, item_id, price_centimes, vat_rate_bp, price_includes_vat, updated_by) VALUES ($1, $2, 1, 2000, false, $3)`, [
          L.co.companyId,
          id,
          L.co.userIds.owner,
        ]),
      ),
    ).rejects.toThrow(/permission denied/);
    await expect(t.asUser(L.as('owner'), (q) => q('SELECT app.set_item_sale_price($1, 1, 2000)', [id]))).rejects.toThrow(/permission denied/);
  });

  it('a read-only company (trial ended) cannot write it', async () => {
    const id = (await sql<{ id: string }>(`SELECT id::text FROM items WHERE company_id = $1 AND code = 'PRIX-1'`, [L.co.companyId]))[0]!.id;
    await sql(`UPDATE companies SET plan_state = 'trial', trial_ends_on = app._casablanca_day(now()) - 1 WHERE id = $1`, [L.co.companyId]);
    try {
      expect(await call('items.save', tok(L, 'owner'), { id, salePriceCentimes: 4000, saleVatRateBp: 2000 })).toEqual({
        status: 403,
        body: { code: 'account_read_only' },
      });
      expect(await stored(id)).toEqual([]);
    } finally {
      await sql(`UPDATE companies SET plan_state = 'active' WHERE id = $1`, [L.co.companyId]);
    }
  });
});
