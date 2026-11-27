import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { loadNoticeTags, noticeTagsVersion } from '../src/notice-tags.js';

const root = fileURLToPath(new URL('..', import.meta.url));

describe('notice tags list (commun/notice-tags.yaml)', () => {
  const t = loadNoticeTags(root);
  it('loads, versioned, with the five requirement codes of the spec', () => {
    expect(noticeTagsVersion(t)).toMatch(/^tags@\d+\.\d+\.\d+$/);
    expect(t.requirements.map((r) => r.code).sort()).toEqual(['agrement_requis', 'echantillons', 'marque_imposee', 'reunion_obligatoire', 'visite_obligatoire']);
  });
  it('every trade has French and Arabic words; codes unique', () => {
    const codes = t.trades.map((x) => x.code);
    expect(new Set(codes).size).toBe(codes.length);
    for (const x of t.trades) {
      expect(x.words_fr.length).toBeGreaterThan(0);
      expect(x.words_ar.every((w) => /[؀-ۿ]/.test(w))).toBe(true);
    }
  });
  it('the brand code has its own negations ("ou équivalent", Arabic too)', () => {
    const m = t.requirements.find((r) => r.code === 'marque_imposee')!;
    expect(m.negations).toEqual(expect.arrayContaining(['équivalent*', 'مماثل*']));
  });
  it('holds the negation words of the spec (non, pas, sans, facultati*, غير, لا, بدون)', () => {
    for (const w of ['non', 'pas', 'sans', 'facultati*', 'غير', 'لا', 'بدون']) expect(t.negations).toContain(w);
  });
});
