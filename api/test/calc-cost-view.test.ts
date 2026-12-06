// #443 (S1, migration 1456): costs and margins are visible only with calc.price AND costs.view (never site-scoped).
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
    (q) => q(`SELECT app.post_stock_movement($1, $2, NULL, 'receipt', 100, 1000, 'test', NULL)`, [cat.screw, cat.warehouse]));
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

describe('B1 rates in the mode in force', () => {
  it('a mark-up of 12 000 bp on a section cannot become a margin; converted it keeps the price; a 95 % margin cannot become a mark-up', async () => {
    let e = await priced();
    await c.price(owner(), e, { pricingMode: 'markup', sections: [{ sectionId: e.sections[0]!.id, rateBp: 12000 }] });
    e = await c.get(owner(), e.id);
    const before = e.priceCentimes;
    expect((await c.op('calc.price_set', owner(), { id: e.id, revision: e.revision, pricingMode: 'margin', convertRates: false })).body.code).toBe('invalid_amount');
    await c.price(owner(), e, { pricingMode: 'margin', convertRates: true });
    e = await c.get(owner(), e.id);
    // 12 000 bp mark-up = 5 455 bp margin (nearest bp): 120 000 x 2,2 = 264 000 ; 120 000 / 0,4545 = 264 026
    expect([e.sections[0]!.rateBp, e.priceCentimes]).toEqual([5455, 264026]);
    expect(before).toBe(264000);
    await c.price(owner(), e, { sections: [{ sectionId: e.sections[0]!.id, rateBp: 9500 }] });
    e = await c.get(owner(), e.id);
    expect((await c.op('calc.price_set', owner(), { id: e.id, revision: e.revision, pricingMode: 'markup' })).body.code).toBe('invalid_amount');
  });

  it('a line without a selling price is never quoted at 0 (price_missing)', async () => {
    const e = await priced();
    // a rate meaningless in the mode (only reachable before the fix): forced directly
    await t.asAdmin((q) => q('UPDATE calc_lines SET rate_bp = 12000 WHERE id = $1', [e.lines[0]!.id]));
    await t.asAdmin((q) => q('UPDATE calc_lines SET price_centimes = NULL WHERE id = $1', [e.lines[0]!.id]));
    const p = await c.data<{ blockers: string[] }>('calc.quote_preview', owner(), { id: e.id });
    expect(p.blockers).toContain('price_missing');
    expect((await c.op('calc.to_quote', owner(), { clientEventId: randomUUID(), id: e.id, revision: e.revision })).body.code).toBe('calc_costs_missing');
  });
});

describe('B2 units', () => {
  it('a line in an unknown unit gets no stock cost (gap); in a conversion unit the cost and the quick choices agree', async () => {
    const id = await c.create(owner(), { templateKey: 'libre', title: 'Unités', customerId: customer });
    let e = await c.get(owner(), id);
    await c.save(owner(), e, { lines: { upsert: [{ ...lineToPatch(e.lines[0]!), itemId: cat.screw, unit: 'kg' }, { ...lineToPatch(e.lines[1]!), kind: 'material', costCategory: 'material', itemId: cat.screw, unit: 'box' }], remove: [] } });
    e = await c.get(owner(), id);
    expect(e.lines[0]).toMatchObject({ unitCostCentimes: null, costMissing: true });
    // 1 box = 100 pieces at 10 c = 10,00 a box -> 100 000 c per 100 boxes
    expect(e.lines[1]).toMatchObject({ unitCostCentimes: 100000, costBasis: 100, costSource: 'cmup' });
    const pp = await c.data<{ cmupPer100Centimes: number | null; lastPricePer100Centimes: number | null }>('calc.purchase_prices', owner(), { lineId: e.lines[1]!.id });
    expect(pp.cmupPer100Centimes).toBe(100000);
    expect(pp.lastPricePer100Centimes).toBe(100000);
    const unknown = await c.data<{ cmupPer100Centimes: number | null; lastPricePer100Centimes: number | null }>('calc.purchase_prices', owner(), { lineId: e.lines[0]!.id });
    expect([unknown.cmupPer100Centimes, unknown.lastPricePer100Centimes]).toEqual([null, null]);
  });
});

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
    expect(money(g)).toEqual([]);
    expect(money(await c.data('calc.versions', T, { id: e.id }))).toEqual([]);
    const refused = async (name: string, input: object) => expect([name, (await c.op(name, T, input)).body.code]).toEqual([name, 'forbidden_role']);
    await refused('calc.purchase_prices', { lineId: g.lines[0]!.id });
    await refused('calc.refresh_costs', { id: e.id });
    await refused('calc.compare', { a: e.id, b: e2.id });
    await refused('calc.whatif', { id: e.id, changes: [{ category: 'material', pctBp: 0 }] });
    await refused('calc.whatif_version', { clientEventId: randomUUID(), id: e.id, changes: [{ category: 'material', pctBp: 0 }] });
    await refused('calc.quote_preview', { id: e.id });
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
