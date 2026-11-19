import { describe, it, expect } from 'vitest';
import { normalizeValue } from '../src/normalize.js';
import { evalCheck, parseExpr } from '../src/expr.js';
import { scoreDocument, summarizeDocs, passesPhase1, type DocScore } from '../src/score.js';
import type { DocType } from '../src/schema.js';

describe('normalizeValue', () => {
  it('amounts to centimes', () => {
    expect(normalizeValue('amount_centimes', '1 234 567,89 DH')).toBe(123456789);
    expect(normalizeValue('amount_centimes', '12 000,00 MAD TTC')).toBe(1200000);
    expect(normalizeValue('amount_centimes', 1234567.89)).toBe(123456789);
    expect(normalizeValue('amount_centimes', 'abc')).toBeNull();
    expect(normalizeValue('amount_centimes', '1 234 567,89 Dhs HT')).toBe(123456789);
    expect(normalizeValue('amount_centimes', '1.234.567,89')).toBe(123456789);
    expect(normalizeValue('amount_centimes', '1234567.89 DH')).toBe(123456789);
    expect(normalizeValue('amount_centimes', '500DH')).toBe(50000);
    expect(normalizeValue('amount_centimes', '12000MAD')).toBe(1200000);
    expect(normalizeValue('amount_centimes', '500 Dhs.')).toBe(50000);
    expect(normalizeValue('amount_centimes', null)).toBeNull();
    expect(normalizeValue('amount_centimes', '')).toBeNull();
  });
  it('dates', () => {
    expect(normalizeValue('date', '12 mars 2026')).toBe('2026-03-12');
    expect(normalizeValue('date', '12/03/2026')).toBe('2026-03-12');
    expect(normalizeValue('date', '1er février 2026')).toBe('2026-02-01');
    expect(normalizeValue('date', '2026-03-12')).toBe('2026-03-12');
    expect(normalizeValue('date', '31/02/2026')).toBeNull();
    expect(normalizeValue('date', 'bientot')).toBeNull();
  });
  it('percents, numbers, lists, text', () => {
    expect(normalizeValue('percent_bp', '7 %')).toBe(700);
    expect(normalizeValue('percent_bp', '7%')).toBe(700);
    expect(normalizeValue('percent_bp', '7,5 %')).toBe(750);
    expect(normalizeValue('number', '0,5')).toBe(0.5);
    expect(normalizeValue('number', '0.5')).toBe(0.5);
    expect(normalizeValue('number', 'x')).toBeNull();
    expect(normalizeValue('list', 'Béton; acier ;Ciment')).toBe(normalizeValue('list', 'ciment;BETON;acier'));
    expect(normalizeValue('text', '  Société Générale ')).toBe(normalizeValue('text', 'societe generale'));
    expect(normalizeValue('text', '   ')).toBeNull();
  });
});

describe('evalCheck', () => {
  const e = 'previous_total + period_total == cumulative_total';
  it('pass / fail / missing', () => {
    expect(evalCheck(e, { previous_total: 100, period_total: 50, cumulative_total: 150 })).toBe('pass');
    expect(evalCheck(e, { previous_total: 100, period_total: 50, cumulative_total: 151 })).toBe('fail');
    expect(evalCheck(e, { previous_total: 100, period_total: null, cumulative_total: 150 })).toBe('missing');
    expect(evalCheck(e, { previous_total: 100, period_total: 50 })).toBe('missing');
  });
  it('precedence, parentheses, decimals tolerance', () => {
    expect(evalCheck('a + b * 2 == c', { a: 1, b: 2, c: 5 })).toBe('pass');
    expect(evalCheck('(a + b) * 2 == c', { a: 1, b: 2, c: 6 })).toBe('pass');
    expect(evalCheck('a * 0.2 == b', { a: 1001, b: 200 })).toBe('pass'); // 200.2 within half a centime
    expect(evalCheck('a * 0.2 == b', { a: 1010, b: 200 })).toBe('fail');
    expect(evalCheck('-a + 10 == b', { a: 4, b: 6 })).toBe('pass');
  });
  it('unknown identifier is missing', () => {
    expect(evalCheck('a + zzz == b', { a: 1, b: 1 })).toBe('missing');
  });
  it('refuses code', () => {
    expect(() => parseExpr('previous_total ++ ( == )')).toThrow();
    expect(() => parseExpr('process.exit()')).toThrow();
    expect(() => parseExpr('a == b == c')).toThrow();
    expect(() => parseExpr('a +')).toThrow();
  });
});

