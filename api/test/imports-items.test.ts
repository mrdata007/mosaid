// Import target T2 "Articles" (plan 2026-11-19 §3 T2, §7) through the API with the real IMPORT_TARGETS.
// Invented companies and values only; files built in the test.
//   - pure rules: VAT cell -> bp (percent cell 0,2 = 20 %), price <-> VAT both or neither, unit unknown
//     -> introuvable (or a new unit with the option: units.save then items.save with its id), keys
//   - a line the form refuses -> the form's own code (table-driven, against items.save itself)
//   - dry run writes nothing (items, units, prices, barcodes, refs, audit, the IT-nnnn numbering)
//   - run: created with price / barcode / minimum / lot / weight; blank code -> next IT-nnnn
//   - same file twice -> 0 created; an existing code -> exists; duplicates in the file; another
//     company's codes never match
//   - wrong role: no catalog.edit -> every line forbidden_role, nothing written; no sale_prices.view ->
//     the price columns are not offered, and a forced price column is refused (403)
//   - the template downloads and re-reads with every column auto-mapped
import { randomUUID } from 'node:crypto';
import { importMessage, ITEMS_IMPORT_META, type ImportCell } from '@erp/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCatalog, type SeededCatalog, type SeededCompany } from '../../db/src/seed.js';
import { suggestMapping } from '../src/imports/jobs.js';
import { parseUpload } from '../src/imports/parse.js';
import { itemsTarget, parseVatBp, UNIT_HINT, type ItemsLookups } from '../src/imports/targets/items.js';
import { csvFile, startHarness, type Harness } from './fixtures/imports-harness.js';
import { xlsxFile } from './fixtures-imports.js';
import { bearer } from './helpers.js';

let h: Harness;
let catA: SeededCatalog;
let catB: SeededCatalog;

/** A custom role with exactly these codes, given to the template user `as` of the company. */
async function customRole(c: SeededCompany, as: 'magasin' | 'rh' | 'ventes' | 'achats', name: string, codes: string[]): Promise<void> {
  const owner = { userId: c.userIds.owner, companyId: c.companyId };
  const roleId = (await h.t.asUser(owner, (q) => q<{ id: string }>(`SELECT app.create_role($1)::text AS id`, [name])))[0]!.id;
  await h.t.asUser(owner, (q) => q(`SELECT app.set_role_permissions($1, $2::text[])`, [roleId, codes]));
  await h.t.asAdmin((q) => q('UPDATE memberships SET role_id = $3 WHERE company_id = $1 AND user_id = $2', [c.companyId, c.userIds[as], roleId]));
}

beforeAll(async () => {
  h = await startHarness(['Import Articles A', 'Import Articles B']);
  catA = await seedCatalog(h.t, h.A.companyId);
  catB = await seedCatalog(h.t, h.B.companyId);
  await h.t.asAdmin(async (q) => {
    for (const c of [h.A.companyId, h.B.companyId]) {
      await q(`INSERT INTO vat_rates (company_id, rate_bp, label, active) VALUES ($1, 2000, '20 %', true), ($1, 1000, '10 %', false)
                 ON CONFLICT (company_id, rate_bp) DO UPDATE SET label = excluded.label, active = excluded.active`, [c]);
    }
    // an item only company B has: its code never matches in A
    await q(`INSERT INTO items (company_id, code, name, photo_path, base_unit_id) VALUES ($1, 'BONLY-1', 'Article de B', 'test/b.jpg', $2)`, [h.B.companyId, catB.piece]);
  });
  // A: an article holding a barcode (the file's line reusing it -> code_taken, as the form)
  const r = await h.op('items.save', h.tok(h.A, 'owner'), { code: 'BARX', name: 'Article code-barres', baseUnitId: catA.piece, barcodes: [{ code: '6110000000017' }] });
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  await customRole(h.A, 'rh', 'Import seul', ['data.import']);
  await customRole(h.A, 'magasin', 'Catalogue sans prix', ['data.import', 'catalog.edit']);
}, 240_000);
afterAll(async () => {
  await h.close();
});

const NO_LOOKUPS = (): ItemsLookups => ({
  units: new Map([['piece', [{ id: '00000000-0000-4000-8000-000000000001', code: 'piece' }]]]),
  byCode: new Map([['WOOD', '00000000-0000-4000-8000-0000000000aa']]),
  byFoldCode: new Map([['wood', ['00000000-0000-4000-8000-0000000000aa']]]),
  byName: new Map([['vis', ['00000000-0000-4000-8000-0000000000b1', '00000000-0000-4000-8000-0000000000b2']]]),
  rates: new Map([
    [2000, true],
    [1000, false],
  ]),
});
const parse = (cells: Record<string, ImportCell>, opts: { createMissingUnits?: boolean } = {}, l = NO_LOOKUPS()) => itemsTarget.parseRow(cells, l, opts);

