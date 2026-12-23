// Bank statements in PDF (Attijariwafa bank): what is read, and everything that refuses the file. The statements are invented, with the
// layout of a real one (fixtures-bank-pdf.ts). Hostile files last: they must cost a refusal, never the server.
import { constants, deflateRawSync, deflateSync } from 'node:zlib';
import type { StatementFileIssue } from '@erp/contract';
import { afterEach, describe, expect, it } from 'vitest';
import { readStatementPdf } from '../src/bank/statement-pdf.js';
import { checkStatement, StatementRefusal } from '../src/bank/statement.js';
import { parserStats } from '../src/imports/parse.js';
import { drawStatement, pdfFile, printed, statementPdf, type PdfOperation, type PdfStatement } from './fixtures-bank-pdf.js';

const read = async (s: PdfStatement) => (await readStatementPdf(await statementPdf(s))).lines;
async function refusal(bytes: Buffer) {
  const error = await readStatementPdf(bytes).then(() => null, (e: unknown) => e);
  expect(error).toBeInstanceOf(StatementRefusal);
  return (error as StatementRefusal).issues;
}
const issue = (kind: string) => [{ kind, line: null, column: null, value: '' }];
const FEE: PdfOperation = { day: '05 12', label: 'FRAIS TENUE DE COMPTE', out: '45,00' };
const TRANSFER: PdfOperation = { day: '08 12', label: 'VIREMENT RECU CLIENT EXEMPLE', into: '12 345,60' };

describe('a statement of two pages', () => {
  it('gives every operation: the column says money out or in, the balances add up', async () => {
    const operations = Array.from({ length: 30 }, (_, i): PdfOperation => ({
      day: `${String(i + 1).padStart(2, '0')} 12`, label: `OPERATION EXEMPLE ${i + 1}`, ...(i % 4 === 3 ? { into: printed(100_000 + i) } : { out: printed(995 + i) }),
    }));
    const { lines, skipped } = await readStatementPdf(await statementPdf({ operations }));
    expect(skipped).toEqual([]);
    expect(lines).toHaveLength(30);
    expect(lines.slice(2, 4)).toEqual([
      { date: '2026-12-03', label: 'OPERATION EXEMPLE 3', amount: -997n, balance: null }, { date: '2026-12-04', label: 'OPERATION EXEMPLE 4', amount: 100_003n, balance: null },
    ]);
    const closing = 1_000_000n + lines.reduce((sum, line) => sum + line.amount, 0n);
    expect(checkStatement({ start: '2026-12-01', end: '2026-12-31', opening: 1_000_000n, closing }, lines, null)).toEqual([]);
  });
  it('a label that fills its column stops where the value date starts, even when it ends with figures', async () => {
    const lines = await read({ operations: [
      { day: '05 12', label: 'PAIEMENT CARTE MAGASIN EXEMPLE 1234', out: '1 234 567,89', value: '02 01 2027' }, { day: '06 12', label: 'PRELEVEMENT 05 12 2026 05 12 2026', out: '9,90' },
      { day: '07 12', label: 'PAIEMENT CARTE MAGASIN EXEMPLE A B', out: '10,00' },
    ] });
    expect(lines.map(line => [line.label, line.amount])).toEqual([
      ['PAIEMENT CARTE MAGASIN EXEMPLE 1234', -123_456_789n], ['PRELEVEMENT 05 12 2026 05 12 2026', -990n], ['PAIEMENT CARTE MAGASIN EXEMPLE A B', -1000n],
    ]);
  });
  it.each<[string, PdfStatement, bigint[]]>([
    ['an account overdrawn from the start', { operations: [FEE], opening: ['30 11 2026', '1 000,00 DEBITEUR'] }, [-4500n]],
    ['an account overdrawn at the end', { operations: [FEE], opening: ['30 11 2026', '10,00 CREDITEUR'], closing: ['31 12 2026', '35,00 DEBITEUR'] }, [-4500n]],
    ['an account that starts from nothing', { operations: [TRANSFER], opening: ['30 11 2026', '0,00'] }, [1_234_560n]],
    ['nothing came in, one total: the side that leads to the final balance', { operations: [FEE, FEE], totals: ['90,00', ''] }, [-4500n, -4500n]],
    ['nothing went out, one total', { operations: [TRANSFER], totals: ['', '12 345,60'] }, [1_234_560n]],
    ['nothing came in, a total of 0,00', { operations: [FEE], totals: ['45,00', '0,00'] }, [-4500n]],
  ])('%s', async (_, s, amounts) => {
    expect((await read(s)).map(line => line.amount)).toEqual(amounts);
  });
  it('an operation of 0,00 is left out, and named', async () => {
    const { lines, skipped } = await readStatementPdf(await statementPdf({ operations: [FEE, { ...FEE, label: 'FRAIS OFFERTS', out: '0,00' }, TRANSFER] }));
    expect([lines.length, skipped]).toEqual([2, [{ line: 2, kind: 'zero', text: 'FRAIS OFFERTS' }]]);
  });
});

