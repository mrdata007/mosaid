import { describe, it, expect } from 'vitest';
import { normalizeValue } from '../src/normalize.js';
import { scoreDocument } from '../src/score.js';
import type { DocType } from '../src/schema.js';

const same = (kind: Parameters<typeof normalizeValue>[0], a: string, b: string) => {
  const na = normalizeValue(kind, a);
  return na !== null && na === normalizeValue(kind, b);
};

describe('compare as printed: text folds case, accents, punctuation, quotes, n°, spaces', () => {
  it('apostrophes and quotes', () => {
    expect(same('text', "Maître d’ouvrage", "maitre d'ouvrage")).toBe(true);
    expect(same('text', '« Lot 2 »', '"lot 2"')).toBe(true);
  });
  it('n° / no / nº', () => {
    expect(same('text', 'AO n° 12/2026', 'AO 12/2026')).toBe(true);
    expect(same('text', 'AO N°12/2026', 'AO nº 12/2026')).toBe(true);
    expect(same('text', 'AO No. 12/2026', 'AO 12-2026')).toBe(true);
    expect(same('text', 'AO 12/2026', 'AO 13/2026')).toBe(false);
  });
  it('words starting with "no" are kept', () => {
    expect(same('text', 'nord', 'rd')).toBe(false);
    expect(same('text', 'non endossable', 'n endossable')).toBe(false);
  });
});

describe('number and percent take the first number / percent in the text', () => {
  it('number', () => {
    expect(normalizeValue('number', '240 jours')).toBe(240);
    expect(same('number', '240 jours', '240')).toBe(true);
    expect(normalizeValue('number', '12 mois')).toBe(12);
    expect(normalizeValue('number', '1 200 jours')).toBe(1200);
    expect(normalizeValue('number', '0,5')).toBe(0.5);
    expect(normalizeValue('number', '0.5')).toBe(0.5);
    expect(normalizeValue('number', 'sans délai')).toBeNull();
  });
  it('percent', () => {
    expect(normalizeValue('percent_bp', '10 % (dix pour cent)')).toBe(1000);
    expect(same('percent_bp', '10 % (dix pour cent)', '10 %')).toBe(true);
    expect(normalizeValue('percent_bp', 'trois pour cent (3 %)')).toBe(300);
    expect(normalizeValue('percent_bp', '7,5 %')).toBe(750);
    expect(normalizeValue('percent_bp', '1 ‰')).toBe(10);
    expect(normalizeValue('percent_bp', '7')).toBe(700);
  });
});

describe('list: a set of folded elements', () => {
  it('price lines compare line by line, order and punctuation free', () => {
    const truth = '1, m³, 120; 2, m², 45,5';
    expect(same('list', truth, '2 - m² - 45,5 ; 1 - m³ - 120')).toBe(true);
    expect(same('list', truth, '1, m³, 120; 2, m², 46')).toBe(false);
    expect(same('list', 'a\nb', 'b; a')).toBe(true);
  });
});

describe('amounts', () => {
  it('ambiguous separators are not a number', () => {
    expect(normalizeValue('amount_centimes', '1.234')).toBeNull();
    expect(normalizeValue('amount_centimes', '1,234.56')).toBeNull();
    expect(normalizeValue('amount_centimes', '1.234 DH')).toBeNull();
    expect(normalizeValue('amount_centimes', '1.234.567')).toBe(123456700);
    expect(normalizeValue('amount_centimes', '1234.56')).toBe(123456);
    expect(normalizeValue('amount_centimes', '1234,5')).toBe(123450);
  });
  it('the DH / MAD / TTC / HT strip stays outside words and numbers', () => {
    expect(normalizeValue('amount_centimes', 'madame')).toBeNull();
    expect(normalizeValue('amount_centimes', '500 DH.5')).toBeNull();
    expect(normalizeValue('amount_centimes', '12 000,00 MAD TTC')).toBe(1200000);
    expect(normalizeValue('amount_centimes', '500 Dhs.')).toBe(50000);
    expect(normalizeValue('amount_centimes', '500DH')).toBe(50000);
    expect(normalizeValue('amount_centimes', 'DH 500')).toBe(50000);
  });
});

describe('scoreDocument uses the folded compare', () => {
  const dt: DocType = {
    code: 'cps', label_fr: 'CPS', looks_like: 'x', checks: [], examples: [],
    fields: [
      { key: 'reference', label_fr: 'R', kind: 'text', required: true },
      { key: 'execution_days', label_fr: 'D', kind: 'number', required: false },
      { key: 'retenue_pct', label_fr: 'P', kind: 'percent_bp', required: false },
    ],
  };
  it('as-printed variants all count as right', () => {
    const s = scoreDocument(dt, { reference: 'AO n° 12/2026', execution_days: '240', retenue_pct: '10 %' }, { reference: 'AO 12/2026', execution_days: '240 jours', retenue_pct: '10 % (dix pour cent)' });
    expect(s.otherOk).toBe(3);
    expect(s.otherTotal).toBe(3);
  });
});
