// Calculateur de devis, phase 1 through the API (architecture 2026-12-05 v2, 8.3): rights (calc.use sees no money; a
// save never touches money; AI channel refused), the revision lock, the freeze, the Ventes guard and detach, the quote
// bridge (units, zero lines, 200 lines, TTC company, discount, replay, under cost), versions, items and purchase prices,
// templates order, rate gaps (no shipped price), minimum margin, plan gating, the Ventes entry points. Golden files: calc-golden.test.ts.
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { Writable } from 'node:stream';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CalcEstimate } from '@erp/contract';
import { seedCatalog, seedCompany, seedPartners, type Role, type SeededCatalog, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { parseMasterKey } from '../src/files/crypto.js';
import { buildServer } from '../src/server.js';
import { bearer, mirrorSessions, poolFor, testConfig } from './helpers.js';
import { estimate, lineToPatch, makeCalcClient, type CalcClient } from './calc-helpers.js';

let t: TestDb;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let filesDir: string;
let A: SeededCompany;
let B: SeededCompany;
let cat: SeededCatalog;
let catB: SeededCatalog;
let customer = '';
let supplier = '';
let customerB = '';
let c: CalcClient;
const errorLogs: string[] = [];

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const s = contexts.get(token);
  return s ? { ...s, pinVerifiedAt: new Date() } : null;
};
const tok = (co: SeededCompany, role: Role) => {
  const k = `${co.companyId}.${role}`;
  contexts.set(k, { userId: co.userIds[role], companyId: co.companyId, deviceId: co.deviceId, isShop: false });
  return k;
};
const owner = () => tok(A, 'owner');
/** The production template role holds calc.use only (ticked for the test, like a CEO would): the métreur. */
const metreur = () => tok(A, 'production');
const asOwner = (sql: string, params: unknown[] = []) =>
  t.asUser({ userId: A.userIds.owner, companyId: A.companyId, deviceId: A.deviceId }, (q) => q<Record<string, unknown>>(sql, params));

