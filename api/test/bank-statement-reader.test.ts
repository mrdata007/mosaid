import { readFile } from 'node:fs/promises';
import { describe, expect, it } from 'vitest';
import { readStatement, checkStatement } from '../src/bank/statement.js';

const period = { start: '2026-11-01', end: '2026-11-30', opening: 12000000n, closing: 17735000n };
const sample = (name: string) => readFile(new URL('./fixtures/bank/' + name, import.meta.url));

describe('synthetic MAD bank layouts', () => {
  for (const bank of ['attijariwafa', 'boa-bmce', 'banque-populaire', 'cih', 'societe-generale-maroc']) {
    it(bank + ' preserves the sign, dates and centimes in CSV and XLSX', async () => {
      const csv = await readStatement(await sample(bank + '.csv'));
      expect(await readStatement(await sample(bank + '.xlsx'))).toEqual(csv);
      expect(csv.map(line => line.amount)).toEqual([6000000n, -4000000n, -15000n, 5000000n, -1250000n]);
      expect(csv[0]).toMatchObject({ date: '2026-11-01', label: 'REM-FICTIF-01', balance: 18000000n });
      expect(checkStatement(period, csv, period.opening)).toEqual([]);
    });
  }
  it('reports each discrepancy in integer centimes and identifies the offending line', async () => {
    const lines = await readStatement(await sample('cih.csv'));
    lines[1]!.balance! += 1n;
    expect(checkStatement({ ...period, start: '2026-11-02', closing: 17753000n }, lines, 12000001n)).toEqual([
      { issue: 'opening', gap: -1n }, { issue: 'date', line: 1 }, { issue: 'running', line: 2, gap: 1n },
      { issue: 'closing', gap: 18000n },
    ]);
  });
  it.each([
    'Date;Libellé;Débit;Crédit\n03/11/2026;X;10,00;5,00',
    'Date;Libellé;Montant;Montant\n03/11/2026;X;10,00;5,00',
    'Date;Libellé;Montant\n31/11/2026;X;10,00',
    'Date;Libellé;Montant\n03/11/2026;X;10,001',
  ])('refuses an ambiguous or invalid source row', async input => {
    await expect(readStatement(Buffer.from(input))).rejects.toThrow();
  });
});

it('accepts an explicit positive sign in MAD and refuses a foreign currency or contradictory sign', async () => {
  const csv = (value: string, currency: string) =>
    Buffer.from('Date;Libellé;Montant;Devise\r\n01/11/2026;Opération fictive;' + value + ';' + currency);
  expect((await readStatement(csv('+0,01', 'MAD')))[0]?.amount).toBe(1n);
  await expect(readStatement(csv('1,00', 'EUR'))).rejects.toThrow();
  await expect(readStatement(csv('(-1,00)', 'MAD'))).rejects.toThrow();
});