describe('pure line rules', () => {
  it('VAT cell -> basis points; a percent cell 0,2 = 20 %', () => {
    expect([parseVatBp(20), parseVatBp('20'), parseVatBp('20 %'), parseVatBp('5,5'), parseVatBp(0.2), parseVatBp(0), parseVatBp('vingt'), parseVatBp(-1)]).toEqual([
      2000, 2000, 2000, 550, 2000, 0, null, null,
    ]);
  });

  it('price and VAT go together; the rate must be active; unit by folded code; keys code / name', () => {
    expect(parse({ name: 'Ciment', unit: 'PIÈCE', salePrice: '78,50', vatRate: 20 })).toMatchObject({
      ok: true,
      key: 'name:ciment',
      record: { code: null, unitId: '00000000-0000-4000-8000-000000000001', salePriceCentimes: 7850, vatRateBp: 2000 },
    });
    expect(parse({ name: 'Ciment', unit: 'piece', salePrice: '78,50' })).toEqual({ ok: false, issues: [{ code: 'required_missing', params: { field: 'TVA %' } }] });
    expect(parse({ name: 'Ciment', unit: 'piece', vatRate: 20 })).toEqual({ ok: false, issues: [{ code: 'required_missing', params: { field: 'Prix de vente' } }] });
    // BUG-8: the refused rate is shown, with the company's active ones
    expect(parse({ name: 'Ciment', unit: 'piece', salePrice: 10, vatRate: 10 })).toEqual({
      ok: false,
      issues: [{ code: 'invalid_rate', params: { field: 'TVA %', value: '10', reason: 'taux actifs : 20 %' } }],
    });
    expect(parse({ name: 'Ciment', unit: 'piece', salePrice: '1,234', vatRate: 20 })).toMatchObject({ ok: false, issues: [{ code: 'invalid_value', params: { field: 'Prix de vente' } }] });
    expect(parse({ code: 'Cim-35', name: 'Ciment', unit: 'piece' })).toMatchObject({ ok: true, key: 'code:cim-35', record: { code: 'Cim-35' } });
    expect(parse({ code: 1001, name: 'Ciment', unit: 'piece' })).toMatchObject({ ok: true, key: 'code:1001', record: { code: '1001' } });
    expect(parse({ name: null, unit: 'piece' })).toEqual({ ok: false, issues: [{ code: 'required_missing', params: { field: 'Désignation' } }] });
    expect(parse({ name: 'X', unit: null })).toEqual({ ok: false, issues: [{ code: 'required_missing', params: { field: 'Unité' } }] });
    expect(parse({ name: 'X', unit: 'piece', tracksBatches: 'peut-être' })).toMatchObject({ ok: false, issues: [{ code: 'invalid_value', params: { field: 'Suivi par lot' } }] });
    expect(parse({ name: 'X', unit: 'piece', tracksBatches: 'oui', minQty: '2,5', weightGrams: '50 000' })).toMatchObject({
      ok: true,
      record: { tracksBatches: true, minQty: 2.5, weightGrams: 50000 },
    });
    expect(parse({ name: 'X', unit: 'piece', weightGrams: '1,5' })).toMatchObject({ ok: false, issues: [{ code: 'invalid_value', params: { field: 'Poids (g)' } }] });
    // no code and two articles of that name in the ERP -> refused
    expect(parse({ name: 'Vis', unit: 'piece' })).toEqual({ ok: false, issues: [{ code: 'ambiguous_match', params: { count: 2 } }] });
  });

  it('unknown unit: introuvable, or one units.save per accepted missing code, reused across folded spellings', () => {
    // BUG-8: the unit is named and the option that creates it is pointed to
    expect(parse({ name: 'Sable', unit: 'm3' })).toMatchObject({ ok: false, issues: [{ code: 'not_found_ref' }] });
    expect(parse({ name: 'Sable', unit: 'm3' }, { createMissingUnits: false })).toEqual({ ok: false, issues: [{ code: 'not_found_ref', params: { field: 'Unité', value: 'm3', hint: UNIT_HINT } }] });
    expect(importMessage('not_found_ref', { field: 'Unité', value: 'm3', hint: UNIT_HINT })).toBe(
      'Unité introuvable : « m3 » — cochez « Créer les unités manquantes » à l’étape Colonnes, ou créez-la dans Mosaid',
    );
    const l = NO_LOOKUPS();
    const opt = { createMissingUnits: true };
    const lines = [
      { name: 'Sable', unit: 'm3' },
      { name: 'Gravier', unit: 'M3' },
      { name: 'Planche', unit: 'piece' },
      { name: 'Carton', unit: 'carton' },
    ].flatMap((c, i) => {
      const p = parse(c, opt, l);
      return p.ok ? [{ line: i + 2, record: p.record, key: p.key }] : [];
    });
    expect(lines.map((x) => x.record.newUnit)).toEqual(['m3', 'M3', null, 'carton']);
    const unitId = '00000000-0000-4000-8000-0000000000cc';
    expect(itemsTarget.steps(lines[0]!.record, l, opt)[0]).toEqual({ op: 'units.save', input: { code: 'm3' } });
    expect(itemsTarget.steps(lines[3]!.record, l, opt)[0]).toEqual({ op: 'units.save', input: { code: 'carton' } });
    itemsTarget.rememberWrites!(lines[0]!.record, l, [{ id: unitId }, { id: 'item' }]);
    expect(itemsTarget.steps(lines[1]!.record, l, opt)).toEqual([{ op: 'items.save', input: { name: 'Gravier', baseUnitId: unitId } }]);
    l.units.set('carton', [{ id: '00000000-0000-4000-8000-0000000000ce', code: 'carton' }]);
    const again = lines.map((x) => parse({ name: x.record.name, unit: x.record.newUnit ?? 'piece' }, opt, l));
    expect(again[1]).toMatchObject({ ok: true, record: { unitId, newUnit: null } });
    const recs = again.flatMap((p, i) => (p.ok ? [{ line: i + 2, record: p.record, key: p.key }] : []));
    expect(itemsTarget.steps(recs[1]!.record, l, opt)).toEqual([{ op: 'items.save', input: { name: 'Gravier', baseUnitId: unitId } }]);
  });

  it('file: the same code (folded) or the same barcode twice -> the second refused; existing code -> its id', () => {
    const lines = [
      { line: 2, key: 'code:a1', record: { code: 'A1', name: 'a', barcode: '111' } },
      { line: 3, key: 'code:a1', record: { code: 'a1', name: 'b', barcode: null } },
      { line: 4, key: 'code:a2', record: { code: 'A2', name: 'c', barcode: '111' } },
      { line: 5, key: 'name:d', record: { code: null, name: 'd', barcode: null } },
      { line: 6, key: 'code:d1', record: { code: 'D1', name: 'D', barcode: null } },
      { line: 7, key: 'name:a', record: { code: null, name: 'A', barcode: null } },
    ] as never;
    expect(itemsTarget.fileChecks(lines, {})).toEqual([
      { line: 3, issue: { code: 'duplicate_in_file', params: { field: 'Code', firstLine: 2 } } },
      { line: 4, issue: { code: 'duplicate_in_file', params: { field: 'Code-barres', firstLine: 2 } } },
      { line: 6, issue: { code: 'duplicate_in_file', params: { field: 'Désignation', firstLine: 5 } } },
      { line: 7, issue: { code: 'duplicate_in_file', params: { field: 'Désignation', firstLine: 2 } } },
    ]);
    expect(itemsTarget.existing({ code: 'wood', name: 'x' } as never, NO_LOOKUPS())).toBe('00000000-0000-4000-8000-0000000000aa');
    expect(itemsTarget.existing({ code: null, name: 'Vis' } as never, NO_LOOKUPS())).toBeNull();
  });
});

