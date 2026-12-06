// Calculateur de devis, phase 2c: supplier price-list import through the EXISTING Excel / CSV importer (target
// calc_price_list: upload, sheet pick, column mapping, test with a message per line, PIN-guarded run) into the company's own
// dated lists « Liste <fournisseur> <date> », then the lists as switchable libraries of a calculation and the line picker.
// Invented companies and values only.
//   mapping            aliases map the usual headers; a file with unknown headers is mapped by hand; an xlsx on its second sheet
//   bad rows           each refused line says why (preview), the preview writes nothing, valid lines still import (partial)
//   re-import          same supplier + day: rows matched by reference (created / updated / exists), same file again already_imported,
//                      A -> B -> A on one row; another day = a new list, old lists kept
//   rights             data.import without calc.price, calc.price without data.import, calc.use sees no list, another company, AI channel
//   library switch     one list per calculation, independent between calculations, no revision bump, refused once decided
//   line picker        a row becomes the unit cost of a line of the same unit (snapshot), unit mismatch refused, stale revision refused
import { randomUUID } from 'node:crypto';
import type { CalcEstimate, ImportUploadAnswer } from '@erp/contract';
import { CALC_PRICE_LIST_IMPORT_META, priceListRefKey } from '@erp/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { csvFile, setPermission, startHarness, type Harness } from './fixtures/imports-harness.js';
import { rawZip, xlsxEntries } from './fixtures-imports.js';
import { lineToPatch, makeCalcClient, type CalcClient } from './calc-helpers.js';
import { bearer } from './helpers.js';
import { expectNoMoney } from './helpers/no-money.js';

let h: Harness;
let c: CalcClient;
// a third company for the mapping tests (a company may start 20 imports a day: the importer's own quota)
let C: SeededCompany;
const T = 'calc_price_list';
const HEAD = ['Réf', 'Désignation', 'Unité', 'Prix HT', 'TVA', 'Fournisseur', 'Date'];
const OPTS = { supplier: 'Sotrafer', listDate: '2026-12-05', sourceFile: 'sotrafer-dec.csv' };

beforeAll(async () => {
  h = await startHarness(['Charpente Listes A', 'Charpente Listes B']);
  // A's métreur: calc.use only (the production template role); A's ventes role: data.import but no calc code
  await setPermission(h, h.A, 'production', 'calc.use', true);
  await setPermission(h, h.A, 'ventes', 'data.import', true);
  C = await seedCompany(h.t, 'Charpente Listes C');
  c = makeCalcClient(h.app);
}, 600_000);
afterAll(async () => {
  await h.close();
});

type Up = ImportUploadAnswer & { code?: string };
async function prepare(token: string, body: Buffer, options: object = OPTS, name = 'liste.csv'): Promise<{ id: string; hash: string; up: Up }> {
  const id = randomUUID();
  const r = await h.upload(token, id, body, T, name);
  expect(r.status, JSON.stringify(r.body)).toBe(200);
  const hash = await h.mapJob(token, id, r.body.suggested, options);
  return { id, hash, up: r.body };
}
/** Upload, test, run: the run's answer. */
async function importFile(token: string, body: Buffer, options: object = OPTS) {
  const j = await prepare(token, body, options);
  await h.checkAll(token, j.id);
  return { ...(await h.runAll(token, j.id, j.hash)), jobId: j.id };
}

interface ListRow { id: string; name: string; supplier: string; listDate: string; sourceFile: string | null; rows: number; selected: boolean }
interface PlRow { id: string; ref: string | null; refKey: string; designation: string; unit: string | null; unitCostCentimes: number; vatRateBp: number | null; supplier: string | null; priceDate: string | null; version: number }
const owner = () => h.tok(h.A, 'owner');
const lists = (token = owner(), estimateId: string | null = null) => h.op('calc.price_lists', token, { estimateId }).then((r) => r.body.data as ListRow[]);
const rowsOf = async (listId: string, search = '', token = owner()) => (await h.op('calc.price_list_rows', token, { listId, search, limit: 100 })).body.data as PlRow[];
const countLists = () => h.count('SELECT count(*) AS n FROM calc_price_lists WHERE company_id = $1', [h.A.companyId]);
const countRows = () => h.count('SELECT count(*) AS n FROM calc_price_list_rows WHERE company_id = $1', [h.A.companyId]);
const listOf = async (supplier: string, date: string) => (await lists()).find((l) => l.supplier === supplier && l.listDate === date)!;
const listOfIn = async (token: string, supplier: string, date: string) => (await lists(token)).find((l) => l.supplier === supplier && l.listDate === date)!;
const codes = async (jobId: string) => (await h.rowsOf(owner(), jobId)).rows.map((r) => r.code);

