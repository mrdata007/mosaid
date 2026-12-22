// Uploaded import files (plan D3 / §7 "Malicious and wrong files"): every fixture is built here.
import { deflateRawSync } from 'node:zlib';
import { FORMULA_NO_VALUE } from '@erp/contract';
import { afterEach, describe, expect, it } from 'vitest';
import { ImportFileError, parseUpload, parserStats, stopParserThread, type ParsedSheet } from '../src/imports/parse.js';
import { sanitizeXlsx, writeStoredZip } from '../src/imports/xlsx-safe.js';
import { readSafeCell, safeCell, writeXlsx } from '../src/imports/xlsx-write.js';
import { oleFile, rawZip, sheetXml, xlsxEntries, xlsxFile } from './fixtures-imports.js';

const LIMITS = { maxRows: 5000 };

async function refusal(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    if (e instanceof ImportFileError) return e.code;
    throw e;
  }
  throw new Error('expected a refusal');
}

const parse = (b: Buffer, limits: { maxRows: number; preferSheet?: string; ownFiles?: boolean } = LIMITS): Promise<ParsedSheet> => parseUpload(b, limits);

afterEach(() => {
  delete process.env.IMPORT_PARSE_TIMEOUT_MS;
  delete process.env.IMPORT_PARSE_MEMORY_MB;
});

describe('a good xlsx', () => {
  it('reads the first sheet: header, rows, numbers, booleans, dates as YYYY-MM-DD', async () => {
    const date = { raw: '<c r="{ref}" s="1"><v>45730</v></c>' }; // 2025-03-14 with a date format
    const f = xlsxFile({
      sheets: [
        {
          name: 'Clients',
          rows: [
            ['Nom', 'ICE', 'Montant', 'Société', 'Date'],
            ['Atlas Bois', '001234567000089', 1234.5, true, date],
            ['  Menuiserie Fès  ', null, 0, false, null],
          ],
        },
      ],
    });
    const out = await parse(f);
    expect(out).toEqual({
      format: 'xlsx',
      sheetName: 'Clients',
      encoding: null,
      headers: ['Nom', 'ICE', 'Montant', 'Société', 'Date'],
      rows: [
        ['Atlas Bois', '001234567000089', 1234.5, true, '2025-03-14'],
        ['Menuiserie Fès', null, 0, false, null],
      ],
      headerRow: 1,
      sheets: [{ name: 'Clients', hidden: false, empty: false }],
      headerChoices: [
        { row: 1, text: 'Nom · ICE · Montant · Société' },
        { row: 2, text: 'Atlas Bois · 001234567000089 · 1234.5 · true' },
        { row: 3, text: 'Menuiserie Fès · 0 · false' },
      ],
      hiddenColumns: [],
    });
  });

  it('blank rows above the header and inside the data keep the row numbers right', async () => {
    const f = xlsxFile({ sheets: [{ name: 'S', firstRow: 3, rows: [['Nom'], ['a'], [null], ['b']] }] });
    const out = await parse(f);
    expect(out.headerRow).toBe(3);
    expect(out.rows).toEqual([['a'], [null], ['b']]);
  });

  it('reads the sheet named like our template when asked, else the first', async () => {
    const f = xlsxFile({
      sheets: [
        { name: 'Notes', rows: [['x'], ['1']] },
        { name: 'Clients', rows: [['Nom'], ['Atlas']] },
      ],
    });
    expect((await parse(f, { maxRows: 10, preferSheet: 'clients' })).rows).toEqual([['Atlas']]);
    const first = await parse(f, { maxRows: 10, preferSheet: 'Absent' });
    expect(first.sheetName).toBe('Notes');
    expect(first.rows).toEqual([['1']]);
  });

  it('an xlsx named .csv is read as xlsx (the name is never looked at)', async () => {
    expect((await parse(xlsxFile())).format).toBe('xlsx');
  });

  it('stored (uncompressed) entries are fine too', async () => {
    expect((await parse(xlsxFile({ method: 0 }))).rows).toEqual([['Atlas Bois', 'Fès']]);
  });

  it('the gate re-packs only checked XML parts, uncompressed', () => {
    const f = xlsxFile({ entries: [{ name: 'xl/media/image1.png', data: Buffer.from([0x89, 0x50, 0x4e, 0x47]) }] });
    const clean = sanitizeXlsx(f, LIMITS);
    expect(clean.sheetName).toBe('Feuil1');
    expect(clean.zip.includes(Buffer.from('xl/media/image1.png'))).toBe(false);
    expect(clean.zip.includes(Buffer.from('xl/worksheets/sheet1.xml'))).toBe(true);
    // stored: the sheet XML is readable in clear inside the clean zip
    expect(clean.zip.includes(Buffer.from('<sheetData>'))).toBe(true);
  });
});