const HEADER = ['Code', 'Désignation', 'Unité', 'Prix de vente', 'TVA %', 'Stock minimum', 'Suivi par lot', 'Poids (g)', 'Code-barres'];
const MAPPING = { code: 0, name: 1, unit: 2, salePrice: 3, vatRate: 4, minQty: 5, tracksBatches: 6, weightGrams: 7, barcode: 8 };
const LONG = 'L'.repeat(130);
const LINES: (string | number)[][] = [
  ['CIM-35', 'Ciment CPJ 35', 'piece', '78,50', '20', '20', 'non', '50000', '6111234567890'], // 2 ok
  ['', 'Brique rouge 8T', 'PIECE', '', '', '', '', '', ''], // 3 ok, IT-nnnn
  ['LOT-1', 'Colle carrelage', 'piece', '', '', '', 'oui', '', ''], // 4 ok (lot-tracked article allowed)
  ['LONG-1', LONG, 'piece', '', '', '', '', '', ''], // 5 op: name too long
  ['MIN-1', 'Minimum négatif', 'piece', '', '', '-5', '', '', ''], // 6 op: minimum below 0
  ['BAR-2', 'Code-barres pris', 'piece', '', '', '', '', '', '6110000000017'], // 7 op: barcode of BARX
  ['RATE-1', 'Taux inactif', 'piece', '10', '10', '', '', '', ''], // 8 inactive rate
  ['UNIT-1', 'Unité inconnue', 'm3', '', '', '', '', '', ''], // 9 unit unknown
  ['cim-35', 'Ciment doublon', 'piece', '', '', '', '', '', ''], // 10 same code (folded) as line 2
  ['WOOD', 'Planche (déjà là)', 'piece', '', '', '', '', '', ''], // 11 exists
  ['BONLY-1', 'Code de B', 'piece', '', '', '', '', '', ''], // 12 B's code: a new article for A
];
const counts = async () => ({
  items: await h.count('SELECT count(*)::int AS n FROM items'),
  units: await h.count('SELECT count(*)::int AS n FROM units'),
  prices: await h.count('SELECT count(*)::int AS n FROM item_sale_prices'),
  barcodes: await h.count('SELECT count(*)::int AS n FROM item_barcodes'),
  refs: await h.count('SELECT count(*)::int AS n FROM import_refs'),
  audit: await h.count('SELECT count(*)::int AS n FROM audit_log'),
  itNumber: await h.count(`SELECT coalesce(max(substring(code FROM '^IT-([0-9]{1,9})$')::int), 0) AS n FROM items WHERE company_id = $1`, [h.A.companyId]),
});

