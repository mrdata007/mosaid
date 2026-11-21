// Fix round 2026-11-20, builder A (the file and the screen's numbers), through the API with the real
// IMPORT_TARGETS. Invented companies and values only; files built in the test.
//   BUG-1  header under a title: found, said, and the person may choose another line (headerRow=)
//   BUG-2  hidden / empty sheets passed over, the sheets listed, another one read on demand (sheet=)
//   BUG-6  hidden columns left out and named; "I.F." = IF; "Raison sociale" alone = Nom; "Montant TTC"
//   BUG-7  empty lines anywhere skipped without a word; a formula with no saved value said on its column
//   BUG-8  a too-long cell refused with its line and column
import { randomUUID } from 'node:crypto';
import { CUSTOMER_OPEN_ITEMS_IMPORT_META, CUSTOMERS_IMPORT_META, importMessage, isNotImportedHeader, type ImportUploadFileInfo, type ImportUploadAnswer } from '@erp/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { blankLine, footerLines } from '../src/imports/engine.js';
import { suggestMapping } from '../src/imports/jobs.js';
import { parseUpload } from '../src/imports/parse.js';
import { csvFile, startHarness, type Harness } from './fixtures/imports-harness.js';
import { rawZip, sheetXml, xlsxEntries, type FixtureCell } from './fixtures-imports.js';
import { bearer } from './helpers.js';

let h: Harness;
beforeAll(async () => {
  h = await startHarness(['Import Fichiers A', 'Import Fichiers B']);
});
afterAll(async () => {
  await h.close();
});

type Upload = ImportUploadAnswer & ImportUploadFileInfo & { code?: string; params?: Record<string, unknown> };
async function upload(token: string, id: string, body: Buffer, target: string, extra = ''): Promise<{ status: number; body: Upload }> {
  const res = await h.app.inject({
    method: 'POST',
    url: `/v1/imports?id=${id}&target=${target}&name=clients.xlsx${extra}`,
    headers: { ...bearer(token), 'content-type': 'application/octet-stream' },
    payload: body,
  });
  return { status: res.statusCode, body: res.json() as Upload };
}

const inline = (v: string): FixtureCell => ({ raw: `<c r="{ref}" t="inlineStr"><is><t>${v}</t></is></c>` });
function sheet(rows: readonly (readonly (string | number | null | FixtureCell)[])[], hiddenCols: number[] = []): string {
  const cols = hiddenCols.length ? `<cols>${hiddenCols.map((c) => `<col min="${c}" max="${c}" hidden="1"/>`).join('')}</cols>` : '';
  return sheetXml(
    rows.map((r) => r.map((c) => (typeof c === 'string' ? inline(c) : c))),
    [],
  ).replace('<sheetData>', `${cols}<sheetData>`);
}

/**
 * The QA workbook, invented: a hidden first sheet, then "Clients" with a merged title row and an empty row
 * above the header, an "I.F." column, a hidden "Notes internes" column, an "Adresse e-mail" column, an empty
 * line in the middle, a formula with no saved value, an empty line and a total under the data; an empty
 * last sheet.
 */
function qaWorkbook(): Buffer {
  const xml = sheet(
    [
      ['Clients exportés le 20/11/2026'],
      [],
      ['Client', 'N° ICE', 'I.F.', 'Ville', 'Notes internes', 'Adresse e-mail'],
      ['Atlas Bâtiment QA', '001234567000089', '12345678', 'Fès', 'paie en retard', 'contact@atlas.test'],
      ['Sud Matériaux QA', '001234567000189', '', 'Agadir', '', ''],
      [],
      ['Nord Élec QA', '', '', 'Tanger', '', ''],
      [{ raw: '<c r="{ref}" t="str"><f>A4&amp;" SARL"</f></c>' }, '', '', 'Rabat', '', ''],
      [],
      ['Total clients exportés', '', '', '', '', ''],
    ],
    [5],
  ).replace('</sheetData>', '</sheetData><mergeCells count="1"><mergeCell ref="A1:F1"/></mergeCells>');
  const entries = xlsxEntries({
    sheets: [
      { name: 'Archive 2019', xml: sheet([['Ancien', 'Secret'], ['A', 'B']]) },
      { name: 'Clients', xml },
      { name: 'Feuil3', xml: sheet([]) },
    ],
  }).map((e) => (e.name === 'xl/workbook.xml' ? { ...e, data: String(e.data).replace('<sheet name="Archive 2019"', '<sheet name="Archive 2019" state="hidden"') } : e));
  return rawZip(entries);
}

