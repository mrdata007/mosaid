import { describe, expect, it } from 'vitest';
import { dateText, moneyInput, parseDateText, parseMoney, parseQty, qtyInput } from '../parse';

describe('parseMoney', () => {
  it.each([
    ['1234,50', 123450],
    ['1 234,5', 123450],
    ['1 234,50', 123450],
    ['1.234,50', 123450],
    ['1234.5', 123450],
    ['0,05', 5],
    ['90 720,00 MAD', 9072000],
    ['90 720,00 DH', 9072000],
    ['1 200,50', 120050],
    ['1200.5 dh', 120050],
    ['1 200,50 MAD', 120050],
    ['1 200,50 Dhs', 120050],
    ['1 200,50 DH', 120050],
    ['12', 1200],
  ])('%s -> %i', (text, centimes) => {
    expect(parseMoney(text)).toBe(centimes);
  });

  it.each(['', 'abc', '1,234', '12,345', '-5', '1 2 3,4x', 'DH', '12 EUR', 'MAD 12'])('refuses %j', (text) => {
    expect(parseMoney(text)).toBeNull();
  });

  it('round trip with the input format', () => {
    for (const c of [0, 5, 100, 123450, 9072000]) expect(parseMoney(moneyInput(c))).toBe(c);
    expect(moneyInput(123450)).toBe('1234,50');
  });
});

describe('quantities', () => {
  it('parses comma or dot', () => {
    expect(parseQty('1,5')).toBe(1.5);
    expect(parseQty('2')).toBe(2);
    expect(parseQty('x')).toBeNull();
    expect(parseQty('')).toBeNull();
  });

  it('shows the database decimal without trailing zeros', () => {
    expect(qtyInput('12.500')).toBe('12,5');
    expect(qtyInput('3.000')).toBe('3');
  });
});

describe('dates (dd/mm/yyyy shown, ISO kept)', () => {
  it.each([
    ['16/12/2026', '2026-12-16'],
    ['1/2/27', '2027-02-01'],
    ['01.02.2027', '2027-02-01'],
    ['1-2-2027', '2027-02-01'],
    ['16122026', '2026-12-16'],
    ['161226', '2026-12-16'],
    ['29/02/2028', '2028-02-29'],
    // G2: an Arabic keyboard's digits (Arabic-Indic and Persian) read as 0-9
    ['١٦/١٢/٢٠٢٦', '2026-12-16'],
    ['۱۶/۱۲/۲۰۲۶', '2026-12-16'],
    ['', null],
    ['  ', null],
  ])('%j -> %j', (text, iso) => {
    expect(parseDateText(text)).toBe(iso);
  });

  it.each(['31/02/2026', '29/02/2027', '00/01/2026', '12/13/2026', '2026-12-16', '1612', 'demain', '16/12/1800'])('%j is invalid', (text) => {
    expect(parseDateText(text)).toBe('invalid');
  });

  it('ISO -> dd/mm/yyyy, empty for nothing', () => {
    expect(dateText('2026-12-16')).toBe('16/12/2026');
    expect(dateText(null)).toBe('');
  });
});
