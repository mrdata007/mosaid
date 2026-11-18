import { describe, expect, it } from 'vitest';
import { moneyInput, parseMoney, parseQty, qtyInput } from '../parse';

describe('parseMoney', () => {
  it.each([
    ['1234,50', 123450],
    ['1 234,5', 123450],
    ['1 234,50', 123450],
    ['1.234,50', 123450],
    ['1234.5', 123450],
    ['0,05', 5],
    ['90 720,00 MAD', 9072000],
    ['12', 1200],
  ])('%s -> %i', (text, centimes) => {
    expect(parseMoney(text)).toBe(centimes);
  });

  it.each(['', 'abc', '1,234', '12,345', '-5', '1 2 3,4x'])('refuses %j', (text) => {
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
