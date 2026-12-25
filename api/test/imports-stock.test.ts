// Import targets T3 "Stock d'ouverture" and T3b "Stock d'ouverture chantier" (plan 2026-11-19 §3 T3,
// T3b, §7) through the API with the real IMPORT_TARGETS. Invented companies and values only.
//   - pure rules: quantities (3 decimals, ',' or '.'), unit cost × quantity (exact, half away from zero),
//     unit cost and total that disagree
//   - a line stock.post refuses -> the form's own code (table-driven, against stock.post itself)
//   - dry run writes nothing (movements, levels, item costs, refs, audit)
//   - run: one opening per article and depot, value computed; same file twice -> 0 created; an opening
//     typed by hand -> exists; another company's article / depot -> introuvable; the option naming
//     another company's depot -> 404
//   - wrong role: data.import without stock.post -> every line forbidden_role, nothing written
//   - T3b: only a chantier store in mode suivi (direct refused); a site the caller may not see ->
//     not_found (the site wall, as stock.post itself); the project's materials untouched
//   - templates download and re-read with every column auto-mapped
import { randomUUID } from 'node:crypto';
import { SITE_OPENING_STOCK_IMPORT_META, STOCK_OPENING_IMPORT_META } from '@erp/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCatalog, type SeededCatalog, type SeededCompany } from '../../db/src/seed.js';
import { suggestMapping } from '../src/imports/jobs.js';
import { parseUpload } from '../src/imports/parse.js';
import { lineTotal, parseQty, readQtyValue } from '../src/imports/targets/stock-opening.js';
import { csvFile, startHarness, type Harness } from './fixtures/imports-harness.js';
import { bearer } from './helpers.js';

let h: Harness;
let catA: SeededCatalog;
let catB: SeededCatalog;
let lotItem = '';
const P: Record<string, string> = {};
const site: Record<'anfa' | 'fes' | 'dalle', { projectId: string; store: string; storeName: string }> = {} as never;