describe('the QA workbook imports cleanly', () => {
  let jobId = '';
  let hash = '';

  it('upload: the right sheet, the header under the title, hidden column named, columns suggested', async () => {
    const owner = h.tok(h.A, 'owner');
    jobId = randomUUID();
    const up = await upload(owner, jobId, qaWorkbook(), 'customers');
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    expect(up.body.sheetName).toBe('Clients');
    expect(up.body.sheets).toEqual([
      { name: 'Archive 2019', hidden: true, empty: false },
      { name: 'Clients', hidden: false, empty: false },
      { name: 'Feuil3', hidden: false, empty: true },
    ]);
    expect(up.body.headerRow).toBe(3);
    expect(up.body.headerChoices.map((c) => c.row)).toEqual([1, 3, 4, 5, 7, 8, 10]);
    expect(up.body.headers).toEqual(['Client', 'N° ICE', 'I.F.', 'Ville', 'Adresse e-mail']);
    expect(up.body.hiddenColumns).toEqual(['Notes internes']);
    expect(up.body.suggested).toEqual({ name: 0, ice: 1, taxId: 2, city: 3 });
    expect(up.body.unused).toEqual(['Adresse e-mail']);
    expect(isNotImportedHeader('Adresse e-mail')).toBe(true);
    expect(up.body.rowCount).toBe(7);
    // the hidden column was never stored
    const stored = await h.t.asAdmin((q) => q<{ cells: unknown[] }>('SELECT cells FROM import_job_rows WHERE job_id = $1 ORDER BY line', [jobId]));
    expect(JSON.stringify(stored)).not.toContain('paie en retard');
  });

  it('test: the empty line in the middle is silent, the formula is said on its column, the total is skipped', async () => {
    const owner = h.tok(h.A, 'owner');
    hash = await h.mapJob(owner, jobId, { name: 0, ice: 1, taxId: 2, city: 3 });
    const end = await h.checkAll(owner, jobId);
    expect(end.counts).toEqual({ ok: 5, warning: 1, error: 1 });
    const rows = await h.rowsOf(owner, jobId);
    expect(rows.rows.map((r) => [r.line, r.status, r.code])).toEqual([
      [4, 'ok', null],
      [5, 'ok', null],
      [6, 'ok', 'blank_line'],
      [7, 'ok', null],
      [8, 'error', 'formula_no_value'],
      [9, 'ok', 'blank_line'],
      [10, 'warning', 'footer_skipped'],
    ]);
    expect(importMessage('formula_no_value', rows.rows[4]!.params as never)).toBe(
      'Nom : la cellule contient une formule sans valeur enregistrée — ouvrez le fichier dans Excel, enregistrez-le, puis envoyez-le à nouveau',
    );
    expect(rows.rows.some((r) => r.code === 'required_missing')).toBe(false);
  });

  it('run: 3 created, nothing for the empty lines and the total; the refused-lines file holds the formula line only', async () => {
    const owner = h.tok(h.A, 'owner');
    const end = await h.runAll(owner, jobId, hash);
    expect(end.counts).toEqual({ created: 3, error: 4 });
    const names = await h.t.asAdmin((q) => q<{ name: string; tax_id: string | null }>(`SELECT name, tax_id FROM customers WHERE company_id = $1 AND name LIKE '% QA' ORDER BY name`, [h.A.companyId]));
    expect(names).toEqual([
      { name: 'Atlas Bâtiment QA', tax_id: '12345678' },
      { name: 'Nord Élec QA', tax_id: null },
      { name: 'Sud Matériaux QA', tax_id: null },
    ]);
    const res = await h.app.inject({ method: 'GET', url: `/v1/imports/${jobId}/report`, headers: bearer(owner) });
    const back = await parseUpload(res.rawPayload, { maxRows: 5000 });
    expect(back.rows.map((r) => r[r.length - 1])).toEqual([expect.stringContaining('ligne 8 : Nom : la cellule contient une formule')]);
    // the formula cell goes back empty, never as our marker
    expect(back.rows[0]![0]).toBeNull();
  });
});

