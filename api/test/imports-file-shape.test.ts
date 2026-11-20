// The file reader's shape fixes (QA fix round): header not on row 1 (BUG-1), several sheets / hidden sheet
// (BUG-2), hidden columns (BUG-6), formula with no saved value (BUG-7), where a too-long cell is (BUG-8).
// Every file is built here, with invented values.
import { CUSTOMERS_IMPORT_META, FORMULA_NO_VALUE, importMessage } from '@erp/contract';
import { describe, expect, it } from 'vitest';
import { ImportFileError, parseUpload, type ParseLimits } from '../src/imports/parse.js';
import { sanitizeXlsx } from '../src/imports/xlsx-safe.js';
import { rawZip, sheetXml, xlsxEntries, xlsxFile, type FixtureCell, type XlsxFixture } from './fixtures-imports.js';

const FIELDS = CUSTOMERS_IMPORT_META.fields.map((f) => ({ key: f.key, aliases: [f.labelFr, ...(f.labelAr ? [f.labelAr] : []), ...f.aliases] }));
const LIMITS: ParseLimits = { maxRows: 5000, headerFields: FIELDS };

const inline = (v: string): FixtureCell => ({ raw: `<c r="{ref}" t="inlineStr"><is><t>${v}</t></is></c>` });
/** A sheet part with inline strings (no shared strings needed) and, when given, hidden columns (1-based). */
function sheetWith(rows: readonly (readonly (string | number | null | FixtureCell)[])[], hiddenCols: number[] = []): string {
  const cells = rows.map((r) => r.map((c) => (typeof c === 'string' ? inline(c) : c)));
  const cols = hiddenCols.length ? `<cols>${hiddenCols.map((c) => `<col min="${c}" max="${c}" width="12" hidden="1" customWidth="1"/>`).join('')}</cols>` : '';
  return sheetXml(cells, []).replace('<sheetData>', `${cols}<sheetData>`);
}
/** An xlsx whose sheets named in `hidden` are hidden in workbook.xml (state="hidden"). */
function workbook(f: XlsxFixture, hidden: string[] = []): Buffer {
  const entries = xlsxEntries(f).map((e) => {
    if (e.name !== 'xl/workbook.xml') return e;
    let xml = String(e.data);
    for (const h of hidden) xml = xml.replace(`<sheet name="${h}"`, `<sheet name="${h}" state="hidden"`);
    return { ...e, data: xml };
  });
  return rawZip(entries);
}

async function refusal(p: Promise<unknown>): Promise<ImportFileError> {
  try {
    await p;
  } catch (e) {
    if (e instanceof ImportFileError) return e;
    throw e;
  }
  throw new Error('expected a refusal');
}

describe('BUG-1 the header line is found under a title', () => {
  it('title row (merged), empty row, then the header: the header is line 3, the data under it', async () => {
    const xml = sheetWith([['Liste des clients exportés'], [], ['Client', 'N° ICE', 'Ville'], ['Atlas Négoce', '001234567000089', 'Fès'], ['Sud Bois', null, 'Agadir']]).replace(
      '</sheetData>',
      '</sheetData><mergeCells count="1"><mergeCell ref="A1:C1"/></mergeCells>',
    );
    const out = await parseUpload(xlsxFile({ sheets: [{ name: 'Clients', xml }] }), LIMITS);
    expect(out.headerRow).toBe(3);
    expect(out.headers).toEqual(['Client', 'N° ICE', 'Ville']);
    expect(out.rows).toEqual([
      ['Atlas Négoce', '001234567000089', 'Fès'],
      ['Sud Bois', null, 'Agadir'],
    ]);
    // the lines the person may take instead: the non-empty ones of the first 10
    expect(out.headerChoices.map((c) => c.row)).toEqual([1, 3, 4, 5]);
    expect(out.headerChoices[0]!.text).toBe('Liste des clients exportés');
  });

  it('the person chooses the line: that line is the header', async () => {
    const xml = sheetWith([['Liste des clients'], ['Client', 'Ville'], ['Atlas', 'Fès']]);
    const f = xlsxFile({ sheets: [{ name: 'S', xml }] });
    const out = await parseUpload(f, { ...LIMITS, headerRow: 1 });
    expect(out.headerRow).toBe(1);
    expect(out.headers).toEqual(['Liste des clients', '']);
    // a chosen line that is empty or past the file: found as usual
    expect((await parseUpload(f, { ...LIMITS, headerRow: 9 })).headerRow).toBe(2);
  });

  it('no line names a field: the first line not empty (as before)', async () => {
    const xml = sheetWith([[], ['Colonne 1', 'Colonne 2'], ['a', 'b']]);
    const out = await parseUpload(xlsxFile({ sheets: [{ name: 'S', xml }] }), LIMITS);
    expect(out.headerRow).toBe(2);
    expect(out.headers).toEqual(['Colonne 1', 'Colonne 2']);
  });

  it('a CSV with a title line', async () => {
    const out = await parseUpload(Buffer.from('Export du 20/11/2026;;\n;;\nNom;ICE;Ville\nAtlas;001234567000089;Fès\n'), LIMITS);
    expect(out.headerRow).toBe(3);
    expect(out.headers).toEqual(['Nom', 'ICE', 'Ville']);
    expect(out.rows).toEqual([['Atlas', '001234567000089', 'Fès']]);
  });
});