describe('the row identity', () => {
  it('the reference without case / accents / spaces, else the designation (marked, so it never meets a reference)', () => {
    expect(priceListRefKey(' IPE  200 ', 'x')).toBe('ipe 200');
    expect(priceListRefKey('Ré-f', 'x')).toBe('re-f');
    expect(priceListRefKey(null, 'Boulon  Ø8')).toBe('~boulon ø8');
    expect(priceListRefKey('', 'IPE 200')).toBe('~ipe 200');
    expect(priceListRefKey(null, 'a'.repeat(200)).length).toBe(80);
  });
});

describe('column mapping', () => {
  it('the usual headers map by themselves (réf, désignation, unité, prix HT, TVA, fournisseur, date)', async () => {
    const r = await h.upload(h.tok(C, 'owner'), randomUUID(), csvFile(HEAD, [['IPE200', 'Profilé IPE 200', 'kg', '10,40', 20, '', '']]), T);
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.missing).toEqual([]);
    expect(r.body.suggested).toEqual({ reference: 0, designation: 1, unit: 2, unitPrice: 3, vatRate: 4, supplier: 5, priceDate: 6 });
    expect(Object.keys(r.body.suggested).sort()).toEqual(CALC_PRICE_LIST_IMPORT_META.fields.map((f) => f.key).sort());
  });

  it('other spellings of the headers map too (Libellé, U, Tarif, Taux TVA, Mise à jour); the price and the designation are required', async () => {
    const r = await h.upload(h.tok(C, 'owner'), randomUUID(), csvFile(['Code', 'Libellé', 'U', 'Tarif HT', 'Taux TVA', 'Mise à jour'], [['A1', 'Boulon', 'u', '1,2', 20, '2026-12-01']]), T);
    expect(r.body.suggested).toMatchObject({ reference: 0, designation: 1, unit: 2, unitPrice: 3, vatRate: 4, priceDate: 5 });
    const bare = await h.upload(h.tok(C, 'owner'), randomUUID(), csvFile(['Truc', 'Machin'], [['a', 'b']]), T);
    expect(bare.body.missing.sort()).toEqual(['designation', 'unitPrice']);
  });

  it('a file whose headers say nothing is mapped by hand (set_mapping), and the options are required', async () => {
    const owner0 = h.tok(C, 'owner');
    const id = randomUUID();
    const up = await h.upload(owner0, id, csvFile(['colonne1', 'colonne2', 'colonne3'], [['X1', 'Cornière 40', '12,5']]), T);
    expect(up.body.suggested).toEqual({});
    const hash = await h.mapJob(owner0, id, { reference: 0, designation: 1, unitPrice: 2 }, { ...OPTS, supplier: 'Manuel SARL' });
    const checked = await h.checkAll(owner0, id);
    // no unit column: the line is imported, with a warning (such a price fits only a line with no unit)
    expect(checked.counts).toEqual({ warning: 1 });
    expect((await h.rowsOf(owner0, id)).rows.map((r) => r.code)).toEqual(['unit_missing']);
    await h.runAll(owner0, id, hash);
    const l = await listOfIn(owner0, 'Manuel SARL', '2026-12-05');
    expect((await rowsOf(l.id, '', owner0))[0]).toMatchObject({ ref: 'X1', designation: 'Cornière 40', unit: null, unitCostCentimes: 1250, vatRateBp: null });
    // no supplier in the options: the test refuses (the screen keeps « Tester » locked until it is typed)
    const id2 = randomUUID();
    const up2 = await h.upload(owner0, id2, csvFile(HEAD, [['A', 'B', 'kg', 1, '', '', '']]), T);
    await h.mapJob(owner0, id2, up2.body.suggested, { listDate: '2026-12-05' });
    expect((await h.post(`/v1/imports/${id2}/check`, owner0, { fromRow: 0 })).status).toBe(400);
  });

  it('an Excel file: pick the sheet and the header line, numbers read as typed (decimal prices, no float noise)', async () => {
    const o = h.tok(C, 'owner');
    const wb = rawZip(
      xlsxEntries({
        sheets: [
          { name: 'Couverture', rows: [['Tarifs Metalnor 2026'], ['Document confidentiel']] },
          { name: 'Tarifs', rows: [['Tarifs au 1er décembre'], HEAD, ['TOL10', 'Tôle 10 mm', 'm²', 78.5, 20, '', ''], ['TOL12', 'Tôle 12 mm', 'm²', 94.2, 20, '', '']] },
        ],
      }),
    );
    const id = randomUUID();
    const first = await h.app.inject({ method: 'POST', url: `/v1/imports?id=${id}&target=${T}&name=metalnor.xlsx`, headers: { ...bearer(o), 'content-type': 'application/octet-stream' }, payload: wb });
    expect(first.statusCode, first.body).toBe(200);
    const re = await h.app.inject({ method: 'POST', url: `/v1/imports?id=${id}&target=${T}&name=metalnor.xlsx&repick=1&sheet=Tarifs&headerRow=2`, headers: { ...bearer(o), 'content-type': 'application/octet-stream' }, payload: wb });
    const up = re.json() as Up & { sheetName: string; headerRow: number };
    expect([re.statusCode, up.sheetName, up.headerRow, up.rowCount]).toEqual([200, 'Tarifs', 2, 2]);
    expect(up.suggested).toMatchObject({ reference: 0, designation: 1, unit: 2, unitPrice: 3, vatRate: 4 });
    const hash = await h.mapJob(o, id, up.suggested, { supplier: 'Metalnor', listDate: '2026-12-01', sourceFile: 'metalnor.xlsx' });
    expect((await h.checkAll(o, id)).counts).toEqual({ ok: 2 });
    expect((await h.runAll(o, id, hash)).counts).toEqual({ created: 2 });
    const l = await listOfIn(o, 'Metalnor', '2026-12-01');
    expect(l).toMatchObject({ name: 'Liste Metalnor 2026-12-01', sourceFile: 'metalnor.xlsx', rows: 2 });
    expect((await rowsOf(l.id, '', o)).map((r) => [r.ref, r.unitCostCentimes, r.vatRateBp])).toEqual([['TOL10', 7850, 2000], ['TOL12', 9420, 2000]]);
  });
});

