// #350: a file cell typed on an Arabic keyboard (Arabic-Indic digits, Arabic decimal and thousands marks) is read
// like the same number in Western digits, by every number parser of the importers. Pure: no database.
import { parseMoney } from '@erp/contract';
import { describe, expect, it } from 'vitest';
import { parseVatBp } from '../src/imports/targets/items.js';
import { parseDecimal } from '../src/imports/targets/price-rules.js';
import { parseQty } from '../src/imports/targets/stock-opening.js';

const PRICE = '١٢٫٥٠'; // 12.50
const BIG = '١٬٢٣٤٫٥'; // 1,234.5

describe('Arabic-Indic numerals in import cells (#350)', () => {
  it('amounts', () => {
    expect(parseMoney(PRICE)).toEqual({ ok: true, centimes: 1250 });
    expect(parseMoney(BIG)).toEqual({ ok: true, centimes: 123450 });
    expect(parseMoney('۱۲')).toEqual({ ok: true, centimes: 1200 });
    expect(parseMoney('1٢')).toEqual({ ok: true, centimes: 1200 });
    expect(parseMoney('12,50')).toEqual({ ok: true, centimes: 1250 });
  });
  it('quantities', () => {
    expect(parseQty('٢')).toEqual({ ok: true, milli: 2000n, qty: 2 });
    expect(parseQty(PRICE)).toEqual({ ok: true, milli: 12500n, qty: 12.5 });
    expect(parseQty(BIG)).toEqual({ ok: true, milli: 1234500n, qty: 1234.5 });
  });
  it('decimals and VAT rates', () => {
    expect(parseDecimal('١٫٥', 2)).toBe(1.5);
    expect(parseDecimal('٢٠', 2)).toBe(20);
    expect(parseVatBp('٢٠')).toBe(2000);
    expect(parseVatBp('٧٫٥')).toBe(750);
  });
  it('still refuses what was refused', () => {
    expect(parseMoney('١٢٫٥٠٠').ok).toBe(false);
    expect(parseDecimal('١٫٢٣٤', 2)).toBeNull();
  });
});