describe('check and run', () => {
  let jobId = '';
  let hash = '';

  it('dry run writes nothing; each line has the code the form gives', async () => {
    const owner = h.tok(h.A, 'owner');
    jobId = randomUUID();
    const up = await h.upload(owner, jobId, csvFile(HEADER, LINES), 'items');
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    expect(up.body.suggested).toEqual(MAPPING);
    hash = await h.mapJob(owner, jobId, MAPPING, { createMissingUnits: false });
    const before = await counts();
    const end = await h.checkAll(owner, jobId);
    expect(end).toMatchObject({ status: 'checked', done: true, counts: { ok: 4, warning: 1, error: 6 } });
    expect(await counts()).toEqual(before);
    // the form's own answers for the same values
    const form = async (body: object) => (await h.op('items.save', owner, { baseUnitId: catA.piece, ...body })).body.code;
    const codes = {
      long: await form({ code: 'F-LONG', name: LONG }),
      min: await form({ code: 'F-MIN', name: 'F', minQtyBase: -5 }),
      barcode: await form({ code: 'F-BAR', name: 'F', barcodes: [{ code: '6110000000017' }] }),
      rate: await form({ code: 'F-RATE', name: 'F', salePriceCentimes: 1000, saleVatRateBp: 1000 }),
    };
    expect(codes).toEqual({ long: 'invalid_input', min: 'invalid_quantity', barcode: 'code_taken', rate: 'invalid_rate' });
    const rows = await h.rowsOf(owner, jobId);
    expect(rows.rows.map((r) => [r.line, r.status, r.code])).toEqual([
      [2, 'ok', null],
      [3, 'ok', null],
      [4, 'ok', null],
      [5, 'error', codes.long],
      [6, 'error', codes.min],
      [7, 'error', codes.barcode],
      [8, 'error', codes.rate],
      [9, 'error', 'not_found_ref'],
      [10, 'error', 'duplicate_in_file'],
      [11, 'warning', 'exists'],
      [12, 'ok', null],
    ]);
    expect(rows.rows.find((r) => r.line === 9)!.params).toEqual({ field: 'Unité', value: 'm3', hint: UNIT_HINT });
    expect(rows.rows.find((r) => r.line === 10)!.params).toEqual({ field: 'Code', firstLine: 2 });
    expect(await counts()).toEqual(before);
  });

  it('run creates the valid lines with their values; blank code -> the next IT-nnnn', async () => {
    const owner = h.tok(h.A, 'owner');
    const before = await counts();
    const end = await h.runAll(owner, jobId, hash);
    expect(end).toMatchObject({ status: 'done', counts: { created: 4, exists: 1, error: 6 } });
    const after = await counts();
    expect(after.items).toBe(before.items + 4);
    expect(after.itNumber).toBe(before.itNumber + 1);
    const cim = (
      await h.t.asAdmin((q) =>
        q<{ name: string; min: string; weight: number; lot: boolean; price: string; rate: number; barcode: string }>(
          `SELECT i.name, i.min_qty_base::text AS min, i.weight_grams AS weight, i.tracks_batches AS lot,
                  sp.price_centimes::text AS price, sp.vat_rate_bp AS rate, b.code AS barcode
             FROM items i
             JOIN item_sale_prices sp ON sp.company_id = i.company_id AND sp.item_id = i.id
             JOIN item_barcodes b ON b.company_id = i.company_id AND b.item_id = i.id
            WHERE i.company_id = $1 AND i.code = 'CIM-35'`,
          [h.A.companyId],
        ),
      )
    )[0]!;
    expect(cim).toMatchObject({ name: 'Ciment CPJ 35', weight: 50000, lot: false, rate: 2000, barcode: '6111234567890' });
    expect(Number(cim.min)).toBe(20);
    expect(Number(cim.price)).toBeGreaterThan(0);
    const brique = await h.t.asAdmin((q) => q<{ code: string }>(`SELECT code FROM items WHERE company_id = $1 AND name = 'Brique rouge 8T'`, [h.A.companyId]));
    expect(brique[0]!.code).toBe(`IT-${String(after.itNumber).padStart(4, '0')}`);
    expect(await h.count(`SELECT count(*)::int AS n FROM items WHERE company_id = $1 AND code = 'LOT-1' AND tracks_batches`, [h.A.companyId])).toBe(1);
  });

  it('the same file again -> 0 created (already imported); B importing it never matches A', async () => {
    const owner = h.tok(h.A, 'owner');
    const id = randomUUID();
    expect((await h.upload(owner, id, csvFile(HEADER, LINES), 'items')).status).toBe(200);
    const hh = await h.mapJob(owner, id, MAPPING, { createMissingUnits: false });
    await h.checkAll(owner, id);
    const before = await counts();
    const end = await h.runAll(owner, id, hh);
    expect(end.counts).toMatchObject({ already_imported: 5 });
    expect(end.counts.created ?? 0).toBe(0);
    expect((await counts()).items).toBe(before.items);
    // B: its own BONLY-1 exists; A's imported codes are new for B
    const b = h.tok(h.B, 'owner');
    const idB = randomUUID();
    expect((await h.upload(b, idB, csvFile(HEADER, [LINES[0]!, LINES[10]!]), 'items')).status).toBe(200);
    await h.mapJob(b, idB, MAPPING);
    await h.checkAll(b, idB);
    expect((await h.rowsOf(b, idB)).rows.map((r) => [r.status, r.code])).toEqual([
      ['ok', null],
      ['warning', 'exists'],
    ]);
    await h.op('imports.cancel', b, { jobId: idB });
  });
});