describe('the preview: a message per bad row, nothing written by the test', () => {
  it('each refused line says why; the test writes nothing (not even the list); the valid lines import (partial)', async () => {
    const lines = [
      ['IPE200', 'Profilé IPE 200', 'kg', '10,40', 20, '', '2026-12-01'],
      ['HEA100', 'Profilé HEA 100', 'kg', '', 20, '', ''],
      ['IPN80', 'Profilé IPN 80', 'kg', '-3', 20, '', ''],
      ['UPN80', 'Profilé UPN 80', 'kg', '12,5', 150, '', ''],
      ['TOL10', 'Tôle 10 mm', 'm²', 'abc', '', '', ''],
      ['TOL12', 'Tôle 12 mm', 'm²', 55, 20, '', '31/02/2026'],
      ['', '', 'kg', 1, '', '', ''],
      ['IPE200', 'Doublon de la ligne 1', 'kg', 11, '', '', ''],
      ['BOL8', 'Boulon 8', 'u', '0,35', 20, '', ''],
    ];
    const o = owner();
    const before = [await countLists(), await countRows()];
    const j = await prepare(o, csvFile(HEAD, lines));
    const checked = await h.checkAll(o, j.id);
    expect(checked.counts).toEqual({ ok: 2, error: 7 });
    expect(await codes(j.id)).toEqual([null, 'required_missing', 'invalid_amount', 'invalid_value', 'invalid_value', 'invalid_value', 'required_missing', 'duplicate_in_file', null]);
    const detail = (await h.rowsOf(o, j.id)).rows;
    expect(detail[1]!.params).toMatchObject({ field: 'Prix unitaire HT' });
    expect(detail[3]!.params).toMatchObject({ field: 'TVA %', value: '150' });
    expect(detail[7]!.params).toMatchObject({ firstLine: expect.any(Number) });
    expect([await countLists(), await countRows()]).toEqual(before);

    const ran = await h.runAll(o, j.id, j.hash);
    expect(ran.counts).toEqual({ created: 2, error: 7 });
    const l = await listOf('Sotrafer', '2026-12-05');
    expect(l).toMatchObject({ name: 'Liste Sotrafer 2026-12-05', sourceFile: 'sotrafer-dec.csv', rows: 2 });
    expect((await rowsOf(l.id)).map((r) => [r.ref, r.designation, r.unit, r.unitCostCentimes, r.vatRateBp, r.priceDate, r.version])).toEqual([
      ['BOL8', 'Boulon 8', 'u', 35, 2000, null, 1],
      ['IPE200', 'Profilé IPE 200', 'kg', 1040, 2000, '2026-12-01', 1],
    ]);
  });
});