describe('read again: another sheet, another header line', () => {
  it('sheet= reads the hidden sheet; headerRow= takes the title as header', async () => {
    const owner = h.tok(h.B, 'owner');
    const a = await upload(owner, randomUUID(), qaWorkbook(), 'customers', '&sheet=Archive%202019');
    expect(a.status, JSON.stringify(a.body)).toBe(200);
    expect(a.body.sheetName).toBe('Archive 2019');
    expect(a.body.headers).toEqual(['Ancien', 'Secret']);
    const b = await upload(owner, randomUUID(), qaWorkbook(), 'customers', '&headerRow=1');
    expect(b.status, JSON.stringify(b.body)).toBe(200);
    expect(b.body.headerRow).toBe(1);
    expect(b.body.headers[0]).toBe('Clients exportés le 20/11/2026');
  });

  it('a header line past the scanned lines or not a number: invalid_input', async () => {
    const owner = h.tok(h.B, 'owner');
    for (const bad of ['&headerRow=11', '&headerRow=abc', '&headerRow=0', '&sheet=']) {
      const r = await upload(owner, randomUUID(), qaWorkbook(), 'customers', bad);
      expect(r.status, bad).toBe(400);
      expect(r.body.code).toBe('invalid_input');
    }
  });

  it('T23-001: re-picking sheet/header does not consume the 20/day quota, while a 21st distinct file still gets 409 quota_exceeded', async () => {
    const { seedCompany } = await import('../../db/src/seed.js');
    const co = await seedCompany(h.t, 'Import Quota Repick');
    const owner = h.tok(co, 'owner');
    // 19 distinct real uploads today
    for (let i = 1; i <= 19; i++) {
      const id = randomUUID();
      const up = await h.upload(owner, id, csvFile(['Nom'], [[`Client Quota ${i}`]]), 'customers', `c${i}.csv`);
      expect(up.status, `upload ${i}: ${JSON.stringify(up.body)}`).toBe(200);
      await h.op('imports.cancel', owner, { jobId: id });
    }
    // 20th distinct file: multi-sheet workbook
    const wb = qaWorkbook();
    let cur = randomUUID();
    const first = await upload(owner, cur, wb, 'customers');
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    // 21 sheet/header re-picks on that 20th file (same bytes, cancelling previous job each time)
    for (let i = 0; i < 21; i++) {
      const next = randomUUID();
      const extra = i % 2 === 0 ? '&sheet=Archive%202019' : '&headerRow=1';
      const repick = await upload(owner, next, wb, 'customers', extra);
      expect(repick.status, `repick ${i}: ${JSON.stringify(repick.body)}`).toBe(200);
      await h.op('imports.cancel', owner, { jobId: cur });
      cur = next;
    }
    await h.op('imports.cancel', owner, { jobId: cur });
    // 21st distinct file: refused with 409 quota_exceeded, both normally and when spoofing &sheet= / &headerRow=
    const distinct21 = await upload(owner, randomUUID(), csvFile(['Nom'], [['Client 21 Distinct']]), 'customers');
    expect([distinct21.status, distinct21.body.code]).toEqual([409, 'quota_exceeded']);
    const spoofed = await upload(owner, randomUUID(), csvFile(['Nom'], [['Client 21 Spoofed']]), 'customers', '&headerRow=1');
    expect([spoofed.status, spoofed.body.code]).toEqual([409, 'quota_exceeded']);
  });
});

describe('BUG-8 / BUG-7 / BUG-6 details', () => {
  it('a too-long cell: 400 cell_too_long with the line and the column', async () => {
    const owner = h.tok(h.B, 'owner');
    const r = await upload(owner, randomUUID(), csvFile(['Nom', 'Adresse'], [['Atlas', 'x'.repeat(2001)]]), 'customers');
    expect(r.status).toBe(400);
    expect(r.body).toEqual({ code: 'cell_too_long', params: { line: 2, column: 'Adresse', max: 2000 } });
  });

  it('an empty line in a CSV (middle) is silent; a line with only an unmapped cell is too', async () => {
    const owner = h.tok(h.B, 'owner');
    const id = randomUUID();
    const file = csvFile(['Nom', 'Ville', 'Remarque'], [['Vide Un', 'Fès', ''], ['', '', ''], ['', '', 'rien'], ['Vide Deux', 'Rabat', '']]);
    expect((await h.upload(owner, id, file, 'customers', 'vides.csv')).status).toBe(200);
    await h.mapJob(owner, id, { name: 0, city: 1 });
    expect((await h.checkAll(owner, id)).counts).toEqual({ ok: 4 });
    const rows = await h.rowsOf(owner, id);
    expect(rows.rows.map((r) => r.code)).toEqual([null, 'blank_line', 'blank_line', null]);
    expect(blankLine({ name: 0, city: 1 }, [null, '  ', 'x'])).toBe(true);
    expect(blankLine({ name: 0, city: 1 }, [null, 'Fès'])).toBe(false);
  });

  it('header synonyms: "I.F." = IF, "Raison sociale" alone = Nom (beside a Nom it stays Raison sociale); "Montant TTC" is never Reste à payer by itself (S2-2)', () => {
    const perms = new Set(['partners.edit', 'sales.post']);
    expect(suggestMapping(CUSTOMERS_IMPORT_META, ['Raison sociale', 'I.F.', 'R.C', 'Ville'], perms).suggested).toEqual({ name: 0, taxId: 1, tradeRegister: 2, city: 3 });
    expect(suggestMapping(CUSTOMERS_IMPORT_META, ['Nom', 'Raison sociale'], perms).suggested).toEqual({ name: 0, legalName: 1 });
    expect(suggestMapping(CUSTOMERS_IMPORT_META, ['Client', 'Raison sociale'], perms).suggested).toEqual({ name: 0, legalName: 1 });
    const open = suggestMapping(CUSTOMER_OPEN_ITEMS_IMPORT_META, ['N° facture', 'Client', 'Date', 'Montant TTC'], perms);
    expect(open.suggested).toEqual({ reference: 0, partner: 1, date: 2 });
    expect(open.missing).toEqual(['amount']);
  });
});