describe('rights', () => {
  it('data.import without catalog.edit -> every line forbidden_role, nothing written', async () => {
    const who = h.tok(h.A, 'rh');
    const id = randomUUID();
    expect((await h.upload(who, id, csvFile(['Code', 'Désignation', 'Unité'], [['R-1', 'Sans droit', 'piece'], ['R-2', 'Sans droit 2', 'W2 new unit']]), 'items')).status).toBe(200);
    await h.mapJob(who, id, { code: 0, name: 1, unit: 2 }, { createMissingUnits: true });
    const before = await counts();
    expect((await h.checkAll(who, id)).counts).toEqual({ error: 2 });
    expect((await h.rowsOf(who, id)).rows.map((r) => r.code)).toEqual(['forbidden_role', 'forbidden_role']);
    expect(await counts()).toEqual(before);
    await h.op('imports.cancel', who, { jobId: id });
  });

  it('catalog.edit without sale_prices.view: price columns not offered (targets, template); forced -> 403; without them the lines run', async () => {
    const who = h.tok(h.A, 'magasin');
    const targets = (await h.op('imports.targets', who)).body.data as { key: string; fields: { key: string }[] }[];
    const items = targets.find((x) => x.key === 'items')!;
    expect(items.fields.map((f) => f.key)).toEqual(['code', 'name', 'unit', 'minQty', 'tracksBatches', 'weightGrams', 'weightKg', 'barcode', 'category', 'itemType', 'isStorable']);
    const tpl = await h.app.inject({ method: 'GET', url: '/v1/imports/templates/items', headers: bearer(who) });
    expect((await parseUpload(tpl.rawPayload, { maxRows: 10 })).headers).not.toContain('Prix de vente');
    const id = randomUUID();
    expect((await h.upload(who, id, csvFile(HEADER, [['MAG-1', 'Article magasin', 'piece', '12', '20', '', '', '', '']]), 'items')).status).toBe(200);
    await h.mapJob(who, id, MAPPING);
    expect(await h.post(`/v1/imports/${id}/check`, who, { fromRow: 0 })).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    const hh = await h.mapJob(who, id, { code: 0, name: 1, unit: 2 }, { createMissingUnits: true });
    expect((await h.checkAll(who, id)).counts).toEqual({ ok: 1 });
    expect((await h.runAll(who, id, hh)).counts).toEqual({ created: 1 });
  });
});

describe('template', () => {
  it('downloads and re-reads with every column auto-mapped', async () => {
    const res = await h.app.inject({ method: 'GET', url: '/v1/imports/templates/items', headers: bearer(h.tok(h.A, 'owner')) });
    expect(res.statusCode).toBe(200);
    const sheet = await parseUpload(res.rawPayload, { maxRows: ITEMS_IMPORT_META.maxRows });
    const s = suggestMapping(ITEMS_IMPORT_META, sheet.headers);
    expect(s.missing).toEqual([]);
    expect(Object.keys(s.suggested).sort()).toEqual(ITEMS_IMPORT_META.fields.map((f) => f.key).sort());
    expect(s.unused).toEqual([]);
    // the example line itself parses (its unit is invented: unknown here, a new unit with the option)
    const cells = Object.fromEntries(ITEMS_IMPORT_META.fields.map((f) => [f.key, sheet.rows[0]![s.suggested[f.key]!] ?? null]));
    expect(itemsTarget.parseRow(cells, { ...NO_LOOKUPS(), units: new Map() }, { createMissingUnits: true })).toMatchObject({ ok: true, record: { code: 'CIM-35', newUnit: 'sac' } });
  });
});