describe('re-import by reference, old lists kept', () => {
  it('same supplier and day: changed price -> updated, same -> exists, new reference -> created; the same file again -> already_imported', async () => {
    const o = owner();
    const l0 = await listOf('Sotrafer', '2026-12-05');
    const file2 = csvFile(HEAD, [
      ['IPE200', 'Profilé IPE 200', 'kg', '10,90', 20, '', '2026-12-01'],
      ['BOL8', 'Boulon 8', 'u', '0,35', 20, '', ''],
      ['ARM12', 'Fer à béton HA 12', 'kg', '9,2', 20, '', ''],
    ]);
    const opts2 = { ...OPTS, sourceFile: 'sotrafer-dec-v2.csv' };
    const j = await prepare(o, file2, opts2);
    expect((await h.checkAll(o, j.id)).counts).toEqual({ ok: 2, warning: 1 });
    expect(await codes(j.id)).toEqual([null, 'exists', null]);
    const info = (await h.rowsOf(o, j.id)).rows.map((r) => (r as { info?: { code: string } | null }).info?.code ?? null);
    expect(info[0]).toBe('will_update');
    // the test changed nothing
    expect((await rowsOf(l0.id)).find((r) => r.ref === 'IPE200')).toMatchObject({ unitCostCentimes: 1040, version: 1 });
    expect((await h.runAll(o, j.id, j.hash)).counts).toEqual({ updated: 1, exists: 1, created: 1 });

    const l1 = await listOf('Sotrafer', '2026-12-05');
    expect(l1.id).toBe(l0.id); // the same list, updated in place
    expect(l1).toMatchObject({ rows: 3, sourceFile: 'sotrafer-dec-v2.csv' });
    const rows = await rowsOf(l1.id);
    expect(rows.find((r) => r.ref === 'IPE200')).toMatchObject({ unitCostCentimes: 1090, version: 2, id: (await rowsOf(l0.id)).find((r) => r.ref === 'IPE200')!.id });
    expect(rows.find((r) => r.ref === 'BOL8')).toMatchObject({ unitCostCentimes: 35, version: 1 });
    expect(rows.find((r) => r.ref === 'ARM12')).toMatchObject({ unitCostCentimes: 920, designation: 'Fer à béton HA 12' });

    // the same file once more: the lines the run changed or made are now "exists" (these figures are in the list, nothing written),
    // the line that already existed was recorded by the run -> already_imported; a third time every line is already_imported
    expect((await importFile(o, file2, opts2)).counts).toEqual({ exists: 2, already_imported: 1 });
    expect((await importFile(o, file2, opts2)).counts).toEqual({ already_imported: 3 });
    expect(await rowsOf(l0.id)).toEqual(rows);
  });

  it('A -> B -> A on one row: each change is an update (version + 1), the same figures a second time are "exists"', async () => {
    const o = owner();
    const l = await listOf('Sotrafer', '2026-12-05');
    const one = (price: string) => csvFile(HEAD, [['ARM12', 'Fer à béton HA 12', 'kg', price, 20, '', '']]);
    expect((await importFile(o, one('9,5'))).counts).toEqual({ updated: 1 });
    expect((await importFile(o, one('9,2'))).counts).toEqual({ updated: 1 });
    expect((await importFile(o, one('9,5'))).counts).toEqual({ updated: 1 });
    const row = (await rowsOf(l.id)).find((r) => r.ref === 'ARM12')!;
    expect(row).toMatchObject({ unitCostCentimes: 950, version: 4 });
    expect((await importFile(o, one('9,5'))).counts).toEqual({ exists: 1 });
    expect((await importFile(o, one('9,5'))).counts).toEqual({ already_imported: 1 });
    expect((await rowsOf(l.id)).find((r) => r.ref === 'ARM12')).toMatchObject({ unitCostCentimes: 950, version: 4 });
    // restore the very first figure for the next tests
    expect((await importFile(o, one('9,2'))).counts).toEqual({ updated: 1 });
  });

  it('a row with no reference is matched by its designation', async () => {
    const o = owner();
    const f = (price: string) => csvFile(HEAD, [['', 'Disque à tronçonner 230', 'u', price, 20, '', '']]);
    const opts = { supplier: 'Quincaillerie Nord', listDate: '2026-12-05', sourceFile: 'quinc.csv' };
    expect((await importFile(o, f('6,5'), opts)).counts).toEqual({ created: 1 });
    expect((await importFile(o, f('7'), opts)).counts).toEqual({ updated: 1 });
    const l = await listOf('Quincaillerie Nord', '2026-12-05');
    expect((await rowsOf(l.id)).map((r) => [r.ref, r.unitCostCentimes, r.version])).toEqual([[null, 700, 2]]);
  });

  it('another day is a new list (the old one is kept as it was); the supplier name is matched without case', async () => {
    const o = owner();
    const old = await listOf('Sotrafer', '2026-12-05');
    const before = await rowsOf(old.id);
    const res = await importFile(o, csvFile(HEAD, [['IPE200', 'Profilé IPE 200', 'kg', '11,50', 20, '', '']]), { supplier: 'SOTRAFER', listDate: '2026-12-20', sourceFile: 'sotrafer-dec-20.csv' });
    expect(res.counts).toEqual({ created: 1 });
    const all = (await lists()).filter((l) => l.supplier.toLowerCase() === 'sotrafer');
    expect(all.map((l) => [l.name, l.rows])).toEqual([['Liste SOTRAFER 2026-12-20', 1], ['Liste Sotrafer 2026-12-05', 3]]);
    expect(await rowsOf(old.id)).toEqual(before);
    // the same supplier typed in another case, same day: the same list
    const same = await importFile(o, csvFile(HEAD, [['IPE200', 'Profilé IPE 200', 'kg', '11,60', 20, '', '']]), { supplier: 'sotrafer', listDate: '2026-12-20', sourceFile: 'sotrafer-dec-20b.csv' });
    expect(same.counts).toEqual({ updated: 1 });
    expect((await lists()).filter((l) => l.supplier.toLowerCase() === 'sotrafer').length).toBe(2);
  });

  it('a file whose lines are all refused leaves no list behind', async () => {
    const o = owner();
    const n = await countLists();
    const res = await importFile(o, csvFile(HEAD, [['A', 'B', 'kg', 'abc', '', '', '']]), { supplier: 'Rien Du Tout', listDate: '2026-12-05', sourceFile: 'x.csv' });
    expect(res.counts).toEqual({ error: 1 });
    expect(await countLists()).toBe(n);
  });
});