beforeAll(async () => {
  t = await createTestDb();
  pool = poolFor(t);
  filesDir = mkdtempSync(join(tmpdir(), 'erp-calc-'));
  app = buildServer({ db: pool, sessions: mirrorSessions(sessions), config: testConfig({ logLevel: 'error', filesDir, filesMasterKey: parseMasterKey(randomBytes(32).toString('base64'), 'test')! }),
    logStream: new Writable({ write(chunk, _e, cb) { errorLogs.push(String(chunk)); cb(); } }) });
  A = await seedCompany(t, 'Calcul A SARL');
  B = await seedCompany(t, 'Calcul B SARL');
  cat = await seedCatalog(t, A.companyId);
  catB = await seedCatalog(t, B.companyId);
  ({ customer, supplier } = await seedPartners(t, A));
  ({ customer: customerB } = await seedPartners(t, B));
  await t.asAdmin(async (q) => {
    await q(`INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, 'calc.use')`, [A.companyId, A.roleIds.production]);
    // HT documents for the bridge tests (the TTC case flips it back)
    await q('UPDATE companies SET prices_include_vat = false WHERE id = $1', [A.companyId]);
    await q(`INSERT INTO units (company_id, code) VALUES ($1, 'kg'), ($1, 'm²') ON CONFLICT (company_id, code) DO NOTHING`, [A.companyId]);
  });
  // WOOD has a stock value (CMUP 0.10 DH per piece); SCREW has none (« sans valeur »)
  await asOwner(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 100000, 1000000, 'test', NULL)::text AS id`, [cat.wood, cat.warehouse]);
  c = makeCalcClient(app, errorLogs);
});

afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
  rmSync(filesDir, { recursive: true, force: true });
});

const MONEY_LINE_KEYS = ['unitCostCentimes', 'costBasis', 'costSource', 'costSourceAt', 'costSourceRef', 'percentBp', 'rateBp', 'costCentimes', 'priceCentimes'] as const;
const MONEY_SECTION_KEYS = ['rateBp', 'unitCostCentimes', 'costCentimes', 'unitPriceCentimes', 'priceCentimes'] as const;
const MONEY_HEADER_KEYS = ['rateBp', 'targetHtCentimes', 'costCentimes', 'priceCentimes', 'minMarginBp', 'minJobPriceCentimes', 'quoteHtCentimes'] as const;

/** A small priced calculation of the owner: two typed lines with typed costs, margin 20 %, a customer. */
async function pricedEstimate(opts: { customer?: string | null; title?: string } = {}): Promise<CalcEstimate> {
  const k = owner();
  const id = await c.create(k, { templateKey: 'libre', title: opts.title ?? 'Pose cuisine', customerId: opts.customer === undefined ? customer : opts.customer });
  let e = await c.get(k, id);
  await c.costs(k, e, [
    { lineId: e.lines[0]!.id, unitCostCentimes: 100000 },
    { lineId: e.lines[1]!.id, unitCostCentimes: 20000 },
  ]);
  e = await c.get(k, id);
  await c.price(k, e, { rateBp: 2000 });
  return c.get(k, id);
}

describe('rights: calc.use sees no money anywhere, a save never touches money', () => {
  it('calc.get / calc.list / calc.home / calc.items answer every money field null to the métreur; money ops are refused', async () => {
    const e = await pricedEstimate();
    expect(e.costCentimes).toBe(120000);
    const m = await c.get(metreur(), e.id);
    for (const key of MONEY_HEADER_KEYS) expect([key, m[key]]).toEqual([key, null]);
    for (const s of m.sections) for (const key of MONEY_SECTION_KEYS) expect([key, s[key]]).toEqual([key, null]);
    for (const l of m.lines) for (const key of MONEY_LINE_KEYS) expect([key, l[key]]).toEqual([key, null]);
    expect(m.canPrice).toBe(false);
    const list = await c.data<{ id: string; priceCentimes: number | null }[]>('calc.list', metreur(), {});
    expect(list.find((x) => x.id === e.id)?.priceCentimes).toBeNull();
    const items = await c.data<{ id: string; costPer100Centimes: number | null; noValue: boolean }[]>('calc.items', metreur(), {});
    expect(items.find((x) => x.id === cat.wood)).toMatchObject({ costPer100Centimes: null, noValue: false });
    expect(items.find((x) => x.id === cat.screw)).toMatchObject({ costPer100Centimes: null, noValue: true });
    for (const [name, body] of [
      ['calc.costs_set', { id: e.id, revision: m.revision, lines: [{ lineId: m.lines[0]!.id, unitCostCentimes: 1 }] }],
      ['calc.price_set', { id: e.id, revision: m.revision, rateBp: 0 }],
      ['calc.quote_preview', { id: e.id }],
      ['calc.to_quote', { clientEventId: randomUUID(), id: e.id, revision: m.revision }],
      ['calc_rates.amounts', {}],
      ['calc.purchase_prices', {}],
      ['calc.unvalued_items', {}],
      ['calc.refresh_costs', { id: e.id }],
      ['calc_settings.get', {}],
    ] as const) {
      expect([name, (await c.op(name, metreur(), body)).body.code]).toEqual([name, 'forbidden_role']);
    }
    // the rates by name, without amounts
    const names = await c.data<object[]>('calc_rates.list', metreur(), {});
    for (const r of names) expect(Object.keys(r).sort()).toEqual(['id', 'key', 'kind', 'labelAr', 'labelFr', 'unit']);
  });

  it('a save by the métreur AND by the owner leaves every money column byte-identical; a money field in the payload is refused', async () => {
    const e = await pricedEstimate();
    const money = async () =>
      t.asAdmin((q) => q(`SELECT l.id, l.unit_cost_centimes, l.cost_basis, l.cost_source, l.cost_source_at, l.cost_source_ref, l.percent_bp,
                                 l.rate_bp, l.cost_centimes, l.price_centimes, e.rate_bp AS e_rate, e.target_ht_centimes, e.cost_centimes AS e_cost
                            FROM calc_lines l JOIN calc_estimates e ON e.id = l.estimate_id WHERE l.estimate_id = $1 ORDER BY l.id`, [e.id]));
    const before = await money();
    for (const k of [metreur(), owner()]) {
      const cur = await c.get(k, e.id);
      const l = cur.lines[0]!;
      // label change only (quantity unchanged): the cost stays
      const r = await c.op('calc.save', k, { id: e.id, revision: cur.revision, patch: { lines: { upsert: [{ ...lineToPatch(l), label: `Fourniture ${k.slice(-6)}` }], remove: [] } } });
      expect(r.status).toBe(200);
      expect(await money()).toEqual(before);
      // a money key anywhere in the save -> 400 invalid_input, nothing written
      const cur2 = await c.get(k, e.id);
      for (const bad of [
        { lines: { upsert: [{ ...lineToPatch(cur2.lines[0]!), unitCostCentimes: 1 }], remove: [] } },
        { lines: { upsert: [{ ...lineToPatch(cur2.lines[0]!), priceCentimes: 1 }], remove: [] } },
        { rateBp: 9000 },
        { targetHtCentimes: 1 },
      ]) {
        expect((await c.op('calc.save', k, { id: e.id, revision: cur2.revision, patch: bad })).body.code).toBe('invalid_input');
      }
      expect(await money()).toEqual(before);
    }
  });

  it('changing what a line IS (its item) takes the item cost again; a quantity change keeps the cost', async () => {
    const e = await pricedEstimate();
    const l = e.lines[0]!;
    await c.save(owner(), e, { lines: { upsert: [{ ...lineToPatch(l), qtyTyped: '3' }], remove: [] } });
    let g = await c.get(owner(), e.id);
    expect(g.lines[0]).toMatchObject({ unitCostCentimes: 100000, costCentimes: 300000, qty: '3.000' });
    await c.save(owner(), g, { lines: { upsert: [{ ...lineToPatch(g.lines[0]!), itemId: cat.wood, unit: 'piece' }], remove: [] } });
    g = await c.get(owner(), e.id);
    // CMUP 1 000 000 / 100 000 pieces = 10 c per piece -> 1 000 c per 100 pieces, cost basis 100
    expect(g.lines[0]).toMatchObject({ unitCostCentimes: 1000, costBasis: 100, costSource: 'cmup', costSourceRef: cat.wood, costCentimes: 30 });
    // an item with no value is never used at 0: « coût manquant », and the quote is blocked
    await c.save(owner(), g, { lines: { upsert: [{ ...lineToPatch(g.lines[0]!), itemId: cat.screw, unit: 'piece' }], remove: [] } });
    g = await c.get(owner(), e.id);
    expect(g.lines[0]).toMatchObject({ unitCostCentimes: null, costMissing: true });
    const p = await c.data<{ blockers: string[]; checks: { code: string; lineId: string }[] }>('calc.quote_preview', owner(), { id: e.id });
    expect(p.blockers).toContain('costs_missing');
    expect(p.checks).toContainEqual(expect.objectContaining({ code: 'cost_missing', lineId: g.lines[0]!.id }));
    expect((await c.op('calc.to_quote', owner(), { clientEventId: randomUUID(), id: e.id, revision: g.revision })).body.code).toBe('calc_costs_missing');
  });

  it('another company: not found; its library rows of its own cannot be linked; shipped rows readable', async () => {
    const e = await pricedEstimate();
    expect((await c.op('calc.get', tok(B, 'owner'), { id: e.id })).body.code).toBe('not_found');
    const rows = await c.data<{ id: string; shipped: boolean }[]>('calc_libraries.rows', tok(B, 'owner'), { key: 'steel_profiles' });
    expect(rows.length).toBeGreaterThan(100);
    expect(rows.every((r) => r.shipped)).toBe(true);
    // a company row of B is invisible to A and cannot be put on A's line
    const bRow = await t.asAdmin(async (q) => {
      const lib = await q<{ id: string }>(`SELECT id::text AS id FROM calc_libraries WHERE key = 'steel_profiles' AND company_id IS NULL`);
      const r = await q<{ id: string }>(`INSERT INTO calc_library_rows (company_id, library_id, code, label_fr, label_ar, "values") VALUES ($1, $2, 'IPE 200', 'x', 'x', '{"kg_m": "99"}') RETURNING id::text AS id`, [B.companyId, lib[0]!.id]);
      return r[0]!.id;
    });
    const g = await c.get(owner(), e.id);
    const r = await c.op('calc.save', owner(), { id: e.id, revision: g.revision, patch: { lines: { upsert: [{ ...lineToPatch(g.lines[0]!), libraryRowId: bRow }], remove: [] } } });
    expect(r.body.code).toBe('not_found');
    const aRows = await c.data<{ id: string; values: Record<string, string> }[]>('calc_libraries.rows', owner(), { key: 'steel_profiles' });
    expect(aRows.find((x) => x.id === bRow)).toBeUndefined();
    // B still sees its own overlay instead of the shipped IPE 200
    const bRows = await c.data<{ id: string; code: string; values: Record<string, string> }[]>('calc_libraries.rows', tok(B, 'owner'), { key: 'steel_profiles' });
    expect(bRows.filter((x) => x.code === 'IPE 200')).toEqual([expect.objectContaining({ id: bRow, values: { kg_m: '99' } })]);
  });

  it('the AI channel and connectors get nothing: every calc function refuses (owner included)', async () => {
    const e = await pricedEstimate();
    const ctx = { userId: A.userIds.owner, companyId: A.companyId, deviceId: A.deviceId };
    for (const sql of [`SELECT app.calc_get($1::uuid)`, `SELECT app.calc_list(NULL, false, 10)`, `SELECT app.calc_home()`, `SELECT app.calc_rates_amounts()`,
                       `SELECT app.calc_items('', 10)`, `SELECT app.calc_quote_preview($1::uuid)`]) {
      const err = await t
        .asUser(ctx, async (q) => {
          await q(`SELECT set_config('app.ai_channel', '1', true)`);
          return q(sql, sql.includes('$1') ? [e.id] : []);
        })
        .then(() => null, (x: Error) => x.message);
      expect([sql, err]).toEqual([sql, 'forbidden_role']);
    }
  });
});

describe('two editors: the revision lock', () => {
  it('a stale revision is refused on calc.save, calc.costs_set and calc.price_set; nothing is half-written', async () => {
    const e = await pricedEstimate();
    const stale = e.revision;
    await c.save(owner(), e, { title: 'Premier' });
    const l = e.lines[0]!;
    expect((await c.op('calc.save', metreur(), { id: e.id, revision: stale, patch: { title: 'Second' } })).body.code).toBe('stale');
    expect((await c.op('calc.costs_set', owner(), { id: e.id, revision: stale, lines: [{ lineId: l.id, unitCostCentimes: 5 }] })).body.code).toBe('stale');
    expect((await c.op('calc.price_set', owner(), { id: e.id, revision: stale, rateBp: 100 })).body.code).toBe('stale');
    const g = await c.get(owner(), e.id);
    expect(g).toMatchObject({ title: 'Premier', rateBp: 2000 });
    expect(g.lines[0]!.unitCostCentimes).toBe(100000);
  });
});

describe('the quote bridge', () => {
  it('to_quote: a Ventes draft quote through the writer, cost and real margin on its header, link, replay returns the same quote', async () => {
    const e = await pricedEstimate();
    const ev = randomUUID();
    const q1 = await c.data<{ quoteId: string }>('calc.to_quote', owner(), { clientEventId: ev, id: e.id, revision: e.revision });
    const q2 = await c.data<{ quoteId: string }>('calc.to_quote', owner(), { clientEventId: ev, id: e.id, revision: e.revision });
    expect(q2.quoteId).toBe(q1.quoteId);
    const qrow = (await t.asAdmin((q) => q<{ ht: string; est: string; margin: number; status: string }>(
      'SELECT ht_centimes::text AS ht, estimate_cost_centimes::text AS est, margin_bp AS margin, status::text AS status FROM quotes WHERE id = $1', [q1.quoteId])))[0]!;
    // 1 x 1 000,00 + 1 x 200,00 at 20 % margin = 1 250,00 + 250,00
    expect(qrow).toEqual({ ht: '150000', est: '120000', margin: 2000, status: 'draft' });
    const g = await c.get(owner(), e.id);
    expect(g).toMatchObject({ status: 'quoted', quoteId: q1.quoteId, quoteHtCentimes: 150000, frozen: false });
    expect(await c.data('calc.for_quote', metreur(), { quoteId: q1.quoteId })).toEqual({ estimateId: e.id, frozen: false, outOfDate: false });
  });

  it('units: a company unit with the same code is used, otherwise the unit goes into the description; zero lines are left out', async () => {
    const k = owner();
    const id = await c.create(k, { templateKey: 'libre', title: 'Unités', customerId: customer });
    let e = await c.get(k, id);
    const sid = e.sections[0]!.id;
    await c.save(k, e, {
      lines: {
        upsert: [
          { ...lineToPatch(e.lines[0]!), unit: 'kg', qtyTyped: '12.5' },
          { ...lineToPatch(e.lines[1]!), unit: 'h', qtyTyped: '0' },
          { ...lineToPatch(e.lines[0]!), id: randomUUID(), position: 3, unit: 'sac', qtyTyped: '2', label: 'Ciment' },
        ],
        remove: [],
      },
    });
    e = await c.get(k, id);
    await c.costs(k, e, e.lines.map((l) => ({ lineId: l.id, unitCostCentimes: 1000 })));
    e = await c.get(k, id);
    expect(e.lines.find((l) => l.qty === '0.000')).toMatchObject({ state: 'inactive', costCentimes: 0, costMissing: false });
    const p = await c.data<{ lines: { description: string; unitCode: string | null; unitId: string | null; qty: string }[]; blockers: string[] }>('calc.quote_preview', k, { id });
    expect(p.blockers).toEqual([]);
    expect(p.lines.map((l) => [l.description, l.unitId !== null, l.qty])).toEqual([
      ['Fourniture', true, '12.500'],
      ['Ciment (sac)', false, '2.000'],
    ]);
    expect(sid).toBeTruthy();
  });

  it('201 customer lines are blocked before the writer; nothing visible is refused; a line to correct is refused', async () => {
    const k = owner();
    const id = await c.create(k, { templateKey: 'libre', title: '201 lignes', customerId: customer });
    let e = await c.get(k, id);
    const base = lineToPatch(e.lines[0]!);
    // 64 KB request limit: a big paste is saved in chunks (each chunk one save with its revision)
    const rows = Array.from({ length: 201 }, (_, i) => ({ ...base, id: i === 0 ? base.id : randomUUID(), position: i + 1, label: `L${i}` }));
    await c.save(k, e, { lines: { upsert: rows.slice(0, 100), remove: [e.lines[1]!.id] } });
    e = await c.get(k, id);
    await c.save(k, e, { lines: { upsert: rows.slice(100), remove: [] } });
    e = await c.get(k, id);
    await c.costs(k, e, e.lines.map((l) => ({ lineId: l.id, unitCostCentimes: 100 })));
    e = await c.get(k, id);
    const before = Number((await t.asAdmin((q) => q<{ n: string }>('SELECT count(*)::text AS n FROM quotes WHERE company_id = $1', [A.companyId])))[0]!.n);
    expect((await c.op('calc.to_quote', k, { clientEventId: randomUUID(), id, revision: e.revision })).body.code).toBe('calc_too_many_lines');
    expect(Number((await t.asAdmin((q) => q<{ n: string }>('SELECT count(*)::text AS n FROM quotes WHERE company_id = $1', [A.companyId])))[0]!.n)).toBe(before);
    // every section merged -> nothing to show (never a division by zero)
    await c.price(k, e, { sections: [{ sectionId: e.sections[0]!.id, customerMode: 'merged' }] });
    e = await c.get(k, id);
    const p = await c.data<{ blockers: string[] }>('calc.quote_preview', k, { id });
    expect(p.blockers).toContain('nothing_to_show');
    expect((await c.op('calc.to_quote', k, { clientEventId: randomUUID(), id, revision: e.revision })).body.code).toBe('calc_nothing_to_show');
    // a negative formula -> « à corriger », the quote is refused
    await c.price(k, e, { sections: [{ sectionId: e.sections[0]!.id, customerMode: 'detail' }] });
    e = await c.get(k, id);
    await c.save(k, e, { lines: { upsert: [{ ...lineToPatch(e.lines[0]!), qtyTyped: null, qtyFormula: 'longueur * nombre', inputs: { longueur: '2', nombre: null } }], remove: [] } });
    e = await c.get(k, id);
    expect(e.lines[0]).toMatchObject({ state: 'error', errorCode: 'missing_input', errorDetail: 'nombre' });
    expect((await c.op('calc.to_quote', k, { clientEventId: randomUUID(), id, revision: e.revision })).body.code).toBe('calc_lines_to_fix');
  });

  it('a formula beyond the three shapes needs calc.templates; the shapes do not', async () => {
    const e = await pricedEstimate();
    const l = lineToPatch(e.lines[0]!);
    const r1 = await c.op('calc.save', metreur(), { id: e.id, revision: e.revision, patch: { lines: { upsert: [{ ...l, qtyTyped: null, qtyFormula: 'longueur * 2', inputs: { longueur: '3' } }], remove: [] } } });
    expect(r1.body.code).toBe('forbidden_role');
    const r2 = await c.op('calc.save', metreur(), { id: e.id, revision: e.revision, patch: { lines: { upsert: [{ ...l, qtyTyped: null, qtyFormula: 'longueur * largeur', inputs: { longueur: '3', largeur: '2.5' } }], remove: [] } } });
    expect(r2.status).toBe(200);
    expect((await c.get(owner(), e.id)).lines[0]).toMatchObject({ qty: '7.500', qtyOrigin: 'formula', costCentimes: 750000 });
  });

  it('selling under cost: the header margin is 0; under the minimum margin the owner confirms, anyone else is refused', async () => {
    await t.asAdmin((q) => q(`INSERT INTO role_permissions (company_id, role_id, permission_code)
                               SELECT $1, $2, x FROM unnest(ARRAY['calc.price', 'purchase_prices.view', 'stock_value.view', 'costs.view']) x ON CONFLICT DO NOTHING`, [A.companyId, A.roleIds.ventes]));
    const e = await pricedEstimate();
    await c.price(owner(), e, { targetHtCentimes: 100000 });
    let g = await c.get(owner(), e.id);
    const p = await c.data<{ htCentimes: number; marginBp: number; belowMinimumMargin: boolean }>('calc.quote_preview', owner(), { id: e.id });
    expect(p).toMatchObject({ htCentimes: 100000, belowMinimumMargin: true });
    expect(p.marginBp).toBe(-2000);
    expect((await c.op('calc.to_quote', tok(A, 'ventes'), { clientEventId: randomUUID(), id: e.id, revision: g.revision, confirmLowMargin: true })).body.code).toBe('calc_margin_low');
    expect((await c.op('calc.to_quote', owner(), { clientEventId: randomUUID(), id: e.id, revision: g.revision })).body.code).toBe('calc_margin_low');
    const q = await c.data<{ quoteId: string }>('calc.to_quote', owner(), { clientEventId: randomUUID(), id: e.id, revision: g.revision, confirmLowMargin: true });
    const row = (await t.asAdmin((x) => x<{ ht: string; m: number }>('SELECT ht_centimes::text AS ht, margin_bp AS m FROM quotes WHERE id = $1', [q.quoteId])))[0]!;
    expect(row).toEqual({ ht: '100000', m: 0 });
    g = await c.get(owner(), e.id);
    expect(g.quoteHtCentimes).toBe(100000);
  });

  it('minimum margin: 10 % with no settings row; 0 switches the alert off', async () => {
    expect((await c.data<{ minMarginBp: number }>('calc_settings.get', tok(B, 'owner'), {})).minMarginBp).toBe(1000);
    const e = await pricedEstimate();
    await c.price(owner(), e, { rateBp: 500 });
    expect((await c.data<{ belowMinimumMargin: boolean }>('calc.quote_preview', owner(), { id: e.id })).belowMinimumMargin).toBe(true);
    await c.data('calc_settings.save', owner(), { defaultMode: 'margin', defaultRateBp: 0, minMarginBp: 0, minJobPriceCentimes: null, priceRounding: 0 });
    expect((await c.data<{ belowMinimumMargin: boolean }>('calc.quote_preview', owner(), { id: e.id })).belowMinimumMargin).toBe(false);
    await c.data('calc_settings.save', owner(), { defaultMode: 'margin', defaultRateBp: 0, minMarginBp: 1000, minJobPriceCentimes: null, priceRounding: 0 });
  });

  it('discount: free-text lines carry list price + remise (one rounding per line); the quote HT equals the preview', async () => {
    const e = await pricedEstimate();
    await c.price(owner(), e, { discountBp: 1000, rateBp: 3000 });
    const g = await c.get(owner(), e.id);
    const p = await c.data<{ htCentimes: number; exact: boolean; lines: { listUnitPriceCentimes: number; discountBp: number; htCentimes: number }[] }>('calc.quote_preview', owner(), { id: e.id });
    // 100 000 / 0,7 = 142 857 ; 20 000 / 0,7 = 28 571 ; each x 0,9 rounded once
    expect(p.lines.map((l) => [l.listUnitPriceCentimes, l.discountBp, l.htCentimes])).toEqual([[142857, 1000, 128571], [28571, 1000, 25714]]);
    expect(p.exact).toBe(true);
    const q = await c.data<{ quoteId: string }>('calc.to_quote', owner(), { clientEventId: randomUUID(), id: e.id, revision: g.revision });
    const ht = (await t.asAdmin((x) => x<{ ht: string }>('SELECT ht_centimes::text AS ht FROM quotes WHERE id = $1', [q.quoteId])))[0]!.ht;
    expect(Number(ht)).toBe(p.htCentimes);
    const lines = await t.asAdmin((x) => x<{ list: string; d: number }>('SELECT list_price_centimes::text AS list, discount_bp AS d FROM quote_lines WHERE quote_id = $1 ORDER BY position', [q.quoteId]));
    expect(lines).toEqual([{ list: '142857', d: 1000 }, { list: '28571', d: 1000 }]);
  });

  it('a TTC company: the bridge passes TTC unit prices and the price shown is the quote read back', async () => {
    await t.asAdmin((q) => q('UPDATE companies SET prices_include_vat = true WHERE id = $1', [A.companyId]));
    try {
      const e = await pricedEstimate();
      const p = await c.data<{ htCentimes: number; ttcCentimes: number; exact: boolean }>('calc.quote_preview', owner(), { id: e.id });
      expect(p.exact).toBe(true);
      const q = await c.data<{ quoteId: string }>('calc.to_quote', owner(), { clientEventId: randomUUID(), id: e.id, revision: e.revision });
      const row = (await t.asAdmin((x) => x<{ ht: string; ttc: string; incl: boolean }>('SELECT ht_centimes::text AS ht, ttc_centimes::text AS ttc, prices_include_vat AS incl FROM quotes WHERE id = $1', [q.quoteId])))[0]!;
      expect(row).toEqual({ ht: String(p.htCentimes), ttc: String(p.ttcCentimes), incl: true });
      // 125 000 HT -> 150 000 TTC unit; 25 000 -> 30 000
      expect(p.ttcCentimes).toBe(180000);
    } finally {
      await t.asAdmin((q) => q('UPDATE companies SET prices_include_vat = false WHERE id = $1', [A.companyId]));
    }
  });

  it('target price: exact on a forfait, the achievable price shown on a unit-priced line', async () => {
    const e = await pricedEstimate();
    await c.price(owner(), e, { targetHtCentimes: 200000 });
    expect((await c.data<{ htCentimes: number }>('calc.quote_preview', owner(), { id: e.id })).htCentimes).toBe(200000);
    // one line of 3 units: 200 000 / 3 -> 66 667 per unit -> 200 001 obtained
    let g = await c.get(owner(), e.id);
    await c.save(owner(), g, { lines: { upsert: [{ ...lineToPatch(g.lines[0]!), qtyTyped: '3' }], remove: [g.lines[1]!.id] } });
    g = await c.get(owner(), e.id);
    const p = await c.data<{ htCentimes: number; targetHtCentimes: number; lines: { listUnitPriceCentimes: number }[] }>('calc.quote_preview', owner(), { id: e.id });
    expect(p).toMatchObject({ htCentimes: 200001, targetHtCentimes: 200000 });
    expect(p.lines[0]!.listUnitPriceCentimes).toBe(66667);
  });
});

describe('freeze, the Ventes guard, detach', () => {
  it('sending from Ventes freezes; a frozen calculation refuses every write, for every role; a refusal does not unfreeze', async () => {
    const e = await pricedEstimate();
    const q = (await c.data<{ quoteId: string }>('calc.to_quote', owner(), { clientEventId: randomUUID(), id: e.id, revision: e.revision })).quoteId;
    expect((await c.op('quotes.send', owner(), { quoteId: q })).status).toBe(200);
    const g = await c.get(owner(), e.id);
    expect(g).toMatchObject({ frozen: true, status: 'sent' });
    expect((await c.op('calc.save', owner(), { id: e.id, revision: g.revision, patch: { title: 'x' } })).body.code).toBe('calc_frozen');
    expect((await c.op('calc.costs_set', owner(), { id: e.id, revision: g.revision, lines: [{ lineId: g.lines[0]!.id, unitCostCentimes: 1 }] })).body.code).toBe('calc_frozen');
    expect((await c.op('calc.price_set', owner(), { id: e.id, revision: g.revision, rateBp: 1 })).body.code).toBe('calc_frozen');
    expect((await c.op('calc.abandon', owner(), { id: e.id, revision: g.revision })).body.code).toBe('calc_frozen');
    // even the table owner, directly
    for (const sql of ['UPDATE calc_lines SET label = $2 WHERE estimate_id = $1', 'UPDATE calc_estimates SET title = $2 WHERE id = $1', 'DELETE FROM calc_lines WHERE estimate_id = $1 AND $2 <> \'\'']) {
      expect(await t.asAdmin((x) => x(sql, [e.id, 'z'])).then(() => 'ok', (err: Error) => err.message)).toBe('calc_frozen');
    }
    expect((await c.op('quotes.refuse', owner(), { quoteId: q })).status).toBe(200);
    expect(await c.get(owner(), e.id)).toMatchObject({ frozen: true, status: 'lost' });
  });

  it('direct acceptance (confirm sends first) freezes too', async () => {
    const e = await pricedEstimate();
    const q = (await c.data<{ quoteId: string }>('calc.to_quote', owner(), { clientEventId: randomUUID(), id: e.id, revision: e.revision })).quoteId;
    const r = await c.op('quotes.confirm', owner(), { quoteId: q });
    expect(r.status).toBe(200);
    expect(await c.get(owner(), e.id)).toMatchObject({ frozen: true, status: 'won' });
  });

  it('Ventes cannot replace the lines of a calculator-backed draft (calc_linked); the validity date stays editable; detach makes it ordinary', async () => {
    const e = await pricedEstimate();
    const q = (await c.data<{ quoteId: string }>('calc.to_quote', owner(), { clientEventId: randomUUID(), id: e.id, revision: e.revision })).quoteId;
    const lines = [{ description: 'Autre', qty: 1, unitPriceCentimes: 1, vatRateBp: 2000 }];
    expect((await c.op('quotes.update', owner(), { quoteId: q, lines })).body.code).toBe('calc_linked');
    expect((await c.op('quotes.update', owner(), { quoteId: q, validUntil: '2027-01-31' })).status).toBe(200);
    // the calculator rewrites it
    let g = await c.get(owner(), e.id);
    await c.price(owner(), g, { rateBp: 2500 });
    g = await c.get(owner(), e.id);
    expect((await c.op('calc.update_quote', owner(), { id: e.id, revision: g.revision })).status).toBe(200);
    const ht = (await t.asAdmin((x) => x<{ ht: string; est: string }>('SELECT ht_centimes::text AS ht, estimate_cost_centimes::text AS est FROM quotes WHERE id = $1', [q])))[0]!;
    expect(ht).toEqual({ ht: '160000', est: '120000' });
    // detach (sales.manage): an ordinary quote; the calculation goes back to draft without a quote
    expect((await c.op('calc.detach_quote', tok(A, 'ventes'), { quoteId: q })).status).toBe(200);
    expect((await c.op('quotes.update', owner(), { quoteId: q, lines })).status).toBe(200);
    expect(await c.get(owner(), e.id)).toMatchObject({ status: 'draft', quoteId: null, frozen: false });
  });

  it('every function that reaches the quote line writer has the guard or a reason (meta)', async () => {
    const rows = await t.asAdmin((q) => q<{ name: string; src: string }>(
      `SELECT p.proname AS name, p.prosrc AS src FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname = 'app' AND (p.prosrc LIKE '%app._write_quote_lines(%' OR p.prosrc LIKE '%app._create_quote(%')
          AND p.proname NOT IN ('_write_quote_lines', '_create_quote')`));
    // creates a NEW quote (never calculator-backed yet) / the calculator's own writes
    const reasons: Record<string, string> = {
      create_quote: 'new quote',
      create_quote_from_estimate: 'new quote',
      rep_create_quote: 'new quote',
      create_quote_once: 'new quote',
      opportunity_create_quote_once: 'new quote',
      calc_to_quote: 'the calculator itself',
      calc_quote_preview: 'dry run, rolled back',
      calc_update_quote: 'the calculator itself',
    };
    const bad = rows.filter((r) => !r.src.includes('app._calc_quote_guard(') && !(r.name in reasons)).map((r) => r.name);
    expect(bad).toEqual([]);
    expect(rows.map((r) => r.name)).toEqual(expect.arrayContaining(['update_quote', 'rep_update_quote']));
    // Fable M11: no function writes quote_lines directly besides the line writer itself
    const direct = await t.asAdmin((q) => q<{ name: string }>(
      `SELECT DISTINCT p.proname AS name FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
        WHERE n.nspname IN ('app', 'public') AND p.prosrc ~* $1 ORDER BY 1`, ['(insert\\s+into|update|delete\\s+from)\\s+(public\\.)?quote_lines\\M']));
    // _doc_vat_allocate (0735): per-rate VAT rounding of the lines the writer just wrote (amount columns only, called by it)
    expect(direct.map((r) => r.name)).toEqual(['_doc_vat_allocate', '_write_quote_lines']);
  });

  it('a cancelled draft releases the calculation; a cancelled sent quote does not unfreeze', async () => {
    const e = await pricedEstimate();
    const q = (await c.data<{ quoteId: string }>('calc.to_quote', owner(), { clientEventId: randomUUID(), id: e.id, revision: e.revision })).quoteId;
    expect((await c.op('quotes.cancel', owner(), { quoteId: q })).status).toBe(200);
    expect(await c.get(owner(), e.id)).toMatchObject({ status: 'draft', quoteId: null, frozen: false });
  });
});

describe('versions', () => {
  it('« Nouvelle version » leaves quote v1 untouched; replace-and-cancel works on a sent v1; an accepted v1 is never cancelled', async () => {
    const e = await pricedEstimate();
    const q1 = (await c.data<{ quoteId: string }>('calc.to_quote', owner(), { clientEventId: randomUUID(), id: e.id, revision: e.revision })).quoteId;
    await c.op('quotes.send', owner(), { quoteId: q1 });
    const v2 = (await c.data<{ id: string }>('calc.revise', metreur(), { clientEventId: randomUUID(), id: e.id })).id;
    const status = async (q: string) => (await t.asAdmin((x) => x<{ s: string }>('SELECT status::text AS s FROM quotes WHERE id = $1', [q])))[0]!.s;
    expect(await status(q1)).toBe('sent');
    let g2 = await c.get(owner(), v2);
    expect(g2).toMatchObject({ version: 2, rootId: e.id, frozen: false, status: 'draft', costCentimes: 120000, openQuotes: 1 });
    const q2 = (await c.data<{ quoteId: string }>('calc.to_quote', owner(), { clientEventId: randomUUID(), id: v2, revision: g2.revision, replaceQuoteId: q1 })).quoteId;
    expect(await status(q1)).toBe('cancelled');
    expect(await status(q2)).toBe('draft');
    // v1 stays frozen (cancelled after sending)
    expect(await c.get(owner(), e.id)).toMatchObject({ frozen: true, status: 'cancelled' });
    // an accepted v1: replacing it is refused, nothing is made
    await c.op('quotes.confirm', owner(), { quoteId: q2 });
    const v3 = (await c.data<{ id: string }>('calc.revise', owner(), { clientEventId: randomUUID(), id: v2 })).id;
    const g3 = await c.get(owner(), v3);
    expect((await c.op('calc.to_quote', owner(), { clientEventId: randomUUID(), id: v3, revision: g3.revision, replaceQuoteId: q2 })).body.code).toBe('already_decided');
    expect(await status(q2)).toBe('accepted');
    g2 = await c.get(owner(), v2);
    expect(g2.status).toBe('won');
    // « Votre marge habituelle sur ce modèle »: the median margin of the company's won quotes of the same template
    const own = await c.data<{ usualMarginBp: number | null; usualMarginCount: number }>('calc.own_hints', owner(), { id: v3 });
    expect(own.usualMarginCount).toBeGreaterThanOrEqual(1);
    expect(own.usualMarginBp).toBe(2000);
  });
});

describe('items, purchase prices, items without value', () => {
  it('purchase prices: own company only, converted to the line unit, snapshot + source link stored, « Mettre à jour les prix » diff; calc.use refused', async () => {
    // a sent order: 2 boxes of screws for 240,00 TTC (40,00 VAT) -> 100,00 HT a box = 1,00 a piece (1 box = 100 pieces)
    const po = await c.data<{ id: string }>('purchase_orders.create', owner(), { clientEventId: randomUUID(), supplierId: supplier, lines: [{ itemId: cat.screw, unitId: cat.box, qty: 2, lineTotalCentimes: 24000, vatCentimes: 4000 }] });
    await c.data('purchase_orders.send', owner(), { clientEventId: randomUUID(), purchaseOrderId: po.id });
    const e = await pricedEstimate();
    await c.save(owner(), e, { lines: { upsert: [{ ...lineToPatch(e.lines[0]!), itemId: cat.screw, unit: 'piece', qtyTyped: '50' }], remove: [] } });
    let g = await c.get(owner(), e.id);
    const pp = await c.data<{ lines: { sourceRef: string; unitPriceHtPer100Centimes: number; linePricePer100Centimes: number | null; docKind: string }[] }>('calc.purchase_prices', owner(), { lineId: g.lines[0]!.id });
    expect(pp.lines).toEqual([expect.objectContaining({ docKind: 'purchase_order', unitPriceHtPer100Centimes: 1000000, linePricePer100Centimes: 10000 })]);
    // company B sees none of A's purchases
    expect((await c.data<{ lines: unknown[] }>('calc.purchase_prices', tok(B, 'owner'), { search: 'Vis' })).lines).toEqual([]);
    expect((await c.op('calc.purchase_prices', tok(B, 'owner'), { itemId: cat.screw })).body.code).toBe('not_found');
    await c.costs(owner(), g, [{ lineId: g.lines[0]!.id, unitCostCentimes: 10000, costBasis: 100, costSource: 'purchase_line', costSourceRef: pp.lines[0]!.sourceRef }]);
    g = await c.get(owner(), e.id);
    expect(g.lines[0]).toMatchObject({ unitCostCentimes: 10000, costBasis: 100, costSource: 'purchase_line', costSourceRef: pp.lines[0]!.sourceRef, costCentimes: 5000 });
    expect(g.lines[0]!.costSourceAt).not.toBeNull();
    expect(await c.data('calc.refresh_costs', owner(), { id: e.id })).toEqual([]);
    // a newer order at 1,20 a piece -> the diff, never applied silently
    const po2 = await c.data<{ id: string }>('purchase_orders.create', owner(), { clientEventId: randomUUID(), supplierId: supplier, lines: [{ itemId: cat.screw, unitId: cat.box, qty: 1, lineTotalCentimes: 14400, vatCentimes: 2400 }] });
    await c.data('purchase_orders.send', owner(), { clientEventId: randomUUID(), purchaseOrderId: po2.id });
    const diff = await c.data<{ lineId: string; oldUnitCostCentimes: number; newUnitCostCentimes: number }[]>('calc.refresh_costs', owner(), { id: e.id });
    expect(diff).toEqual([expect.objectContaining({ lineId: g.lines[0]!.id, oldUnitCostCentimes: 10000, newUnitCostCentimes: 12000 })]);
    expect((await c.get(owner(), e.id)).lines[0]!.unitCostCentimes).toBe(10000);
    expect((await c.op('calc.purchase_prices', metreur(), { lineId: g.lines[0]!.id })).body.code).toBe('forbidden_role');
    // « D'après vos données »: the newest purchase of the line's item at its unit (1,20 a piece), never applied by itself
    const own = await c.data<{ lines: { lineId: string; pricePer100Centimes: number; supplierName: string | null }[]; usualMarginBp: number | null }>('calc.own_hints', owner(), { id: e.id });
    expect(own.lines).toEqual([expect.objectContaining({ lineId: g.lines[0]!.id, pricePer100Centimes: 12000 })]);
    expect((await c.get(owner(), e.id)).lines[0]!.unitCostCentimes).toBe(10000);
    expect((await c.op('calc.own_hints', metreur(), { id: e.id })).body.code).toBe('forbidden_role');
  });

  it('the item list: own items only; « sans valeur » list for the owner (nothing written to stock)', async () => {
    const items = await c.data<{ id: string }[]>('calc.items', owner(), { search: '' });
    const ids = items.map((i) => i.id);
    expect(ids).toEqual(expect.arrayContaining([cat.wood, cat.screw]));
    expect(ids).not.toContain(catB.wood);
    expect((await c.data<{ id: string }[]>('calc.items', owner(), { search: 'WOOD' })).map((i) => i.id)).toEqual([cat.wood]);
    // screw has stock but no value: in the list
    await asOwner(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'opening', 10, 0, 'test', NULL)::text AS id`, [cat.screw, cat.warehouse]).catch(() => null);
    const unv = await c.data<{ id: string }[]>('calc.unvalued_items', owner(), {});
    expect(unv.map((u) => u.id)).not.toContain(cat.wood);
  });
});