describe('the year of an operation is not printed', () => {
  const on = (opened: string, closed: string, ...days: string[]): PdfStatement => ({
    operations: days.map(day => ({ ...FEE, day })), opening: [opened, '1 000,00 CREDITEUR'], closing: [closed, `${printed(100_000 - 4500 * days.length)} CREDITEUR`],
  });
  it('December and January: each day takes the year that puts it between the two balances', async () => {
    expect((await read(on('15 12 2026', '15 01 2027', '15 12', '28 12', '02 01', '15 01'))).map(line => line.date)).toEqual(['2026-12-15', '2026-12-28', '2027-01-02', '2027-01-15']);
    expect((await read(on('31 12 2027', '29 02 2028', '29 02'))).map(line => line.date)).toEqual(['2028-02-29']);
  });
  it.each([
    ['a day outside the statement', on('30 11 2026', '31 12 2026', '05 12', '05 01')], ['a day that does not exist', on('31 01 2027', '28 02 2027', '05 02', '29 02')],
    ['a statement so long that the day comes twice', on('30 11 2025', '31 12 2026', '05 06', '05 12')],
  ])('%s refuses the file, with its line', async (_, s) => {
    const day = s.operations[1]!.day;
    expect(await refusal(await statementPdf(s))).toEqual([{ kind: 'pdfLine', line: 1, column: null, value: `0123AB ${day} FRAIS TENUE DE COMPTE | ${day} 2026 | 45,00` }]);
  });
});

describe('nothing is taken unless everything adds up', () => {
  it.each<[string, Partial<PdfStatement>]>([
    ['the debits', { totals: ['45,01', '12 345,60'] }], ['the credits', { totals: ['45,00', '12 345,59'] }], ['the two totals the other way round', { totals: ['12 345,60', '45,00'] }],
    ['the final balance', { closing: ['31 12 2026', '22 300,61 CREDITEUR'] }], ['the sign of the final balance', { closing: ['31 12 2026', '22 300,60 DEBITEUR'] }],
  ])('%s', async (_, change) => {
    expect(await refusal(await statementPdf({ operations: [FEE, TRANSFER], ...change }))).toEqual(issue('pdfTotals'));
  });
  it.each<[string, PdfStatement, string[]]>([
    ['one total for two sides', { operations: [FEE, TRANSFER], totals: ['45,00', ''] }, ['pdfLine']],
    ['two sides without a total', { operations: [FEE, TRANSFER], totals: ['', ''] }, ['pdfLine', 'pdfLine']],
    ['a lone total that leads to the final balance on neither side', { operations: [FEE], totals: ['45,00', ''], closing: ['31 12 2026', '9 955,01 CREDITEUR'] }, ['pdfTotals']],
    ['an amount with a minus', { operations: [TRANSFER, { ...FEE, out: '-45,00' }], totals: ['45,00', '12 345,60'] }, ['pdfLine']],
  ])('%s', async (_, s, kinds) => {
    expect((await refusal(await statementPdf(s))).map(i => i.kind)).toEqual(kinds);
  });
  it('an amount under neither column: its line and page are named', async () => {
    const operations = Array.from({ length: 26 }, (): PdfOperation => FEE);
    operations[25] = { ...FEE, label: 'ENTRE DEUX COLONNES', end: 540 };
    expect(await refusal(await statementPdf({ operations }))).toEqual([{ kind: 'pdfLine', line: 2, column: null, value: '0123AB 05 12 ENTRE DEUX COLONNES | 05 12 2026 | 45,00' }]);
  });
});

describe('a PDF that is no statement we know', () => {
  it.each<[string, StatementFileIssue['kind'], () => Promise<Buffer>]>([
    ['a scan: no text at all', 'pdfScan', () => pdfFile(doc => void doc.addPage().rect(50, 50, 500, 700).fill('#888888'))],
    ['a PDF locked by a password', 'pdfPassword', () => pdfFile(doc => drawStatement(doc, { operations: [FEE] }), { userPassword: 'exemple' })],
    ['another bank', 'pdfBank', () => statementPdf({ operations: [FEE], bank: 'Banque Exemple' })],
    ['another document of this bank', 'pdfBank', () => pdfFile(doc => void doc.addPage().text('Attijariwafa bank : attestation de RIB', 50, 50))],
    ['two statements in one file', 'pdfOne', () => pdfFile(doc => { for (let i = 0; i < 2; i++) drawStatement(doc, { operations: [FEE] }); })],
    ['a statement without its last page', 'pdfOne', () => statementPdf({ operations: [FEE], cut: true })],
    ['a final balance that does not say if it is owed', 'pdfOne', () => statementPdf({ operations: [FEE], closing: ['31 12 2026', '9 955,00'] })],
    ['an account in another currency', 'pdfCurrency', () => statementPdf({ operations: [FEE], currency: 'EURO' })],
    ['no operation, totals of 0,00', 'empty', () => statementPdf({ operations: [] })],
    ['no operation, no total', 'empty', () => statementPdf({ operations: [], totals: ['', ''] })],
  ])('%s', async (_, kind, file) => {
    expect(await refusal(await file())).toEqual(issue(kind));
  });
});