describe('rights', () => {
  it('data.import without calc.price: the target is not offered and nothing is written; calc.price without data.import cannot import', async () => {
    const ventes = h.tok(h.A, 'ventes');
    const targets = (await h.op('imports.targets', ventes)).body.data as { key: string }[];
    expect(targets.map((x) => x.key)).not.toContain(T);
    const n = [await countLists(), await countRows()];
    const id = randomUUID();
    // the importer lets him upload and map (each line's own op enforces its own right); the test is refused by the op
    const up = await h.upload(ventes, id, csvFile(HEAD, [['Z1', 'Zinc', 'kg', 3, '', '', '']]), T);
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    await h.mapJob(ventes, id, up.body.suggested, { ...OPTS, supplier: 'Interdit SA' });
    const refused = await h.post(`/v1/imports/${id}/check`, ventes, { fromRow: 0 });
    expect([refused.status, refused.body.code]).toEqual([403, 'forbidden_role']);
    expect([await countLists(), await countRows()]).toEqual(n);

    // calc.price held (and what it requires) but not data.import
    for (const code of ['calc.use', 'calc.price', 'purchase_prices.view', 'sale_prices.view', 'stock_value.view', 'costs.view']) await setPermission(h, h.A, 'achats', code, true);
    const achats = h.tok(h.A, 'achats');
    expect((await h.op('calc.price_lists', achats)).status).toBe(200);
    // the two writes of the importer need data.import too: calc.price alone is refused, straight through the API
    const lst = await listOf('Sotrafer', '2026-12-05');
    expect((await h.op('calc.price_list_ensure', achats, { supplier: 'Direct SA', listDate: '2026-12-05' })).body.code).toBe('forbidden_role');
    expect((await h.op('calc.price_list_upsert_row', achats, { listId: lst.id, ref: 'X', designation: 'Direct', unit: 'kg', unitCostCentimes: 100, vatRateBp: null, supplier: null, priceDate: null })).body.code).toBe('forbidden_role');
    expect(await h.count("SELECT count(*) AS n FROM calc_price_lists WHERE supplier = 'Direct SA'")).toBe(0);
    expect(await h.count("SELECT count(*) AS n FROM calc_price_list_rows WHERE designation = 'Direct'")).toBe(0);
    expect((await h.upload(achats, randomUUID(), csvFile(HEAD, [['Z1', 'Zinc', 'kg', 3, '', '', '']]), T)).status).toBe(403);
  });

  it('calc.use (the métreur) sees no list, no row, no price; nothing can be selected or used by him', async () => {
    const m = h.tok(h.A, 'production');
    const l = await listOf('Sotrafer', '2026-12-05');
    for (const [name, body] of [['calc.price_lists', {}], ['calc.price_list_rows', { listId: l.id }], ['calc.price_list_ensure', { supplier: 'X', listDate: '2026-12-05' }],
      ['calc.price_list_select', { id: randomUUID(), listId: null }]] as const) {
      expect([name, (await h.op(name, m, body)).body.code]).toEqual([name, 'forbidden_role']);
    }
  });

  it("another company sees none of A's lists and cannot read, select or use a row of A", async () => {
    const b = h.tok(h.B, 'owner');
    expect((await h.op('calc.price_lists', b)).body.data).toEqual([]);
    const l = await listOf('Sotrafer', '2026-12-05');
    expect((await h.op('calc.price_list_rows', b, { listId: l.id })).body.code).toBe('not_found');
    const idB = await c.create(b, { templateKey: 'libre', title: 'Calcul B' });
    expect((await h.op('calc.price_list_select', b, { id: idB, listId: l.id })).body.code).toBe('not_found');
    const eB = await c.get(b, idB);
    const row = (await rowsOf(l.id))[0]!;
    expect((await h.op('calc.price_list_use_line', b, { id: idB, revision: eB.revision, lineId: eB.lines[0]!.id, rowId: row.id })).body.code).toBe('not_found');
  });

  it('the AI channel gets nothing, owner included; app_user has no privilege on the tables', async () => {
    const ctx = { userId: h.A.userIds.owner, companyId: h.A.companyId, deviceId: h.A.deviceId };
    const l = await listOf('Sotrafer', '2026-12-05');
    for (const [sql, params] of [['SELECT app.calc_price_lists(NULL)', []], ['SELECT app.calc_price_list_rows($1::uuid, \'\', 10)', [l.id]],
      ["SELECT app.calc_price_list_ensure('Z', '2026-12-05'::date, NULL)", []]] as const) {
      const err = await h.t
        .asUser(ctx, async (q) => {
          await q(`SELECT set_config('app.ai_channel', '1', true)`);
          return q(sql, [...params]);
        })
        .then(() => null, (x: Error) => x.message);
      expect([sql, err]).toEqual([sql, 'forbidden_role']);
    }
    for (const table of ['calc_price_lists', 'calc_price_list_rows', 'calc_price_list_choice']) {
      const err = await h.t.asUser(ctx, (q) => q(`SELECT * FROM ${table}`)).then(() => null, (x: Error) => x.message);
      expect([table, err]).toEqual([table, expect.stringMatching(/permission denied/i)]);
    }
  });

  it('a price never leaves with the document reads: calc.get of a calculation carries no list price', async () => {
    const id = await c.create(owner(), { templateKey: 'libre', title: 'Sans fuite' });
    const e = await c.get(h.tok(h.A, 'production'), id);
    expectNoMoney(e, { amounts: [1090, 1040, '1090', '1040'], text: /pl:/, label: 'calc.get' });
  });
});

