// Calculateur de devis, M6 of the Fable review of PR #378 (C:\dev\erp-data\reviews\fable-378-2026-12-05.md):
// a company whose stock is valued TTC (companies.cost_basis = 'ttc', 0728) must never see one calculation mix TTC and HT.
//   - the purchase lines (bills, orders), the last price, the CMUP and the line's cost snapshot are all on the company's basis
//   - an HT company (the default, 0727) is unchanged: every figure HT
//   - calc.purchase_prices names the basis (valuationBasis), so the picker writes « TTC » or « HT »
// One supplier bill of 100 pieces: 12,00 TTC (2,00 VAT) -> 10,00 HT. Stock valued HT = 10 c a piece, valued TTC = 12 c.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { CalcEstimate } from '@erp/contract';
import { seedCatalog, seedCompany, seedPartners, type Role, type SeededCatalog, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { lineToPatch, makeCalcClient, type CalcClient } from './calc-helpers.js';
import { mirrorSessions, poolFor, testConfig } from './helpers.js';

interface Co { co: SeededCompany; cat: SeededCatalog; customer: string; supplier: string }
interface Purchase {
  lines: { docKind: string; unitPriceHtPer100Centimes: number; linePricePer100Centimes: number | null }[];
  lastPricePer100Centimes: number | null;
  cmupPer100Centimes: number | null;
  bestPricePer100Centimes: number | null;
  valuationBasis: 'ht' | 'ttc';
}

let t: TestDb;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let c: CalcClient;
let HT: Co;
let TTC: Co;
const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const s = contexts.get(token);
  return s ? { ...s, pinVerifiedAt: new Date() } : null;
};
const owner = (x: Co, role: Role = 'owner') => {
  const k = `${x.co.companyId}.${role}`;
  contexts.set(k, { userId: x.co.userIds[role], companyId: x.co.companyId, deviceId: x.co.deviceId, isShop: false });
  return k;
};

async function company(name: string, basis: 'ht' | 'ttc'): Promise<Co> {
  const co = await seedCompany(t, name);
  const cat = await seedCatalog(t, co.companyId);
  const { customer, supplier } = await seedPartners(t, co);
  await t.asAdmin((q) => q('UPDATE companies SET prices_include_vat = false, cost_basis = $2 WHERE id = $1', [co.companyId, basis]));
  const user = { userId: co.userIds.owner, companyId: co.companyId, deviceId: co.deviceId };
  // the bill: 100 pieces for 12,00 TTC (VAT 2,00), received in the warehouse; a sent order: 2 boxes (200 pieces) for 36,00 TTC (6,00 VAT)
  const header = { supplier_id: supplier, supplier_ref: randomUUID(), invoice_date: new Date().toISOString().slice(0, 10), total_centimes: 1200, vat_centimes: 200 };
  const line = { item_id: cat.screw, unit_id: cat.piece, qty: 100, line_total_centimes: 1200, vat_centimes: 200, vat_rate_bp: 2000 };
  await t.asUser(user, async (q) => {
    const [bill] = await q<{ id: string }>("SELECT app.propose_supplier_invoice($1,'test/f.jpg',NULL,$2::jsonb,$3::jsonb,'invoice') AS id", [randomUUID(), JSON.stringify(header), JSON.stringify([line])]);
    await q("SELECT app.set_cgi_operation('out',$1,'GOODS')", [bill!.id]).catch(() => null);
    await q('SELECT app.confirm_supplier_invoice($1, $2)', [bill!.id, cat.warehouse]);
  });
  return { co, cat, customer, supplier };
}

