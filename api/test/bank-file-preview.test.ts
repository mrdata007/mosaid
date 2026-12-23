import { readFile } from 'node:fs/promises';
import Fastify from 'fastify';
import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { bankStatementPreview, bankStatementRefusal } from '@erp/contract';
import { seedCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { registerBankPreview } from '../src/bank/preview.js';
import { webCookies } from '../src/http.js';
import { statementPdf, type PdfOperation } from './fixtures-bank-pdf.js';
import { xlsxFile } from './fixtures-imports.js';
import { bearer, fakeSessions, poolFor } from './helpers.js';

const server = Fastify({ logger: false });
let db: TestDb;
let pool: ReturnType<typeof poolFor>;
beforeAll(async () => {
  db = await createTestDb();
  const company = await seedCompany(db, 'Simulation relevé');
  pool = poolFor(db);
  const session = (userId: string) => ({ companyId: company.companyId, userId, deviceId: company.deviceId });
  registerBankPreview(server, {
    pool, sessions: fakeSessions({ reader: session(company.userIds.worker), importer: session(company.userIds.owner) }),
    cookies: webCookies(false), now: () => new Date(), uploadIpMax: 10
  });
  await server.ready();
});
afterAll(async () => { await server.close(); await pool?.end(); await db?.db.close(); });
const upload = (token: string, bytes: Buffer) => server.inject({
  method: 'POST', url: '/v1/bank/statements/preview',
  headers: { ...bearer(token), 'content-type': 'application/octet-stream' }, payload: bytes
});
it('checks the caller before parsing a malformed PDF', async () => {
  const pdf = Buffer.from('%PDF-1.5\n');
  expect((await upload('invalid', pdf)).statusCode).toBe(401);
  expect((await upload('reader', pdf)).statusCode).toBe(403);
  expect((await upload('importer', pdf)).json()).toEqual({ code: 'unsupported_type' });
});
it('accepts XLSX and masks an account number in CSV before returning a non-cacheable preview', async () => {
  const bytes = await readFile(new URL('./fixtures/bank/boa-bmce.xlsx', import.meta.url));
  const result = await upload('importer', bytes);
  expect(result.statusCode).toBe(200);
  expect(result.headers['cache-control']).toBe('no-store');
  expect(result.json().rows).toHaveLength(5);
  expect(result.json().rows[0]).toEqual(['2026-11-01', 'REM-FICTIF-01', '6000000', '18000000']);
  const secret = '0000 1111 2222 3333 4444 5555';
  const csv = await upload('importer', Buffer.from('Date;Libellé;Montant\n03/11/2026;VIR ' + secret + ';+1,20'));
  expect(csv.json().rows).toEqual([['2026-11-03', 'Virement — masqué', '120', null]]);
  expect(Object.keys(csv.json()).sort()).toEqual(['fileSha256', 'rows']); // no line left out: the answer an older screen expects
});

const lines = (...rows: string[]) => Buffer.from(rows.join('\n'));
const RIB = '007 780 0001234567890123 45';
it('reads a file with its balance lines, and tells which lines it left out', async () => {
  const result = await upload('importer', lines('BANQUE FICTIVE', 'Date;Libellé;Débit;Crédit;Solde', '01/11/2026;SOLDE PRECEDENT;;;100,00', '03/11/2026;FRAIS;45,00;;55,00', `;Compte ${RIB};;;`, ';TOTAL;45,00;0,00;'));
  expect(result.statusCode).toBe(200);
  expect(bankStatementPreview.parse(result.json())).toMatchObject({
    rows: [['2026-11-03', 'FRAIS', '-4500', '5500']],
    skipped: [{ line: 3, kind: 'balance', text: 'SOLDE PRECEDENT' }, { line: 5, kind: 'text', text: 'Virement — masqué' }, { line: 6, kind: 'balance', text: 'TOTAL' }],
  });
});
it('names the other sheets of a workbook, an account number masked', async () => {
  const statement = { name: 'Relevé', rows: [['Date', 'Libellé', 'Montant', 'Sens'], ['21/12/2026', 'FRAIS', 45, 'D']] };
  const result = await upload('importer', xlsxFile({ sheets: [statement, { name: 'Janvier', rows: [['x']] }, { name: RIB, rows: [['x']] }] }));
  expect(bankStatementPreview.parse(result.json())).toMatchObject({
    rows: [['2026-12-21', 'FRAIS', '-4500', null]], unread: [{ kind: 'sheet', name: 'Janvier' }, { kind: 'sheet', name: 'Virement — masqué' }],
  });
  const refused = await upload('importer', xlsxFile({ sheets: [{ name: RIB, rows: [['x']] }, statement] }));
  expect(bankStatementRefusal.parse(refused.json()).issues).toMatchObject([{ kind: 'headings' }, { kind: 'sheet', value: 'Virement — masqué' }]);
  expect(result.body + refused.body).not.toMatch(/0001234|7890123/);
});
it('refuses an unreadable file with the line and the column, the first 20 faults and how many in all', async () => {
  const result = await upload('importer', lines('Date;Libellé;Montant;Sens', '03/11/2026;FRAIS;45,00;X', ...Array<string>(24).fill('11/23/2026;FRAIS;45,00;D')));
  expect([result.statusCode, result.json().code, result.headers['cache-control']]).toEqual([400, 'invalid_input', 'no-store']);
  const { issues, count } = bankStatementRefusal.parse(result.json());
  expect([issues.length, count]).toEqual([20, 25]);
  expect(issues.slice(0, 2)).toEqual([{ kind: 'direction', line: 2, column: 'Sens', value: 'X' }, { kind: 'date', line: 3, column: 'Date', value: '11/23/2026' }]);
});
it('never repeats an account number in a refusal, even one that a long text would cut in two', async () => {
  const result = await upload('importer', lines('Date;Libellé;Débit;Crédit', `${RIB};FRAIS;45,00;`, `03/11/2026;FRAIS;${'x'.repeat(65)} ${RIB};`, `03/11/2026;${'y'.repeat(2001)};45,00;`));
  expect(bankStatementRefusal.parse(result.json()).issues).toEqual([
    { kind: 'date', line: 2, column: 'Date', value: 'Virement — masqué' }, { kind: 'amount', line: 3, column: 'Débit', value: 'Virement — masqué' },
    { kind: 'tooLong', line: 4, column: 'Libellé', value: 'y'.repeat(79) + '…' },
  ]);
  expect(result.body).not.toMatch(/0001234|7890123/);
});
describe('a statement in PDF', () => {
  const fee: PdfOperation = { day: '05 12', label: 'FRAIS TENUE DE COMPTE', out: '45,00' };
  it('gives the same answer as a CSV, account numbers masked, and nothing of the name and address at the top', async () => {
    const operations: PdfOperation[] = [fee, { day: '08 12', label: 'VIR COMPTE 0001234567890123', into: '1 000,00' }, { ...fee, out: '0,00' }];
    const result = await upload('importer', await statementPdf({ operations }));
    expect([result.statusCode, result.headers['cache-control']]).toEqual([200, 'no-store']);
    expect(bankStatementPreview.parse(result.json())).toMatchObject({
      rows: [['2026-12-05', 'FRAIS TENUE DE COMPTE', '-4500', null], ['2026-12-08', 'Virement — masqué', '100000', null]],
      skipped: [{ line: 3, kind: 'zero', text: 'FRAIS TENUE DE COMPTE' }],
    });
    // the file's fingerprint is left out: a random hash can hold 2222 by chance
    const { fileSha256, ...answer } = result.json() as { fileSha256: string };
    expect(fileSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(answer)).not.toMatch(/SOCIETE|EXEMPLE|0001234|2222/);
  });
  it('refuses with the page and the line itself, not hidden as an account number', async () => {
    const result = await upload('importer', await statementPdf({ operations: [{ ...fee, end: 540 }] }));
    expect([result.statusCode, result.json().code]).toEqual([400, 'invalid_input']);
    expect(bankStatementRefusal.parse(result.json())).toEqual({
      issues: [{ kind: 'pdfLine', line: 1, column: null, value: '0123AB 05 12 FRAIS TENUE DE COMPTE | 05 12 2026 | 45,00' }], count: 1,
    });
  });
});