const doc: DocType = {
  code: 'decompte',
  label_fr: 'Décompte',
  looks_like: 'x',
  fields: [
    { key: 'previous_total', label_fr: 'a', kind: 'amount_centimes', required: true },
    { key: 'period_total', label_fr: 'b', kind: 'amount_centimes', required: true },
    { key: 'cumulative_total', label_fr: 'c', kind: 'amount_centimes', required: true },
    { key: 'signed_on', label_fr: 'd', kind: 'date', required: false },
    { key: 'site', label_fr: 'e', kind: 'text', required: false },
  ],
  checks: [{ id: 'cumul', label_fr: 'x', expr: 'previous_total + period_total == cumulative_total' }],
  examples: [],
};

describe('scoreDocument', () => {
  const truth = {
    previous_total: '1 000,00',
    period_total: '500,00 DH',
    cumulative_total: '1 500,00',
    signed_on: '12/03/2026',
    site: 'Chantier Atlas',
  };
  it('perfect read', () => {
    const s = scoreDocument(doc, truth, {
      previous_total: '1000,00 DH',
      period_total: '500 DH',
      cumulative_total: '1 500,00 MAD',
      signed_on: '12 mars 2026',
      site: 'chantier atlas',
    });
    expect(s.moneyDateTotal).toBe(4);
    expect(s.moneyDateOk).toBe(4);
    expect(s.otherTotal).toBe(1);
    expect(s.otherOk).toBe(1);
    expect(s.invented).toEqual([]);
    expect(s.checks).toEqual([{ id: 'cumul', result: 'pass' }]);
  });
  it('counts invented fields (filled where truth is empty)', () => {
    const s = scoreDocument(doc, { ...truth, signed_on: '', site: null }, { ...truth, signed_on: '12/03/2026', site: 'Atlas' });
    expect(s.invented).toEqual(['signed_on', 'site']);
    expect(s.moneyDateTotal).toBe(3);
  });
  it('null reading where truth exists is a miss, not invented', () => {
    const s = scoreDocument(doc, truth, { ...truth, period_total: null });
    expect(s.moneyDateOk).toBe(3);
    expect(s.invented).toEqual([]);
    expect(s.checks[0]!.result).toBe('missing');
    expect(s.missed).toEqual(['period_total']);
  });
  it('lists missed field keys (wrong or empty where truth exists), never values', () => {
    const s = scoreDocument(doc, truth, { ...truth, site: 'Chantier Atlas Sud', signed_on: null });
    expect(s.missed).toEqual(['signed_on', 'site']);
    expect(JSON.stringify(s)).not.toContain('Atlas');
  });
  it('truth and read both as printed (dirhams): same amount is ok', () => {
    const s = scoreDocument(doc, { previous_total: '1 234 567,89' }, { previous_total: '1 234 567,89' });
    expect(s.moneyDateTotal).toBe(1);
    expect(s.moneyDateOk).toBe(1);
  });
  it('a model that converted to centimes is not ok', () => {
    const s = scoreDocument(doc, { previous_total: '1 234 567,89' }, { previous_total: '123456789' });
    expect(s.moneyDateTotal).toBe(1);
    expect(s.moneyDateOk).toBe(0);
  });
  it('failing check is reported', () => {
    const s = scoreDocument(doc, truth, { ...truth, cumulative_total: '1 501,00' });
    expect(s.checks[0]!.result).toBe('fail');
  });
});

describe('summary and phase 1', () => {
  const mk = (ok: number, total: number, oOk = 1, oTotal = 1, invented: string[] = []): DocScore => ({
    moneyDateTotal: total,
    moneyDateOk: ok,
    otherTotal: oTotal,
    otherOk: oOk,
    invented,
    missed: [],
    checks: [{ id: 'c', result: 'fail' }],
  });
  it('sums', () => {
    const s = summarizeDocs([mk(9, 10), mk(10, 10, 0, 1, ['a'])]);
    expect(s.moneyDateRate).toBeCloseTo(0.95);
    expect(s.otherRate).toBe(0.5);
    expect(s.invented).toBe(1);
    expect(s.checkFails).toBe(2);
  });
  it('passesPhase1 marks', () => {
    expect(passesPhase1({ moneyDateRate: 0.949, otherRate: 0.95, invented: 0, checkFails: 0 })).toBe(false);
    expect(passesPhase1({ moneyDateRate: 0.95, otherRate: 0.9, invented: 0, checkFails: 0 })).toBe(true);
    expect(passesPhase1({ moneyDateRate: 0.95, otherRate: 0.899, invented: 0, checkFails: 0 })).toBe(false);
    expect(passesPhase1({ moneyDateRate: 1, otherRate: 1, invented: 1, checkFails: 0 })).toBe(false);
  });
  it('empty set rates are 1', () => {
    expect(summarizeDocs([]).moneyDateRate).toBe(1);
  });
});
