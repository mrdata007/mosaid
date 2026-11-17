import { describe, expect, it } from 'vitest';
import { scorePhoto, summarize } from '../../src/photo/score.js';
import type { MaterialLine } from '../../src/photo/types.js';

const line = (item_code: string, quantity: number, unit = 'piece'): MaterialLine => ({
  item_code,
  quantity,
  unit,
});

describe('scorePhoto', () => {
  it('scores an exact match', () => {
    const s = scorePhoto([line('A', 3)], [line('A', 3)]);
    expect(s).toMatchObject({ truthLines: 1, itemsFound: 1, qtyExact: 1, qtyWithin10pct: 1, extraLines: 0 });
  });

  it('counts a 10% miss as within 10% but not exact', () => {
    const s = scorePhoto([line('A', 10)], [line('A', 9)]);
    expect(s).toMatchObject({ qtyExact: 0, qtyWithin10pct: 1 });
  });

  it('flags a unit mismatch as found but wrong quantity', () => {
    const s = scorePhoto([line('A', 1, 'box')], [line('A', 100, 'piece')]);
    expect(s).toMatchObject({ itemsFound: 1, qtyExact: 0, qtyWithin10pct: 0, unitMismatch: 1 });
  });

  it('handles an empty reading without crashing', () => {
    const s = scorePhoto([line('A', 1), line('B', 2)], []);
    expect(s).toMatchObject({ truthLines: 2, itemsFound: 0, extraLines: 0 });
  });

  it('counts extra lines the truth does not have', () => {
    const s = scorePhoto([line('A', 1)], [line('A', 1), line('B', 2)]);
    expect(s).toMatchObject({ itemsFound: 1, qtyExact: 1, extraLines: 1 });
  });

  it('sums duplicate read lines before comparing', () => {
    const s = scorePhoto([line('A', 3)], [line('A', 2), line('A', 1)]);
    expect(s).toMatchObject({ itemsFound: 1, qtyExact: 1, extraLines: 0 });
  });
});

describe('summarize', () => {
  it('computes rates over all truth lines', () => {
    const p1 = scorePhoto([line('A', 1), line('B', 5)], [line('A', 1), line('B', 4)]);
    const p2 = scorePhoto([line('C', 2)], []);
    const sum = summarize([p1, p2]);
    expect(sum.photos).toBe(2);
    expect(sum.itemRate).toBeCloseTo(2 / 3);
    expect(sum.qtyExactRate).toBeCloseTo(1 / 3);
    expect(sum.unitMismatch).toBe(0);
    expect(sum.extraLines).toBe(0);
  });

  it('returns zero rates for no photos', () => {
    expect(summarize([])).toEqual({
      photos: 0,
      itemRate: 0,
      qtyExactRate: 0,
      qtyWithin10Rate: 0,
      unitMismatch: 0,
      extraLines: 0,
    });
  });
});
