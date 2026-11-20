import { describe, expect, it } from 'vitest';
import { decodeText, parseCsv } from '../../src/imports/csv.js';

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

  it('guesses from the first filled line when blank lines come first', () => {
    expect(parseCsv('\r\n\r\na;b\n1;2\n')).toEqual([[''], [''], ['a', 'b'], ['1', '2']]);
  });

  it('honours an Excel "sep=" first line', () => {
    expect(parseCsv('sep=;\r\na,b;c\r\n1;2\r\n')).toEqual([
      ['a,b', 'c'],
      ['1', '2'],
    ]);
  });

  it('an unclosed quote is an error, not a silent cut', () => {
    expect(() => parseCsv('a,b\n"oops,1\n')).toThrow('csv_unclosed_quote');
  });

  it('stops early past the caps', () => {
    expect(() => parseCsv('a\n1\n2\n3\n', { maxRecords: 3 })).toThrow('csv_too_many_rows');
    expect(parseCsv('a\n1\n2\n', { maxRecords: 3 })).toHaveLength(3);
    expect(() => parseCsv('a;b;c;d\n', { maxFields: 3 })).toThrow('csv_too_many_columns');
    expect(() => parseCsv(';'.repeat(100_000), { maxFields: 60 })).toThrow('csv_too_many_columns');
  });
});

describe('decodeText', () => {
  it('UTF-8 (with BOM kept for parseCsv)', () => {
    const r = decodeText(new TextEncoder().encode('﻿Nom;Ville\nÉcole;Fès\n'));
    expect(r?.encoding).toBe('utf-8');
    expect(parseCsv(r!.text)).toEqual([
      ['Nom', 'Ville'],
      ['École', 'Fès'],
    ]);
  });

  it('Windows-1252 (French Excel): é è à ç € œ', () => {
    // "Désignation;Prix\nCrème brûlée;12€\nŒuvre;ç\n" in Windows-1252
    const bytes = Uint8Array.from([
      ...Buffer.from('D'), 0xe9, ...Buffer.from('signation;Prix\nCr'), 0xe8, ...Buffer.from('me br'), 0xfb, ...Buffer.from('l'), 0xe9,
      ...Buffer.from('e;12'), 0x80, 0x0a, 0x8c, ...Buffer.from('uvre;'), 0xe7, 0x0a,
    ]);
    const r = decodeText(bytes);
    expect(r?.encoding).toBe('windows-1252');
    expect(parseCsv(r!.text)).toEqual([
      ['Désignation', 'Prix'],
      ['Crème brûlée', '12€'],
      ['Œuvre', 'ç'],
    ]);
  });

  it('refuses a NUL byte and bytes Windows-1252 leaves undefined', () => {
    expect(decodeText(Uint8Array.from([0x61, 0x00, 0x62]))).toBeNull();
    expect(decodeText(Uint8Array.from([0x61, 0x81, 0x62]))).toBeNull();
  });
});
