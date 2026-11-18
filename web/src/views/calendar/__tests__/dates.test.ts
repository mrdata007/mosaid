import { describe, expect, it } from 'vitest';
import { chipLines, fitChips, isoWeek, monthGrid, periods, step, weekday } from '../dates';

describe('calendar dates', () => {
  it('month grid of November 2026 as the reference: 26 Oct (week 44) to 6 Dec (week 49), Monday first', () => {
    const g = monthGrid('2026-11-17');
    expect(g[0]![0]).toBe('2026-10-26');
    expect(g[5]![6]).toBe('2026-12-06');
    expect(g.map((w) => isoWeek(w[0]!))).toEqual([44, 45, 46, 47, 48, 49]);
    expect(weekday('2026-11-17')).toBe(1);
  });

  it('ISO weeks at year ends', () => {
    expect(isoWeek('2026-01-01')).toBe(1);
    expect(isoWeek('2027-01-01')).toBe(53);
    expect(isoWeek('2024-12-30')).toBe(1);
  });

  it('periods stay within the op limit (92 days) and steps move by the scale', () => {
    for (const p of [...periods('month', '2026-11-17'), ...periods('year', '2026-11-17'), ...periods('week', '2026-11-17')]) {
      const days = (Date.parse(p.to) - Date.parse(p.from)) / 86_400_000;
      expect(days).toBeGreaterThanOrEqual(0);
      expect(days).toBeLessThanOrEqual(92);
    }
    expect(periods('year', '2026-11-17')).toHaveLength(4);
    expect(step('month', '2026-01-31', 1)).toBe('2026-02-01');
    expect(step('week', '2026-11-17', -1)).toBe('2026-11-10');
    expect(step('year', '2026-11-17', 1)).toBe('2027-01-01');
  });
});

describe('calendar cells never grow (F1)', () => {
  it('all chips when they fit, else lines - 1 chips and the rest in "+n de plus"', () => {
    expect(fitChips(2, 2)).toEqual({ shown: 2, more: 0 });
    expect(fitChips(11, 2)).toEqual({ shown: 1, more: 10 });
    expect(fitChips(11, 1)).toEqual({ shown: 0, more: 11 });
    expect(fitChips(0, 0)).toEqual({ shown: 0, more: 0 });
    expect(fitChips(4, null)).toEqual({ shown: 2, more: 2 });
    expect(fitChips(3, null)).toEqual({ shown: 3, more: 0 });
  });

  it('chip lines from the free height of a 75 px week row', () => {
    // row 75 - day number (12 centre + 13) = 46 px free, chips 18 px, 1 px apart -> 2 lines
    expect(chipLines(46, 18, 1)).toBe(2);
    expect(chipLines(37, 18, 1)).toBe(2);
    expect(chipLines(36, 18, 1)).toBe(1);
    expect(chipLines(0, 18, 1)).toBe(0);
    expect(chipLines(40, 0, 1)).toBe(0);
  });
});