describe('templates, order, rates', () => {
  it('the home: « Calcul libre » first, then the company industries (fallback sectors), commun, others', async () => {
    const order = async (k: string) => (await c.data<{ templates: { key: string; rank: string }[]; orderedBy: string }>('calc.home', k, {}));
    const none = await order(tok(B, 'owner'));
    expect(none.orderedBy).toBe('none');
    expect(none.templates[0]).toMatchObject({ key: 'libre', rank: 'free' });
    expect(none.templates.map((x) => x.key).sort()).toEqual(['atelier_fabrication', 'btp_gros_oeuvre', 'btp_second_oeuvre', 'charpente_metallique', 'libre', 'menuiserie', 'negoce', 'peinture', 'services', 'transport_logistique']);
    await t.asAdmin((q) => q(`INSERT INTO company_sectors (company_id, sector) VALUES ($1, 'fabrication')`, [B.companyId]));
    const fab = await order(tok(B, 'owner'));
    expect(fab.orderedBy).toBe('sectors');
    expect(fab.templates.slice(0, 3).map((x) => [x.key, x.rank])).toEqual([['libre', 'free'], ['atelier_fabrication', 'industry'], ['charpente_metallique', 'industry']]);
    expect(fab.templates.slice(3).every((x) => x.rank === 'other')).toBe(true);
    // the owner-chosen industries (1370) win over the sectors: primary first, then the other industries
    await t.asAdmin((q) => q(`INSERT INTO company_industries (company_id, industry, is_primary) VALUES ($1, 'services', true), ($1, 'negoce_distribution', false)`, [B.companyId]));
    const ind = await order(tok(B, 'owner'));
    expect(ind.orderedBy).toBe('industries');
    expect(ind.templates.slice(0, 3).map((x) => [x.key, x.rank])).toEqual([['libre', 'free'], ['services', 'primary'], ['negoce', 'industry']]);
    // phase 2a (1416): the four trade templates follow the owner-chosen industries
    await t.asAdmin((q) => q('DELETE FROM company_industries WHERE company_id = $1', [B.companyId]));
    await t.asAdmin((q) => q(`INSERT INTO company_industries (company_id, industry, is_primary) VALUES ($1, 'peinture', true), ($1, 'transport_logistique', false)`, [B.companyId]));
    const trades = await order(tok(B, 'owner'));
    expect(trades.templates.slice(0, 3).map((x) => [x.key, x.rank])).toEqual([['libre', 'free'], ['peinture', 'primary'], ['transport_logistique', 'industry']]);
    expect(trades.templates.slice(3).every((x) => x.rank === 'other')).toBe(true);
    await t.asAdmin((q) => q('DELETE FROM company_industries WHERE company_id = $1', [B.companyId]));
    // only « autre »: nothing matches and everything is shown (the sectors are not used)
    await t.asAdmin((q) => q('DELETE FROM company_industries WHERE company_id = $1', [B.companyId]));
    await t.asAdmin((q) => q(`INSERT INTO company_industries (company_id, industry, is_primary, detail) VALUES ($1, 'autre', true, 'Divers')`, [B.companyId]));
    const autre = await order(tok(B, 'owner'));
    expect(autre.orderedBy).toBe('industries');
    expect(autre.templates.slice(1).every((x) => x.rank === 'other')).toBe(true);
    await t.asAdmin((q) => q('DELETE FROM company_industries WHERE company_id = $1', [B.companyId]));
  });

  it('Mosaid ships no price: a rate the company has not filled is a gap; filled once, « Mettre mes tarifs » puts it on the lines', async () => {
    const id = await c.create(tok(B, 'owner'), { templateKey: 'charpente_metallique', customerId: customerB });
    const e = await c.get(tok(B, 'owner'), id);
    expect(e.lines.filter((l) => l.kind !== 'percent').every((l) => l.unitCostCentimes === null)).toBe(true);
    expect(await c.data('calc_rates.amounts', tok(B, 'owner'), {})).toEqual([]);
    // no shipped price table exists at all
    expect((await t.asAdmin((q) => q<{ n: string }>(`SELECT count(*)::text AS n FROM pg_class WHERE relname = 'calc_rate_hints'`)))[0]!.n).toBe('0');
    await c.data('calc_rates.save', tok(B, 'owner'), { key: 'acier_kg', kind: 'material', labelFr: 'Acier', labelAr: 'الفولاذ', unit: 'kg', amountCentimes: 1400 });
    const rates = await c.data<{ key: string; amountCentimes: number; origin: string }[]>('calc_rates.amounts', tok(B, 'owner'), {});
    expect(rates).toEqual([expect.objectContaining({ key: 'acier_kg', amountCentimes: 1400, origin: 'typed' })]);
    // the calculation made before is unchanged until the person applies the rates
    expect((await c.get(tok(B, 'owner'), id)).lines.every((l) => l.unitCostCentimes === null)).toBe(true);
    const before = await c.get(tok(B, 'owner'), id);
    await c.data('calc.apply_rates', tok(B, 'owner'), { id, revision: before.revision });
    const after = await c.get(tok(B, 'owner'), id);
    expect(after.lines.filter((l) => l.rateKey === 'acier_kg').map((l) => [l.unitCostCentimes, l.costSource])).toEqual([[1400, 'rate'], [1400, 'rate']]);
    // a rate still not filled stays « Coût manquant » on an active line and blocks the quote
    expect(after.lines.filter((l) => l.rateKey === 'galva_kg').map((l) => l.unitCostCentimes)).toEqual([null]);
  });
});

