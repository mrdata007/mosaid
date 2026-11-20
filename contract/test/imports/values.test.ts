// Copied from tools/odoo-import/test/values.test.ts, plus the import-only cases.
import { describe, expect, it } from 'vitest';
import { cellText, normalizeIce, parseBool, parseDate, parseMoney } from '../../src/imports/values.js';

describe('parseMoney -> integer centimes, never a float sum', () => {
  it.each([
    ['1234.56', 123456],
    ['1234,56', 123456],
    ['1 234,56', 123456],
    ['1 234,56', 123456],
    ['1 234,56', 123456],
    ['1 234,5', 123450],
    ['1 234,50 DH', 123450],
    ['12 000,00 DH', 1200000],
    ['12 000,00 MAD', 1200000],
    ['1.234,56', 123456],
    ['1.234.567,89', 123456789],
    ['1,234,567.89', 123456789],
    ['0', 0],
    ['-15,5', -1550],
    ['(15.50)', -1550],
    ['15.', 1500],
  ])('%s -> %d', (raw, want) => {
    expect(parseMoney(raw)).toEqual({ ok: true, centimes: want });
  });

  it('numbers from XLSX cells', () => {
    expect(parseMoney(1234.56)).toEqual({ ok: true, centimes: 123456 });
    expect(parseMoney(0.1 + 0.2)).toEqual({ ok: true, centimes: 30 });
    expect(parseMoney(10)).toEqual({ ok: true, centimes: 1000 });
  });

  it.each([['abc'], ['1,234'], ['1.234'], ['12.345'], ['1,2,3'], ['1.5.6,7.8']])('refuses %s', (raw) => {
    expect(parseMoney(raw).ok).toBe(false);
  });

  it('1,234 is refused as ambiguous', () => {
    expect(parseMoney('1,234')).toEqual({ ok: false, reason: 'ambiguous_amount' });
  });

  it('refuses more than 2 decimals from a number cell, blank and booleans', () => {
    expect(parseMoney(1.234).ok).toBe(false);
    expect(parseMoney('').ok).toBe(false);
    expect(parseMoney(null).ok).toBe(false);
    expect(parseMoney(true).ok).toBe(false);
  });
});

describe('parseDate -> YYYY-MM-DD', () => {
  it.each([
    ['2025-03-14', '2025-03-14'],
    ['2025-03-14 10:22:00', '2025-03-14'],
    ['14/03/2025', '2025-03-14'],
    ['14-03-2025', '2025-03-14'],
    ['14.03.2025', '2025-03-14'],
    ['4/3/2025', '2025-03-04'],
  ])('%s', (raw, want) => {
    expect(parseDate(raw)).toEqual({ ok: true, date: want });
  });

  it('Date cells (UTC midnight)', () => {
    expect(parseDate(new Date(Date.UTC(2025, 0, 31)))).toEqual({ ok: true, date: '2025-01-31' });
  });

  it.each([['31/02/2025'], ['2025-13-01'], ['hier'], ['']])('refuses %s', (raw) => {
    expect(parseDate(raw).ok).toBe(false);
  });
});

describe('parseBool', () => {
  it.each([
    ['Vrai', true],
    ['True', true],
    ['1', true],
    ['oui', true],
    ['Société', true],
    ['company', true],
    ['نعم', true],
    ['Faux', false],
    ['false', false],
    ['0', false],
    ['Particulier', false],
    ['person', false],
    ['Individu', false],
    ['لا', false],
  ])('%s -> %s', (raw, want) => {
    expect(parseBool(raw)).toBe(want);
  });
  it('unknown -> null', () => {
    expect(parseBool('peut-être')).toBeNull();
    expect(parseBool(true)).toBe(true);
  });
});

describe('normalizeIce', () => {
  it('15 digits, spaces / dots / dashes removed', () => {
    expect(normalizeIce('999 999 999 000 001')).toEqual({ ice: '999999999000001' });
    expect(normalizeIce('999.999.999.000.002')).toEqual({ ice: '999999999000002' });
    expect(normalizeIce('999-999-999-000-004')).toEqual({ ice: '999999999000004' });
  });
  it('not 15 digits -> warning, no ICE (14 digits refused)', () => {
    expect(normalizeIce('12345')).toEqual({ ice: null, warning: 'ice_format' });
    expect(normalizeIce('99999999900000')).toEqual({ ice: null, warning: 'ice_format' });
    expect(normalizeIce('MA99999999900000X')).toEqual({ ice: null, warning: 'ice_format' });
  });
  it('blank -> nothing', () => {
    expect(normalizeIce(null)).toEqual({ ice: null });
  });
  it('a 15-digit number cell keeps its leading digits', () => {
    expect(normalizeIce(999999999000003)).toEqual({ ice: '999999999000003' });
  });
  it('a number cell that lost its leading zeros -> padded back, with a warning to verify', () => {
    expect(normalizeIce(1234567000089)).toEqual({ ice: '001234567000089', warning: 'ice_padded' });
  });
});

describe('cellText', () => {
  it('trims and collapses, blank -> null, numbers as text', () => {
    expect(cellText('  a  b ')).toBe('a b');
    expect(cellText('   ')).toBeNull();
    expect(cellText(12)).toBe('12');
    expect(cellText(null)).toBeNull();
  });
});
