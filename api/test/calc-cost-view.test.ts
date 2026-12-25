// #443 (S1, migration 1456) + #456 (S2, migration 1458): COST figures (costs, margins, rates) need calc.price AND costs.view;
// SALE figures (sale prices, quote lines and totals, to_quote / update_quote) need calc.price only. Never site-scoped.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CalcEstimate } from '@erp/contract';
import { PERMISSIONS } from '../../db/src/permissions.js';
import { seedCatalog, seedCompany, seedPartners, type Role, type SeededCatalog, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { lineToPatch, makeCalcClient, type CalcClient } from './calc-helpers.js';
import { mirrorSessions, poolFor, testConfig } from './helpers.js';

let t: TestDb;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let A: SeededCompany;
let cat: SeededCatalog;
let customer = '';
let c: CalcClient;
const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const s = contexts.get(token);
  return s ? { ...s, pinVerifiedAt: new Date() } : null;
};
const tok = (role: Role) => {
  const k = `${A.companyId}.${role}`;
  contexts.set(k, { userId: A.userIds[role], companyId: A.companyId, deviceId: A.deviceId, isShop: false });
  return k;
};
const owner = () => tok('owner');

beforeAll(async () => {
  t = await createTestDb();
  pool = poolFor(t);
  app = buildServer({ db: pool, sessions: mirrorSessions(sessions), config: testConfig() });
  A = await seedCompany(t, 'Revue SARL');
  cat = await seedCatalog(t, A.companyId);
  ({ customer } = await seedPartners(t, A));
  await t.asAdmin(async (q) => {
    await q('UPDATE companies SET prices_include_vat = false WHERE id = $1', [A.companyId]);
    // a delegated pricer (ventes role): calc.price and what it requires
    await q(`INSERT INTO role_permissions (company_id, role_id, permission_code)
             SELECT $1, $2, x FROM unnest(ARRAY['calc.use', 'calc.price', 'purchase_prices.view', 'sale_prices.view', 'stock_value.view']  /* NO costs.view */) x
             ON CONFLICT DO NOTHING`, [A.companyId, A.roleIds.ventes]);
  });
  // SCREW: 100 pieces at 0,10 = CMUP 10 c a piece; 1 box = 100 pieces (seedCatalog)
  await t.asUser({ userId: A.userIds.owner, companyId: A.companyId, deviceId: A.deviceId },
    (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 100, 1000, 'test', NULL)`, [cat.screw, cat.warehouse]));
  c = makeCalcClient(app);
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

async function priced(): Promise<CalcEstimate> {
  const id = await c.create(owner(), { templateKey: 'libre', title: 'Revue', customerId: customer });
  let e = await c.get(owner(), id);
  await c.costs(owner(), e, [{ lineId: e.lines[0]!.id, unitCostCentimes: 100000 }, { lineId: e.lines[1]!.id, unitCostCentimes: 20000 }]);
  e = await c.get(owner(), id);
  await c.price(owner(), e, { rateBp: 2000 });
  return c.get(owner(), id);
}

describe('#443 costs and margins need calc.price AND costs.view', () => {
  it('a pricer without costs.view sees no money in calc.get, versions, compare, what-if, quote preview or the sheet; the money ops refuse; with costs.view all is back', async () => {
    const grant = (code: string) => t.asAdmin((q) => q(`INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [A.companyId, A.roleIds.ventes, code]));
    const money = (v: unknown, path = ''): string[] => {
      if (Array.isArray(v)) return v.flatMap((x, i) => money(x, `${path}[${i}]`));
      if (v && typeof v === 'object') return Object.entries(v).flatMap(([k, x]) => money(x, `${path}.${k}`));
      return typeof v === 'number' && /(cost|price|margin|rateBp|discountBp)/i.test(path) && !/(vatRate|priceRounding|costsMissing|costMissing|costBasis|costSource)/i.test(path) ? [`${path}=${v}`] : [];
    };
    const e = await priced();
    const e2 = await priced();
    expect(money(await c.get(owner(), e.id)).length).toBeGreaterThan(0);
    const T = tok('ventes'); // calc.use + calc.price, no costs.view, not site-scoped
    const g = await c.get(T, e.id);
    expect(g.canPrice).toBe(false);
    // #456: the SALE figures (discount, sale prices) are the seller's; every cost, margin and rate figure stays hidden
    expect(money(g).filter((x) => !/\.(discountBp|priceCentimes|unitPriceCentimes)=/.test(x))).toEqual([]);
    expect(money(await c.data('calc.versions', T, { id: e.id }))).toEqual([]);
    const refused = async (name: string, input: object) => expect([name, (await c.op(name, T, input)).body.code]).toEqual([name, 'forbidden_role']);
    await refused('calc.purchase_prices', { lineId: g.lines[0]!.id });
    await refused('calc.refresh_costs', { id: e.id });
    await refused('calc.compare', { a: e.id, b: e2.id });
    await refused('calc.whatif', { id: e.id, changes: [{ category: 'material', pctBp: 0 }] });
    await refused('calc.whatif_version', { clientEventId: randomUUID(), id: e.id, changes: [{ category: 'material', pctBp: 0 }] });
    await refused('calc.costs_set', { id: e.id, revision: g.revision, lines: [{ lineId: g.lines[0]!.id, unitCostCentimes: 1 }] });
    await refused('calc.price_set', { id: e.id, revision: g.revision, rateBp: 1000 });
    const sheet = await app.inject({ method: 'POST', url: `/v1/calc/${e.id}/sheet`, headers: { authorization: `Bearer ${T}` }, payload: {} });
    expect(sheet.statusCode).toBe(403);
    // with costs.view the same role prices again
    await grant('costs.view');
    const back = await c.get(tok('ventes'), e.id);
    expect(back.canPrice).toBe(true);
    expect(money(back).length).toBeGreaterThan(0);
    expect((await c.op('calc.refresh_costs', tok('ventes'), { id: e.id })).status).toBe(200);
  });
});

