// Copied from tools/odoo-import/test/values.test.ts, plus the import-only cases.
import { describe, expect, it } from 'vitest';
import { cellText, normalizeDigits, normalizeEmail, normalizeIce, normalizeNumberText, normalizePhone, parseBool, parseDate, parseMoney } from '../../src/imports/values.js';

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

describe('normalizePhone (BUG-13): one stored form, junk refused', () => {
  it.each<[string | number, string]>([
    ['0612345678', '0612345678'],
    ['06 12 34 56 78', '0612345678'],
    ['06.12.34.56.78', '0612345678'],
    ['06-12-34-56-78', '0612345678'],
    ['(05) 22 11 22 33', '0522112233'],
    ['+212 6 12 34 56 78', '0612345678'],
    ['+212612345678', '0612345678'],
    ['+212 (0)6 12 34 56 78', '0612345678'],
    ['00212612345678', '0612345678'],
    ['00 212 6 12 34 56 78', '0612345678'],
    ['212612345678', '0612345678'],
    [212612345678, '0612345678'],
    ['+33 1 23 45 67 89', '+33123456789'],
    ['0033123456789', '+33123456789'],
  ])('%j -> %s', (cell, phone) => {
    expect(normalizePhone(cell)).toEqual({ ok: true, phone });
  });

  it('9 digits lost their 0 (number cell or text): padded back, flagged', () => {
    expect(normalizePhone(612345678)).toEqual({ ok: true, phone: '0612345678', padded: true });
    expect(normalizePhone('612345678')).toEqual({ ok: true, phone: '0612345678', padded: true });
  });

  it('blank -> null; junk refused', () => {
    expect(normalizePhone(null)).toEqual({ ok: true, phone: null });
    expect(normalizePhone('  ')).toEqual({ ok: true, phone: null });
    for (const junk of ['abc', '06 12 34', '0612345678901234', '+212 12345', '0412345678', 'tel: 0612345678', true, -612345678, 6.12])
      expect(normalizePhone(junk), String(junk)).toEqual({ ok: false });
  });
});

// 2026-12-22: the « E-mail » column of a customers file (kept by customers.set_mail)
describe('normalizeEmail: one address, as the customer card keeps it', () => {
  it.each([
    ['contact@atlas.test', 'contact@atlas.test'],
    ['  Contact@Atlas.TEST ', 'contact@atlas.test'],
    ['prenom.nom+devis@ventes.atlas.co.test', 'prenom.nom+devis@ventes.atlas.co.test'],
    // marks nobody sees, copied with the address from an Arabic page or a web page
    ['\u200Fcontact@atlas.test\u200B', 'contact@atlas.test'],
    ['\u2066contact@atlas.test\u2069\u00A0', 'contact@atlas.test'],
  ])('%s', (cell, email) => {
    expect(normalizeEmail(cell)).toEqual({ ok: true, email });
  });

  it('blank, or a cell that only says "none" with a sign -> null', () => {
    for (const empty of [null, '', '   ', '-', '--', '/', '.']) expect(normalizeEmail(empty), String(empty)).toEqual({ ok: true, email: null });
  });

  it('several addresses in one cell: refused, never guessed', () => {
    for (const two of ['a@atlas.test; b@atlas.test', 'a@atlas.test,b@atlas.test', 'a@atlas.test / b@atlas.test', 'a@atlas.test\nb@atlas.test', 'a@atlas.test ou b@atlas.test'])
      expect(normalizeEmail(two), two).toEqual({ ok: false, reason: 'email_several' });
  });

  it('anything no mail server would take: refused, also when the database alone would let it through', () => {
    for (const bad of ['contact', 'contact@atlas', '@atlas.test', 'contact@@atlas.test', 'contact @atlas.test', 'contact@atlas.test;', '<contact@atlas.test>', 'Atlas <contact@atlas.test>', 'mailto:contact@atlas.test', 'a..b@atlas.test', 'n/a', 612345678, true])
      expect(normalizeEmail(bad), String(bad)).toEqual({ ok: false, reason: 'email_format' });
  });

  it('254 characters at most, as customers.set_mail', () => {
    const domain = '@atlas.test';
    expect(normalizeEmail('x'.repeat(254 - domain.length) + domain).ok).toBe(true);
    expect(normalizeEmail('x'.repeat(255 - domain.length) + domain)).toEqual({ ok: false, reason: 'too_long' });
  });
});