describe('a hostile PDF costs a refusal, never the server', { timeout: 90_000 }, () => {
  afterEach(() => { delete process.env.IMPORT_PARSE_TIMEOUT_MS; delete process.env.IMPORT_PARSE_MEMORY_MB; });
  /** `pages` pages with the same content (packed as zlib does), written by hand. */
  function rawPdf(content: Buffer, pages = 1): Buffer {
    const page = '<</Type/Page/Parent 2 0 R/MediaBox[0 -80000 20000 1000]/Resources<</Font<</F 3 0 R>>>>/Contents 4 0 R>>';
    const kids = Array.from({ length: pages }, (_, i) => `${5 + i} 0 R`).join(' ');
    const objects = ['<</Type/Catalog/Pages 2 0 R>>', `<</Type/Pages/Kids[${kids}]/Count ${pages}>>`, '<</Type/Font/Subtype/Type1/BaseFont/Courier>>', '', ...Array<string>(pages).fill(page)];
    return Buffer.concat([
      Buffer.from('%PDF-1.7\n' + objects.map((o, i) => (o ? `${i + 1} 0 obj\n${o}\nendobj\n` : '')).join('') + `4 0 obj\n<</Filter/FlateDecode/Length ${content.length}>>\nstream\n`),
      content, Buffer.from(`\nendstream\nendobj\ntrailer\n<</Root 1 0 R/Size ${5 + pages}>>\n%%EOF`),
    ]);
  }
  it('a few MB that unpack to 4 GB: the thread is killed long before', async () => {
    const block = deflateRawSync(Buffer.alloc(32 * 1024 * 1024, ' '), { finishFlush: constants.Z_FULL_FLUSH }); // 32 MB of spaces in 32 kB
    const bytes = rawPdf(Buffer.concat([Buffer.from([0x78, 0x9c]), ...Array<Buffer>(128).fill(block), Buffer.from([3, 0, 0, 0, 0, 1])]));
    expect(bytes.length).toBeLessThan(5 * 1024 * 1024);
    process.env.IMPORT_PARSE_MEMORY_MB = '40'; // reached before the time limit on a slow machine too
    const before = process.memoryUsage.rss();
    let peak = 0;
    const watch = setInterval(() => { peak = Math.max(peak, process.memoryUsage.rss() - before); }, 20);
    const { killed } = parserStats();
    await expect(readStatementPdf(bytes)).rejects.toMatchObject({ code: 'unsafe_file' });
    clearInterval(watch);
    expect(parserStats()).toMatchObject({ killed: killed + 1, running: false });
    expect(peak / 1024 / 1024).toBeLessThan(1000);
  });
  it('one that takes too long is stopped; the next file is read', async () => {
    process.env.IMPORT_PARSE_TIMEOUT_MS = '1';
    const bytes = await statementPdf({ operations: [FEE] });
    await expect(readStatementPdf(bytes)).rejects.toMatchObject({ code: 'parse_timeout' });
    delete process.env.IMPORT_PARSE_TIMEOUT_MS;
    expect((await readStatementPdf(bytes)).lines).toHaveLength(1);
  });
  const says = (...texts: [text: string, x: number, y: number][]) => deflateSync(texts.map(([text, x, y]) => `BT /F 10 Tf ${x} ${y} Td (${text}) Tj ET`).join('\n'));
  const long = says(
    ['Attijariwafa bank', 17, 900], ['DIRHAM', 17, 880], ['SOLDE DEPART AU 30 11 2026 9 000,00 CREDITEUR', 17, 860],
    ...Array.from({ length: 5001 }, (_, i): [string, number, number][] => [['0123AB 05 12 FRAIS 05 12 2026', 17, -12 * i], ['1,00', 460, -12 * i]]).flat(),
    ['TOTAL MOUVEMENTS', 17, -70_000], ['5 001,00', 436, -70_000], ['SOLDE FINAL AU 31 12 2026 3 999,00 CREDITEUR', 17, -70_020],
  );
  it.each<[string, string, () => Buffer]>([
    ['201 pages', 'too_many_rows', () => rawPdf(says(['A', 1, 1]), 201)],
    ['half a million characters', 'too_many_rows', () => rawPdf(says(...Array.from({ length: 200 }, (_, i): [string, number, number] => ['A'.repeat(2600), 1, -12 * i])))],
    ['5 001 operations', 'too_many_rows', () => rawPdf(long)],
    ['a file cut short', 'unsupported_type', () => Buffer.from('%PDF-1.7\n1 0 obj\n<<')],
    ['more than 5 MB', 'too_large', () => Buffer.alloc(5 * 1024 * 1024 + 1, '%PDF-')],
  ])('%s', async (_, code, file) => {
    await expect(readStatementPdf(file())).rejects.toMatchObject({ code });
  });
});