// 'Créer les unités manquantes' through the API: each accepted missing unit is made once.
describe('create missing units', () => {
  it('two lines needing the same new unit (m3 / M3): one unit made, both created; dry run writes nothing; the next file needs none', async () => {
    const owner = h.tok(h.A, 'owner');
    const id = randomUUID();
    const file = csvFile(['Code', 'Désignation', 'Unité'], [['M3-1', 'Sable fin', 'm3'], ['M3-2', 'Gravier', 'M3']]);
    expect((await h.upload(owner, id, file, 'items')).status).toBe(200);
    const hh = await h.mapJob(owner, id, { code: 0, name: 1, unit: 2 }, { createMissingUnits: true });
    const before = await counts();
    expect((await h.checkAll(owner, id)).counts).toEqual({ ok: 2 });
    expect(await counts()).toEqual(before);
    expect((await h.runAll(owner, id, hh)).counts).toEqual({ created: 2 });
    expect(await h.count(`SELECT count(*)::int AS n FROM units WHERE company_id = $1 AND lower(code) = 'm3'`, [h.A.companyId])).toBe(1);
    const unit = await h.t.asAdmin((q) => q<{ n: number }>(`SELECT count(DISTINCT i.base_unit_id)::int AS n FROM items i JOIN units u ON u.id = i.base_unit_id WHERE i.company_id = $1 AND i.code IN ('M3-1', 'M3-2') AND u.code = 'm3'`, [h.A.companyId]));
    expect(unit[0]!.n).toBe(1);
    // without the option, a still-unknown unit is introuvable and nothing is made
    const id2 = randomUUID();
    expect((await h.upload(owner, id2, csvFile(['Code', 'Désignation', 'Unité'], [['BD-1', 'Clous', 'bidon']]), 'items')).status).toBe(200);
    await h.mapJob(owner, id2, { code: 0, name: 1, unit: 2 }, { createMissingUnits: false });
    const b2 = await counts();
    expect((await h.checkAll(owner, id2)).counts).toEqual({ error: 1 });
    expect(await counts()).toEqual(b2);
    await h.op('imports.cancel', owner, { jobId: id2 });
  });
});