beforeAll(async () => {
  t = await createTestDb();
  pool = poolFor(t);
  app = buildServer({ db: pool, sessions: mirrorSessions(sessions), config: testConfig() });
  HT = await company('Base HT SARL', 'ht');
  TTC = await company('Base TTC SARL', 'ttc');
  c = makeCalcClient(app);
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

/** A calculation with one line on the screws, in pieces, 50 of them: the cost snapshot comes from the stock. */
async function withScrews(x: Co): Promise<CalcEstimate> {
  const tk = owner(x);
  const id = await c.create(tk, { templateKey: 'libre', title: 'Base', customerId: x.customer });
  const e = await c.get(tk, id);
  await c.save(tk, e, { lines: { upsert: [{ ...lineToPatch(e.lines[0]!), itemId: x.cat.screw, unit: 'piece', qtyTyped: '50' }], remove: [] } });
  return c.get(tk, id);
}

describe('M6 one calculation never mixes TTC and HT', () => {
  it('the stock is valued on the company basis (the starting point of the test)', async () => {
    const v = (x: Co) => t.asAdmin((q) => q<{ v: string }>('SELECT total_value_centimes::text AS v FROM item_costs WHERE company_id = $1 AND item_id = $2', [x.co.companyId, x.cat.screw]));
    expect((await v(HT))[0]!.v).toBe('1000');
    expect((await v(TTC))[0]!.v).toBe('1200');
  });

  it('HT company: purchase line, last price, CMUP, best price and the line snapshot are all HT', async () => {
    const e = await withScrews(HT);
    const pp = await c.data<Purchase>('calc.purchase_prices', owner(HT), { lineId: e.lines[0]!.id });
    expect(pp.valuationBasis).toBe('ht');
    // 10,00 HT for 100 pieces = 0,10 a piece = 1 000 c per 100 pieces
    expect(pp.lines).toEqual([expect.objectContaining({ docKind: 'supplier_invoice', unitPriceHtPer100Centimes: 1000, linePricePer100Centimes: 1000 })]);
    expect([pp.lastPricePer100Centimes, pp.cmupPer100Centimes, pp.bestPricePer100Centimes]).toEqual([1000, 1000, 1000]);
    expect(e.lines[0]).toMatchObject({ unitCostCentimes: 1000, costBasis: 100, costSource: 'cmup' });
  });

  it('TTC company: purchase line, last price, CMUP, best price and the line snapshot are all TTC', async () => {
    const e = await withScrews(TTC);
    const pp = await c.data<Purchase>('calc.purchase_prices', owner(TTC), { lineId: e.lines[0]!.id });
    expect(pp.valuationBasis).toBe('ttc');
    // 12,00 TTC for 100 pieces = 1 200 c per 100 pieces: the same figure as the stock value
    expect(pp.lines).toEqual([expect.objectContaining({ docKind: 'supplier_invoice', unitPriceHtPer100Centimes: 1200, linePricePer100Centimes: 1200 })]);
    expect([pp.lastPricePer100Centimes, pp.cmupPer100Centimes, pp.bestPricePer100Centimes]).toEqual([1200, 1200, 1200]);
    expect(e.lines[0]).toMatchObject({ unitCostCentimes: 1200, costBasis: 100, costSource: 'cmup' });
  });

  it('a sent purchase order follows the basis too, converted to the line unit (1 box = 100 pieces)', async () => {
    for (const x of [HT, TTC]) {
      // 2 boxes for 24,00 TTC (4,00 VAT) -> 20,00 HT: 10,00 HT a box = 0,10 a piece
      const po = await c.data<{ id: string }>('purchase_orders.create', owner(x), { clientEventId: randomUUID(), supplierId: x.supplier, lines: [{ itemId: x.cat.screw, unitId: x.cat.box, qty: 2, lineTotalCentimes: 2400, vatCentimes: 400 }] });
      await c.data('purchase_orders.send', owner(x), { clientEventId: randomUUID(), purchaseOrderId: po.id });
      const e = await withScrews(x);
      const pp = await c.data<Purchase>('calc.purchase_prices', owner(x), { lineId: e.lines[0]!.id });
      const order = pp.lines.find((l) => l.docKind === 'purchase_order')!;
      // per box: HT 1 000 c (2 000 / 2), TTC 1 200 c (2 400 / 2); per 100 boxes 100 000 / 120 000
      expect(order.unitPriceHtPer100Centimes).toBe(x === HT ? 100000 : 120000);
      // per piece: 10 c / 12 c -> per 100 pieces 1 000 / 1 200
      expect(order.linePricePer100Centimes).toBe(x === HT ? 1000 : 1200);
    }
  });

  it('a line that took a purchase line has nothing to refresh: the picker and the refresh read the same figure', async () => {
    for (const x of [HT, TTC]) {
      const e = await withScrews(x);
      const pp = await c.data<Purchase & { lines: { sourceRef: string }[] }>('calc.purchase_prices', owner(x), { lineId: e.lines[0]!.id });
      await c.costs(owner(x), e, [{ lineId: e.lines[0]!.id, unitCostCentimes: pp.lines[0]!.linePricePer100Centimes, costBasis: 100, costSource: 'purchase_line', costSourceRef: pp.lines[0]!.sourceRef }]);
      const g = await c.get(owner(x), e.id);
      expect(await c.data<unknown[]>('calc.refresh_costs', owner(x), { id: g.id })).toEqual([]);
    }
  });
});

describe('M6 « Utiliser » never writes an HT figure into a TTC company', () => {
  /** A calculation whose first line is in `unit`, no item (so no stock cost). */
  async function lineIn(x: Co, unit: string): Promise<CalcEstimate> {
    const tk = owner(x);
    const id = await c.create(tk, { templateKey: 'libre', title: 'Utiliser', customerId: x.customer });
    const e = await c.get(tk, id);
    await c.save(tk, e, { lines: { upsert: [{ ...lineToPatch(e.lines[0]!), unit, qtyTyped: '10' }], remove: [] } });
    return c.get(tk, id);
  }

  it('Base de prix on a rate: refused with calc_basis_ttc on the TTC company (nothing written), works on the HT company', async () => {
    const rates = (x: Co) => t.asAdmin((q) => q<{ n: string }>(`SELECT count(*)::text AS n FROM calc_rates WHERE company_id = $1 AND key = 'acier_ha_t'`, [x.co.companyId]));
    expect((await c.op('calc.price_base_use_rate', owner(TTC), { key: 'acier_ha' })).body.code).toBe('calc_basis_ttc');
    expect((await rates(TTC))[0]!.n).toBe('0');
    expect((await c.op('calc.price_base_use_rate', owner(HT), { key: 'acier_ha' })).status).toBe(200);
    expect((await rates(HT))[0]!.n).toBe('1');
  });

  it('Base de prix on a line: refused with calc_basis_ttc on the TTC company (the line keeps its cost), works on the HT company', async () => {
    for (const [x, code] of [[TTC, 'calc_basis_ttc'], [HT, undefined]] as const) {
      const e = await lineIn(x, 'unité');
      const r = await c.op('calc.price_base_use_line', owner(x), { id: e.id, revision: e.revision, lineId: e.lines[0]!.id, key: 'brique_8t' });
      expect(r.body.code).toBe(code);
      const g = await c.get(owner(x), e.id);
      expect(g.lines[0]!.unitCostCentimes).toBe(code ? null : 188);
    }
  });

  it('price list on a line: TTC company gets the row with its VAT (10,00 HT at 20 % -> 12,00), a row with no VAT rate is refused; HT company gets the HT figure', async () => {
    const list = async (x: Co) => {
      const l = await c.data<{ id: string }>('calc.price_list_ensure', owner(x), { supplier: 'Sotrafer', listDate: '2026-12-05' });
      const row = async (ref: string, vatRateBp: number | null) => (await c.data<{ id: string }>('calc.price_list_upsert_row', owner(x), { listId: l.id, ref, designation: `Article ${ref}`, unit: 'kg', unitCostCentimes: 1000, vatRateBp, supplier: null, priceDate: null })).id;
      return { withVat: await row('A', 2000), noVat: await row('B', null) };
    };
    for (const x of [TTC, HT]) {
      const rows = await list(x);
      const use = async (rowId: string) => {
        const e = await lineIn(x, 'kg');
        const r = await c.op('calc.price_list_use_line', owner(x), { id: e.id, revision: e.revision, lineId: e.lines[0]!.id, rowId });
        return { code: r.body.code, cost: (await c.get(owner(x), e.id)).lines[0]!.unitCostCentimes };
      };
      expect(await use(rows.withVat)).toEqual({ code: undefined, cost: x === TTC ? 1200 : 1000 });
      expect(await use(rows.noVat)).toEqual(x === TTC ? { code: 'calc_list_vat_missing', cost: null } : { code: undefined, cost: 1000 });
    }
  });
});