describe('#443 the same rule on price lists, tiles, the quote bridge, the audit log and the AI prices task', () => {
  it('a pricer without costs.view: price-list and rate ops refuse, tiles carry no money, bridge ops refuse, calc_ai prices refuse, the audit rows of the money tables are hidden', async () => {
    // the first test left costs.view on the role: take it away again
    await t.asAdmin((q) => q(`DELETE FROM role_permissions WHERE company_id = $1 AND role_id = $2 AND permission_code = 'costs.view'`, [A.companyId, A.roleIds.ventes]));
    const e = await priced();
    const T = tok('ventes'); // calc.use + calc.price, no costs.view
    const status = async (name: string, input: object) => [name, (await c.op(name, T, input)).status];
    for (const [name, input] of [
      ['calc.price_lists', { estimateId: null }],
      ['calc.price_list_rows', { listId: randomUUID(), search: '', limit: 10 }],
      ['calc.price_base', { search: '' }],
      ['calc.unvalued_items', {}],
      ['calc_rates.amounts', {}],
      ['calc_settings.get', {}],
    ] as [string, object][]) expect(await status(name, input)).toEqual([name, 403]);
    // the Accueil tiles and the CRM numbers: no money figure
    const money = (v: unknown, path = ''): string[] => {
      if (Array.isArray(v)) return v.flatMap((x, i) => money(x, `${path}[${i}]`));
      if (v && typeof v === 'object') return Object.entries(v).flatMap(([k, x]) => money(x, `${path}.${k}`));
      return typeof v === 'number' && /(amount|cost|price|margin|ht|ttc)/i.test(path) ? [`${path}=${v}`] : [];
    };
    expect(money(await c.data('calc.stats', T, {}))).toEqual([]);
    // calc.home carries the recent cards: their sale price (the quote's HT) is a SALE figure (#456), nothing else is money
    const homeMoney = money(await c.data('calc.home', T, {})).filter((x) => !/\.recent\[\d+\]\.priceCentimes=/.test(x));
    expect(homeMoney).toEqual([]);
    // the AI prices task: refused before anything else
    const begin = (ctx: { userId: string; companyId: string; deviceId: string }) => t.asUser(ctx, (q) => q(`SELECT app.calc_ai_begin($1, 'prices', NULL, NULL, NULL, $2)`, [randomUUID(), randomUUID()]));
    await t.asAdmin((q) => q(`INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, 'calc.templates') ON CONFLICT DO NOTHING`, [A.companyId, A.roleIds.ventes]));
    await expect(begin({ userId: A.userIds.ventes, companyId: A.companyId, deviceId: A.deviceId })).rejects.toThrow(/forbidden_role/);
    // the audit rows of calc_estimates (costs and margins inside): hidden with audit.view + calc.price, shown with costs.view too
    await t.asAdmin((q) => q(`INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, 'audit.view') ON CONFLICT DO NOTHING`, [A.companyId, A.roleIds.ventes]));
    const audited = () => t.asUser({ userId: A.userIds.ventes, companyId: A.companyId, deviceId: A.deviceId },
      (q) => q<{ table_name: string }>(`SELECT DISTINCT table_name FROM audit_log WHERE table_name IN ('calc_estimates', 'calc_rates', 'calc_library_rows', 'calc_settings')`));
    expect(await audited()).toEqual([]);
    await t.asAdmin((q) => q(`INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, 'costs.view') ON CONFLICT DO NOTHING`, [A.companyId, A.roleIds.ventes]));
    expect((await audited()).map((r) => r.table_name)).toContain('calc_estimates');
  });
});