describe('formulas are never evaluated', () => {
  const DANGER = ['=HYPERLINK("http://example.invalid","clic")', "+cmd|' /C calc'!A0", '-2+3', '@SUM(A1:A2)'];

  it('formula-looking text stays plain text; a formula cell gives its saved value or null', async () => {
    const f = xlsxFile({
      sheets: [
        {
          name: 'S',
          rows: [
            ['A', 'B', 'C', 'D', 'E', 'F'],
            [...DANGER, { raw: '<c r="{ref}"><f>1+1</f><v>2</v></c>' }, { raw: '<c r="{ref}"><f>A1</f></c>' }],
            [{ raw: '<c r="{ref}" t="inlineStr"><is><t>=1+1</t></is></c>' }],
          ],
        },
      ],
    });
    const out = await parse(f);
    // a formula with no saved value: marked (BUG-7), the line will say formula_no_value on that column
    expect(out.rows[0]).toEqual([...DANGER, 2, FORMULA_NO_VALUE]);
    expect(out.rows[1]?.[0]).toBe('=1+1');
  });

  it('the same in a CSV', async () => {
    const csv = `A;B;C;D\n${DANGER.map((d) => `"${d.replace(/"/g, '""')}"`).join(';')}\n`;
    expect((await parse(Buffer.from(csv))).rows).toEqual([DANGER]);
  });

  it("every file we write starts such cells with '", async () => {
    for (const d of DANGER) expect(safeCell(d)).toBe(`'${d}`);
    expect(safeCell('\tx')).toBe("'\tx");
    expect(safeCell('\rx')).toBe("'\rx");
    expect(safeCell('Atlas')).toBe('Atlas');
    const back = await parse(writeXlsx([{ name: 'Rapport', rows: [['Ligne', 'Erreur'], ...DANGER.map((d, i) => [i + 2, d])] }]));
    expect(back.rows.map((r) => r[1])).toEqual(DANGER.map((d) => `'${d}`));
  });

  it("2026-12-22: the importer reads such a file back as it was typed, taking off our ' and no other", async () => {
    for (const d of [...DANGER, '\tx', ' =1+1', '\n=1+1', '＝1+1', '＋1', '-5']) expect(readSafeCell(safeCell(d)), JSON.stringify(d)).toBe(d);
    // an apostrophe somebody typed: a name, a number forced to text by hand, one of ours already doubled
    for (const own of ["'Aïn Chock", "'0612345678", "''=1+1", "'", 'Atlas', "L'Atelier"]) expect(readSafeCell(own), own).toBe(own);

    const IMPORTER = { ...LIMITS, ownFiles: true };
    // xlsx, as the refused-lines file: every column is text, the title and a negative number are protected too
    const file = writeXlsx([{ name: 'Lignes refusées', rows: [['Nom', '+ Téléphone', 'Quantité'], ...DANGER.map((d) => [d, '+212 6 12 34 56 78', -5]), ["'Aïn Chock", null, 5]], textColumns: [0, 1, 2] }]);
    expect(file.toString('utf8')).toContain("'+212 6 12 34 56 78");
    const back = await parse(file, IMPORTER);
    expect(back.headers).toEqual(['Nom', '+ Téléphone', 'Quantité']);
    expect(back.rows).toEqual([...DANGER.map((d) => [d, '+212 6 12 34 56 78', '-5']), ["'Aïn Chock", null, '5']]);
    // CSV, as an exported list
    const csv = Buffer.from("Nom;Téléphone\r\n'@cmd;'+212612345678\r\n'Aïn Chock;'0612345678\r\n");
    expect((await parse(csv, IMPORTER)).rows).toEqual([['@cmd', '+212612345678'], ["'Aïn Chock", "'0612345678"]]);
    // a bank statement (same reader, not one of our files) is read to the letter
    expect((await parse(csv)).rows[0]).toEqual(["'@cmd", "'+212612345678"]);
  });
});

