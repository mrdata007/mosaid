// Calculateur de devis — the fixes of the Fable review of PR #378 (C:\dev\erp-data\reviews\fable-378-2026-12-05.md),
// one test each, written to fail on f71fd85b:
//   B1 rates checked in the mode in force (switch without conversion, conversion over the limit), price_missing blocker
//   B2 an unknown unit is a gap (never factor 1); « Dernier prix » / CMUP at the line's unit
//   B3 calc.price requires stock_value.view; a site-scoped person gets no CMUP figure
//   B4 abandon refused while a quote is linked; an abandoned linked calculation never blocks « Envoyer » in Ventes
//   B5 minimum margin / minimum price: owner only
//   M1 rounding on the net after the remise; M2 remise at most 99 %; M4 unique positions; M5 quote out of date;
//   M12 detach clears the line map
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
             SELECT $1, $2, x FROM unnest(ARRAY['calc.use', 'calc.price', 'purchase_prices.view', 'sale_prices.view', 'stock_value.view']) x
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

describe('B3 stock value', () => {
  it('calc.price requires stock_value.view', () => {
    expect(PERMISSIONS.find((p) => p.code === 'calc.price')!.requires).toContain('stock_value.view');
  });

  it('re-check R1: a calc.use-only role (no stock.view_movements) gets the item picker, on-hand null', async () => {
    await t.asAdmin(async (q) => {
      await q(`DELETE FROM role_permissions WHERE company_id = $1 AND role_id = $2`, [A.companyId, A.roleIds.checker]);
      await q(`INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, 'calc.use')`, [A.companyId, A.roleIds.checker]);
    });
    const r = await c.op('calc.items', tok('checker'), { search: '' });
    expect(r.status).toBe(200);
    const items = r.body.data as { id: string; qtyOnHand: string | null; costPer100Centimes: number | null }[];
    expect(items.find((i) => i.id === cat.screw)).toMatchObject({ qtyOnHand: null, costPer100Centimes: null });
    // with stock.view_movements the owner sees the quantity
    const own = await c.data<{ id: string; qtyOnHand: string | null }[]>('calc.items', owner(), { search: '' });
    expect(own.find((i) => i.id === cat.screw)!.qtyOnHand).toBe('100');
  });

  it('a site-scoped person gets no CMUP figure: calc.items, calc.purchase_prices, calc.get; saving a line snapshots none', async () => {
    // the ventes role holds calc.price and what it requires; sites.view makes it site-scoped (0171: not owner, no sites.view_all)
    const grant = (code: string) => t.asAdmin((q) => q(`INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [A.companyId, A.roleIds.ventes, code]));
    const revoke = (code: string) => t.asAdmin((q) => q(`DELETE FROM role_permissions WHERE company_id = $1 AND role_id = $2 AND permission_code = $3`, [A.companyId, A.roleIds.ventes, code]));
    const id = await c.create(owner(), { templateKey: 'libre', title: 'Chantier', customerId: customer });
    let e = await c.get(owner(), id);
    // the owner ties line 0 to the screws (pieces): the stock gives a CMUP of 10 c a piece = 1 000 c per 100
    await c.save(owner(), e, { lines: { upsert: [{ ...lineToPatch(e.lines[0]!), itemId: cat.screw, unit: 'piece', qtyTyped: '50' }], remove: [] } });
    e = await c.get(owner(), id);
    expect(e.lines[0]).toMatchObject({ unitCostCentimes: 1000, costSource: 'cmup' });
    await grant('sites.view');
    try {
      // calc.items and calc.purchase_prices: no CMUP; the owner's snapshot is the owner's figure, not the site person's
      const items = await c.data<{ id: string; costPer100Centimes: number | null; costSource: string | null }[]>('calc.items', tok('ventes'), { search: '' });
      expect(items.find((i) => i.id === cat.screw)).toMatchObject({ costPer100Centimes: null, costSource: null });
      const pp = await c.data<{ cmupPer100Centimes: number | null }>('calc.purchase_prices', tok('ventes'), { lineId: e.lines[0]!.id });
      expect(pp.cmupPer100Centimes).toBeNull();
      // calc.get: the owner's CMUP snapshot is not shown to the site-scoped person (unit cost, line cost), the source label is
      const seen = await c.get(tok('ventes'), id);
      expect(seen.lines[0]).toMatchObject({ unitCostCentimes: null, costCentimes: null, costSource: 'cmup' });
      // saving a line as the site-scoped person: never the CMUP. With purchase_prices.view (an explicit price right) the
      // last purchase price is the default; without it, a gap (« Coût manquant »)
      const mine = await c.create(tok('ventes'), { templateKey: 'libre', title: 'Site', customerId: customer });
      let g = await c.get(tok('ventes'), mine);
      await c.save(tok('ventes'), g, { lines: { upsert: [{ ...lineToPatch(g.lines[0]!), itemId: cat.screw, unit: 'piece', qtyTyped: '50' }], remove: [] } });
      g = await c.get(tok('ventes'), mine);
      expect(g.lines[0]).toMatchObject({ unitCostCentimes: 1000, costSource: 'last_purchase' });
      await revoke('purchase_prices.view');
      try {
        g = await c.get(tok('ventes'), mine);
        await c.save(tok('ventes'), g, { lines: { upsert: [{ ...lineToPatch(g.lines[0]!), qtyTyped: '60' }], remove: [] } });
        g = await c.get(tok('ventes'), mine);
        const stored = await t.asAdmin((q) => q<{ cost_source: string | null }>('SELECT cost_source FROM calc_lines WHERE id = $1', [g.lines[0]!.id]));
        expect(stored[0]!.cost_source).not.toBe('cmup');
        const bare = await c.create(tok('ventes'), { templateKey: 'libre', title: 'Site 2', customerId: customer });
        let n = await c.get(tok('ventes'), bare);
        await c.save(tok('ventes'), n, { lines: { upsert: [{ ...lineToPatch(n.lines[0]!), itemId: cat.screw, unit: 'piece', qtyTyped: '50' }], remove: [] } });
        n = await c.get(tok('ventes'), bare);
        expect(n.lines[0]).toMatchObject({ unitCostCentimes: null, costSource: null, costMissing: true });
      } finally {
        await grant('purchase_prices.view');
      }
    } finally {
      await revoke('sites.view');
    }
    // not site-scoped: calc.get shows the owner's snapshot, and the same save still takes the CMUP
    expect((await c.get(tok('ventes'), id)).lines[0]).toMatchObject({ unitCostCentimes: 1000, costSource: 'cmup' });
    const again = await c.create(tok('ventes'), { templateKey: 'libre', title: 'Hors site', customerId: customer });
    let h = await c.get(tok('ventes'), again);
    await c.save(tok('ventes'), h, { lines: { upsert: [{ ...lineToPatch(h.lines[0]!), itemId: cat.screw, unit: 'piece', qtyTyped: '50' }], remove: [] } });
    h = await c.get(tok('ventes'), again);
    expect(h.lines[0]).toMatchObject({ unitCostCentimes: 1000, costSource: 'cmup' });
  });
});

describe('B4 abandon and Ventes', () => {
  it('abandon is refused while a quote is linked; an abandoned linked calculation never blocks « Envoyer »', async () => {
    const e = await priced();
    const q = (await c.data<{ quoteId: string }>('calc.to_quote', owner(), { clientEventId: randomUUID(), id: e.id, revision: e.revision })).quoteId;
    const g = await c.get(owner(), e.id);
    expect((await c.op('calc.abandon', owner(), { id: e.id, revision: g.revision })).body.code).toBe('calc_linked');
    // a calculation abandoned while linked (only possible before the fix) does not break sending
    await t.asAdmin((x) => x(`UPDATE calc_estimates SET state = 'abandoned' WHERE id = $1`, [e.id]));
    expect((await c.op('quotes.send', owner(), { quoteId: q })).status).toBe(200);
  });
});

describe('B5 the minimum margin belongs to the owner', () => {
  it('a delegated pricer cannot change the minimum margin or price; same values pass; the owner can', async () => {
    const base = { defaultMode: 'margin', defaultRateBp: 1000, minJobPriceCentimes: null, priceRounding: 0 };
    expect((await c.op('calc_settings.save', tok('ventes'), { ...base, minMarginBp: 0 })).body.code).toBe('forbidden_role');
    expect((await c.op('calc_settings.save', tok('ventes'), { ...base, minMarginBp: 1000, minJobPriceCentimes: 500000 })).body.code).toBe('forbidden_role');
    expect((await c.op('calc_settings.save', tok('ventes'), { ...base, minMarginBp: 1000 })).status).toBe(200);
    expect((await c.op('calc_settings.save', owner(), { ...base, minMarginBp: 1500 })).status).toBe(200);
    expect((await c.data<{ minMarginBp: number }>('calc_settings.get', owner(), {})).minMarginBp).toBe(1500);
    await c.data('calc_settings.save', owner(), { ...base, minMarginBp: 1000 });
  });
});

describe('« Base de prix Mosaid » (seed rows)', () => {
  it('899 seed rows (887 CITURBAREA + 12); estimations hidden by default; no provenance served; calc.price only; one tap on a rate or a same-unit line; the switch hides every CITURBAREA row', async () => {
    const counts = await t.asAdmin((q) => q<{ provider: string; level: string; n: number }>('SELECT provider, level, count(*)::int AS n FROM calc_price_base_rows GROUP BY 1, 2 ORDER BY 1, 2'));
    expect(counts.reduce((a, r) => a + r.n, 0)).toBe(899);
    expect(counts.filter((r) => r.provider === 'citurbarea').reduce((a, r) => a + r.n, 0)).toBe(893);
    const est = counts.find((r) => r.provider === 'citurbarea' && r.level === 'estimation')!.n;
    expect(est).toBe(296);
    // provenance is kept internally
    const prov = await t.asAdmin((q) => q<{ p: { source_url: string; licence: string } }>("SELECT provenance AS p FROM calc_price_base_rows WHERE key = 'cit_al_001'"));
    expect(prov[0]!.p).toMatchObject({ licence: 'CC BY 4.0', source_url: 'https://citurbarea.com/materiaux/moteur-de-rideau-volet' });
    type Row = { key: string; level: string; tax: string; source: string | null; label: string; unit: string; medianCentimes: number; rateCentimes: number | null };
    const shown = await c.data<Row[]>('calc.price_base', owner(), { search: 'moteur de rideau' });
    expect(shown.find((r) => r.key === 'cit_al_001')).toBeUndefined(); // an estimation, hidden by default
    const withEst = await c.data<Row[]>('calc.price_base', owner(), { search: 'moteur de rideau', includeEstimates: true });
    expect(withEst.find((r) => r.key === 'cit_al_001')).toMatchObject({ level: 'estimation', medianCentimes: 450000, unit: 'unité', source: null });
    // nothing names the provenance on any served row
    const all = await c.data<Row[]>('calc.price_base', owner(), { search: '', includeEstimates: true });
    expect(JSON.stringify(all)).not.toMatch(/citurbarea|CC BY/i);
    expect(all.length).toBe(60); // at most 60 rows per answer
    const smig = await c.data<Row[]>('calc.price_base', owner(), { search: 'smig' });
    expect(smig.find((r) => r.key === 'smig_horaire')).toMatchObject({ source: 'BO n° 7469', rateCentimes: null, tax: 'none' });
    // pump price and toll are TTC (shown so, never used as a cost); the rest is HT
    const ttc = await t.asAdmin((q) => q<{ key: string }>("SELECT key FROM calc_price_base_rows WHERE tax = 'ttc' ORDER BY key"));
    expect(ttc.map((r) => r.key)).toEqual(['gasoil_pompe', 'peage_casa_rabat']);
    expect((await c.data<Row[]>('calc.price_base', owner(), { search: 'gasoil' })).find((r) => r.key === 'gasoil_pompe')).toMatchObject({ tax: 'ttc', unit: 'L' });
    expect(JSON.stringify(await c.data<Row[]>('calc.price_base', owner(), { search: 'brique', includeEstimates: true }))).not.toMatch(/citurbarea|CC BY/i);
    expect((await c.op('calc.price_base', tok('achats'), {})).body.code).toBe('forbidden_role');
    // one tap: acier HA 7,98 DH/kg -> 7 980,00 DH/t on the rate acier_ha_t
    await c.data('calc.price_base_use_rate', owner(), { key: 'acier_ha' });
    const rates = await c.data<{ key: string; amountCentimes: number; origin: string; originDate: string }[]>('calc_rates.amounts', owner(), {});
    expect(rates.find((r) => r.key === 'acier_ha_t')).toMatchObject({ amountCentimes: 798000, origin: 'market', originDate: '2026-10-31' });
    expect((await c.op('calc.price_base_use_rate', owner(), { key: 'smig_horaire' })).body.code).toBe('not_found');
    // one tap on a line of the same unit (brique 8 trous, unité), refused on a line in another unit
    let e = await priced();
    await c.save(owner(), e, { lines: { upsert: [{ ...lineToPatch(e.lines[0]!), unit: 'unité', qtyTyped: '100' }], remove: [] } });
    e = await c.get(owner(), e.id);
    await c.data('calc.price_base_use_line', owner(), { id: e.id, revision: e.revision, lineId: e.lines[0]!.id, key: 'brique_8t' });
    e = await c.get(owner(), e.id);
    expect(e.lines[0]).toMatchObject({ unitCostCentimes: 188, costSource: 'market', costSourceRef: 'base:brique_8t', costCentimes: 18800 });
    expect((await c.op('calc.price_base_use_line', owner(), { id: e.id, revision: e.revision, lineId: e.lines[1]!.id, key: 'brique_8t' })).body.code).toBe('invalid_event');
    await c.save(owner(), e, { lines: { upsert: [{ ...lineToPatch(e.lines[1]!), unit: 'L', qtyTyped: '10' }], remove: [] } });
    e = await c.get(owner(), e.id);
    expect((await c.op('calc.price_base_use_line', owner(), { id: e.id, revision: e.revision, lineId: e.lines[1]!.id, key: 'gasoil_pompe' })).body.code).toBe('invalid_event');
    // the switch: every CITURBAREA row disappears at once (no migration)
    await t.asAdmin((q) => q("UPDATE calc_price_base_switches SET enabled = false WHERE provider = 'citurbarea'"));
    try {
      for (const search of ['', 'brique', 'ciment', 'acier', 'agglo']) {
        const off = await c.data<Row[]>('calc.price_base', owner(), { search, includeEstimates: true });
        expect([search, off.map((r) => r.key).filter((k) => k.startsWith('cit_') || ['acier_ha', 'brique_8t', 'agglo_20x20x40', 'ciment_cpj45_sac50'].includes(k))]).toEqual([search, []]);
      }
      expect((await c.data<Row[]>('calc.price_base', owner(), { search: 'IPE' })).find((r) => r.key === 'acier_profile_ipe')).toBeTruthy();
    } finally {
      await t.asAdmin((q) => q("UPDATE calc_price_base_switches SET enabled = true WHERE provider = 'citurbarea'"));
    }
  });
});

describe('M1 / M2 / M4 / M5 / M12', () => {
  it('M1: with a 10 % remise, rounding to 100 DH applies to what the customer pays (net 1 400,00)', async () => {
    const e = await priced();
    await c.price(owner(), e, { discountBp: 1000, priceRounding: 10000 });
    // price 1 500,00, net 1 350,00 -> 1 400,00; lists spread to 1 555,56 then each net rounded once
    const p = await c.data<{ htCentimes: number; lines: { listUnitPriceCentimes: number; htCentimes: number }[] }>('calc.quote_preview', owner(), { id: e.id });
    expect(p.lines.map((l) => [l.listUnitPriceCentimes, l.htCentimes])).toEqual([[129630, 116667], [25926, 23333]]);
    expect(p.htCentimes).toBe(140000);
  });

  it('re-check: rounding to 100 DH never brings a small job to 0 (rounding skipped below half a step)', async () => {
    const id = await c.create(owner(), { templateKey: 'libre', title: 'Petit', customerId: customer });
    let e = await c.get(owner(), id);
    // costs 30,00 + 0 -> price 30,00 at 0 %; rounded to 100 DH would be 0
    await c.costs(owner(), e, [{ lineId: e.lines[0]!.id, unitCostCentimes: 3000 }, { lineId: e.lines[1]!.id, unitCostCentimes: 0 }]);
    e = await c.get(owner(), id);
    await c.price(owner(), e, { rateBp: 0, priceRounding: 10000 });
    const p = await c.data<{ htCentimes: number }>('calc.quote_preview', owner(), { id });
    expect(p.htCentimes).toBe(3000);
    // from half a step the rounding applies as before: 60,00 -> 100,00
    e = await c.get(owner(), id);
    await c.costs(owner(), e, [{ lineId: e.lines[0]!.id, unitCostCentimes: 6000 }]);
    expect((await c.data<{ htCentimes: number }>('calc.quote_preview', owner(), { id })).htCentimes).toBe(10000);
  });

  it('M2: a 100 % remise is refused', async () => {
    const e = await priced();
    expect((await c.op('calc.price_set', owner(), { id: e.id, revision: e.revision, discountBp: 10000 })).body.code).toBe('invalid_input');
    expect((await c.op('calc.price_set', owner(), { id: e.id, revision: e.revision, discountBp: 9900 })).status).toBe(200);
  });

  it('M4: two lines at the same position in a section are refused', async () => {
    const e = await priced();
    const r = await c.op('calc.save', owner(), { id: e.id, revision: e.revision, patch: { lines: { upsert: [{ ...lineToPatch(e.lines[1]!), position: e.lines[0]!.position }], remove: [] } } });
    expect(r.body.code).toBe('invalid_event');
  });

  it('M5: an edit after « Faire le devis » marks the quote out of date (calculator and Ventes) until « Mettre à jour le devis »; M12: detach clears the map', async () => {
    let e = await priced();
    const q = (await c.data<{ quoteId: string }>('calc.to_quote', owner(), { clientEventId: randomUUID(), id: e.id, revision: e.revision })).quoteId;
    e = await c.get(owner(), e.id);
    expect(e.quoteOutOfDate).toBe(false);
    await c.save(owner(), e, { lines: { upsert: [{ ...lineToPatch(e.lines[0]!), qtyTyped: '2' }], remove: [] } });
    e = await c.get(owner(), e.id);
    expect(e.quoteOutOfDate).toBe(true);
    expect(await c.data('calc.for_quote', owner(), { quoteId: q })).toEqual({ estimateId: e.id, frozen: false, outOfDate: true });
    await c.data('calc.update_quote', owner(), { id: e.id, revision: e.revision });
    e = await c.get(owner(), e.id);
    expect(e.quoteOutOfDate).toBe(false);
    const maps = async () => Number((await t.asAdmin((x) => x<{ n: string }>(
      'SELECT count(*)::text AS n FROM calc_quote_line_map m JOIN calc_quote_links k ON k.id = m.link_id WHERE k.quote_id = $1', [q])))[0]!.n);
    expect(await maps()).toBe(2);
    await c.data('calc.detach_quote', owner(), { quoteId: q });
    expect(await maps()).toBe(0);
  });
});