describe('BUG-2 several sheets', () => {
  const sheets = [
    { name: 'Archive 2019', xml: sheetWith([['Ancien', 'Secret'], ['A', 'B']]) },
    { name: 'Vide', xml: sheetWith([]) },
    { name: 'Fournisseurs', xml: sheetWith([['Fournisseur', 'Ville'], ['Sud Matériaux', 'Agadir']]) },
  ];

  it('a hidden first sheet and an empty one are passed over; every sheet is listed', async () => {
    const out = await parseUpload(workbook({ sheets }, ['Archive 2019']), LIMITS);
    expect(out.sheetName).toBe('Fournisseurs');
    expect(out.rows).toEqual([['Sud Matériaux', 'Agadir']]);
    expect(out.sheets).toEqual([
      { name: 'Archive 2019', hidden: true, empty: false },
      { name: 'Vide', hidden: false, empty: true },
      { name: 'Fournisseurs', hidden: false, empty: false },
    ]);
  });

  it('the person may still read the hidden sheet by name', async () => {
    const out = await parseUpload(workbook({ sheets }, ['Archive 2019']), { ...LIMITS, preferSheet: 'Archive 2019' });
    expect(out.sheetName).toBe('Archive 2019');
    expect(out.headers).toEqual(['Ancien', 'Secret']);
  });

  it('veryHidden counts as hidden; the gate still checks the sheet it reads', () => {
    const entries = xlsxEntries({ sheets }).map((e) => (e.name === 'xl/workbook.xml' ? { ...e, data: String(e.data).replace('<sheet name="Archive 2019"', '<sheet name="Archive 2019" state="veryHidden"') } : e));
    const clean = sanitizeXlsx(rawZip(entries), { maxRows: 10 });
    expect(clean.sheetName).toBe('Fournisseurs');
    expect(clean.sheets[0]).toEqual({ name: 'Archive 2019', hidden: true, empty: false });
  });

  it('every sheet hidden or empty: the first visible one (an empty file is said as before)', async () => {
    const e = await refusal(parseUpload(workbook({ sheets: [sheets[0]!, sheets[1]!] }, ['Archive 2019']), LIMITS));
    expect(e.code).toBe('empty_file');
  });
});

describe('BUG-6 hidden columns', () => {
  it('left out of the file, named for the screen; an empty hidden column is not named', async () => {
    const xml = sheetWith(
      [
        ['Client', 'Ville', 'Notes internes', 'Téléphone', null],
        ['Atlas', 'Fès', 'mauvais payeur', '0612345678', null],
      ],
      [3, 5],
    );
    const out = await parseUpload(xlsxFile({ sheets: [{ name: 'S', xml }] }), LIMITS);
    expect(out.headers).toEqual(['Client', 'Ville', 'Téléphone']);
    expect(out.rows).toEqual([['Atlas', 'Fès', '0612345678']]);
    expect(out.hiddenColumns).toEqual(['Notes internes']);
    expect(importMessage('hidden_column_ignored', { column: out.hiddenColumns[0]! })).toContain('Notes internes');
  });
});

describe('BUG-7 formula with no saved value', () => {
  it('marked in its cell; a formula whose saved result is empty is not', async () => {
    const xml = sheetWith([
      ['Client', 'Ville'],
      [{ raw: '<c r="{ref}" t="str"><f>"Atlas"&amp;" SARL"</f></c>' }, 'Fès'],
      ['Sud', { raw: '<c r="{ref}" t="str"><f>""</f><v></v></c>' }],
      ['Nord', { raw: '<c r="{ref}"><f t="shared" si="0"/></c>' }],
    ]);
    const out = await parseUpload(xlsxFile({ sheets: [{ name: 'S', xml }] }), LIMITS);
    expect(out.rows).toEqual([
      [FORMULA_NO_VALUE, 'Fès'],
      ['Sud', null],
      ['Nord', FORMULA_NO_VALUE],
    ]);
  });

  it('a sheet with thousands of unclosed cells is scanned in one pass (no backtracking)', () => {
    const cells = Array.from({ length: 20_000 }, (_, i) => `<c r="A${(i % 4000) + 1}"><f>1</f>`).join('');
    const xml = sheetXml([], []).replace('<sheetData></sheetData>', `<sheetData>${cells}</sheetData>`);
    const t0 = Date.now();
    const clean = sanitizeXlsx(xlsxFile({ sheets: [{ name: 'S', xml }] }), { maxRows: 5000 });
    expect(Date.now() - t0).toBeLessThan(3000);
    expect(clean.formulaCells.length).toBe(10_000); // capped
  });
});

describe('BUG-8 a too-long cell says where', () => {
  it('xlsx: line and column header', async () => {
    const xml = sheetWith([['Titre'], ['Client', 'Adresse'], ['Atlas', 'Fès'], ['Sud', 'x'.repeat(2001)]]);
    const e = await refusal(parseUpload(xlsxFile({ sheets: [{ name: 'S', xml }] }), LIMITS));
    expect(e.code).toBe('cell_too_long');
    expect(e.params).toEqual({ line: 4, column: 'Adresse', max: 2000 });
    expect(importMessage('cell_too_long', e.params)).toBe('cellule trop longue ligne 4, colonne « Adresse » (2000 caractères au plus)');
  });

  it('CSV: a column with no header is named by its letter', async () => {
    const e = await refusal(parseUpload(Buffer.from(`Nom;\nAtlas;${'y'.repeat(2001)}\n`), LIMITS));
    expect(e.params).toEqual({ line: 2, column: 'B', max: 2000 });
  });
});