describe('#456 a seller (calc.price, no costs.view) prices and quotes; costs, margins and rates never reach them', () => {
  // every cost / margin / rate figure that must be null for a seller, wherever it sits in an answer
  const COST_KEY = /^(unitCostCentimes|costCentimes|costBasis|costSource|costSourceAt|costSourceRef|percentBp|rateBp|marginBp|markupBp|minMarginBp|minJobPriceCentimes|oldUnitCostCentimes|newUnitCostCentimes)$/;
  const costLeaks = (v: unknown, path = ''): string[] => {
    if (Array.isArray(v)) return v.flatMap((x, i) => costLeaks(x, `${path}[${i}]`));
    if (v && typeof v === 'object') {
      return Object.entries(v).flatMap(([k, x]) => (COST_KEY.test(k) && x !== null ? [`${path}.${k}=${JSON.stringify(x)}`] : costLeaks(x, `${path}.${k}`)));
    }
    return [];
  };
  const grant = (code: string) => t.asAdmin((q) => q(`INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [A.companyId, A.roleIds.ventes, code]));
  const revoke = (code: string) => t.asAdmin((q) => q(`DELETE FROM role_permissions WHERE company_id = $1 AND role_id = $2 AND permission_code = $3`, [A.companyId, A.roleIds.ventes, code]));
  const rawJson = async (name: string, token: string, input: object) => {
    const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: { authorization: `Bearer ${token}` }, payload: input });
    expect(res.statusCode).toBe(200);
    return { text: res.body, json: res.json() as { data: unknown } };
  };

  // every owner cost figure (line, section, total, unit) and every number found in the seller's answers: none may be equal
  const numbers = (v: unknown): number[] => (Array.isArray(v) ? v.flatMap(numbers) : v && typeof v === 'object' ? Object.values(v).flatMap(numbers) : typeof v === 'number' ? [v] : []);
  const ownerCosts = (o: CalcEstimate) => [
    o.costCentimes, ...o.sections.flatMap((x) => [x.costCentimes, x.unitCostCentimes]), ...o.lines.flatMap((x) => [x.costCentimes, x.unitCostCentimes]),
  ].filter((n): n is number => typeof n === 'number' && n > 100);
  const expectNoOwnerCost = (o: CalcEstimate, answers: unknown[]) => {
    const costs = new Set(ownerCosts(o));
    expect(costs.size).toBeGreaterThan(0);
    for (const a of answers) expect([JSON.stringify(a).slice(0, 3000), numbers(a).filter((n) => costs.has(n))]).toEqual([expect.anything(), []]);
  };

  it('sets the wanted price and the discount, sees sale figures, makes and updates the quote; raw answers hold no cost, margin or rate', async () => {
    await revoke('costs.view');
    await grant('sales.manage');
    const e = await priced();
    const T = tok('ventes');
    // owner reference: the costs exist
    const ownerView = await rawJson('calc.get', owner(), { id: e.id });
    expect(costLeaks(ownerView.json.data).length).toBeGreaterThan(0);
    // the seller: sale figures present, cost figures null in the RAW json
    const sellerView = await rawJson('calc.get', T, { id: e.id });
    const g = sellerView.json.data as CalcEstimate;
    expect(g.canSell).toBe(true);
    expect(g.canPrice).toBe(false);
    expect(g.priceCentimes ?? 0).toBeGreaterThan(0);
    expect(g.lines.every((l) => l.priceCentimes === null)).toBe(true); // line prices are the cost build-up: cost right only
    expect(costLeaks(sellerView.json.data)).toEqual([]);
    expectNoOwnerCost(ownerView.json.data as CalcEstimate, [sellerView.json.data]);
    // sets the sale price (wanted price HT, discount) with calc.price_set; the margin/mode/rate writes stay refused
    const rev = await c.price(T, g, { targetHtCentimes: 530000, discountBp: 500 });
    const after = await c.get(T, e.id);
    expect(after.revision).toBe(rev);
    expect(after.targetHtCentimes).toBe(530000);
    expect(after.discountBp).toBe(500);
    for (const input of [{ rateBp: 1000 }, { pricingMode: 'markup' }, { sections: [{ sectionId: g.sections[0]!.id, rateBp: 1000 }] }, { lines: [{ lineId: g.lines[0]!.id, rateBp: 1000 }] }]) {
      expect((await c.op('calc.price_set', T, { id: e.id, revision: after.revision, ...input })).body.code).toBe('forbidden_role');
    }
    // the preview: lines, HT / VAT / TTC, never cost or margin
    const pv = await rawJson('calc.quote_preview', T, { id: e.id });
    const p = pv.json.data as { htCentimes: number; lines: { htCentimes: number }[]; costCentimes: number | null; marginBp: number | null; markupBp: number | null };
    expect(p.htCentimes).toBeGreaterThan(0);
    expect(p.lines.length).toBeGreaterThan(0);
    expect(p.costCentimes).toBeNull();
    expect(p.marginBp).toBeNull();
    expect(p.markupBp).toBeNull();
    expect(costLeaks(pv.json.data)).toEqual([]);
    // makes the quote, then updates it
    const cur = await c.get(T, e.id);
    const made = await rawJson('calc.to_quote', T, { clientEventId: randomUUID(), id: e.id, revision: cur.revision });
    const quoteId = (made.json.data as { quoteId: string }).quoteId;
    expect(quoteId).toBeTruthy();
    const linked = await c.get(T, e.id);
    expect(linked.quoteId).toBe(quoteId);
    expect(linked.quoteHtCentimes ?? 0).toBeGreaterThan(0);
    expect(costLeaks(linked)).toEqual([]);
    await c.price(T, linked, { discountBp: 0 });
    const again = await c.get(T, e.id);
    expect((await rawJson('calc.update_quote', T, { id: e.id, revision: again.revision })).json.data).toMatchObject({ quoteId });
    // the calculation cards of the list carry the sale price and no cost
    const list = await rawJson('calc.list', T, { allVersions: false, limit: 50 });
    expect((list.json.data as { priceCentimes: number | null }[]).some((x) => (x.priceCentimes ?? 0) > 0)).toBe(true);
    expect(costLeaks(list.json.data)).toEqual([]);
    expectNoOwnerCost(await c.get(owner(), e.id), [list.json.data, pv.json.data, (await rawJson('calc.home', T, {})).json.data]);
    // every cost op stays refused for the seller
    for (const [name, input] of [
      ['calc.costs_set', { id: e.id, revision: again.revision, lines: [{ lineId: g.lines[0]!.id, unitCostCentimes: 1 }] }],
      ['calc_rates.amounts', {}], ['calc.price_lists', { estimateId: null }], ['calc.price_base', { search: '' }], ['calc.unvalued_items', {}],
      ['calc_settings.get', {}], ['calc.refresh_costs', { id: e.id }],
    ] as [string, object][]) expect([name, (await c.op(name, T, input)).status]).toEqual([name, 403]);
  });

  it('with costs.view the same seller sees every field again; the AI prices task and the cost audit rows stay hidden without it', async () => {
    const e = await priced();
    await grant('costs.view');
    const full = await rawJson('calc.get', tok('ventes'), { id: e.id });
    const f = full.json.data as CalcEstimate;
    expect(f.canPrice).toBe(true);
    expect(f.canSell).toBe(true);
    expect(f.costCentimes ?? 0).toBeGreaterThan(0);
    expect(f.rateBp).not.toBeNull();
    expect(f.lines[0]!.unitCostCentimes).not.toBeNull();
    const pv = (await rawJson('calc.quote_preview', tok('ventes'), { id: e.id })).json.data as { costCentimes: number | null; marginBp: number | null };
    expect(pv.costCentimes ?? 0).toBeGreaterThan(0);
    expect(pv.marginBp).not.toBeNull();
    expect((await c.op('calc.price_set', tok('ventes'), { id: e.id, revision: f.revision, rateBp: 1500 })).status).toBe(200);
    // without costs.view again: the AI prices task is refused, the audit rows of the money tables are hidden (audit.view held)
    await revoke('costs.view');
    await grant('calc.templates');
    await grant('audit.view');
    const begin = () => t.asUser({ userId: A.userIds.ventes, companyId: A.companyId, deviceId: A.deviceId }, (q) => q(`SELECT app.calc_ai_begin($1, 'prices', NULL, NULL, NULL, $2)`, [randomUUID(), randomUUID()]));
    await expect(begin()).rejects.toThrow(/forbidden_role/);
    const audited = () => t.asUser({ userId: A.userIds.ventes, companyId: A.companyId, deviceId: A.deviceId },
      (q) => q<{ table_name: string }>(`SELECT DISTINCT table_name FROM audit_log WHERE table_name IN ('calc_estimates', 'calc_rates', 'calc_library_rows', 'calc_settings')`));
    expect(await audited()).toEqual([]);
    await grant('costs.view');
    expect((await audited()).map((r) => r.table_name)).toContain('calc_estimates');
  });

  it('a site-scoped person is refused every op, sale ones included (sites.view makes the ventes role site-scoped)', async () => {
    await revoke('costs.view');
    await grant('sites.view');
    try {
      const e = await priced();
      const T = tok('ventes');
      const g = await c.get(T, e.id);
      expect(g.canSell).toBe(false);
      expect(g.canPrice).toBe(false);
      expect(g.priceCentimes).toBeNull();
      expect(g.quoteHtCentimes).toBeNull();
      expect(g.discountBp).toBeNull();
      for (const [name, input] of [
        ['calc.quote_preview', { id: e.id }],
        ['calc.price_set', { id: e.id, revision: g.revision, discountBp: 100 }],
        ['calc.to_quote', { clientEventId: randomUUID(), id: e.id, revision: g.revision }],
        ['calc.update_quote', { id: e.id, revision: g.revision }],
      ] as [string, object][]) expect([name, (await c.op(name, T, input)).body.code]).toEqual([name, 'forbidden_role']);
    } finally {
      await revoke('sites.view');
    }
  });
});

describe('#466 M1: a not-yet-priced calculation (0 % rate, price = cost) shows a seller « À chiffrer », never the cost', () => {
  it('seller-made calculation at the default 0 %: no owner cost in get / list / home / preview; no quote without a wanted price; a wanted price is allowed; once priced, the price shows', async () => {
    await t.asAdmin((q) => q(`DELETE FROM role_permissions WHERE company_id = $1 AND role_id = $2 AND permission_code = 'costs.view'`, [A.companyId, A.roleIds.ventes]));
    await t.asAdmin((q) => q(`INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, 'sales.manage') ON CONFLICT DO NOTHING`, [A.companyId, A.roleIds.ventes]));
    const T = tok('ventes');
    const numbers = (v: unknown): number[] => (Array.isArray(v) ? v.flatMap(numbers) : v && typeof v === 'object' ? Object.values(v).flatMap(numbers) : typeof v === 'number' ? [v] : []);
    const id = await c.create(T, { templateKey: 'libre', title: 'Probe 0 %', customerId: customer });
    let e = await c.get(T, id);
    await c.save(T, e, { lines: { upsert: [{ ...lineToPatch(e.lines[0]!), itemId: cat.screw, unit: 'piece', qtyTyped: '50' }], remove: [] } });
    // the owner fills the cost of the second line (the seller cannot): every line is costed, the rate stays 0 %
    const before = await c.get(owner(), id);
    await c.costs(owner(), before, [{ lineId: before.lines[1]!.id, unitCostCentimes: 20000 }]);
    const o = await c.get(owner(), id);
    expect(o.rateBp).toBe(0);
    const costs = [o.costCentimes, ...o.sections.flatMap((x) => [x.costCentimes, x.unitCostCentimes]), ...o.lines.flatMap((x) => [x.costCentimes, x.unitCostCentimes])].filter((n): n is number => typeof n === 'number' && n > 100);
    expect(costs.length).toBeGreaterThan(0);
    const answers = async () => [
      await c.data('calc.get', T, { id }), await c.data('calc.list', T, { allVersions: false, limit: 50 }), await c.data('calc.home', T, {}),
      await c.data('calc.quote_preview', T, { id }),
    ];
    for (const a of await answers()) expect(numbers(a).filter((n) => costs.includes(n))).toEqual([]);
    e = await c.get(T, id);
    expect(e.priceCentimes).toBeNull();
    const pv = await c.data<{ blockers: string[]; lines: unknown[]; htCentimes: number; basePriceCentimes: number | null }>('calc.quote_preview', T, { id });
    expect(pv.blockers).toContain('to_price');
    expect(pv.lines).toEqual([]);
    expect(pv.basePriceCentimes).toBeNull();
    expect((await c.op('calc.to_quote', T, { clientEventId: randomUUID(), id, revision: e.revision })).body.code).toBe('calc_costs_missing');
    // the owner (cost right) still sees everything at 0 %
    expect((await c.get(owner(), id)).priceCentimes).toBe(o.costCentimes);
    // the seller types a wanted price: their own figure, the quote can be made
    await c.price(T, e, { targetHtCentimes: 700000 });
    for (const a of await answers()) expect(numbers(a).filter((n) => costs.includes(n))).toEqual([]);
    const pv2 = await c.data<{ htCentimes: number; basePriceCentimes: number | null; blockers: string[] }>('calc.quote_preview', T, { id });
    expect(Math.abs(pv2.htCentimes - 700000)).toBeLessThan(100); // the achievable price
    expect(pv2.basePriceCentimes).toBeNull();
    expect(pv2.blockers).not.toContain('to_price');
    e = await c.get(T, id);
    expect((await c.op('calc.to_quote', T, { clientEventId: randomUUID(), id, revision: e.revision })).status).toBe(200);
    // the owner prices the calculation: a seller sees the sale price
    const id2 = await c.create(T, { templateKey: 'libre', title: 'Probe 20 %', customerId: customer });
    const e2 = await c.get(T, id2);
    await c.save(T, e2, { lines: { upsert: [{ ...lineToPatch(e2.lines[0]!), itemId: cat.screw, unit: 'piece', qtyTyped: '50' }], remove: [] } });
    await c.costs(owner(), await c.get(owner(), id2), [{ lineId: e2.lines[1]!.id, unitCostCentimes: 20000 }]);
    await c.price(owner(), await c.get(owner(), id2), { rateBp: 2000 });
    const priced = await c.get(T, id2);
    expect(priced.priceCentimes ?? 0).toBeGreaterThan(0);
    expect((await c.data<{ blockers: string[] }>('calc.quote_preview', T, { id: id2 })).blockers).not.toContain('to_price');
  });
});