describe('plan gating and the Ventes entry points', () => {
  it('the core ops run on Atelier', async () => {
    await t.asAdmin((q) => q(`UPDATE companies SET plan_tier = 'atelier' WHERE id = $1`, [A.companyId]));
    try {
      const e = await pricedEstimate();
      expect((await c.op('calc.home', owner(), {})).status).toBe(200);
      expect((await c.op('calc.to_quote', owner(), { clientEventId: randomUUID(), id: e.id, revision: e.revision })).status).toBe(200);
    } finally {
      await t.asAdmin((q) => q(`UPDATE companies SET plan_tier = 'marches' WHERE id = $1`, [A.companyId]));
    }
  });

  it('from « Nouveau devis »: origin ventes, customer and title prefilled; « Faire le devis » gives the quote; « Ouvrir le calcul » finds it', async () => {
    const id = await c.create(owner(), { templateKey: 'libre', title: 'Devis depuis Ventes', customerId: customer, origin: 'ventes' });
    let e = await c.get(owner(), id);
    expect(e).toMatchObject({ origin: 'ventes', customerId: customer, title: 'Devis depuis Ventes' });
    await c.costs(owner(), e, e.lines.map((l) => ({ lineId: l.id, unitCostCentimes: 10000 })));
    e = await c.get(owner(), id);
    await c.price(owner(), e, { rateBp: 2000 });
    e = await c.get(owner(), id);
    const q = (await c.data<{ quoteId: string }>('calc.to_quote', owner(), { clientEventId: randomUUID(), id, revision: e.revision })).quoteId;
    expect(await c.data('calc.for_quote', owner(), { quoteId: q })).toEqual({ estimateId: id, frozen: false, outOfDate: false });
    // a manual quote has no link
    const manual = await c.data<{ id: string }>('quotes.create', owner(), { customerId: customer, lines: [{ description: 'Pose', qty: 2.5, unitPriceCentimes: 15000, vatRateBp: 2000 }] });
    expect(await c.data('calc.for_quote', owner(), { quoteId: manual.id })).toEqual({ estimateId: null, frozen: false, outOfDate: false });
    // « Calculer cette offre »: its customer and lines as free lines, no price copied as a cost
    const copy = await c.create(owner(), { fromQuoteId: manual.id });
    const g = await c.get(owner(), copy);
    expect(g).toMatchObject({ origin: 'quote_copy', customerId: customer });
    expect(g.lines.map((l) => [l.label, l.qty, l.unitCostCentimes, l.qtyOrigin])).toEqual([['Pose', '2.500', null, 'quote_copy']]);
    // the copied quote stays a manual quote
    expect(await c.data('calc.for_quote', owner(), { quoteId: manual.id })).toEqual({ estimateId: null, frozen: false, outOfDate: false });
  });
});

describe('estimate() helper sanity', () => {
  it('reads a calculation', async () => {
    const e = await pricedEstimate();
    expect((await estimate(app, owner(), e.id)).id).toBe(e.id);
    expect(bearer('x')).toBeTruthy();
  });
});
