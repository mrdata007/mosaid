import { describe, expect, it } from 'vitest';
import { dateText, moneyInput, normalizeNumberText, parseDateText, parseMoney, parseQty, parseStockQty, qtyInput } from '../parse';

describe('parseMoney', () => {
  it.each([
    ['1234,50', 123450],
    ['1 234,5', 123450],
    ['1 234,50', 123450],
    ['1\u00a0234,50', 123450], // as amounts are shown since the space was widened; the narrow one still pastes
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

// #350: an Arabic keyboard types Arabic-Indic digits and the Arabic decimal / thousands marks
describe('normalizeNumberText', () => {
  it.each([
    ['\u0662', '2'],
    ['\u0661\u0662\u066b\u0665\u0660', '12.50'],
    ['\u0661\u066c\u0662\u0663\u0664\u066b\u0665', '1234.5'],
    ['\u06f1\u06f2', '12'],
    ['1\u0662', '12'],
    ['1 234,5', '1234,5'],
    ['12.50', '12.50'],
  ])('%s -> %s', (text, out) => {
    expect(normalizeNumberText(text)).toBe(out);
  });
  it('puts the Arabic decimal mark where asked', () => {
    expect(normalizeNumberText('\u0661\u066b\u0665', ',')).toBe('1,5');
  });
});

describe('Arabic-Indic numerals in parseMoney / parseQty (#350)', () => {
  it.each([
    ['\u0662', 200],
    ['\u0661\u0662\u066b\u0665\u0660', 1250],
    ['\u0661\u066c\u0662\u0663\u0664\u066b\u0665', 123450],
    ['\u06f1\u06f2', 1200],
    ['1\u0662', 1200],
    ['\u0661\u0662\u066b\u0665\u0660 DH', 1250],
  ])('money %s -> %i', (text, centimes) => {
    expect(parseMoney(text)).toBe(centimes);
  });
  it.each(['\u0661\u0662\u066b\u0663\u0664\u0665', '\u0661\u0662\u066b\u0665\u0660\u0660'])('money refuses 3 Arabic decimals %j', (text) => {
    expect(parseMoney(text)).toBeNull();
  });
  it.each([
    ['\u0662', 2],
    ['\u0661\u066b\u0665', 1.5],
    ['\u0661\u0662\u066b\u0665\u0660', 12.5],
    ['\u0661\u066c\u0662\u0663\u0664\u066b\u0665', 1234.5],
    ['1\u0662', 12],
  ])('qty %s -> %d', (text, n) => {
    expect(parseQty(text)).toBe(n);
  });
  it('keeps refusing what was refused', () => {
    expect(parseQty('\u0661\u066b')).toBeNull();
    expect(parseQty('x\u0662')).toBeNull();
  });
});

// review of #356: S1 (U+066C only as well-formed thousands groups) and S4 (the Arabic comma U+060C)
describe('Arabic thousands and comma marks (#350 review)', () => {
  it('S1: a misplaced thousands mark is refused, a well-formed one is read', () => {
    for (const t of ['\u0661\u0662\u066c\u0665\u0660', '\u0661\u0662\u066c\u0665', '\u0661\u0662\u0663\u0664\u066c\u0665\u0666\u0667']) {
      expect(parseMoney(t), t).toBeNull();
      expect(parseQty(t), t).toBeNull();
    }
    expect(parseQty('\u0661\u066c\u0662\u0663\u0664\u066b\u0665')).toBe(1234.5);
    expect(parseQty('\u0661\u066c\u0662\u0663\u0664\u066c\u0665\u0666\u0667')).toBe(1234567);
    expect(parseMoney('\u0661\u066c\u0662\u0663\u0664\u066c\u0665\u0666\u0667')).toBe(123456700);
    expect(parseMoney('\u0661\u0662\u066c\u0665\u0660\u0660')).toBe(1250000);
  });
  it('S4: the Arabic comma is a decimal comma', () => {
    expect(parseMoney('\u0661\u0662\u060c\u0665\u0660')).toBe(1250);
    expect(parseQty('\u0661\u0662\u060c\u0665')).toBe(12.5);
    expect(parseMoney('\u0661\u060c\u0662\u0663\u0664')).toBeNull();
  });
});

it('rounds once before stock conversion for both decimal scripts', () => {
  expect(['1.2344', '1,2345', '٠٫٠٠٠٤', '۱٫۰۰۰۵', '', '-2'].map(parseStockQty)).toEqual([1.234, 1.235, 0, 1.001, null, null]);
});
