// 0740 / 0741: first count of an imported company (products from Odoo, no stock movement, cost kept in
// import_refs.data). REVIEW STOP: stock moves. Test data only (made-up items and costs).
//   - area options and a start for one area (category, reference prefix, search), replay safety;
//   - first-count lines get the import cost (costs.view only; others count quantities, their lines are flagged);
//   - the post opens their stock at counted qty x cost (VAT 0, the same value for an 'ht' and a 'ttc' company),
//     needs no reason for them, keeps the normal adjustment (reason required) for items that already moved,
//     leaves uncounted items at 0; every lot line of a first-count item opens;
//   - the paged line read, the sheet summary, first_count_progress.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';
import { expectStockInvariants, levelOf } from './stock-count-invariants.js';

let t: TestDb;
let L: InvoicingCo;
let T: InvoicingCo;
const items: Record<string, string> = {};

const uuid = () => crypto.randomUUID();
const val = async <T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> => (await t.asUser(who, (q) => q<{ v: T }>(sql, params)))[0]!.v;
const admin = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(sql, params));
const owner = () => L.as('owner');

const startArea = (who: UserCtx, location: string, area: object | null, e = uuid(), itemIds: string[] | null = null) =>
  val<string>(who, 'SELECT app.stock_count_start_area_once($1, $2, $3::uuid[], NULL, $4::jsonb)::text AS v', [e, location, itemIds, area === null ? null : JSON.stringify(area)]);
const save = (who: UserCtx, count: string, lines: object[]) =>
  t.asUser(who, (q) => q('SELECT app.stock_count_save_lines($1, $2::jsonb)', [count, JSON.stringify(lines)]));
const post = (who: UserCtx, count: string, e = uuid()) =>
  val<{ posted?: { countId: string; number: number; movements: number }; staleLines?: string[] }>(who, 'SELECT app.stock_count_post_once($1, $2) AS v', [e, count]);
const cancel = (who: UserCtx, count: string) => t.asUser(who, (q) => q('SELECT app.stock_count_cancel($1)', [count]));
type Line = { id: string; itemId: string; itemCode: string; batchNumber: string | null; firstCount: boolean; unitCostCentimes: number | null; costFlagged: boolean; countedQtyBase: string | null; reason: string | null };
type Sheet = { area: Record<string, string | null> | null; summary: Record<string, number>; lines: Line[] };
const sheet = (who: UserCtx, count: string, withLines = true) => val<Sheet>(who, 'SELECT app.stock_count_sheet($1, $2) AS v', [count, withLines]);
const lineOf = async (count: string, code: string) => (await sheet(owner(), count)).lines.find((l) => l.itemCode === code)!;
const movesOf = (item: string) =>
  admin<{ type: string; qty: string; value: string; vat: string; source_type: string }>(
    `SELECT movement_type::text AS type, qty_base::text AS qty, value_centimes::text AS value, vat_centimes::text AS vat, source_type
       FROM stock_movements WHERE item_id = $1 ORDER BY seq`, [item]);

