// BTP-005 / EPI-011 (trade swarm 2026-11-26): the statement grid as the swarm typed it.
import { describe, expect, it } from 'vitest';
import { ApiFailure } from '../../../api/errors';
import { statementSaveErrorKey } from '../bank-statements';
import { parseStatementGrid, statementAmount, statementDate, statementHeaderIssues } from '../statement-grid';

describe('statementAmount', () => {
  it.each([
    ['200.00', 20000],
    ['+200.00', 20000],
    ['200,00', 20000],
    [' + 200,00 ', 20000],
    ['-1 500,00', -150000],
    ['1.500,00', 150000],
    ['1,500.00', 150000],
    ['125000.00', 12500000],
    ['(200,00)', -20000],
    ['200 DH', 20000],
    ['0,01', 1],
  ])('%s -> %i centimes', (text, centimes) => {
    expect(statementAmount(text)).toBe(centimes);
  });
  it.each(['', 'abc', '1,500', '12,345', '200.001', '--5'])('%s -> unreadable', (text) => {
    expect(statementAmount(text)).toBeNull();
  });
});

describe('statementDate', () => {
  it.each([
    ['2026-11-26', '2026-11-26'],
    [' 2026-11-26 ', '2026-11-26'],
    ['26/11/2026', '2026-11-26'],
    ['26-11-2026', '2026-11-26'],
    ['6.1.2026', '2026-01-06'],
  ])('%s -> %s', (text, iso) => expect(statementDate(text)).toBe(iso));
  it.each(['2026-02-30', '31/04/2026', '26/11/26', 'hier', ''])('%s -> refused', (text) => expect(statementDate(text)).toBeNull());
});

describe('parseStatementGrid', () => {
  it('BTP-005: "2026-11-26 ; Virement Omar Amrani ; 1500.00 ; 125000.00" (spaces around ;) -> one clean row with its balance', () => {
    expect(parseStatementGrid('2026-11-26 ; Virement Omar Amrani ; 1500.00 ; 125000.00')).toEqual({
      rows: [['2026-11-26', 'Virement Omar Amrani', '150000', '12500000']],
      issues: [],
    });
  });

  it('EPI-011: 200.00, +200.00 and 200,00 all read as 200,00 DH', () => {
    for (const amount of ['200.00', '+200.00', '200,00']) {
      expect(parseStatementGrid(`2026-11-26 ; Virement Café Atlas Agadir ; ${amount}`)).toEqual({
        rows: [['2026-11-26', 'Virement Café Atlas Agadir', '20000', null]],
        issues: [],
      });
    }
  });

  it('several lines, a header line, a blank line, tabs from Excel, a trailing empty balance', () => {
    const text = 'Date;Libellé;Montant;Solde\n2026-11-02;Remise chèques;3 000,00;\n\n26/11/2026;Frais bancaires;-12,50;2987,50';
    expect(parseStatementGrid(text)).toEqual({
      rows: [
        ['2026-11-02', 'Remise chèques', '300000', null],
        ['2026-11-26', 'Frais bancaires', '-1250', '298750'],
      ],
      issues: [],
    });
    expect(parseStatementGrid('2026-11-02\tVirement\t1500,00').rows).toEqual([['2026-11-02', 'Virement', '150000', null]]);
  });

  it('PR #63 review: a comma-separated paste is refused with its line; a garbage first line is named, not skipped', () => {
    expect(parseStatementGrid('\n2026-11-26, Virement, 200.00')).toEqual({ rows: [], issues: [{ line: 2, kind: 'separator', value: ',' }] });
    expect(parseStatementGrid('xx ; yy ; zz\n2026-11-26 ; Virement ; 200,00').issues).toEqual([
      { line: 1, kind: 'date', value: 'xx' },
      { line: 1, kind: 'amount', value: 'zz' },
    ]);
    // a real header line is still skipped
    expect(parseStatementGrid('Date opération ; Libellé ; Montant\n2026-11-26 ; Virement ; 200,00').rows).toEqual([['2026-11-26', 'Virement', '20000', null]]);
  });

  it('names each fault with its line; nothing is sent while one remains', () => {
    const text = ['2026-11-01 ; Ok ; 10,00', '2026-13-01 ; Mauvaise date ; 10,00', '2026-11-03 ;  ; 10,00', '2026-11-04 ; Montant ; 1,500', '2026-11-05 ; Zéro ; 0,00', '2026-11-06 ; Trop ; 1 ; 2 ; 3', '2026-11-07 ; Solde ; 5,00 ; abc'].join('\n');
    expect(parseStatementGrid(text)).toEqual({
      rows: [],
      issues: [
        { line: 2, kind: 'date', value: '2026-13-01' },
        { line: 3, kind: 'label', value: '' },
        { line: 4, kind: 'amount', value: '1,500' },
        { line: 5, kind: 'zero', value: '0,00' },
        { line: 6, kind: 'columns', value: '5' },
        { line: 7, kind: 'balance', value: 'abc' },
      ],
    });
  });

  it('the preview of a file (sep=; line, quoted label holding ;) keeps its line numbers', () => {
    expect(parseStatementGrid('sep=;\n2026-11-03;"Essai; fictif";-0.01;')).toEqual({ rows: [['2026-11-03', 'Essai; fictif', '-1', null]], issues: [] });
    expect(parseStatementGrid('sep=;\n2026-11-03;"Essai";x;').issues).toEqual([{ line: 2, kind: 'amount', value: 'x' }]);
  });
});

describe('statementHeaderIssues', () => {
  it('both dates, Du before Au, both balances (123500 / 125 000,00 / +1.5), at least one line', () => {
    expect(statementHeaderIssues({ start: '2026-11-01', end: '2026-11-30', opening: '123500', closing: '125 000,00' }, 1)).toEqual([]);
    expect(statementHeaderIssues({ start: '2026-11-30', end: '2026-11-01', opening: 'x', closing: '' }, 0)).toEqual(['period', 'opening', 'closing', 'empty']);
    expect(statementHeaderIssues({ start: '', end: '', opening: '+1.5', closing: '-2' }, 1)).toEqual(['start', 'end']);
  });
});

describe('statementSaveErrorKey', () => {
  it('server refusals in words; anything else -> the generic state', () => {
    expect(statementSaveErrorKey(new ApiFailure(400, 'invalid_input'))).toBe('saveInvalid');
    expect(statementSaveErrorKey(new ApiFailure(409, 'duplicate_document'))).toBe('saveDuplicate');
    expect(statementSaveErrorKey(new ApiFailure(404, 'not_found'))).toBe('saveAccount');
    expect(statementSaveErrorKey(new ApiFailure(500, 'internal'))).toBeNull();
    expect(statementSaveErrorKey(new Error('x'))).toBeNull();
  });
});