// #350: a file typed on an Arabic keyboard
describe('Arabic-Indic numerals (#350)', () => {
  it('normalizeNumberText: digits, decimal mark, thousands mark', () => {
    expect(normalizeNumberText('\u0662')).toBe('2');
    expect(normalizeNumberText('\u0661\u0662\u066b\u0665\u0660')).toBe('12.50');
    expect(normalizeNumberText('\u0661\u066c\u0662\u0663\u0664\u066b\u0665')).toBe('1234.5');
    expect(normalizeNumberText('\u06f1\u06f2')).toBe('12');
    expect(normalizeNumberText('1\u0662')).toBe('12');
    expect(normalizeNumberText('\u0661\u066b\u0665', ',')).toBe('1,5');
  });
  it('parseMoney reads them like Western digits', () => {
    expect(parseMoney('\u0661\u0662\u066b\u0665\u0660')).toEqual({ ok: true, centimes: 1250 });
    expect(parseMoney('\u0661\u066c\u0662\u0663\u0664\u066b\u0665')).toEqual({ ok: true, centimes: 123450 });
    expect(parseMoney('\u0661\u0662\u066b\u0665\u0660\u0660').ok).toBe(false);
  });
});

describe('Arabic-Indic digits in dates, ICE and phones of a file (#350)', () => {
  it('normalizeDigits', () => {
    expect(normalizeDigits('\u0661\u0662\u0663 \u06f4\u06f5 ab')).toBe('123 45 ab');
  });
  it('dates', () => {
    expect(parseDate('\u0662\u0660\u0662\u0666-\u0661\u0662-\u0660\u0665')).toEqual({ ok: true, date: '2026-12-05' });
    expect(parseDate('\u0660\u0665/\u0661\u0662/\u0662\u0660\u0662\u0666')).toEqual({ ok: true, date: '2026-12-05' });
    expect(parseDate('\u0663\u0661/\u0660\u0662/\u0662\u0660\u0662\u0666').ok).toBe(false);
  });
  it('ICE', () => {
    expect(normalizeIce('\u0660\u0660\u0661\u0662\u0663\u0664\u0665\u0666\u0667\u0668\u0669\u0660\u0661\u0662\u0663')).toEqual({ ice: '001234567890123' });
    expect(normalizeIce('\u0661\u0662\u0663').ice).toBeNull();
  });
  it('phones', () => {
    expect(normalizePhone('\u0660\u0666\u0661\u0662 \u0663\u0664 \u0665\u0666 \u0667\u0668')).toEqual({ ok: true, phone: '0612345678' });
    expect(normalizePhone('+\u0662\u0661\u0662\u0666\u0661\u0662\u0663\u0664\u0665\u0666\u0667\u0668')).toEqual({ ok: true, phone: '0612345678' });
  });
});

// review of #356: S1 and S4 in the file parsers
describe('Arabic thousands and comma marks in files (#350 review)', () => {
  it('S1: thousands mark only as groups of 3', () => {
    expect(parseMoney('\u0661\u0662\u066c\u0665\u0660').ok).toBe(false);
    expect(parseMoney('\u0661\u0662\u066c\u0665').ok).toBe(false);
    expect(parseMoney('\u0661\u0662\u0663\u0664\u066c\u0665\u0666\u0667').ok).toBe(false);
    expect(parseMoney('\u0661\u066c\u0662\u0663\u0664\u066c\u0665\u0666\u0667')).toEqual({ ok: true, centimes: 123456700 });
    expect(normalizeNumberText('\u0661\u066c\u0662\u0663\u0664\u066b\u0665')).toBe('1234.5');
    expect(normalizeNumberText('\u0661\u0662\u066c\u0665\u0660')).toBe('12\u066c50');
  });
  it('S4: the Arabic comma', () => {
    expect(parseMoney('\u0661\u0662\u060c\u0665\u0660')).toEqual({ ok: true, centimes: 1250 });
    expect(parseMoney('\u0661\u060c\u0662\u0663\u0664').ok).toBe(false);
  });
});