describe('Wave 2 synthetic Odoo products', () => {
  it('names the refused barcode column with an existing unit and with a new unit', async () => {
    const owner = h.tok(h.B, 'owner');
    const id = randomUUID();
    const headers = ['Code', 'Nom', 'Unités', 'Code-barres'];
    const file = csvFile(headers, [
      ['W2B-1', 'W2 barcode one', 'piece', '1'.repeat(65)],
      ['W2B-2', 'W2 barcode two', 'W2 barcode unit', '2'.repeat(65)],
    ]);
    const up = await h.upload(owner, id, file, 'items');
    await h.mapJob(owner, id, up.body.suggested, { createMissingUnits: true });
    expect((await h.checkAll(owner, id)).counts).toEqual({ error: 2 });
    for (const row of (await h.rowsOf(owner, id)).rows) {
      expect(row).toMatchObject({ code: 'invalid_input', params: { field: 'Code-barres' } });
    }
    await h.op('imports.cancel', owner, { jobId: id });
  });

  it('a name exceeding the replay-key limit refuses one row and the next check resumes', async () => {
    const owner = h.tok(h.B, 'owner');
    const id = randomUUID();
    const rows = Array.from({ length: 102 }, (_, i) => [i === 100 ? 'x'.repeat(240) : 'A'.repeat(121), 'piece']);
    rows[101] = ['W2 tail', 'piece'];
    expect((await h.upload(owner, id, csvFile(['Nom', 'Unité'], rows), 'items')).status).toBe(200);
    await h.mapJob(owner, id, { name: 0, unit: 1 });
    const check = (fromRow: number) => h.post(`/v1/imports/${id}/check`, owner, { fromRow });
    expect((await check(0)).body.nextRow).toBe(100);
    const resumed = await check(100);
    expect(resumed.status, JSON.stringify(resumed.body)).toBe(200);
    expect(resumed.body).toMatchObject({ done: true, counts: { ok: 1, error: 101 } });
    expect((await h.rowsOf(owner, id)).rows[100]).toMatchObject({ code: 'invalid_input', params: { field: 'Désignation', max: 120, length: 240 } });
    await h.op('imports.cancel', owner, { jobId: id });
  });

  it('checks and imports a generated 13,056-row workbook with a retry at cursor 3,600', async () => {
    const owner = h.tok(h.B, 'owner');
    const id = randomUUID();
    expect((await h.op('items.save', owner, { code: 'IT-999999999', name: 'Borne catalogue', baseUnitId: catB.piece })).status).toBe(200);
    const rows = Array.from({ length: 13_056 }, (_, i) => [`Volume test ${i}`, 'piece']);
    rows[3600] = ['x'.repeat(240), 'piece'];
    rows[4968] = ['x'.repeat(2030), 'piece'];
    rows[12_500] = [...rows[5]!];
    const workbook = xlsxFile({ sheets: [{ name: 'Catalogue', rows: [['Nom', 'Unité de mesure'], ...rows] }] });
    const upload = await h.upload(owner, id, workbook, 'items', 'generated-volume.xlsx');
    expect(upload.status, JSON.stringify(upload.body.code)).toBe(200);
    const hash = await h.mapJob(owner, id, upload.body.suggested);
    let fromRow = 0;
    while (fromRow < rows.length) {
      const url = `/v1/imports/${id}/check`;
      const r = await h.post(url, owner, { fromRow });
      expect(r.status, `cursor ${fromRow}: ${r.body.code ?? ''}`).toBe(200);
      if (fromRow === 3600) expect((await h.post(url, owner, { fromRow })).body).toMatchObject({ replay: true, nextRow: r.body.nextRow });
      expect(r.body.nextRow).toBeGreaterThan(fromRow);
      fromRow = r.body.nextRow;
      if (r.body.done) expect(r.body.counts).toEqual({ ok: 13_053, error: 3 });
    }
    const page = await h.op('imports.rows', owner, { jobId: id, offset: 13055, limit: 1 });
    expect(page.body.data).toMatchObject({ rows: [{ line: 13057, status: 'ok' }] });
    expect((await h.runAll(owner, id, hash)).counts).toEqual({ created: 13_053, error: 3 });
    expect(await h.count("SELECT count(*)::int AS n FROM items WHERE company_id = $1 AND (name, code) IN (('Volume test 0', 'IT-1000000000'), ('Volume test 1', 'IT-1000000001'))", [h.B.companyId])).toBe(2);
    const refused = await h.op('imports.rows', owner, { jobId: id, onlyErrors: true });
    expect(refused.body.data).toMatchObject({ rows: [
      { line: 3602, code: 'invalid_input' }, { line: 4970, code: 'cell_too_long' },
      { line: 12502, code: 'duplicate_in_file', params: { firstLine: 7 } },
    ] });
  }, 600_000);

  it('maps Odoo columns, stores catalog attributes, and imports the same name under distinct codes', async () => {
    const owner = h.tok(h.B, 'owner');
    const id = randomUUID();
    const rows = [
      ['A1', 'Ciment', 'Unités', '12,50', '9,25', 'W2 / Essai', 'Produit stockable'],
      ['W2-B', 'W2 fiche 2', 'Unités', '0', '0', 'W2', 'Service'],
      ['W2-C', 'W2 fiche 3', 'Unités', '', '', '', 'Consommable'],
      ['A2', 'Ciment', 'Unités', '1', '', '', 'Service'],
      ['A1', 'Ciment', 'W2 refused unit', '1', '', '', 'Service'],
    ];
    const file = csvFile(['Référence interne', 'Nom', 'Unités', 'Prix de vente', 'Coût', 'Catégorie de produits', 'Type'], rows);
    const uploaded = await h.upload(owner, id, file, 'items');
    expect(uploaded.body.unused).toEqual([]);
    const hash = await h.mapJob(owner, id, uploaded.body.suggested, { createMissingUnits: true, defaultVatRateBp: 2000 });
    expect((await h.checkAll(owner, id)).counts).toEqual({ ok: 4, error: 1 });
    expect((await h.rowsOf(owner, id)).rows[4]).toMatchObject({ code: 'duplicate_in_file', params: { firstLine: 2 } });
    expect((await h.runAll(owner, id, hash)).counts).toEqual({ created: 4, error: 1 });
    expect(await h.count("SELECT count(*)::int AS n FROM units WHERE company_id = $1 AND code = 'W2 refused unit'", [h.B.companyId])).toBe(0);
    const items = (await h.op('items.list', owner)).body.data as { code: string }[];
    expect(items.find((r) => r.code === 'A2')).toMatchObject({ name: 'Ciment' });
    expect(items.filter((r) => ['A1', 'W2-B', 'W2-C'].includes(r.code))).toMatchObject([
      { code: 'A1', costCentimes: 925, category: 'W2 / Essai', itemType: 'stockable', saleVatRateBp: 2000 },
      { code: 'W2-B', costCentimes: 0, category: 'W2', itemType: 'service', saleVatRateBp: 2000 },
      { code: 'W2-C', costCentimes: null, category: null, itemType: 'consumable', saleVatRateBp: 2000 },
    ]);
  });

  it('a product already in Mosaid with stock, listed as a service tracked by lot: left as it is and said so, the other lines are created (1606)', async () => {
    const owner = h.tok(h.B, 'owner');
    const item = (await h.op('items.save', owner, { code: 'USED-1', name: 'Déjà utilisé', baseUnitId: catB.piece, itemType: 'stockable' })).body.data as { id: string };
    await h.t.asUser({ userId: h.B.userIds.owner, companyId: h.B.companyId }, (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'opening', 3, 300, 'test', NULL)`, [item.id, catB.warehouse]));
    const id = randomUUID();
    const file = csvFile(['Référence interne', 'Nom', 'Unités', 'Type', 'Suivi'], [
      ['USED-1', 'Déjà utilisé', 'piece', 'Service', 'Par lots'],
      ['USED-2', 'Nouveau service', 'piece', 'Service', ''],
    ]);
    const uploaded = await h.upload(owner, id, file, 'items');
    expect(uploaded.body.unused).toEqual([]);
    const hash = await h.mapJob(owner, id, uploaded.body.suggested, {});
    await h.checkAll(owner, id);
    expect((await h.runAll(owner, id, hash)).counts).toEqual({ exists: 1, created: 1 });
    const items = (await h.op('items.list', owner)).body.data as { code: string }[];
    expect(items.find((r) => r.code === 'USED-1')).toMatchObject({ itemType: 'stockable', tracksBatches: false });
    expect(items.find((r) => r.code === 'USED-2')).toMatchObject({ itemType: 'service' });
  });

  it('stores a chosen 0% on blanks and keeps an explicit rate on the next product', async () => {
    const owner = h.tok(h.B, 'owner');
    await h.t.asAdmin((q) => q(`INSERT INTO vat_rates (company_id, rate_bp, label, active) VALUES ($1, 0, '0 %', true)
      ON CONFLICT (company_id, rate_bp) DO UPDATE SET active = true`, [h.B.companyId]));
    const id = randomUUID();
    const file = csvFile(['Code', 'Nom', 'Unités', 'Prix de vente', 'TVA'], [
      ['W2V-1', 'W2 zero without price', 'piece', '', ''],
      ['W2V-2', 'W2 explicit rate', 'piece', '12', '20'],
    ]);
    const uploaded = await h.upload(owner, id, file, 'items');
    const hash = await h.mapJob(owner, id, uploaded.body.suggested, { defaultVatRateBp: 0 });
    expect((await h.checkAll(owner, id)).counts).toEqual({ ok: 2 });
    expect((await h.runAll(owner, id, hash)).counts).toEqual({ created: 2 });
    const items = (await h.op('items.list', owner)).body.data as { code: string }[];
    expect(items.filter((r) => r.code.startsWith('W2V-'))).toMatchObject([
      { code: 'W2V-1', salePriceCentimes: null, saleVatRateBp: 0 },
      { code: 'W2V-2', salePriceCentimes: 1200, saleVatRateBp: 2000 },
    ]);
  });
  it('validates active company VAT for buyers without sales.view and writes the selected rate', async () => {
    await customRole(h.A, 'achats', 'Achats catalogue', ['purchases.view', 'data.import', 'catalog.edit', 'sale_prices.view']);
    const buyer = h.tok(h.A, 'achats');
    await h.t.asAdmin(q => q('UPDATE vat_rates SET active = (rate_bp = 1000) WHERE company_id = $1', [h.A.companyId]));
    const file = csvFile(['Code', 'Nom', 'Unité', 'Prix de vente', 'TVA'], [
      ['ACH-1', 'Article dix', 'piece', '12', ''], ['ACH-2', 'Article vingt', 'piece', '12', '20'],
      ['ACH-3', 'Article zéro', 'piece', '12', '0'],
    ]);
    const id = randomUUID();
    const uploaded = await h.upload(buyer, id, file, 'items');
    const hash = await h.mapJob(buyer, id, uploaded.body.suggested, { defaultVatRateBp: 1000 });
    expect((await h.checkAll(buyer, id)).counts).toEqual({ ok: 1, error: 2 });
    expect((await h.rowsOf(buyer, id)).rows.map(r => r.code)).toEqual([null, 'invalid_rate', 'invalid_rate']);
    expect((await h.runAll(buyer, id, hash)).counts).toEqual({ created: 1, error: 2 });
    const items = (await h.op('items.list', h.tok(h.A, 'owner'))).body.data as { code: string }[];
    expect(items.find(row => row.code === 'ACH-1')).toMatchObject({ saleVatRateBp: 1000 });
  });

});