describe('switchable libraries: one list per calculation', () => {
  let e1: CalcEstimate;
  let e2: CalcEstimate;
  let dec5: ListRow;
  let dec20: ListRow;
  beforeAll(async () => {
    dec5 = await listOf('Sotrafer', '2026-12-05');
    dec20 = await listOf('SOTRAFER', '2026-12-20');
    e1 = await c.get(owner(), await c.create(owner(), { templateKey: 'libre', title: 'Charpente 1' }));
    e2 = await c.get(owner(), await c.create(owner(), { templateKey: 'libre', title: 'Charpente 2' }));
  });
  const selected = async (e: CalcEstimate) => (await lists(owner(), e.id)).filter((l) => l.selected).map((l) => l.name);

  it('none at first; each calculation keeps its own choice; switching one does not move the other', async () => {
    expect(await selected(e1)).toEqual([]);
    expect((await h.op('calc.price_list_select', owner(), { id: e1.id, listId: dec5.id })).body.data).toEqual({ ok: true });
    expect((await h.op('calc.price_list_select', owner(), { id: e2.id, listId: dec20.id })).status).toBe(200);
    expect(await selected(e1)).toEqual(['Liste Sotrafer 2026-12-05']);
    expect(await selected(e2)).toEqual(['Liste SOTRAFER 2026-12-20']);
    await h.op('calc.price_list_select', owner(), { id: e1.id, listId: dec20.id });
    expect(await selected(e1)).toEqual(['Liste SOTRAFER 2026-12-20']);
    expect(await selected(e2)).toEqual(['Liste SOTRAFER 2026-12-20']);
    await h.op('calc.price_list_select', owner(), { id: e1.id, listId: null });
    expect(await selected(e1)).toEqual([]);
    expect(await selected(e2)).toEqual(['Liste SOTRAFER 2026-12-20']);
    // without a calculation no list is "selected"
    expect((await lists()).some((l) => l.selected)).toBe(false);
  });

  it('a choice is a preference: the revision does not move; an unknown list or calculation is not_found; a decided calculation refuses', async () => {
    const before = (await c.get(owner(), e1.id)).revision;
    await h.op('calc.price_list_select', owner(), { id: e1.id, listId: dec5.id });
    expect((await c.get(owner(), e1.id)).revision).toBe(before);
    expect((await h.op('calc.price_list_select', owner(), { id: e1.id, listId: randomUUID() })).body.code).toBe('not_found');
    expect((await h.op('calc.price_list_select', owner(), { id: randomUUID(), listId: dec5.id })).body.code).toBe('not_found');
    const dead = await c.get(owner(), await c.create(owner(), { templateKey: 'libre', title: 'À jeter' }));
    await h.op('calc.abandon', owner(), { id: dead.id, revision: dead.revision });
    expect((await h.op('calc.price_list_select', owner(), { id: dead.id, listId: dec5.id })).body.code).toBe('already_decided');
  });

  it('the picker reads the rows of the list: search on designation or reference, any case', async () => {
    expect((await rowsOf(dec5.id, 'profil')).map((r) => r.ref)).toEqual(['IPE200']);
    expect((await rowsOf(dec5.id, 'arm12')).map((r) => r.designation)).toEqual(['Fer à béton HA 12']);
    expect((await rowsOf(dec5.id, '%')).length).toBe(0);
    expect((await rowsOf(dec5.id)).length).toBe(3);
    expect((await h.op('calc.price_list_rows', owner(), { listId: dec5.id, limit: 0 })).status).toBe(400);
  });

  it("one tap puts a row's price on a line of the same unit (a dated snapshot that later re-imports do not move); a different unit or a stale revision is refused", async () => {
    let e = await c.get(owner(), e1.id);
    // line 1 « Fourniture » in kg; line 2 « Main-d'œuvre » in h
    await c.save(owner(), e, { lines: { upsert: [{ ...lineToPatch(e.lines[0]!), unit: 'kg' }], remove: [] } });
    e = await c.get(owner(), e1.id);
    const ipe = (await rowsOf(dec5.id, 'ipe200'))[0]!;
    const stale = e.revision;
    const used = await h.op('calc.price_list_use_line', owner(), { id: e.id, revision: e.revision, lineId: e.lines[0]!.id, rowId: ipe.id });
    expect(used.status, JSON.stringify(used.body)).toBe(200);
    e = await c.get(owner(), e1.id);
    expect(e.revision).toBe(stale + 1);
    expect(e.lines[0]).toMatchObject({ unitCostCentimes: 1090, costBasis: 1, costSource: 'library', costSourceRef: `pl:${ipe.id}:v${ipe.version}` });
    expect(e.lines[0]!.costSourceAt).toBeTruthy();

    // the list changes later: the line keeps the price it took
    await importFile(owner(), csvFile(HEAD, [['IPE200', 'Profilé IPE 200', 'kg', '12,00', 20, '', '2026-12-01']]));
    expect((await rowsOf(dec5.id, 'ipe200'))[0]!.unitCostCentimes).toBe(1200);
    expect((await c.get(owner(), e1.id)).lines[0]!.unitCostCentimes).toBe(1090);

    // another unit: refused, nothing changes; a stale revision: refused
    const hours = e.lines[1]!;
    expect((await h.op('calc.price_list_use_line', owner(), { id: e.id, revision: e.revision, lineId: hours.id, rowId: ipe.id })).body.code).toBe('invalid_event');
    expect((await h.op('calc.price_list_use_line', owner(), { id: e.id, revision: stale, lineId: e.lines[0]!.id, rowId: ipe.id })).body.code).toBe('stale');
    expect((await c.get(owner(), e1.id)).lines[1]!.unitCostCentimes).toBeNull();
    // a row with no unit fits only a line with no unit (no silent conversion): refused on a line in hours, accepted once the line has no unit
    const none = (await rowsOf((await listOf('Quincaillerie Nord', '2026-12-05')).id))[0]!;
    expect(none.unit).toBe('u');
    const noUnit = await importFile(owner(), csvFile(HEAD, [['MO1', 'Heure de pose', '', '150', '', '', '']]), { supplier: 'Pose SARL', listDate: '2026-12-05', sourceFile: 'pose.csv' });
    expect(noUnit.counts).toEqual({ created: 1 });
    const mo = (await rowsOf((await listOf('Pose SARL', '2026-12-05')).id))[0]!;
    expect((await h.op('calc.price_list_use_line', owner(), { id: e.id, revision: e.revision, lineId: hours.id, rowId: mo.id })).body.code).toBe('invalid_event');
    expect((await h.op('calc.price_list_use_line', owner(), { id: e.id, revision: e.revision, lineId: e.lines[0]!.id, rowId: mo.id })).body.code).toBe('invalid_event');
    await c.save(owner(), e, { lines: { upsert: [{ ...lineToPatch(hours), unit: null }], remove: [] } });
    e = await c.get(owner(), e1.id);
    expect((await h.op('calc.price_list_use_line', owner(), { id: e.id, revision: e.revision, lineId: hours.id, rowId: mo.id })).status).toBe(200);
    expect((await c.get(owner(), e1.id)).lines[1]).toMatchObject({ unitCostCentimes: 15000, costSource: 'library' });
  });

  it('the picker offers a row only through calc.price: the métreur cannot use one', async () => {
    const e = await c.get(owner(), e1.id);
    const ipe = (await rowsOf(dec5.id, 'ipe200'))[0]!;
    expect((await h.op('calc.price_list_use_line', h.tok(h.A, 'production'), { id: e.id, revision: e.revision, lineId: e.lines[0]!.id, rowId: ipe.id })).body.code).toBe('forbidden_role');
  });
});
