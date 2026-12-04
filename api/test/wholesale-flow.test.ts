// Wholesale G1 (0088) and G2 (0089) through the API:
//   G1  items.save packagings / barcodes / weightGrams (nested camelCase keys), items.packaging,
//       packagings.list, barcodes.list, items.find_by_code (shop phone too; unknown / other company 404)
//   G2  price_lists.* / price_list_rules.* / customer_prices.* / customers.set_price_list, prices.for_line
//       (one call, many lines, the caller's limit), quotes.create / get with listPrice / discount / rule,
//       discount_over_limit (400), duplicate_rule (409), discount_limits.list / set.
// Test values only.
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
let item = '';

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

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Grossiste L');
  B = await seedInvoicing(t, 'Grossiste B');
  // HT company (prices without VAT), so the hand figures below are HT.
  await t.asUser(L.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('G1 packagings and barcodes', () => {
  it('items.save with packagings, barcodes and weight; items.packaging reads them back', async () => {
    ({ id: item } = await data<{ id: string }>('items.save', tok(L, 'owner'), {
      name: 'Carreau 60x60',
      baseUnitId: L.cat.piece,
      salePriceCentimes: 1000,
      saleVatRateBp: 2000,
      weightGrams: 1500,
      packagings: [{ unitId: L.cat.box, factorToBase: 12, label: 'Carton de 12', forPurchase: false }],
      barcodes: [{ code: '6111000000017' }, { code: 'ZZTEST0012', unitId: L.cat.box }],
    }));
    expect(await data('items.packaging', tok(L, 'worker'), { itemId: item })).toEqual({
      itemId: item,
      baseUnitId: L.cat.piece,
      baseUnitCode: 'piece',
      weightGrams: 1500,
      packagings: [{ unitId: L.cat.box, unitCode: 'box', factorToBase: '12.000000', label: 'Carton de 12', forSale: true, forPurchase: false }],
      barcodes: [
        { code: '6111000000017', unitId: null },
        { code: 'ZZTEST0012', unitId: L.cat.box },
      ],
    });
    expect(await call('items.packaging', tok(B, 'owner'), { itemId: item })).toEqual({ status: 200, body: { data: null } });
  });

  it('packagings.list and barcodes.list (every member); other company sees nothing of ours', async () => {
    const p = await data<{ itemId: string; barcodes: string[]; factorToBase: string }[]>('packagings.list', tok(L, 'worker'));
    expect(p.find((r) => r.itemId === item)).toMatchObject({ factorToBase: '12.000000', barcodes: ['ZZTEST0012'], label: 'Carton de 12' });
    // the seeded screw box (no label, no barcode) is listed too
    expect(p.find((r) => r.itemId === L.cat.screw)).toMatchObject({ factorToBase: '100.000000', label: null, barcodes: [] });
    const b = await data<{ code: string; unitCode: string }[]>('barcodes.list', tok(L, 'worker'));
    expect(b.filter((r) => r.code === '6111000000017' || r.code === 'ZZTEST0012')).toEqual([
      { code: '6111000000017', itemId: item, itemCode: expect.any(String), itemName: 'Carreau 60x60', unitId: null, unitCode: 'piece' },
      { code: 'ZZTEST0012', itemId: item, itemCode: expect.any(String), itemName: 'Carreau 60x60', unitId: L.cat.box, unitCode: 'box' },
    ]);
    expect(await data<unknown[]>('barcodes.list', tok(B, 'owner'))).toEqual([]);
  });

  it('items.find_by_code: item, unit and factor; the shop phone may scan; unknown / other company -> 404; bad code -> 400', async () => {
    expect(await data('items.find_by_code', tok(L, 'magasin'), { code: 'ZZTEST0012' })).toMatchObject({
      itemId: item,
      itemName: 'Carreau 60x60',
      unitId: L.cat.box,
      unitCode: 'box',
      factorToBase: '12.000000',
    });
    contexts.set('shop', { userId: L.co.userIds.worker, companyId: L.co.companyId, deviceId: L.co.deviceId, isShop: true });
    expect(await data('items.find_by_code', 'shop', { code: '6111000000017' })).toMatchObject({ unitId: L.cat.piece, factorToBase: '1.000000' });
    expect(await call('items.find_by_code', tok(L, 'owner'), { code: 'NOPE' })).toEqual({ status: 404, body: { code: 'not_found' } });
    expect(await call('items.find_by_code', tok(B, 'owner'), { code: 'ZZTEST0012' })).toEqual({ status: 404, body: { code: 'not_found' } });
    expect((await call('items.find_by_code', tok(L, 'owner'), { code: 'a b' })).status).toBe(400);
  });

  it('code of another item -> 409 code_taken; without catalog.edit -> 403', async () => {
    const { id } = await data<{ id: string }>('items.save', tok(L, 'owner'), { name: 'Autre', baseUnitId: L.cat.piece });
    expect(await call('items.save', tok(L, 'owner'), { id, barcodes: [{ code: 'ZZTEST0012' }] })).toEqual({ status: 409, body: { code: 'code_taken' } });
    expect((await call('items.save', tok(L, 'checker'), { id, barcodes: [] })).status).toBe(403);
  });
});

describe('G2 price lists and the price of a line', () => {
  let list = '';
  let r2 = '';
  let customer = '';

  it('a list, two box rules, the customer on it; prices.for_line answers several lines in one call', async () => {
    ({ id: list } = await data<{ id: string }>('price_lists.save', tok(L, 'admin'), { name: 'Gros' }));
    await data('price_list_rules.save', tok(L, 'admin'), { priceListId: list, itemId: item, unitId: L.cat.box, fixedPriceCentimes: 11000 });
    ({ id: r2 } = await data<{ id: string }>('price_list_rules.save', tok(L, 'admin'), {
      priceListId: list,
      itemId: item,
      unitId: L.cat.box,
      minQty: 10,
      discountBp: 1500,
    }));
    customer = L.p.customer;
    await data('customers.set_price_list', tok(L, 'admin'), { customerId: customer, priceListId: list });
    const p = await data<{ maxDiscountBp: number; lines: object[] }>('prices.for_line', tok(L, 'ventes'), {
      customerId: customer,
      lines: [
        { itemId: item, qty: 1 },
        { itemId: item, unitId: L.cat.box, qty: 1 },
        { itemId: item, unitId: L.cat.box, qty: 10 },
      ],
    });
    expect(p.maxDiscountBp).toBe(0);
    expect(p.lines).toEqual([
      { itemId: item, unitId: L.cat.piece, qty: '1.000', priceCentimes: 1000, listPriceCentimes: 1000, discountBp: null, source: 'item', priceRuleId: null, priceListId: list, vatRateBp: 2000, vatModeSkipped: false },
      expect.objectContaining({ unitId: L.cat.box, priceCentimes: 11000, listPriceCentimes: 11000, discountBp: null, source: 'rule' }),
      { itemId: item, unitId: L.cat.box, qty: '10.000', priceCentimes: 10200, listPriceCentimes: 12000, discountBp: 1500, source: 'rule', priceRuleId: r2, priceListId: list, vatRateBp: 2000, vatModeSkipped: false },
    ]);
    expect((await data<{ maxDiscountBp: number }>('prices.for_line', tok(L, 'owner'), { customerId: null, lines: [{ itemId: item, qty: 1 }] })).maxDiscountBp).toBe(10000);
    // no sale_prices.view -> 403; other company's item -> 404
    expect((await call('prices.for_line', tok(L, 'worker'), { customerId: null, lines: [{ itemId: item, qty: 1 }] })).status).toBe(403);
    expect(await call('prices.for_line', tok(B, 'owner'), { customerId: null, lines: [{ itemId: item, qty: 1 }] })).toEqual({
      status: 404,
      body: { code: 'not_found' },
    });
  });

  it('price_lists.list / get / preview; duplicate rule -> 409 duplicate_rule; archive', async () => {
    const all = await data<{ id: string; ruleCount: number; pricesIncludeVat: boolean }[]>('price_lists.list', tok(L, 'checker'));
    expect(all.find((x) => x.id === list)).toMatchObject({ name: 'Gros', ruleCount: 2, pricesIncludeVat: false, isDefault: false });
    const g = await data<{ rules: { id: string; minQty: string; unitCode: string | null }[] }>('price_lists.get', tok(L, 'checker'), { id: list });
    expect(g.rules.map((r) => [r.minQty, r.unitCode])).toEqual([
      ['10.000', 'box'],
      ['0.000', 'box'],
    ]);
    expect(await call('price_lists.get', tok(B, 'owner'), { id: list })).toEqual({ status: 200, body: { data: null } });
    const pv = await data<{ ruleId: string; itemPriceCentimes: number; priceCentimes: number }[]>('price_lists.preview', tok(L, 'owner'), { id: list });
    expect(pv.find((x) => x.ruleId === r2)).toMatchObject({ itemPriceCentimes: 12000, priceCentimes: 10200 });
    expect(
      await call('price_list_rules.save', tok(L, 'owner'), { priceListId: list, itemId: item, unitId: L.cat.box, minQty: 10, fixedPriceCentimes: 1 }),
    ).toEqual({ status: 409, body: { code: 'duplicate_rule' } });
    expect((await call('price_lists.save', tok(L, 'checker'), { name: 'x' })).status).toBe(403);
    const { id: tmp } = await data<{ id: string }>('price_lists.save', tok(L, 'owner'), { name: 'Tmp', isDefault: true });
    await data('price_lists.archive', tok(L, 'owner'), { id: tmp });
    expect((await data<{ id: string; active: boolean; isDefault: boolean }[]>('price_lists.list', tok(L, 'owner'))).find((x) => x.id === tmp)).toMatchObject({
      active: false,
      isDefault: false,
    });
  });

  it('customer prices: save, list (with the customer list), beats the list, delete', async () => {
    const { id } = await data<{ id: string }>('customer_prices.save', tok(L, 'admin'), { customerId: customer, itemId: item, unitId: L.cat.box, priceCentimes: 9000 });
    const cp = await data<{ priceListId: string; priceListName: string; prices: object[] }>('customer_prices.list', tok(L, 'checker'), { customerId: customer });
    expect(cp).toMatchObject({ priceListId: list, priceListName: 'Gros', prices: [{ id, itemId: item, unitId: L.cat.box, unitCode: 'box', priceCentimes: 9000, validTo: null }] });
    const p = await data<{ lines: { priceCentimes: number; source: string }[] }>('prices.for_line', tok(L, 'ventes'), {
      customerId: customer,
      lines: [{ itemId: item, unitId: L.cat.box, qty: 10 }],
    });
    expect(p.lines[0]).toMatchObject({ priceCentimes: 9000, source: 'customer' });
    await data('customer_prices.delete', tok(L, 'admin'), { id });
    expect(await call('customer_prices.list', tok(B, 'owner'), { customerId: customer })).toEqual({ status: 200, body: { data: null } });
  });

  it('quotes.create: the server fills listPrice / discount / rule; quotes.get and orders.get give them back; a typed price shows none', async () => {
    const line = { itemId: item, unitId: L.cat.box, qty: 10, unitPriceCentimes: 10200, vatRateBp: 2000, listPriceCentimes: 12000, discountBp: 1500, priceRuleId: r2, priceSource: 'rule' };
    const { id } = await data<{ id: string }>('quotes.create', tok(L, 'ventes'), { customerId: customer, lines: [line] });
    const q = await data<{ htCentimes: number; lines: object[] }>('quotes.get', tok(L, 'ventes'), { quoteId: id });
    expect(q.htCentimes).toBe(102000);
    expect(q.lines[0]).toMatchObject({ unitPriceCentimes: 10200, listPriceCentimes: 12000, discountBp: 1500, priceRuleId: r2, priceSource: 'rule' });
    const { orderId } = await data<{ orderId: string }>('quotes.confirm', tok(L, 'ventes'), { quoteId: id });
    const o = await data<{ lines: object[] }>('orders.get', tok(L, 'ventes'), { orderId });
    expect(o.lines[0]).toMatchObject({ unitPriceCentimes: 10200, listPriceCentimes: 12000, discountBp: 1500, priceRuleId: r2, priceSource: 'rule' });
    const { id: typed } = await data<{ id: string }>('quotes.create', tok(L, 'owner'), { customerId: customer, lines: [{ ...line, priceSource: 'manual', unitPriceCentimes: 10201 }] });
    expect((await data<{ lines: object[] }>('quotes.get', tok(L, 'owner'), { quoteId: typed })).lines[0]).toMatchObject({
      unitPriceCentimes: 10201,
      listPriceCentimes: null,
      discountBp: null,
      priceRuleId: null,
      priceSource: 'manual',
    });
    // ventes (not a price-list editor, Verdict F2) is refused the write ops
    expect((await call('price_lists.save', tok(L, 'ventes'), { name: 'Non' })).status).toBe(403);
    // An explicit price without a source is manual, including a free-text line.
    const { id: plain } = await data<{ id: string }>('quotes.create', tok(L, 'owner'), {
      customerId: customer,
      lines: [{ description: 'Pose', qty: 1, unitPriceCentimes: 500, vatRateBp: 2000 }],
    });
    expect((await data<{ lines: object[] }>('quotes.get', tok(L, 'owner'), { quoteId: plain })).lines[0]).toMatchObject({
      listPriceCentimes: 500,
      discountBp: null,
      priceRuleId: null,
      priceSource: 'manual',
    });
  });

  it('discount limit: 0 by default -> 400 discount_over_limit; the owner sets 5 % on the role; discount_limits.list', async () => {
    const line = (p: number) => ({ itemId: item, unitId: L.cat.box, qty: 10, unitPriceCentimes: p, vatRateBp: 2000 });
    expect(await call('quotes.create', tok(L, 'ventes'), { customerId: customer, lines: [line(10000)] })).toEqual({
      status: 400,
      body: { code: 'discount_over_limit' },
    });
    await data('discount_limits.set', tok(L, 'owner'), { roleId: L.co.roleIds.ventes, maxDiscountBp: 500 });
    await data('quotes.create', tok(L, 'ventes'), { customerId: customer, lines: [line(9690)] });
    expect((await call('quotes.create', tok(L, 'ventes'), { customerId: customer, lines: [line(9689)] })).body).toEqual({ code: 'discount_over_limit' });
    const lim = await data<{ roles: { roleId: string; maxDiscountBp: number | null }[]; people: { userId: string; effectiveBp: number }[] }>(
      'discount_limits.list',
      tok(L, 'admin'),
    );
    expect(lim.roles.find((r) => r.roleId === L.co.roleIds.ventes)).toMatchObject({ maxDiscountBp: 500 });
    expect(lim.roles.find((r) => r.roleId === L.co.roleIds.owner)).toBeUndefined();
    expect(lim.people.find((p) => p.userId === L.co.userIds.ventes)).toMatchObject({ effectiveBp: 500, maxDiscountBp: null });
    expect(lim.people.find((p) => p.userId === L.co.userIds.owner)).toBeUndefined();
    expect((await call('discount_limits.list', tok(L, 'checker'))).status).toBe(403);
    expect(await call('discount_limits.set', tok(L, 'ventes'), { roleId: L.co.roleIds.ventes, maxDiscountBp: 10000 })).toEqual({
      status: 403,
      body: { code: 'forbidden_role' },
    });
    expect(await call('discount_limits.set', tok(L, 'admin'), { roleId: L.co.roleIds.owner, maxDiscountBp: 1 })).toEqual({
      status: 409,
      body: { code: 'owner_role_locked' },
    });
    expect((await call('discount_limits.set', tok(L, 'owner'), { roleId: L.co.roleIds.rep, userId: L.co.userIds.rep, maxDiscountBp: 1 })).status).toBe(400);
    expect((await data<{ maxDiscountBp: number }>('prices.for_line', tok(L, 'ventes'), { customerId: null, lines: [{ itemId: item, qty: 1 }] })).maxDiscountBp).toBe(500);
  });

  it('plan gate: read-only company reads prices but every wholesale write is refused; blocked refuses all', async () => {
    const setEnd = (days: number) =>
      t.asAdmin((q) => q(`UPDATE companies SET plan_state = 'trial', trial_ends_on = app._casablanca_day(now()) + $2::int WHERE id = $1`, [L.co.companyId, days]));
    const writes: [string, object][] = [
      ['price_lists.save', { name: 'RO' }],
      ['price_list_rules.save', { priceListId: list, itemId: item, minQty: 77, fixedPriceCentimes: 1 }],
      ['customer_prices.save', { customerId: customer, itemId: L.cat.wood, priceCentimes: 1 }],
      ['customers.set_price_list', { customerId: customer, priceListId: null }],
      ['discount_limits.set', { roleId: L.co.roleIds.rep, maxDiscountBp: 1 }],
      ['items.save', { id: item, barcodes: [] }],
    ];
    try {
      await setEnd(-5);
      expect((await call('prices.for_line', tok(L, 'owner'), { customerId: customer, lines: [{ itemId: item, qty: 1 }] })).status).toBe(200);
      expect((await call('items.find_by_code', tok(L, 'owner'), { code: 'ZZTEST0012' })).status).toBe(200);
      for (const [name, body] of writes) {
        expect([name, await call(name, tok(L, 'owner'), body)]).toEqual([name, { status: 403, body: { code: 'account_read_only' } }]);
      }
      await setEnd(-31);
      for (const [name, body] of [...writes, ['price_lists.list', {}] as [string, object]]) {
        expect([name, await call(name, tok(L, 'owner'), body)]).toEqual([name, { status: 403, body: { code: 'account_blocked' } }]);
      }
    } finally {
      await t.asAdmin((q) => q(`UPDATE companies SET plan_state = 'active' WHERE id = $1`, [L.co.companyId]));
    }
    expect((await data<{ barcodes: unknown[] }>('items.packaging', tok(L, 'owner'), { itemId: item })).barcodes).toHaveLength(2);
  });

  it('unknown ids in writes -> 404', async () => {
    expect((await call('customers.set_price_list', tok(L, 'owner'), { customerId: randomUUID(), priceListId: null })).status).toBe(404);
    expect((await call('price_list_rules.delete', tok(L, 'owner'), { id: randomUUID() })).status).toBe(404);
    expect((await call('price_lists.archive', tok(B, 'owner'), { id: list })).status).toBe(404);
  });
});