async function customRole(c: SeededCompany, as: 'rh' | 'chef_chantier', name: string, codes: string[]): Promise<void> {
  const owner = { userId: c.userIds.owner, companyId: c.companyId };
  const roleId = (await h.t.asUser(owner, (q) => q<{ id: string }>(`SELECT app.create_role($1)::text AS id`, [name])))[0]!.id;
  await h.t.asUser(owner, (q) => q(`SELECT app.set_role_permissions($1, $2::text[])`, [roleId, codes]));
  await h.t.asAdmin((q) => q('UPDATE memberships SET role_id = $3 WHERE company_id = $1 AND user_id = $2', [c.companyId, c.userIds[as], roleId]));
}
async function data<T>(name: string, token: string, payload: object): Promise<T> {
  const r = await h.op(name, token, payload);
  if (r.status !== 200) throw new Error(`${name} ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}

beforeAll(async () => {
  h = await startHarness(['Import Stock A', 'Import Stock B']);
  catA = await seedCatalog(h.t, h.A.companyId);
  catB = await seedCatalog(h.t, h.B.companyId);
  const owner = h.tok(h.A, 'owner');
  for (const code of ['P-1', 'P-2', 'P-3', 'P-4']) P[code] = (await data<{ id: string }>('items.save', owner, { code, name: `Article ${code}`, baseUnitId: catA.piece })).id;
  lotItem = (await data<{ id: string }>('items.save', owner, { code: 'LOTX', name: 'Colle par lot', baseUnitId: catA.piece, tracksBatches: true })).id;
  await h.t.asAdmin(async (q) => {
    await q(`INSERT INTO items (company_id, code, name, photo_path, base_unit_id) VALUES ($1, 'BONLY', 'Article de B', 'test/b.jpg', $2)`, [h.B.companyId, catB.piece]);
    await q(`INSERT INTO locations (company_id, kind, name, is_default) VALUES ($1, 'warehouse', 'Entrepôt Sud B', false)`, [h.B.companyId]);
  });
  for (const [k, name, mode] of [
    ['anfa', 'Villa Anfa', 'suivi'],
    ['fes', 'Riad Fès', 'suivi'],
    ['dalle', 'Dalle Directe', 'direct'],
  ] as const) {
    const projectId = (await data<{ id: string }>('chantiers.create', owner, { clientEventId: randomUUID(), name, siteMode: mode, lots: [] })).id;
    const store = (await data<{ siteLocationId: string }>('chantiers.get', owner, { projectId })).siteLocationId;
    const storeName = (await data<{ id: string; name: string }[]>('locations.list', owner, {})).find((l) => l.id === store)!.name;
    site[k] = { projectId, store, storeName };
  }
  await customRole(h.A, 'rh', 'Import seul', ['data.import']);
  await customRole(h.A, 'chef_chantier', 'Import chantier', ['data.import', 'stock.post', 'sites.view']);
  await data('chantiers.set_members', owner, { projectId: site.anfa.projectId, members: [{ userId: h.A.userIds.chef_chantier, role: 'chef' }] });
}, 240_000);
afterAll(async () => {
  await h.close();
});

const counts = async () => ({
  movements: await h.count('SELECT count(*)::int AS n FROM stock_movements'),
  levels: await h.count('SELECT count(*)::int AS n FROM stock_levels'),
  levelSum: await h.count('SELECT coalesce(sum(qty_base * 1000), 0)::int AS n FROM stock_levels'),
  costs: await h.count('SELECT coalesce(sum(total_value_centimes), 0)::int AS n FROM item_costs'),
  refs: await h.count('SELECT count(*)::int AS n FROM import_refs'),
  audit: await h.count('SELECT count(*)::int AS n FROM audit_log'),
});
const openingOf = async (item: string, location: string) =>
  h.t.asAdmin((q) =>
    q<{ qty: string; value: string; project: string | null }>(
      `SELECT qty_base::text AS qty, value_centimes::text AS value, project_id::text AS project FROM stock_movements
        WHERE item_id = $1 AND location_id = $2 AND movement_type = 'opening'`,
      [item, location],
    ),
  );

describe('pure rules', () => {
  it('quantities: 3 decimals, , or . as the mark, thousands groups; unreadable refused', () => {
    const q = (v: string | number) => {
      const r = parseQty(v);
      return r.ok ? r.qty : null;
    };
    expect([q('12'), q('12,5'), q('1.234'), q('1 234,5'), q('1.234,567'), q('1,234,567'), q(2.125), q('-3'), q('1,2345'), q('abc'), q(1.0005)]).toEqual([
      12, 12.5, 1.234, 1234.5, 1234.567, 1234567, 2.125, -3, null, null, null,
    ]);
  });

  it('unit cost × quantity: exact, half away from zero; a total that disagrees is refused; one of the two required', () => {
    expect(lineTotal(333, BigInt(1500))).toBe(500); // 3,33 × 1,5 = 4,995 -> 5,00
    expect(lineTotal(1, BigInt(500))).toBe(1); // 0,005 -> 0,01
    expect(lineTotal(-1, BigInt(500))).toBe(-1);
    expect(readQtyValue({ qty: '3', unitCost: '33,33' })).toMatchObject({ ok: true, totalCentimes: 9999 });
    expect(readQtyValue({ qty: '3', unitCost: '33,33', totalValue: '100,00' })).toMatchObject({ ok: true, totalCentimes: 10000 });
    expect(readQtyValue({ qty: '3', unitCost: '2,00', totalValue: '9,00' })).toMatchObject({ ok: false, issue: { code: 'invalid_value', params: { field: 'Valeur totale' } } });
    expect(readQtyValue({ qty: '3' })).toEqual({ ok: false, issue: { code: 'required_missing', params: { field: 'Coût unitaire ou Valeur totale' } } });
    expect(readQtyValue({ qty: null, unitCost: 1 })).toEqual({ ok: false, issue: { code: 'required_missing', params: { field: 'Quantité' } } });
  });
});

const HEADER = ['Code article', 'Dépôt', 'Quantité', 'Coût unitaire', 'Valeur totale'];
const MAPPING = { location: 1, item: 0, qty: 2, unitCost: 3, totalValue: 4 };

describe("T3 stock d'ouverture", () => {
  let jobId = '';
  let hash = '';
  const lines = (): (string | number)[][] => [
    ['WOOD', 'Dépôt', '10', '5,00', ''], // 2 ok
    ['SCREW', '', '100', '', '250,00'], // 3 ok, default depot
    ['P-1', 'Camion', '0', '5', ''], // 4 op: quantity 0
    ['LOTX', 'Dépôt', '3', '1', ''], // 5 lot-tracked
    ['BONLY', 'Dépôt', '1', '1', ''], // 6 B's article
    ['WOOD', 'Entrepôt Sud B', '1', '1', ''], // 7 B's depot
    ['WOOD', 'Abîmé', '1', '1', ''], // 8 damaged location
    ['WOOD', 'dépôt', '4', '1', ''], // 9 same article and depot as line 2
    ['P-2', 'Camion', '-3', '2', ''], // 10 op: negative
    ['P-3', 'Camion', '2', '', ''], // 11 no value
    ['P-3', site.anfa.storeName, '1', '1', ''], // 12 a site store: its own target
    ['SCREW', 'Camion', '1,5', '2,00', '3,00'], // 13 ok
    ['P-4', 'Camion', '3', '2,00', '9,00'], // 14 cost and total disagree
  ];

  it('dry run writes nothing; each line has the code the form gives', async () => {
    const owner = h.tok(h.A, 'owner');
    jobId = randomUUID();
    const up = await h.upload(owner, jobId, csvFile(HEADER, lines()), 'stock_opening');
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    expect(up.body.suggested).toEqual(MAPPING);
    hash = await h.mapJob(owner, jobId, MAPPING);
    const before = await counts();
    expect(await h.checkAll(owner, jobId)).toMatchObject({ status: 'checked', counts: { ok: 3, error: 10 } });
    expect(await counts()).toEqual(before);
    // the form's own answers (stock.post) for the same values; none of them writes
    const form = async (itemId: string, qtyBase: number, totalValueCentimes: number) =>
      (await h.op('stock.post', owner, { itemId, locationId: catA.vehicle, type: 'opening', qtyBase, totalValueCentimes })).body.code;
    const codes = { zero: await form(P['P-1']!, 0, 0), negative: await form(P['P-2']!, -3, -600), lot: await form(lotItem, 3, 300) };
    // a lot-tracked article: the form refuses it too (no batch: invalid_movement); the import says why, with
    // its own v1 code batch_required (Ali 2026-11-19 Q5: refused; messages.ts 'non importé dans cette version')
    expect(codes).toEqual({ zero: 'invalid_movement', negative: 'invalid_movement', lot: 'invalid_movement' });
    expect(await counts()).toEqual(before);
    const rows = await h.rowsOf(owner, jobId);
    expect(rows.rows.map((r) => [r.line, r.status, r.code])).toEqual([
      [2, 'ok', null],
      [3, 'ok', null],
      [4, 'error', codes.zero],
      [5, 'error', 'batch_required'],
      [6, 'error', 'not_found_ref'],
      [7, 'error', 'not_found_ref'],
      [8, 'error', 'invalid_value'],
      [9, 'error', 'duplicate_in_file'],
      [10, 'error', codes.negative],
      [11, 'error', 'required_missing'],
      [12, 'error', 'invalid_value'],
      [13, 'ok', null],
      [14, 'error', 'invalid_value'],
    ]);
    expect(rows.rows.find((r) => r.line === 6)!.params).toEqual({ field: 'Code article', value: 'BONLY' });
    expect(rows.rows.find((r) => r.line === 7)!.params).toEqual({ field: 'Dépôt', value: 'Entrepôt Sud B' });
    // the value the server computed, as an info note on the ok lines
    const info = (line: number) => (rows.rows.find((r) => r.line === line) as unknown as { info: unknown }).info;
    expect(info(2)).toEqual({ code: 'stock_value', params: { total: '50,00 MAD', formula: '10 × 5,00' } });
    expect(info(3)).toEqual({ code: 'stock_value', params: { total: '250,00 MAD' } });
    expect(info(13)).toEqual({ code: 'stock_value', params: { total: '3,00 MAD', formula: '1,5 × 2,00' } });
  });

  it('run: one opening per article and depot, value = unit cost × quantity (or the total); no project', async () => {
    const owner = h.tok(h.A, 'owner');
    const before = await counts();
    expect((await h.runAll(owner, jobId, hash)).counts).toEqual({ created: 3, error: 10 });
    expect((await counts()).movements).toBe(before.movements + 3);
    expect(await openingOf(catA.wood, catA.warehouse)).toEqual([{ qty: '10.000', value: '5000', project: null }]);
    expect(await openingOf(catA.screw, catA.warehouse)).toEqual([{ qty: '100.000', value: '25000', project: null }]);
    expect(await openingOf(catA.screw, catA.vehicle)).toEqual([{ qty: '1.500', value: '300', project: null }]);
  });

  it('the same file again, or another quantity for the same pair -> 0 created (already imported)', async () => {
    const owner = h.tok(h.A, 'owner');
    const id = randomUUID();
    const again = [...lines(), ['WOOD', 'Camion', '1', '1', '']];
    again[0] = ['WOOD', 'Dépôt', '12', '5,00', '']; // another quantity: already imported (fix with a count)
    expect((await h.upload(owner, id, csvFile(HEADER, again), 'stock_opening')).status).toBe(200);
    const hh = await h.mapJob(owner, id, MAPPING);
    await h.checkAll(owner, id);
    type W = { line: number; status: string; code: string | null; warnings: { code: string; params: unknown }[] };
    const checked = (await h.rowsOf(owner, id)).rows as unknown as W[];
    // another quantity than the opening already imported: shown, 'corrigez par un comptage'
    expect(checked.find((r) => r.line === 2)).toMatchObject({ status: 'warning', code: 'already_imported', warnings: [{ code: 'opening_qty_differs', params: { qty: 10 } }] });
    expect(checked.find((r) => r.line === 3)!.warnings).toEqual([]);
    const before = await counts();
    expect((await h.runAll(owner, id, hh)).counts).toEqual({ already_imported: 3, created: 1, error: 10 });
    const ran = (await h.rowsOf(owner, id)).rows as unknown as W[];
    expect(ran.find((r) => r.line === 2)).toMatchObject({ status: 'already_imported', warnings: [{ code: 'opening_qty_differs', params: { qty: 10 } }] });
    expect((await counts()).movements).toBe(before.movements + 1);
    expect(await openingOf(catA.wood, catA.warehouse)).toEqual([{ qty: '10.000', value: '5000', project: null }]);
  });

  it('an opening typed by hand for the pair -> exists, nothing posted', async () => {
    const owner = h.tok(h.A, 'owner');
    await data('stock.post', owner, { itemId: P['P-1'], locationId: catA.warehouse, type: 'opening', qtyBase: 7, totalValueCentimes: 700 });
    const id = randomUUID();
    expect((await h.upload(owner, id, csvFile(HEADER, [['P-1', 'Dépôt', '9', '1', '']]), 'stock_opening')).status).toBe(200);
    const hh = await h.mapJob(owner, id, MAPPING);
    expect((await h.checkAll(owner, id)).counts).toEqual({ warning: 1 });
    expect((await h.rowsOf(owner, id)).rows[0]).toMatchObject({ status: 'warning', code: 'exists', warnings: [{ code: 'opening_qty_differs', params: { qty: 7 } }] });
    expect((await h.runAll(owner, id, hh)).counts).toEqual({ exists: 1 });
    expect(await openingOf(P['P-1']!, catA.warehouse)).toEqual([{ qty: '7.000', value: '700', project: null }]);
  });

  it("option 'dépôt par défaut': the caller's depot used for a blank depot; another company's -> 404 not_found", async () => {
    const owner = h.tok(h.A, 'owner');
    const id = randomUUID();
    expect((await h.upload(owner, id, csvFile(HEADER, [['P-3', '', '2', '1', '']]), 'stock_opening')).status).toBe(200);
    await h.mapJob(owner, id, MAPPING, { defaultLocationId: catB.warehouse });
    expect(await h.post(`/v1/imports/${id}/check`, owner, { fromRow: 0 })).toMatchObject({ status: 404, body: { code: 'not_found' } });
    const hh = await h.mapJob(owner, id, MAPPING, { defaultLocationId: catA.vehicle });
    await h.checkAll(owner, id);
    expect((await h.runAll(owner, id, hh)).counts).toEqual({ created: 1 });
    expect(await openingOf(P['P-3']!, catA.vehicle)).toEqual([{ qty: '2.000', value: '200', project: null }]);
  });

  it('data.import without stock.post -> every line forbidden_role, nothing written', async () => {
    const who = h.tok(h.A, 'rh');
    const id = randomUUID();
    expect((await h.upload(who, id, csvFile(HEADER, [['P-4', 'Dépôt', '1', '1', ''], ['P-4', 'Camion', '1', '1', '']]), 'stock_opening')).status).toBe(200);
    await h.mapJob(who, id, MAPPING);
    const before = await counts();
    expect((await h.checkAll(who, id)).counts).toEqual({ error: 2 });
    expect((await h.rowsOf(who, id)).rows.map((r) => r.code)).toEqual(['forbidden_role', 'forbidden_role']);
    expect(await counts()).toEqual(before);
    await h.op('imports.cancel', who, { jobId: id });
  });
});

const SITE_HEADER = ['Chantier', 'Code article', 'Quantité', 'Coût unitaire'];
const SITE_MAPPING = { site: 0, item: 1, qty: 2, unitCost: 3 };
const materials = async (project: string) =>
  Number((await h.t.asUser({ userId: h.A.userIds.owner, companyId: h.A.companyId }, (q) => q<{ v: string }>('SELECT (app.project_actuals($1)).materials_centimes::text AS v', [project])))[0]!.v);

it('an opening stock on a service: refused by the form and by the file, with the reason, nothing written (1621)', async () => {
  const owner = h.tok(h.A, 'owner');
  const { id: service } = await data<{ id: string }>('items.save', owner, { code: 'POSE-S', name: 'Pose', baseUnitId: catA.piece, itemType: 'service' });
  const before = await counts();
  const form = await h.op('stock.post', owner, { itemId: service, locationId: catA.vehicle, type: 'opening', qtyBase: 2, totalValueCentimes: 200 });
  expect({ status: form.status, code: form.body.code }).toEqual({ status: 400, code: 'no_stock_item' });
  const job = randomUUID();
  expect((await h.upload(owner, job, csvFile(HEADER, [['POSE-S', 'Camion', '2', '1,00', '']]), 'stock_opening')).status).toBe(200);
  await h.mapJob(owner, job, MAPPING);
  expect(await h.checkAll(owner, job)).toMatchObject({ counts: { error: 1 } });
  expect((await h.rowsOf(owner, job)).rows.map((r) => [r.line, r.status, r.code])).toEqual([[2, 'error', 'no_stock_item']]);
  expect(await counts()).toEqual(before);
});

describe("T3b stock d'ouverture chantier", () => {
  it('only a store in mode suivi; dry run writes nothing; run posts into the store with no project (materials untouched)', async () => {
    const owner = h.tok(h.A, 'owner');
    const id = randomUUID();
    const file = csvFile(SITE_HEADER, [
      ['Villa Anfa', 'WOOD', '12', '3,00'], // 2 ok
      ['Dalle Directe', 'WOOD', '1', '1'], // 3 direct store
      ['Chantier Inconnu', 'WOOD', '1', '1'], // 4 no such site
      ['villa anfa', 'LOTX', '1', '1'], // 5 lot-tracked
      [site.anfa.storeName, 'WOOD', '2', '1'], // 6 by store name: same pair as line 2
      ['Riad Fès', 'BONLY', '1', '1'], // 7 B's article
    ]);
    const up = await h.upload(owner, id, file, 'site_opening_stock');
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    expect(up.body.suggested).toEqual(SITE_MAPPING);
    const hh = await h.mapJob(owner, id, SITE_MAPPING);
    const before = await counts();
    const mat = await materials(site.anfa.projectId);
    await h.checkAll(owner, id);
    expect(await counts()).toEqual(before);
    expect((await h.rowsOf(owner, id)).rows.map((r) => [r.line, r.status, r.code])).toEqual([
      [2, 'ok', null],
      [3, 'error', 'invalid_value'],
      [4, 'error', 'not_found_ref'],
      [5, 'error', 'batch_required'],
      [6, 'error', 'duplicate_in_file'],
      [7, 'error', 'not_found_ref'],
    ]);
    expect(((await h.rowsOf(owner, id)).rows[0] as unknown as { info: unknown }).info).toEqual({ code: 'stock_value', params: { total: '36,00 MAD', formula: '12 × 3,00' } });
    expect((await h.runAll(owner, id, hh)).counts).toEqual({ created: 1, error: 5 });
    expect(await openingOf(catA.wood, site.anfa.store)).toEqual([{ qty: '12.000', value: '3600', project: null }]);
    expect(await materials(site.anfa.projectId)).toBe(mat);
    // the same file again: already imported
    const again = randomUUID();
    expect((await h.upload(owner, again, file, 'site_opening_stock')).status).toBe(200);
    const h2 = await h.mapJob(owner, again, SITE_MAPPING);
    await h.checkAll(owner, again);
    expect((await h.runAll(owner, again, h2)).counts).toEqual({ already_imported: 1, error: 5 });
  });

  it('a site the caller may not see -> stock.post 404 not_found; in a file its store is not_found_ref (hidden, 0230); his own site runs', async () => {
    const chef = h.tok(h.A, 'chef_chantier');
    // the form: stock.post into the unseen site's store -> the database's site wall
    const form = await h.op('stock.post', chef, { itemId: P['P-4'], locationId: site.fes.store, type: 'opening', qtyBase: 1, totalValueCentimes: 100 });
    expect([form.status, form.body.code]).toEqual([404, 'not_found']);
    const id = randomUUID();
    const file = csvFile(SITE_HEADER, [
      [site.fes.storeName, 'P-4', '1', '1'], // unseen site, by its store: hidden by the locations rule (0230)
      ['Riad Fès', 'P-4', '1', '1'], // unseen site, by its name: not in his list
      ['Villa Anfa', 'P-4', '5', '2'], // his site
    ]);
    expect((await h.upload(chef, id, file, 'site_opening_stock')).status).toBe(200);
    const hh = await h.mapJob(chef, id, SITE_MAPPING);
    await h.checkAll(chef, id);
    expect((await h.rowsOf(chef, id)).rows.map((r) => [r.line, r.status, r.code])).toEqual([
      // 0230 (T09-001): a store the caller may not see does not exist for him -> not_found_ref, like row 3.
      [2, 'error', 'not_found_ref'],
      [3, 'error', 'not_found_ref'],
      [4, 'ok', null],
    ]);
    expect((await h.runAll(chef, id, hh)).counts).toEqual({ created: 1, error: 2 });
    expect(await openingOf(P['P-4']!, site.fes.store)).toEqual([]);
    expect(await openingOf(P['P-4']!, site.anfa.store)).toEqual([{ qty: '5.000', value: '1000', project: null }]);
  });
});

describe('templates', () => {
  it('both download and re-read with every column auto-mapped', async () => {
    for (const meta of [STOCK_OPENING_IMPORT_META, SITE_OPENING_STOCK_IMPORT_META]) {
      const res = await h.app.inject({ method: 'GET', url: `/v1/imports/templates/${meta.key}`, headers: bearer(h.tok(h.A, 'owner')) });
      expect(res.statusCode, meta.key).toBe(200);
      const sheet = await parseUpload(res.rawPayload, { maxRows: meta.maxRows });
      const s = suggestMapping(meta, sheet.headers);
      expect([meta.key, s.missing, s.unused]).toEqual([meta.key, [], []]);
      expect(Object.keys(s.suggested).sort()).toEqual(meta.fields.map((f) => f.key).sort());
    }
  });
});
