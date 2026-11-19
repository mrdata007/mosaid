import { describe, expect, it } from 'vitest';
import {
  callCostUSD,
  estimateModel,
  MAX_LONG_EDGE,
  MAX_VISUAL_TOKENS,
  pageTokens,
  targetSize,
  worstCaseCallUSD,
} from '../../src/doc/cost.js';
import { isChecked, matchPages, parseLabels, pngSize, stemOf, type DocLabel } from '../../src/doc/labels.js';
import { normNumber, passes, scoreDoc, summarize, type DocAnswer } from '../../src/doc/score.js';

const HEADER = 'file,pages,type,supplier,doc_number,date,supplier_ICE,total_HT,TVA,total_TTC,notes,checked_by_ali';

function label(over: Partial<DocLabel> = {}): DocLabel {
  return {
    row: 2,
    file: 'A/x.pdf',
    pages: 1,
    type: 'facture',
    docNumber: 'F-258/2025',
    date: '2025-06-03',
    supplierICE: '001825580000084',
    totalTTC: 4000,
    checkedByAli: false,
    ...over,
  };
}

const right: DocAnswer = {
  doc_type: 'facture',
  doc_number: 'N° F 258/2025',
  date: '2025-06-03',
  supplier_ice: '001 825 580 000 084',
  total_ttc: 4000.0,
};

describe('labels', () => {
  it('parses rows, empty fields as null, BOM and quoted commas', () => {
    const csv = `﻿${HEADER}\nS/a.pdf,2,BC,"X, SARL",P1,2025-01-02,,1,2,"4000.00","n, b",x\nS/b.pdf,1,BL,Y,,,,,,,,\n`;
    const rows = parseLabels(csv);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ row: 2, pages: 2, type: 'BC', docNumber: 'P1', supplierICE: null, totalTTC: 4000, checkedByAli: true });
    expect(rows[1]).toMatchObject({ row: 3, docNumber: null, date: null, totalTTC: null, checkedByAli: false });
  });

  it('rejects a missing column and a bad page count', () => {
    expect(() => parseLabels('file,pages\na,1\n')).toThrow(/missing column/);
    expect(() => parseLabels(`${HEADER}\na.pdf,0,BC,,,,,,,,,\n`)).toThrow(/row 2: bad "pages"/);
  });

  it('reads checked marks', () => {
    for (const v of ['x', 'X', 'oui', 'yes', '1', 'ok']) expect(isChecked(v)).toBe(true);
    for (const v of ['', ' ', 'no', undefined]) expect(isChecked(v)).toBe(false);
  });

  it('builds page stems like the set does', () => {
    expect(stemOf('AMB LINK/AMB Lin Invest-BC-P00019-0625.pdf')).toBe('AMB_LINK__AMB_Lin_Invest_BC_P00019_0625');
    expect(stemOf('Sté S&H sécurité incendie/x.jpg')).toBe('Ste_S_H_securite_incendie__x');
  });

  it('matches pages in page order, gives _v2 to the non-ASCII twin, reports problems', () => {
    const labels = [label({ row: 2, file: 'Sté N/Sté N_BL.pdf', pages: 1 }), label({ row: 3, file: 'Sté N/Ste N_BL.pdf', pages: 2 }), label({ row: 4, file: 'Z/none.pdf' })];
    const page = (name: string) => ({ name, width: 10, height: 10 });
    const { docs, problems } = matchPages(labels, [
      page('Ste_N__Ste_N_BL__p10.png'),
      page('Ste_N__Ste_N_BL__p2.png'),
      page('Ste_N__Ste_N_BL_v2__p1.png'),
      page('Stray__p1.png'),
    ]);
    expect(docs.map((d) => [d.label.row, d.pages.map((p) => p.name)])).toEqual([
      [2, ['Ste_N__Ste_N_BL_v2__p1.png']],
      [3, ['Ste_N__Ste_N_BL__p2.png', 'Ste_N__Ste_N_BL__p10.png']],
    ]);
    expect(problems).toEqual(['row 4: no pages found (excluded)', 'page without a label row: Stray__p1.png']);
  });

  it('reads PNG size from the header and refuses other files', () => {
    const h = Buffer.alloc(24);
    Buffer.from('89504e470d0a1a0a', 'hex').copy(h, 0);
    h.write('IHDR', 12, 'ascii');
    h.writeUInt32BE(1654, 16);
    h.writeUInt32BE(2339, 20);
    expect(pngSize(h)).toEqual({ width: 1654, height: 2339 });
    expect(() => pngSize(Buffer.from([0xff, 0xd8]))).toThrow(/not a PNG/);
  });
});