describe('after builder D (0196): refused cells, pruned columns, footers in mapped columns', () => {
  it('the refused-lines file after a run (employees) shows the CIN as the author typed it', async () => {
    const owner = h.tok(h.A, 'owner');
    const id = randomUUID();
    const LONG = 'N'.repeat(81); // 80 characters at most: refused
    const up = await h.upload(owner, id, csvFile(['Nom', 'Matricule', 'CIN'], [[LONG, 'RF2', 'AB771122'], ['Emp Rapport Un', 'RF1', 'CD441133']]), 'employees', 'employes.csv');
    expect(up.status, JSON.stringify(up.body)).toBe(200);
    const hash = await h.mapJob(owner, id, { displayName: 0, matricule: 1, idNumber: 2 });
    await h.checkAll(owner, id);
    await h.runAll(owner, id, hash);
    const res = await h.app.inject({ method: 'GET', url: `/v1/imports/${id}/report`, headers: bearer(owner) });
    expect(res.statusCode).toBe(200);
    const back = await parseUpload(res.rawPayload, { maxRows: 5000 });
    expect(back.rows.map((r) => r.slice(0, 3))).toEqual([[LONG, 'RF2', 'AB771122']]);
    // the screen's read still masks it
    expect(JSON.stringify(await h.rowsOf(owner, id))).not.toContain('AB771122');
  });

  it('a remap to a column dropped at the first test: 409 import_column_pruned, said in French', async () => {
    const owner = h.tok(h.A, 'owner');
    const id = randomUUID();
    expect((await h.upload(owner, id, csvFile(['Nom', 'Ville', 'Téléphone'], [['Elague Un', 'Fès', '0612345678']]), 'customers', 'elague.csv')).status).toBe(200);
    await h.mapJob(owner, id, { name: 0, city: 1 });
    await h.checkAll(owner, id);
    const r = await h.op('imports.set_mapping', owner, { jobId: id, mapping: { name: 0, city: 1, phone: 2 }, options: {} });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('import_column_pruned');
    expect(importMessage('import_column_pruned')).toBe("cette colonne n'a pas été gardée après le test : renvoyez le fichier pour l'utiliser");
    await h.op('imports.cancel', owner, { jobId: id });
  });

  it('footerLines reads the total label in mapped columns only (the others are dropped after the first test)', () => {
    const head = { mapping: { name: 1, paymentTermsDays: 2 }, rowCount: 3 };
    const rows = [
      { line: 2, cells: ['note', 'Atlas', 30] },
      { line: 3, cells: ['TOTAL', 'Client Total Sud', null] }, // "TOTAL" in an unmapped column: a real line
      { line: 4, cells: [null, 'Sous-total', 30] },
    ];
    expect([...footerLines(CUSTOMERS_IMPORT_META, head, rows)]).toEqual([[4, 'Sous-total']]);
    // the same lines as the run sees them once the unmapped column is gone: same answer
    const pruned = rows.map((r) => ({ ...r, cells: [null, ...r.cells.slice(1)] }));
    expect([...footerLines(CUSTOMERS_IMPORT_META, head, pruned)]).toEqual([[4, 'Sous-total']]);
  });
});
