import { inflateRawSync } from 'node:zlib';
import { readSheet } from 'read-excel-file/node';
import { expect, it } from 'vitest';
import { inventory } from '../src/export/lists/inventory.js';
import { column, type ExportRow } from '../src/export/columns.js';
import { csv } from '../src/export/csv.js';
import { workbook } from '../src/export/xlsx.js';

const fields = [
  column('ice', 'ICE', 'المعرف', 'code'),
  column('name', 'Nom', 'الاسم'),
  column('amount', 'Montant', 'المبلغ', 'money'),
  column('qty', 'Quantité', 'الكمية', 'qty'),
  column('date', 'Date', 'التاريخ', 'date'),
];
it('retains two lots of the same product in stock movement CSV and Excel, including a lot-only selection', async () => {
  const columns = inventory['stock.moves']!.filter(c => c.id === 'product' || c.id === 'batch');
  const rows = ['0001', '0002'].map(batchNumber => ({ itemCode: 'T1', itemName: 'TEST', batchNumber }));
  expect(columns.map(c => c.id)).toEqual(['product', 'batch']);
  expect(columns[1]).toMatchObject({ type: 'code', fr: 'Lot', ar: 'الدفعة' });
  const chunks = [];
  for await (const chunk of csv({ columns, rows }, 'fr')) chunks.push(chunk);
  expect(chunks).toEqual(['\ufeffProduit;Lot\r\n', 'T1 TEST;0001\r\n', 'T1 TEST;0002\r\n']);
  const file = await workbook([{ name: 'TEST', columns: columns.filter(c => c.id === 'batch'), rows }], 'ar');
  expect(await readSheet(file)).toEqual([['الدفعة'], ['0001'], ['0002']]);
});

const rows = [
  { ice: '001234567000089', name: '=1+1', amount: 1, qty: '1.235', date: '2026-11-25' },
  { name: '@cmd', amount: 2366543554 },
  { name: 'Un; "deux"\ntrois', amount: -1234 },
];
function entry(zip: Buffer, wanted: string) {
  for (let offset = 0; zip.readUInt32LE(offset) === 0x04034b50; ) {
    const length = zip.readUInt32LE(offset + 18);
    const nameEnd = offset + 30 + zip.readUInt16LE(offset + 26);
    const start = nameEnd + zip.readUInt16LE(offset + 28);
    if (zip.toString('utf8', offset + 30, nameEnd) === wanted) {
      expect(zip.readUInt16LE(offset + 8)).toBe(8);
      return inflateRawSync(zip.subarray(start, start + length)).toString();
    }
    offset = start + length;
  }
  throw new Error(wanted);
}
it('streams spreadsheet-safe French CSV with BOM, decimal comma, dates and quoted delimiters', async () => {
  const chunks = [];
  for await (const chunk of csv({ columns: fields, rows }, 'fr')) chunks.push(chunk);
  expect(chunks.length).toBeGreaterThanOrEqual(rows.length);
  expect(chunks.join('')).toBe(
    '\ufeffICE;Nom;Montant;Quantité;Date\r\n001234567000089;\'=1+1;0,01;1,235;25/11/2026\r\n;\'@cmd;23665435,54;;\r\n;"Un; ""deux""\ntrois";-12,34;;\r\n',
  );
});
it('opens as typed Excel data, with exact centimes, Western digits, Arabic headers, filters and live totals', async () => {
  const file = await workbook([{ name: 'بيانات', columns: fields, rows }], 'ar');
  const data = await readSheet(file);
  expect(data[0]).toEqual(fields.map((c) => c.ar));
  // xlsx text cells keep the value as typed (inline strings are never evaluated); only CSV adds the apostrophe
  expect(data[1]).toEqual(['001234567000089', '=1+1', 0.01, 1.235, new Date('2026-11-25T00:00:00Z')]);
  expect(data[2]?.slice(1, 3)).toEqual(['@cmd', 23665435.54]);
  const sheetXml = entry(file, 'xl/worksheets/sheet1.xml');
  expect(sheetXml).toContain('t="inlineStr"><is><t xml:space="preserve">=1+1</t>');
  expect(sheetXml).not.toContain('<f>1+1');
  expect(data[3]?.[2]).toBe(-12.34);
  const xml = entry(file, 'xl/worksheets/sheet1.xml');
  expect(xml).toContain('rightToLeft="1"');
  expect(xml).toContain('state="frozen"');
  expect(xml).toContain('<autoFilter ref="A1:E4"');
  expect(xml).toContain('SUBTOTAL(109,C2:C4)');
  expect(entry(file, 'xl/styles.xml')).toContain('#,##0.00');
});
it('writes 20,000 × 15 cells inside the memory and time budgets', async () => {
  const cols = Array.from({ length: 15 }, (_, i) => column('field' + i, 'Champ ' + i, 'حقل ' + i));
  const start = performance.now(),
    baseline = process.memoryUsage().rss;
  let peak = baseline;
  function* records(): Generator<ExportRow> {
    for (let i = 0; i < 20_000; i++) {
      if (i % 100 === 0) peak = Math.max(peak, process.memoryUsage().rss);
      yield Object.fromEntries(cols.map((c) => [c.id, c.id + ' ' + i]));
    }
  }
  const file = await workbook([{ name: 'Liste', columns: cols, rows: records() }], 'fr');
  const ms = Math.round(performance.now() - start);
  const mib = Math.ceil((Math.max(peak, process.memoryUsage().rss) - baseline) / 2 ** 20);
  console.info(`20,000 × 15 XLSX: ${ms} ms, +${mib} MiB RSS, ${file.length} bytes`);
  expect(mib).toBeLessThan(200);
  expect(ms).toBeLessThan(30_000);
  expect(entry(file, 'xl/worksheets/sheet1.xml')).toContain('r="O20001"');
}, 35_000);