async function importedItem(c: InvoicingCo, code: string, name: string, category: string | null, cost: number | null, tracks = false): Promise<string> {
  const id = (await admin<{ id: string }>(
    `INSERT INTO items (company_id, code, name, photo_path, base_unit_id, tracks_batches) VALUES ($1, $2, $3, 'test/odoo.jpg', $4, $5) RETURNING id::text AS id`,
    [c.co.companyId, code, name, c.cat.piece, tracks]))[0]!.id;
  // As tools/odoo-import does: the Odoo cost and category kept in import_refs.data (no column of ours).
  await admin(
    `INSERT INTO import_refs (company_id, source, entity, external_ref, target_id, data, imported_by) VALUES ($1, 'odoo', 'product', $2, $3, $4::jsonb, $5)`,
    [c.co.companyId, `odoo:${code}`, id, JSON.stringify({ odoo_ref: `odoo:${code}`, cost_centimes: cost, category, sale_price_centimes: null }), c.co.userIds.owner]);
  return id;
}

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Atelier import test');
  T = await seedInvoicing(t, 'Atelier ttc test');
  // The pilot's settings: costs HT (test only: the seed may already hold movements, so set directly).
  await admin(`UPDATE companies SET cost_basis = 'ht' WHERE id = $1`, [L.co.companyId]);
  await admin(`UPDATE companies SET cost_basis = 'ttc' WHERE id = $1`, [T.co.companyId]);
  items.plank = await importedItem(L, 'BOIS-001', 'Planche chêne', 'Bois / Massif', 1250);
  items.beam = await importedItem(L, 'BOIS-002', 'Poutre sapin', 'Bois / Massif', 333);
  items.hinge = await importedItem(L, 'QUI-001', 'Charnière', 'Quincaillerie', null);
  items.varnish = await importedItem(L, 'VER-001', 'Vernis', 'Finition', 2000, true);
  items.ttc = await importedItem(T, 'BOIS-001', 'Planche chêne', 'Bois / Massif', 1250);
  // An item of L that already moved (a receipt): its count stays a normal adjustment.
  await t.asUser(owner(), (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 10, 10000, 'test', NULL)`, [L.cat.screw, L.cat.warehouse]));
}, 120_000);
afterAll(async () => {
  await t.db.close();
});

describe('areas', () => {
  it('area options: categories with counts (Odoo category when the item has none), matching items per area', async () => {
    const o = await val<{ matching: number | null; categories: { value: string; count: number }[] }>(owner(), 'SELECT app.stock_count_area_options(NULL) AS v');
    expect(o.matching).toBeNull();
    expect(o.categories).toEqual(expect.arrayContaining([{ value: 'Bois / Massif', count: 2 }, { value: 'Quincaillerie', count: 1 }]));
    const m = (area: object) => val<{ matching: number }>(owner(), 'SELECT app.stock_count_area_options($1::jsonb) AS v', [JSON.stringify(area)]);
    expect((await m({ category: 'Bois / Massif' })).matching).toBe(2);
    expect((await m({ codePrefix: 'bois-' })).matching).toBe(2);
    expect((await m({ search: 'charn' })).matching).toBe(1);
    expect((await m({ category: 'Bois / Massif', search: 'poutre' })).matching).toBe(1);
    // No right: forbidden_role; an empty or unknown area: invalid_event.
    await expect(val(L.as('rep'), 'SELECT app.stock_count_area_options(NULL) AS v')).rejects.toThrow('forbidden_role');
    await expect(m({})).rejects.toThrow('invalid_event');
    await expect(m({ shelf: 'A' })).rejects.toThrow('invalid_event');
  });

  it('start for one area: its items only, expected 0, the area kept; replay = same sheet; other content invalid_event', async () => {
    const e = uuid();
    const c = await startArea(owner(), L.cat.vehicle, { category: 'Bois / Massif' }, e);
    const s = await sheet(owner(), c);
    expect(s.area).toEqual({ category: 'Bois / Massif', codePrefix: null, search: null });
    expect(s.lines.map((l) => l.itemCode).sort()).toEqual(['BOIS-001', 'BOIS-002']);
    expect(s.lines.every((l) => l.firstCount)).toBe(true);
    expect(await startArea(owner(), L.cat.vehicle, { category: 'Bois / Massif' }, e)).toBe(c);
    await expect(startArea(owner(), L.cat.vehicle, { category: 'Finition' }, e)).rejects.toThrow('invalid_event');
    await cancel(owner(), c);
    await expect(startArea(owner(), L.cat.vehicle, { category: 'Bois / Massif' }, uuid(), [items.plank!])).rejects.toThrow('invalid_event');
    await expect(startArea(owner(), L.cat.vehicle, { search: 'introuvable' })).rejects.toThrow('empty_document');
    await expect(startArea(L.as('rep'), L.cat.vehicle, { search: 'bois' })).rejects.toThrow('forbidden_role');
    // The 0591 entry point is unchanged (no area).
    const old = await val<string>(owner(), 'SELECT app.stock_count_start_once($1, $2, $3::uuid[], NULL)::text AS v', [uuid(), L.cat.vehicle, [items.hinge]]);
    expect((await sheet(owner(), old)).area).toBeNull();
    await cancel(owner(), old);
  });
});

describe('first count', () => {
  it('costs: import cost pre-filled for costs.view only; a count without costs.view flags the line; typing needs costs.view', async () => {
    const c = await startArea(owner(), L.cat.warehouse, { codePrefix: 'BOIS' });
    const plank = await lineOf(c, 'BOIS-001');
    expect([plank.unitCostCentimes, plank.costFlagged]).toEqual([1250, false]);
    // The stock keeper (stock.post, no costs.view) counts: quantities only, the line is flagged, no cost shown.
    const keeper = L.as('production');
    expect(await val<boolean>(keeper, `SELECT app.has_permission('costs.view') AS v`)).toBe(false);
    await save(keeper, c, [{ line_id: plank.id, counted_qty_base: 4 }]);
    const seen = (await sheet(keeper, c)).lines.find((l) => l.id === plank.id)!;
    expect([seen.unitCostCentimes, seen.costFlagged, seen.countedQtyBase]).toEqual([null, true, '4.000']);
    await expect(save(keeper, c, [{ line_id: plank.id, unit_cost_centimes: 1 }])).rejects.toThrow('forbidden_role');
    expect((await sheet(owner(), c, false)).summary).toMatchObject({ total: 2, counted: 1, flagged: 1, firstCount: 2, missingReason: 0 });
    // The owner types the cost: 'typed', no longer flagged. Bad amounts refused.
    await save(owner(), c, [{ line_id: plank.id, unit_cost_centimes: 1500 }]);
    expect(await lineOf(c, 'BOIS-001')).toMatchObject({ unitCostCentimes: 1500, costFlagged: false });
    await expect(save(owner(), c, [{ line_id: plank.id, unit_cost_centimes: -1 }])).rejects.toThrow('invalid_amount');
    await expect(save(owner(), c, [{ line_id: plank.id, unit_cost_centimes: null }])).rejects.toThrow('invalid_amount');
    // A typed count by the owner keeps the line clear; 2.5 x 333 = 832.5 -> 833 (half away from zero).
    const beam = await lineOf(c, 'BOIS-002');
    await save(owner(), c, [{ line_id: beam.id, counted_qty_base: 2.5 }]);
    // No reason is needed for first-count lines; the post opens them.
    const res = await post(owner(), c);
    expect(res.posted).toMatchObject({ countId: c, movements: 2 });
    expect(await movesOf(items.plank!)).toEqual([{ type: 'opening', qty: '4.000', value: '6000', vat: '0', source_type: 'stock_count_line' }]);
    expect(await movesOf(items.beam!)).toEqual([{ type: 'opening', qty: '2.500', value: '833', vat: '0', source_type: 'stock_count_line' }]);
    expect(await levelOf(t, items.plank!, L.cat.warehouse)).toBe('4.000');
    const ic = await admin<{ q: string; v: string }>('SELECT total_qty_base::text AS q, total_value_centimes::text AS v FROM item_costs WHERE item_id = $1', [items.plank]);
    expect(ic[0]).toEqual({ q: '4.000', v: '6000' });
    // Posted: the reason stored is 'count'; the line costs are frozen with the sheet.
    expect((await lineOf(c, 'BOIS-001')).reason).toBe('count');
    await expect(admin('UPDATE stock_count_line_costs SET unit_cost_centimes = 1 WHERE count_id = $1', [c])).rejects.toThrow();
    // Uncounted imported items untouched (0, no movement).
    expect(await movesOf(items.hinge!)).toEqual([]);
    await expectStockInvariants(t, L.co.companyId);
  });

  it('a second count of an opened item is a normal adjustment (reason needed, no cost); replay answers the same', async () => {
    const c = await startArea(owner(), L.cat.warehouse, { search: 'planche' });
    const plank = await lineOf(c, 'BOIS-001');
    expect([plank.firstCount, plank.unitCostCentimes]).toEqual([false, null]);
    await expect(save(owner(), c, [{ line_id: plank.id, unit_cost_centimes: 100 }])).rejects.toThrow('invalid_event');
    await save(owner(), c, [{ line_id: plank.id, counted_qty_base: 3 }]);
    await expect(post(owner(), c)).rejects.toThrow('invalid_input');
    await save(owner(), c, [{ line_id: plank.id, reason: 'loss' }]);
    const e = uuid();
    const res = await post(owner(), c, e);
    expect(await post(owner(), c, e)).toEqual(res);
    const m = await movesOf(items.plank!);
    expect(m).toHaveLength(2);
    expect(m[1]).toMatchObject({ type: 'adjustment', qty: '-1.000', value: '-1500' });
    await expectStockInvariants(t, L.co.companyId);
  });

  it('mixed sheet: the moved item adjusts with its reason, the first-count item opens; uncounted stays 0', async () => {
    const c = await val<string>(owner(), 'SELECT app.stock_count_start_once($1, $2, $3::uuid[], NULL)::text AS v', [uuid(), L.cat.warehouse, [L.cat.screw, items.hinge]]);
    const s = await sheet(owner(), c);
    const screw = s.lines.find((l) => l.itemId === L.cat.screw)!;
    const hinge = s.lines.find((l) => l.itemId === items.hinge)!;
    // No import cost: 0 and flagged even for the owner until a cost is typed.
    expect([hinge.firstCount, hinge.unitCostCentimes, hinge.costFlagged]).toEqual([true, null, true]);
    await save(owner(), c, [{ line_id: screw.id, counted_qty_base: 12, reason: 'count' }, { line_id: hinge.id, counted_qty_base: 6 }]);
    expect((await sheet(owner(), c, false)).summary.flagged).toBe(1);
    await post(owner(), c);
    expect(await movesOf(items.hinge!)).toEqual([{ type: 'opening', qty: '6.000', value: '0', vat: '0', source_type: 'stock_count_line' }]);
    expect((await movesOf(L.cat.screw)).at(-1)).toMatchObject({ type: 'adjustment', qty: '2.000' });
    await expectStockInvariants(t, L.co.companyId);
  });

  it('a lot-tracked first-count item: every lot found opens at the cost (not only the first)', async () => {
    const c = await startArea(owner(), L.cat.vehicle, { category: 'Finition' });
    // A lot-tracked item with nothing there has no line yet: its lots are added as found, with the import cost.
    expect((await sheet(owner(), c)).lines).toEqual([]);
    await save(owner(), c, [
      { item_id: items.varnish, batch_number: 'V-1', counted_qty_base: 2 },
      { item_id: items.varnish, batch_number: 'V-2', counted_qty_base: 3 },
    ]);
    const ls = (await sheet(owner(), c)).lines;
    expect(ls.map((l) => [l.batchNumber, l.unitCostCentimes, l.costFlagged])).toEqual([['V-1', 2000, false], ['V-2', 2000, false]]);
    await post(owner(), c);
    // posted in (item, lot id) order: compare as a set
    expect((await movesOf(items.varnish!)).map((m) => [m.type, m.qty, m.value]).sort()).toEqual([['opening', '2.000', '4000'], ['opening', '3.000', '6000']]);
    await expectStockInvariants(t, L.co.companyId);
  });

  it('a ttc company: the same value (VAT 0 on an opening: total = value in both bases)', async () => {
    const c = await startArea(T.as('owner'), T.cat.warehouse, { codePrefix: 'BOIS' });
    const s = await sheet(T.as('owner'), c);
    await save(T.as('owner'), c, [{ line_id: s.lines[0]!.id, counted_qty_base: 4 }]);
    await post(T.as('owner'), c);
    expect(await movesOf(items.ttc!)).toEqual([{ type: 'opening', qty: '4.000', value: '5000', vat: '0', source_type: 'stock_count_line' }]);
    await expectStockInvariants(t, T.co.companyId);
  });

  it('another company cannot read or write the sheet; costs never leak through the table without costs.view', async () => {
    const c = await startArea(owner(), L.cat.warehouse, { codePrefix: 'QUI' });
    expect(await val(T.as('owner'), 'SELECT app.stock_count_sheet($1, true) AS v', [c])).toBeNull();
    await expect(save(T.as('owner'), c, [{ line_id: uuid(), counted_qty_base: 1 }])).rejects.toThrow('not_found');
    const rows = await t.asUser(L.as('production'), (q) => q('SELECT * FROM stock_count_line_costs'));
    expect(rows).toEqual([]);
    await cancel(owner(), c);
  });
});

describe('review fixes (S1, S2, N2, N3, N6)', () => {
  const keeperWithCorrect = async () => {
    // a stock keeper allowed to validate (stock.correct) but not to see costs (test grant)
    await admin(`INSERT INTO role_permissions (company_id, role_id, permission_code)
                 SELECT m.company_id, m.role_id, 'stock.correct' FROM memberships m WHERE m.company_id = $1 AND m.user_id = $2
                 ON CONFLICT DO NOTHING`, [L.co.companyId, L.co.userIds.production]);
    return L.as('production');
  };

  it('S1: counted lines still "coût à vérifier" are validated only with costs.view; the summary says how many and how many at 0 DH', async () => {
    const keeper = await keeperWithCorrect();
    const kit = await importedItem(L, 'KIT-001', 'Kit chêne', 'Kits', 900);
    const nocost = await importedItem(L, 'KIT-002', 'Kit sapin', 'Kits', null);
    const c = await startArea(owner(), L.cat.warehouse, { category: 'Kits' });
    const ls = (await sheet(owner(), c)).lines;
    await save(keeper, c, ls.map((l) => ({ line_id: l.id, counted_qty_base: 2 })));
    expect((await sheet(keeper, c, false)).summary).toMatchObject({ flaggedCounted: 2, zeroCostCounted: 1 });
    await expect(post(keeper, c)).rejects.toThrow('first_count_costs_unchecked');
    expect(await movesOf(kit)).toEqual([]);
    // the owner (costs.view) may validate; the line without a cost opens at 0
    await post(owner(), c);
    expect((await movesOf(nocost))[0]).toMatchObject({ type: 'opening', value: '0' });
    expect((await movesOf(kit))[0]).toMatchObject({ type: 'opening', value: '1800' });
  });

  it('N3: a cost typed by a costs.view user is not flagged again when someone else counts', async () => {
    await importedItem(L, 'TAB-001', 'Tablette', 'Tablettes', 700);
    const c = await startArea(owner(), L.cat.warehouse, { category: 'Tablettes' });
    const line = (await sheet(owner(), c)).lines[0]!;
    await save(owner(), c, [{ line_id: line.id, unit_cost_centimes: 750 }]);
    await save(L.as('production'), c, [{ line_id: line.id, counted_qty_base: 1 }]);
    expect((await lineOf(c, 'TAB-001')).costFlagged).toBe(false);
    await cancel(owner(), c);
  });

  it('S2: a ttc company flags every import-cost line until a cost is typed; the sheet says its basis', async () => {
    const it2 = await importedItem(T, 'TTC-002', 'Étagère', 'Étagères', 1000);
    const c = await startArea(T.as('owner'), T.cat.warehouse, { category: 'Étagères' });
    const s = await sheet(T.as('owner'), c);
    expect((s as unknown as { costBasis: string }).costBasis).toBe('ttc');
    const l = s.lines.find((x) => x.itemId === it2)!;
    expect([l.unitCostCentimes, l.costFlagged]).toEqual([1000, true]);
    // counted by the owner without typing: still flagged (the import cost is HT)
    await save(T.as('owner'), c, [{ line_id: l.id, counted_qty_base: 1 }]);
    expect((await sheet(T.as('owner'), c)).lines.find((x) => x.id === l.id)!.costFlagged).toBe(true);
    await save(T.as('owner'), c, [{ line_id: l.id, unit_cost_centimes: 1200 }]);
    expect((await sheet(T.as('owner'), c)).lines.find((x) => x.id === l.id)!.costFlagged).toBe(false);
    expect((await sheet(owner(), (await startArea(owner(), L.cat.vehicle, { codePrefix: 'QUI' })), false) as unknown as { costBasis: string }).costBasis).toBe('ht');
    await cancel(T.as('owner'), c);
    await t.asUser(owner(), (q) => q(`SELECT app.stock_count_cancel(s.id) FROM stock_counts s WHERE s.company_id = $1 AND s.location_id = $2 AND s.status = 'draft'`, [L.co.companyId, L.cat.vehicle]));
  });

  it('N2: area and line search ignore accents and case ("chene" finds "chêne")', async () => {
    const m = (area: object) => val<{ matching: number }>(owner(), 'SELECT app.stock_count_area_options($1::jsonb) AS v', [JSON.stringify(area)]);
    expect((await m({ search: 'CHENE' })).matching).toBeGreaterThanOrEqual(1);
    expect((await m({ search: 'planche chene' })).matching).toBe(1);
    const c = await startArea(owner(), L.cat.vehicle, { search: 'chene' });
    const page = await val<{ total: number; rows: Line[] }>(owner(), 'SELECT app.stock_count_lines_page($1, $2, $3, 0, 50) AS v', [c, 'planche chêne', 'all']);
    expect(page.rows.map((r) => r.itemCode)).toEqual(['BOIS-001']);
    await cancel(owner(), c);
  });

  it('N6: a counted quantity x cost too large to store is refused in plain terms', async () => {
    await importedItem(L, 'LUX-001', 'Pièce rare', 'Luxe', 1000000000000);
    const c = await startArea(owner(), L.cat.warehouse, { category: 'Luxe' });
    const l = (await sheet(owner(), c)).lines[0]!;
    await expect(save(owner(), c, [{ line_id: l.id, counted_qty_base: 5000 }])).rejects.toThrow('first_count_value_too_large');
    await cancel(owner(), c);
  });

  it('Fable #72: a cost put in under the other basis (HT/TTC switched mid-count) is flagged and never posted until retyped', async () => {
    const it3 = await importedItem(T, 'TTC-003', 'Banc', 'Bancs', 1000);
    const c = await startArea(T.as('owner'), T.cat.warehouse, { category: 'Bancs' });
    const l = (await sheet(T.as('owner'), c)).lines.find((x) => x.itemId === it3)!;
    // typed as TTC (120,00) and counted: clear on the 'ttc' company
    await save(T.as('owner'), c, [{ line_id: l.id, unit_cost_centimes: 12000, counted_qty_base: 1 }]);
    expect((await sheet(T.as('owner'), c)).lines.find((x) => x.id === l.id)!.costFlagged).toBe(false);
    // the owner then answers "récupère la TVA": the company is 'ht' (set directly: the seed holds movements)
    await admin(`UPDATE companies SET cost_basis = 'ht' WHERE id = $1`, [T.co.companyId]);
    try {
      const after = await sheet(T.as('owner'), c);
      expect(after.lines.find((x) => x.id === l.id)!.costFlagged).toBe(true);
      expect(after.summary).toMatchObject({ flaggedCounted: 1 });
      // nobody can validate it, not even the owner with costs.view: the TTC figure would open as HT
      await expect(post(T.as('owner'), c)).rejects.toThrow('first_count_costs_basis_changed');
      expect(await movesOf(it3)).toEqual([]);
      // retyped under the new basis: clear, and the post opens at the HT figure
      await save(T.as('owner'), c, [{ line_id: l.id, unit_cost_centimes: 10000 }]);
      expect((await sheet(T.as('owner'), c)).lines.find((x) => x.id === l.id)!.costFlagged).toBe(false);
      await post(T.as('owner'), c);
      expect((await movesOf(it3))[0]).toMatchObject({ type: 'opening', value: '10000' });
    } finally {
      await admin(`UPDATE companies SET cost_basis = 'ttc' WHERE id = $1`, [T.co.companyId]);
    }
  });
});

describe('reads', () => {
  it('lines page: search (name, code, barcode), filters, paging in the sheet order', async () => {
    const c = await startArea(owner(), L.cat.vehicle, { codePrefix: 'BOIS' });
    const page = (search: string | null, filter: string, offset = 0, limit = 50) =>
      val<{ total: number; rows: Line[] }>(owner(), 'SELECT app.stock_count_lines_page($1, $2, $3, $4, $5) AS v', [c, search, filter, offset, limit]);
    expect((await page(null, 'all')).total).toBe(2);
    expect((await page('poutre', 'all')).rows.map((r) => r.itemCode)).toEqual(['BOIS-002']);
    expect((await page('bois-001', 'all')).rows.map((r) => r.itemCode)).toEqual(['BOIS-001']);
    await admin(`INSERT INTO item_barcodes (company_id, item_id, code, created_by) VALUES ($1, $2, '6110000000017', $3)`, [L.co.companyId, items.beam, L.co.userIds.owner]);
    expect((await page('6110000000017', 'all')).rows.map((r) => r.itemCode)).toEqual(['BOIS-002']);
    const first = (await page(null, 'all', 0, 1)).rows[0]!;
    const second = (await page(null, 'all', 1, 1)).rows[0]!;
    expect([first.itemCode, second.itemCode]).toEqual(['BOIS-001', 'BOIS-002']);
    await save(owner(), c, [{ line_id: first.id, counted_qty_base: 1 }]);
    expect((await page(null, 'todo')).rows.map((r) => r.itemCode)).toEqual(['BOIS-002']);
    expect((await page(null, 'counted')).rows.map((r) => r.itemCode)).toEqual(['BOIS-001']);
    await expect(page(null, 'nope')).rejects.toThrow('invalid_event');
    await expect(val(T.as('owner'), 'SELECT app.stock_count_lines_page($1, NULL, $2, 0, 10) AS v', [c, 'all'])).rejects.toThrow('not_found');
    await cancel(owner(), c);
  });

  it('first_count_progress: counted items out of all, the value with stock_value.view only', async () => {
    const p = await val<{ countedItems: number; totalItems: number; valueCentimes: number | null }>(owner(), 'SELECT app.first_count_progress() AS v');
    const total = (await admin<{ n: number }>(`SELECT count(*)::int AS n FROM items WHERE company_id = $1 AND active AND item_type IS DISTINCT FROM 'service'`, [L.co.companyId]))[0]!.n;
    expect(p.totalItems).toBe(total);
    // plank, beam, screw, hinge, varnish, and the two kits (S1 test) counted on posted sheets.
    expect(p.countedItems).toBe(7);
    const value = (await admin<{ v: string }>('SELECT coalesce(sum(total_value_centimes), 0)::text AS v FROM item_costs WHERE company_id = $1', [L.co.companyId]))[0]!.v;
    expect(String(p.valueCentimes)).toBe(value);
    const keeper = await val<{ valueCentimes: number | null }>(L.as('production'), 'SELECT app.first_count_progress() AS v');
    if (!(await val<boolean>(L.as('production'), `SELECT app.has_permission('stock_value.view') AS v`))) expect(keeper.valueCentimes).toBeNull();
  });
});