describe('zip bombs', () => {
  // 64 MB of zeros deflates to ~64 KB.
  const bomb = deflateRawSync(Buffer.alloc(64 * 1024 * 1024));

  const withSheet = (declaredSize: number) =>
    xlsxFile({ entries: [{ name: 'xl/worksheets/sheet1.xml', data: Buffer.alloc(0), compressed: bomb, declaredSize, crc: 0 }] });

  it('honest sizes (64 MB declared) -> refused before inflating, fast', async () => {
    const f = withSheet(64 * 1024 * 1024);
    const t0 = Date.now();
    expect(await refusal(parse(f))).toBe('unsafe_file');
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it('lying sizes (1 KB declared, 64 MB real) -> stopped after 1 KB + 1 byte, fast, little memory', async () => {
    const f = withSheet(1024);
    const before = process.memoryUsage();
    const t0 = Date.now();
    expect(await refusal(parse(f))).toBe('unsafe_file');
    expect(Date.now() - t0).toBeLessThan(2000);
    const after = process.memoryUsage();
    expect(after.arrayBuffers - before.arrayBuffers).toBeLessThan(100 * 1024 * 1024);
  });

  it('lying just under the part cap (29 MB declared, 64 MB real) -> refused by the real byte count', async () => {
    const t0 = Date.now();
    expect(await refusal(parse(withSheet(29 * 1024 * 1024)))).toBe('unsafe_file');
    expect(Date.now() - t0).toBeLessThan(2000);
  });

  it('several honest parts over 40 MB in all -> refused', async () => {
    const part = deflateRawSync(Buffer.alloc(21 * 1024 * 1024, 0x20));
    const f = xlsxFile({
      entries: [
        { name: 'xl/theme/theme1.xml', data: Buffer.alloc(0), compressed: part, declaredSize: 21 * 1024 * 1024 },
        { name: 'xl/theme/theme2.xml', data: Buffer.alloc(0), compressed: part, declaredSize: 21 * 1024 * 1024 },
      ],
    });
    expect(await refusal(parse(f))).toBe('unsafe_file');
  });

  it('the parser still answers afterwards', async () => {
    expect((await parse(xlsxFile())).rows).toEqual([['Atlas Bois', 'Fès']]);
  });
});

describe('huge sheet', () => {
  it('200 000 rows inside 5 MB -> refused at the row count, before parsing (no worker)', async () => {
    const rows = '<row r="1"><c r="A1" t="inlineStr"><is><t>Nom</t></is></c></row>' + Array.from({ length: 200_000 }, () => '<row/>').join('');
    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows}</sheetData></worksheet>`;
    const f = xlsxFile({ sheets: [{ name: 'S', xml }] });
    expect(f.length).toBeLessThan(5 * 1024 * 1024);
    const spawned = parserStats().spawned;
    expect(await refusal(parse(f))).toBe('too_many_rows');
    expect(parserStats().spawned).toBe(spawned);
  });

  it('one row placed at r=1048576 (the library would fill the gap) -> refused unread', async () => {
    const f = xlsxFile({ sheets: [{ name: 'S', rows: [['Nom'], ['x']], firstRow: 1_048_575 }] });
    expect(await refusal(parse(f))).toBe('too_many_rows');
  });

  it('a cell in column XFD -> refused unread', async () => {
    const xml = sheetXml([[{ raw: '<c r="XFD1" t="inlineStr"><is><t>x</t></is></c>' }]], []);
    expect(await refusal(parse(xlsxFile({ sheets: [{ name: 'S', xml }] })))).toBe('too_many_columns');
  });

  it('over the cap after parsing -> too_many_rows; 61 columns -> too_many_columns; long data cells remain available for row refusals', async () => {
    const many = xlsxFile({ sheets: [{ name: 'S', rows: [['Nom'], ...Array.from({ length: 11 }, (_, i) => [`n${i}`])] }] });
    expect(await refusal(parse(many, { maxRows: 10 }))).toBe('too_many_rows');
    expect((await parse(many, { maxRows: 11 })).rows).toHaveLength(11);
    const wide = xlsxFile({ sheets: [{ name: 'S', rows: [Array.from({ length: 61 }, (_, i) => `c${i}`)] }] });
    expect(await refusal(parse(wide))).toBe('too_many_columns');
    const long = xlsxFile({ sheets: [{ name: 'S', rows: [['Nom'], ['x'.repeat(2001)]] }] });
    expect((await parse(long)).rows[0]?.[0]).toHaveLength(2001);
    expect((await parse(xlsxFile({ sheets: [{ name: 'S', rows: [['Nom'], ['x'.repeat(2000)]] }] }))).rows[0]?.[0]).toHaveLength(2000);
  });
});

describe('unsafe xlsx', () => {
  it('.xlsm (vbaProject.bin) -> refused', async () => {
    expect(await refusal(parse(xlsxFile({ entries: [{ name: 'xl/vbaProject.bin', data: Buffer.from('macro') }] })))).toBe('unsafe_file');
  });

  it('macro-enabled content type without the macro part -> refused', async () => {
    const ct = xlsxEntries()[0]!.data.toString().replace('sheet.main+xml', 'sheet.macroEnabled.main+xml');
    expect(await refusal(parse(xlsxFile({ contentTypes: ct })))).toBe('unsafe_file');
  });

  it('ActiveX, OLE embeddings, programs -> refused', async () => {
    for (const name of ['xl/activeX/activeX1.xml', 'xl/embeddings/oleObject1.bin', 'xl/embeddings/Microsoft_Word_Document.docx', 'xl/media/run.exe']) {
      expect(await refusal(parse(xlsxFile({ entries: [{ name, data: 'x' }] }))), name).toBe('unsafe_file');
    }
  });

  it('encrypted entry (ZIP flag) -> refused; Excel password file (OLE EncryptedPackage) -> refused', async () => {
    const entries = xlsxEntries().map((e) => (e.name === 'xl/workbook.xml' ? { ...e, flags: 0x1 } : e));
    expect(await refusal(parse(rawZip(entries)))).toBe('unsafe_file');
    expect(await refusal(parse(oleFile(true)))).toBe('unsafe_file');
  });

  it('ZIP64 (extra field or end locator) -> refused', async () => {
    const z64 = Buffer.alloc(20);
    z64.writeUInt16LE(0x0001, 0);
    z64.writeUInt16LE(16, 2);
    const entries = xlsxEntries().map((e) => (e.name === 'xl/styles.xml' ? { ...e, extra: z64 } : e));
    expect(await refusal(parse(rawZip(entries)))).toBe('unsafe_file');
    expect(await refusal(parse(xlsxFile({ zip64Locator: true })))).toBe('unsafe_file');
  });

  it('duplicate entry names (also by case) -> refused', async () => {
    const dup = [...xlsxEntries(), { name: 'xl/worksheets/sheet1.xml', data: sheetXml([['evil']], []) }];
    expect(await refusal(parse(rawZip(dup)))).toBe('unsafe_file');
    const dupCase = [...xlsxEntries(), { name: 'XL/Worksheets/Sheet1.xml', data: sheetXml([['evil']], []) }];
    expect(await refusal(parse(rawZip(dupCase)))).toBe('unsafe_file');
  });

  it('path tricks (.., absolute, backslash) -> refused', async () => {
    for (const name of ['xl/../../evil.xml', '/xl/evil.xml', 'xl\\evil.xml', 'xl/./evil.xml']) {
      expect(await refusal(parse(xlsxFile({ entries: [{ name, data: '<a/>' }] }))), name).toBe('unsafe_file');
    }
  });

  it('parts outside an Excel file (a stray file at the root) -> refused', async () => {
    expect(await refusal(parse(xlsxFile({ entries: [{ name: 'readme.txt', data: 'hi' }] })))).toBe('unsafe_file');
  });

  it('a central directory that disagrees with the local header -> refused', async () => {
    const f = xlsxFile();
    const at = f.indexOf(Buffer.from('xl/styles.xml')); // first occurrence = local header name
    f.write('Z', at + 3, 'latin1'); // "xl/Ztyles.xml" in the local header only
    expect(await refusal(parse(f))).toBe('unsafe_file');
  });

  it('a wrong CRC -> refused', async () => {
    const entries = xlsxEntries().map((e) => (e.name === 'xl/workbook.xml' ? { ...e, crc: 1234 } : e));
    expect(await refusal(parse(rawZip(entries)))).toBe('unsafe_file');
  });

  it('more than 100 entries -> refused', async () => {
    const extra = Array.from({ length: 100 }, (_, i) => ({ name: `xl/media/image${i}.png`, data: 'x' }));
    expect(await refusal(parse(xlsxFile({ entries: extra })))).toBe('unsafe_file');
  });

  it('<!DOCTYPE / <!ENTITY in any XML part -> refused', async () => {
    const doctype = sheetXml([['a']], []).replace('<worksheet', '<!DOCTYPE worksheet [<!ENTITY x SYSTEM "file:///etc/passwd">]><worksheet');
    expect(await refusal(parse(xlsxFile({ sheets: [{ name: 'S', xml: doctype }] })))).toBe('unsafe_file');
    const entity = '<?xml version="1.0"?>\n<!ENTITY lol "lol"><sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>';
    expect(await refusal(parse(xlsxFile({ entries: [{ name: 'xl/sharedStrings.xml', data: entity }] })))).toBe('unsafe_file');
    const ct = xlsxEntries()[0]!.data.toString().replace('<Types', '<!doctype Types><Types');
    expect(await refusal(parse(xlsxFile({ contentTypes: ct })))).toBe('unsafe_file');
    // comments are fine
    const inline = (v: string) => ({ raw: `<c r="{ref}" t="inlineStr"><is><t>${v}</t></is></c>` });
    const commented = sheetXml([[inline('Nom')], [inline('a')]], []).replace('<sheetData>', '<!-- made by hand --><sheetData>');
    expect((await parse(xlsxFile({ sheets: [{ name: 'S', xml: commented }] }))).rows).toEqual([['a']]);
  });

  it('a UTF-16 XML part -> refused', async () => {
    const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('<?xml version="1.0"?><x/>', 'utf16le')]);
    expect(await refusal(parse(xlsxFile({ entries: [{ name: 'docProps/app.xml', data: utf16 }] })))).toBe('unsafe_file');
  });
});

describe('wrong files', () => {
  it('JPEG, PNG, PDF renamed .xlsx -> unsupported_type', async () => {
    expect(await refusal(parse(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46])))).toBe('unsupported_type');
    expect(await refusal(parse(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])))).toBe('unsupported_type');
    expect(await refusal(parse(Buffer.from('%PDF-1.7\n%âãÏÓ\n1 0 obj\n', 'latin1')))).toBe('unsupported_type');
  });

  it('old .xls renamed .xlsx -> old_xls', async () => {
    expect(await refusal(parse(oleFile()))).toBe('old_xls');
  });

  it('a docx, a plain zip, an .ods -> unsupported_type', async () => {
    const docx = rawZip([
      { name: '[Content_Types].xml', data: '<Types/>' },
      { name: '_rels/.rels', data: '<Relationships/>' },
      { name: 'word/document.xml', data: '<w:document/>' },
    ]);
    expect(await refusal(parse(docx))).toBe('unsupported_type');
    expect(await refusal(parse(rawZip([{ name: 'a.txt', data: 'hello' }])))).toBe('unsupported_type');
    const ods = rawZip([
      { name: 'mimetype', data: 'application/vnd.oasis.opendocument.spreadsheet', method: 0 },
      { name: 'content.xml', data: '<office:document-content/>' },
    ]);
    expect(await refusal(parse(ods))).toBe('unsupported_type');
  });

  it('a broken zip (no end record) -> unsupported_type', async () => {
    expect(await refusal(parse(xlsxFile().subarray(0, 200)))).toBe('unsupported_type');
  });

  it('HTML or XML renamed .csv -> unsupported_type', async () => {
    expect(await refusal(parse(Buffer.from('﻿  <html><body><table><tr><td>Nom</td></tr></table></body></html>')))).toBe('unsupported_type');
    expect(await refusal(parse(Buffer.from('<?xml version="1.0"?><Workbook/>')))).toBe('unsupported_type');
  });

  it('other binary (NUL bytes) -> unsupported_type; UTF-16 text -> bad_encoding', async () => {
    expect(await refusal(parse(Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0, 0, 0])))).toBe('unsupported_type');
    expect(await refusal(parse(Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Nom\tVille\n', 'utf16le')])))).toBe('bad_encoding');
  });

  it('empty file, header-less blank sheet -> empty_file; over 5 MB -> too_large', async () => {
    expect(await refusal(parse(Buffer.alloc(0)))).toBe('empty_file');
    expect(await refusal(parse(Buffer.from('\n;;\n\n')))).toBe('empty_file');
    expect(await refusal(parse(xlsxFile({ sheets: [{ name: 'S', rows: [] }] })))).toBe('empty_file');
    expect(await refusal(parse(Buffer.alloc(5 * 1024 * 1024 + 1, 0x61)))).toBe('too_large');
  });
});

describe('CSV', () => {
  it('UTF-8 with BOM and ;', async () => {
    const out = await parse(Buffer.from('﻿Nom;Ville;Montant\r\nAtlas Bois;Fès;"1 234,56"\r\n\r\n;;\r\nAnnasr;Rabat;10\r\n'));
    expect(out).toEqual({
      format: 'csv',
      sheetName: null,
      encoding: 'utf-8',
      headers: ['Nom', 'Ville', 'Montant'],
      rows: [['Atlas Bois', 'Fès', '1 234,56'], [null, null, null], [null, null, null], ['Annasr', 'Rabat', '10']],
      headerRow: 1,
      sheets: [],
      headerChoices: [
        { row: 1, text: 'Nom · Ville · Montant' },
        { row: 2, text: 'Atlas Bois · Fès · 1 234,56' },
        { row: 5, text: 'Annasr · Rabat · 10' },
      ],
      hiddenColumns: [],
    });
  });

  it('Windows-1252 (French Excel) is told', async () => {
    const out = await parse(Buffer.concat([Buffer.from('Nom;Ville\nCaf'), Buffer.from([0xe9]), Buffer.from(';F'), Buffer.from([0xe8]), Buffer.from('s\n')]));
    expect(out.encoding).toBe('windows-1252');
    expect(out.rows).toEqual([['Café', 'Fès']]);
  });

  it('a byte Windows-1252 does not define -> bad_encoding; an unclosed quote -> unsupported_type', async () => {
    expect(await refusal(parse(Buffer.from([0x4e, 0x6f, 0x6d, 0x0a, 0x81, 0x0a])))).toBe('bad_encoding');
    expect(await refusal(parse(Buffer.from('Nom;Ville\n"Atlas;Fès\n')))).toBe('unsupported_type');
  });

  it('caps: rows, columns, cell length', async () => {
    expect(await refusal(parse(Buffer.from('Nom\n' + 'a\n'.repeat(11)), { maxRows: 10 }))).toBe('too_many_rows');
    expect(await refusal(parse(Buffer.from(Array.from({ length: 61 }, (_, i) => `c${i}`).join(';'))))).toBe('too_many_columns');
    expect(await refusal(parse(Buffer.from(';'.repeat(1_000_000))))).toBe('too_many_columns');
    expect((await parse(Buffer.from(`Nom\n${'x'.repeat(2001)}\n`))).rows[0]?.[0]).toHaveLength(2001);
  });
});

describe('the parser worker', () => {
  it('a parse over the time limit -> the worker is killed, parse_timeout; the next parse works', async () => {
    await parse(xlsxFile()); // thread warm: the limit now counts the parse itself
    const big = xlsxFile({ sheets: [{ name: 'S', rows: Array.from({ length: 4000 }, (_, r) => Array.from({ length: 10 }, (_, c) => `r${r}c${c}`)) }] });
    process.env.IMPORT_PARSE_TIMEOUT_MS = '5';
    const killed = parserStats().killed;
    expect(await refusal(parse(big))).toBe('parse_timeout');
    expect(parserStats().threadAlive).toBe(false);
    expect(parserStats().killed).toBe(killed + 1);
    expect(parserStats().running).toBe(false);
    delete process.env.IMPORT_PARSE_TIMEOUT_MS;
    expect((await parse(xlsxFile())).rows).toEqual([['Atlas Bois', 'Fès']]);
  });

  it('one parse at a time: the second waits, the third is refused parser_busy', async () => {
    const f = xlsxFile();
    const results = await Promise.allSettled([parse(f), parse(f), parse(f)]);
    expect(results[0]?.status).toBe('fulfilled');
    expect(results[1]?.status).toBe('fulfilled');
    expect(results[2]?.status).toBe('rejected');
    expect(((results[2] as PromiseRejectedResult).reason as ImportFileError).code).toBe('parser_busy');
    expect(parserStats()).toMatchObject({ running: false, waiting: 0 });
    // CSV never needs the worker, so it is never busy
    expect((await parse(Buffer.from('Nom\na\n'))).rows).toEqual([['a']]);
  });
});

describe('our xlsx writer', () => {
  it('writes 2 sheets that read back with the same cells (template + Aide)', async () => {
    const rows = [
      ['Nom', 'ICE', 'Téléphone', 'Délai (jours)', 'Société'],
      ['Atlas Bois & Fils <SARL>', '001234567000089', '0612345678', 30, true],
      ['مخبزة النصر', '000000000000001', null, 0, false],
    ];
    const aide = [
      ['Colonne', 'Obligatoire', 'Valeurs acceptées'],
      ['Nom', 'oui', '1 à 120 caractères'],
      ['Type', 'non', 'Société / Particulier'],
    ];
    const file = writeXlsx([
      { name: 'Clients', rows, textColumns: [1, 2], widths: [30, 18, 14] },
      { name: 'Aide', rows: aide, header: true },
    ]);
    const first = await parse(file);
    expect(first.sheetName).toBe('Clients');
    expect(first.headers).toEqual(rows[0]);
    expect(first.rows).toEqual([
      ['Atlas Bois & Fils <SARL>', '001234567000089', '0612345678', 30, 'oui'],
      ['مخبزة النصر', '000000000000001', null, 0, 'non'],
    ]);
    const second = await parse(file, { maxRows: 100, preferSheet: 'Aide' });
    expect(second.headers).toEqual(aide[0]);
    expect(second.rows).toEqual(aide.slice(1));
  });

  it('formats the text columns as Text (numFmt 49) and writes only inline strings / numbers', () => {
    const file = writeXlsx([{ name: 'S', rows: [['ICE', 'N'], ['001', 5]], textColumns: [0] }]);
    const s = file.toString('utf8');
    expect(s).toContain('numFmtId="49"');
    expect(s).toContain('<col min="1" max="1" width="18" customWidth="1" style="1"/>');
    expect(s).toContain('<c r="A2" s="1" t="inlineStr"><is><t xml:space="preserve">001</t></is></c>');
    expect(s).toContain('<c r="B2"><v>5</v></c>');
    expect(s).not.toContain('sharedStrings');
    expect(s).not.toContain('<f>');
  });

  it('a number in a Text column is written as text, neutralised', () => {
    const s = writeXlsx([{ name: 'S', rows: [['N'], [-2]], textColumns: [0] }]).toString('utf8');
    expect(s).toContain(`<t xml:space="preserve">'-2</t>`);
  });

  it('refuses bad or duplicate sheet names', () => {
    expect(() => writeXlsx([{ name: 'a/b', rows: [] }])).toThrow('xlsx_sheet_name');
    expect(() => writeXlsx([{ name: 'x'.repeat(32), rows: [] }])).toThrow('xlsx_sheet_name');
    expect(() => writeXlsx([{ name: 'Aide', rows: [] }, { name: 'aide', rows: [] }])).toThrow('xlsx_sheet_name');
    expect(() => writeXlsx([])).toThrow('xlsx_sheet_count');
  });

  it('drops characters XML cannot hold', async () => {
    const back = await parse(writeXlsx([{ name: 'S', rows: [['Nom'], ['a\u0001b\u0000c']] }]));
    expect(back.rows).toEqual([['abc']]);
  });

  it('writeStoredZip output passes our own gate', () => {
    const z = writeStoredZip(xlsxEntries().map((e) => ({ name: e.name, data: Buffer.from(e.data) })));
    expect(sanitizeXlsx(z, LIMITS).sheetNames).toEqual(['Feuil1']);
  });
});

// Security review (REVIEW STOP 1) regressions: the gate must look at exactly what the library reads.
describe('the gate and the library agree on the sheet', () => {
  const inline = (v: string) => ({ raw: `<c r="{ref}" t="inlineStr"><is><t>${v}</t></is></c>` });
  const bigSheet = (rows: number) =>
    `<?xml version="1.0"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${Array.from(
      { length: rows },
      (_, i) => `<row r="${i + 1}"><c r="A${i + 1}" t="inlineStr"><is><t>x</t></is></c></row>`,
    ).join('')}</sheetData></worksheet>`;
  const small = sheetXml([[inline('Nom')], [inline('a')]], []);
  const withWorkbook = (edit: (wb: string) => string, sheets = [{ name: 'S', xml: bigSheet(20_000) }, { name: 'Z', xml: small }]) => {
    const entries = xlsxEntries({ sheets });
    const wb = entries.find((e) => e.name === 'xl/workbook.xml')!;
    wb.data = edit(wb.data as string);
    return rawZip(entries);
  };
  const withRels = (edit: (rels: string) => string) => {
    const entries = xlsxEntries({ sheets: [{ name: 'S', xml: small }] });
    const rels = entries.find((e) => e.name === 'xl/_rels/workbook.xml.rels')!;
    rels.data = edit(rels.data as string);
    return rawZip(entries);
  };

  it('a sheet tag with both id and r:id -> refused (the library would read the other sheet)', async () => {
    const f = withWorkbook((wb) => wb.replace('<sheet name="S" sheetId="1" r:id="rId1"/>', '<sheet name="S" sheetId="1" id="rId2" r:id="rId1"/>'));
    expect(await refusal(parse(f))).toBe('unsafe_file');
    const g = withWorkbook((wb) => wb.replace('<sheet name="S" sheetId="1" r:id="rId1"/>', '<sheet name="S" sheetId="1" r:id="rId2" x:id="rId1"/>'));
    expect(await refusal(parse(g))).toBe('unsafe_file');
  });

  it('name and x:name on one sheet, two sheets with one name, a sheet without id -> refused', async () => {
    expect(await refusal(parse(withWorkbook((wb) => wb.replace('<sheet name="Z"', '<sheet x:name="S" name="Z"'))))).toBe('unsafe_file');
    expect(await refusal(parse(withWorkbook((wb) => wb.replace('<sheet name="Z"', '<sheet name="S"'))))).toBe('unsafe_file');
    expect(await refusal(parse(withWorkbook((wb) => wb.replace(' r:id="rId1"', ''))))).toBe('unsafe_file');
  });

  it('a sheet tag hidden in a comment is skipped, as the library skips it', async () => {
    const f = withWorkbook(
      (wb) => wb.replace('<sheets>', '<sheets><!-- <sheet name="Old" sheetId="9" r:id="rId2"/> -->'),
      [
        { name: 'Feuil1', xml: small },
        { name: 'Autre', xml: small },
      ],
    );
    const out = await parse(f);
    expect(out.sheetName).toBe('Feuil1');
    expect(out.rows).toEqual([['a']]);
  });

  it('the big sheet itself is still refused by the row count when it is the one read', async () => {
    expect(await refusal(parse(withWorkbook((wb) => wb)))).toBe('too_many_rows');
  });

  it('a target the library would resolve elsewhere (./, ../, missing, not a worksheet) -> refused', async () => {
    for (const t of ['./worksheets/sheet1.xml', '../xl/worksheets/sheet1.xml', 'worksheets/none.xml', '']) {
      expect(await refusal(parse(withRels((r) => r.replace('Target="worksheets/sheet1.xml"', `Target="${t}"`)))), t).toBe('unsafe_file');
    }
    const chart = withRels((r) => r.replace('relationships/worksheet"', 'relationships/chartsheet"'));
    expect(await refusal(parse(chart))).toBe('unsafe_file');
  });

  it('an absolute target (/xl/...) is read, as the library allows it', async () => {
    const f = withRels((r) => r.replace('Target="worksheets/sheet1.xml"', 'Target="/xl/worksheets/sheet1.xml"'));
    expect((await parse(f)).rows).toEqual([['a']]);
  });

  it('every r attribute counts: r and x:r on a row or a cell, odd r values', async () => {
    const xml = (cells: string) =>
      `<?xml version="1.0"?>\n<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:x="urn:x"><sheetData>${cells}</sheetData></worksheet>`;
    const one = (x: string) => xlsxFile({ sheets: [{ name: 'S', xml: xml(x) }] });
    expect(await refusal(parse(one('<row r="1" x:r="999999"><c r="A1" t="inlineStr"><is><t>a</t></is></c></row>')))).toBe('too_many_rows');
    expect(await refusal(parse(one('<row r="1"><c r="A1" x:r="XFD1" t="inlineStr"><is><t>a</t></is></c></row>')))).toBe('too_many_columns');
    expect(await refusal(parse(one('<row r="1e9"><c t="inlineStr"><is><t>a</t></is></c></row>')))).toBe('too_many_rows');
    expect(await refusal(parse(one('<row r="1"><c r="1A" t="inlineStr"><is><t>a</t></is></c></row>')))).toBe('unsafe_file');
  });

  it('unclosed tags do not make the gate slow (400 KB of "<row " / "<sheet ")', async () => {
    const rows = xlsxFile({ sheets: [{ name: 'S', xml: '<worksheet><sheetData>' + '<row '.repeat(80_000) + '</sheetData></worksheet>' }] });
    let t0 = Date.now();
    sanitizeXlsx(rows, LIMITS); // the gate alone (the library then gives up or hits the 15 s limit)
    expect(Date.now() - t0).toBeLessThan(2000);
    const wb = withWorkbook((w) => w.replace('<sheets>', '<sheets>' + '<sheet '.repeat(60_000)), [{ name: 'S', xml: small }]);
    t0 = Date.now();
    expect(await refusal(parse(wb))).toBe('unsafe_file');
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});

describe('more review fixes', () => {
  it('a CSV whose first header starts with "PK" is a CSV', async () => {
    const out = await parse(Buffer.from('PK;Nom\n1;Atlas\n'));
    expect(out.format).toBe('csv');
    expect(out.rows).toEqual([['1', 'Atlas']]);
    expect(await refusal(parse(Buffer.from([0x50, 0x4b, 0x05, 0x06, ...Buffer.alloc(18)])))).toBe('unsupported_type');
  });

  it('safeCell also catches leading spaces / line breaks and full-width signs', () => {
    for (const v of [' =1+1', '\n=1+1', '  @SUM(A1)', ' -2', '＝1+1', '＋1', '－1', '＠x', '\nx']) {
      expect(safeCell(v), JSON.stringify(v)).toBe(`'${v}`);
    }
    expect(safeCell(' a = b')).toBe(' a = b');
  });

  it('a parse over the memory cap -> the thread dies, refused unsafe_file; the next parse works', async () => {
    const wide = xlsxFile({
      sheets: [{ name: 'S', rows: Array.from({ length: 5000 }, (_, r) => Array.from({ length: 40 }, (_, c) => `ligne ${r} colonne ${c} ${'x'.repeat(40)}`)) }],
    });
    expect(await stopParserThread()).toBe(true);
    process.env.IMPORT_PARSE_MEMORY_MB = '16'; // 24 sat on the edge for this file (flaky); 16 leaves margin
    expect((await parse(xlsxFile())).rows).toHaveLength(1); // the capped thread starts and parses a small file
    expect(await refusal(parse(wide))).toBe('unsafe_file'); // ERR_WORKER_OUT_OF_MEMORY
    expect(parserStats().threadAlive).toBe(false);
    delete process.env.IMPORT_PARSE_MEMORY_MB;
    expect((await parse(xlsxFile())).rows).toEqual([['Atlas Bois', 'Fès']]);
  }, 120_000);
});
