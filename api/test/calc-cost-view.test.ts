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
      ['calc.to_quote', { clientEventId: randomUUID(), id: e.id, revision: e.revision }],
      ['calc.update_quote', { id: e.id, revision: e.revision }],
    ] as [string, object][]) expect(await status(name, input)).toEqual([name, 403]);
    // the Accueil tiles and the CRM numbers: no money figure
    const money = (v: unknown, path = ''): string[] => {
      if (Array.isArray(v)) return v.flatMap((x, i) => money(x, `${path}[${i}]`));
      if (v && typeof v === 'object') return Object.entries(v).flatMap(([k, x]) => money(x, `${path}.${k}`));
      return typeof v === 'number' && /(amount|cost|price|margin|ht|ttc)/i.test(path) ? [`${path}=${v}`] : [];
    };
    expect(money(await c.data('calc.stats', T, {}))).toEqual([]);
    expect(money(await c.data('calc.home', T, {}))).toEqual([]);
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