describe('cost', () => {
  it('keeps small images and shrinks big ones under both limits', () => {
    expect(targetSize(1000, 1000)).toEqual({ width: 1000, height: 1000 });
    expect(pageTokens(1000, 1000)).toBe(1296);
    // Token cap binds: shrunk to just under 4784 tokens.
    for (const [w, h] of [[9798, 6000], [3307, 4677], [1654, 2339]] as const) {
      const t = targetSize(w, h);
      expect(Math.max(t.width, t.height)).toBeLessThanOrEqual(MAX_LONG_EDGE);
      expect(pageTokens(w, h)).toBeLessThanOrEqual(MAX_VISUAL_TOKENS);
      expect(pageTokens(w, h)).toBeGreaterThan(MAX_VISUAL_TOKENS * 0.95);
    }
    // Long edge binds on a thin strip.
    expect(targetSize(2000, 9000)).toEqual({ width: 572, height: MAX_LONG_EDGE });
  });

  it('prices calls, with the Haiku long-prompt tier', () => {
    expect(callCostUSD('claude-opus-5-5', 1_000_000, 100_000)).toBeCloseTo(6);
    expect(callCostUSD('claude-sonnet-5-5', 1_000_000, 0)).toBeCloseTo(2);
    expect(callCostUSD('claude-haiku-5-5', 100_000, 0)).toBeCloseTo(0.01);
    expect(callCostUSD('claude-haiku-5-5', 100_001, 0)).toBeCloseTo(0.05);
    expect(() => callCostUSD('gpt', 1, 1)).toThrow(/Unknown model/);
  });

  it('estimates per model and a worst case per call', () => {
    const e = estimateModel('claude-opus-5-5', [{ pages: [{ width: 1000, height: 1000 }] }, { pages: [] }]);
    expect(e).toMatchObject({ docs: 2, pages: 1, inputTokens: 1296 + 2000, outputTokens: 3000 });
    expect(e.usd).toBeCloseTo((3296 * 4 + 3000 * 20) / 1e6);
    expect(worstCaseCallUSD('claude-opus-5-5', { inputTokens: 1000, outputTokens: 1 })).toBeCloseTo((1000 * 4 + 8000 * 20) / 1e6);
  });
});

describe('score', () => {
  it('accepts the right answer in printed forms', () => {
    expect(scoreDoc(label(), right)).toEqual({ type: true, ttc: true, ice: true, date: true, number: true });
    expect(scoreDoc(label({ type: 'règlement' }), { ...right, doc_type: 'reglement' }).type).toBe(true);
  });

  it('is exact: totals to the cent, leading zeros, ICE digits, date format', () => {
    const s = scoreDoc(label({ docNumber: '006202' }), {
      ...right,
      total_ttc: 4000.01,
      doc_number: '6202',
      supplier_ice: '00182558000008',
      date: '03/06/2025',
    });
    expect(s).toEqual({ type: true, ttc: false, ice: false, date: false, number: false });
  });

  it('does not score fields the label leaves empty; a null answer is wrong', () => {
    const s = scoreDoc(label({ supplierICE: null, totalTTC: null }), { ...right, total_ttc: null, doc_number: null });
    expect(s).toEqual({ type: true, ttc: null, ice: null, date: true, number: false });
  });

  it('counts a missing answer as wrong on every labelled field', () => {
    expect(scoreDoc(label({ date: null }), null)).toEqual({ type: false, ttc: false, ice: false, date: null, number: false });
  });

  it('normalises document numbers', () => {
    expect(normNumber('N° 258/2025')).toBe('2582025');
    expect(normNumber('#P00036')).toBe('P00036');
    expect(normNumber('no. bl-12')).toBe('BL12');
  });

  it('summarises and applies the pass marks', () => {
    const ok = { type: true, ttc: true, ice: true, date: true, number: true };
    const s = summarize([...Array(19).fill(ok), { ...ok, ttc: false, ice: null }]);
    expect(s.ttc).toEqual({ correct: 19, n: 20, rate: 0.95 });
    expect(s.ice).toEqual({ correct: 19, n: 19, rate: 1 });
    expect(passes(s)).toBe(true);
    const t = summarize([...Array(18).fill(ok), { ...ok, ttc: false }, { ...ok, ttc: false }]);
    expect(passes(t)).toBe(false);
    expect(passes(summarize([]))).toBe(false);
  });
});
