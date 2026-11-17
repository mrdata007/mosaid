import { describe, expect, it } from 'vitest';
import { FIELDS, normHeader, resolveColumns } from '../src/spec.js';
import { parseCsv, tableFromCsv } from '../src/table.js';

describe('parseCsv', () => {
  it('quotes, doubled quotes, commas and newlines inside quotes, CRLF, BOM', () => {
    const s = '﻿a,b,c\r\n"x, y","he said ""hi""","line1\nline2"\r\n1,,3\r\n';
    expect(parseCsv(s)).toEqual([
      ['a', 'b', 'c'],
      ['x, y', 'he said "hi"', 'line1\nline2'],
      ['1', '', '3'],
    ]);
  });

  it('guesses ; (Excel FR) and tab from the header line', () => {
    expect(parseCsv('a;b\n"1,5";2\n')).toEqual([
      ['a', 'b'],
      ['1,5', '2'],
    ]);
    expect(parseCsv('a\tb\n1\t2')).toEqual([
      ['a', 'b'],
      ['1', '2'],
    ]);
  });

  it('an unclosed quote is an error, not a silent cut', () => {
    expect(() => parseCsv('a,b\n"oops,1\n')).toThrow('csv_unclosed_quote');
  });

  it('tableFromCsv: blank cells -> null, empty lines dropped, row numbers are file lines', () => {
    const t = tableFromCsv('x.csv', 'a,b\n1,\n\n,\n3,4\n');
    expect(t.headers).toEqual(['a', 'b']);
    expect(t.rows).toEqual([
      ['1', null],
      ['3', '4'],
    ]);
    expect(t.rowNumbers).toEqual([2, 5]);
  });
});

describe('headers', () => {
  it('normHeader drops accents, case and punctuation', () => {
    expect(normHeader("Date d'échéance")).toBe('date d echeance');
    expect(normHeader('  N° TVA ')).toBe('n tva');
    expect(normHeader('partner_id/id')).toBe('partner id/id');
    expect(normHeader('Montant dû')).toBe('montant du');
  });

  it('accented, unaccented and upper-case French labels all resolve', () => {
    for (const h of [
      ['Numéro', 'Date de facturation', "Date d'échéance", 'Partenaire', 'Montant dû'],
      ['NUMERO', 'DATE DE FACTURATION', 'DATE D ECHEANCE', 'PARTENAIRE', 'MONTANT DU'],
      ['name', 'invoice_date', 'invoice_date_due', 'partner_id', 'amount_residual'],
    ]) {
      const c = resolveColumns(h, FIELDS.customer_invoices);
      expect(c.missing).toEqual([]);
      expect(c.index).toMatchObject({ number: 0, date: 1, due_date: 2, partner: 3, residual: 4 });
    }
  });

  it('partner_id and partner_id/id are two different columns', () => {
    const c = resolveColumns(['name', 'invoice_date', 'partner_id/id', 'partner_id', 'amount_residual'], FIELDS.supplier_bills);
    expect(c.index.partner_ref).toBe(2);
    expect(c.index.partner).toBe(3);
  });

  it('missing required columns are listed; unknown ones are only reported', () => {
    const c = resolveColumns(['Nom', 'Couleur préférée'], FIELDS.customer_invoices);
    expect(c.missing).toEqual(['date', 'partner']);
    expect(c.unused).toEqual(['Couleur préférée']);
  });
});
