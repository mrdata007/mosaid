// The app's menu row keeps one line: what does not fit goes into « Plus », the current screen's entry stays in the row.
import { describe, expect, it } from 'vitest';
import { activeSection } from '../active-section';
import { fitSections } from '../section-fit';

const W = [100, 120, 90, 110, 80]; // 500 + 4 gaps of 10 = 540

describe('fitSections', () => {
  it('keeps every entry when they all fit (no « Plus »)', () => {
    expect(fitSections(W, 540, 60, 10, 0)).toEqual([0, 1, 2, 3, 4]);
    expect(fitSections([], 300, 60, 10, -1)).toEqual([]);
  });

  it('moves the end of the row into « Plus », keeping room for it', () => {
    // budget 400 - 60 - 10 = 330: 100 + 10 + 120 + 10 + 90 = 330
    expect(fitSections(W, 400, 60, 10, -1)).toEqual([0, 1, 2]);
    expect(fitSections(W, 399, 60, 10, 0)).toEqual([0, 1]);
  });

  it('the current entry always stays in the row, in its order, the others making room', () => {
    expect(fitSections(W, 400, 60, 10, 4)).toEqual([0, 1, 4]); // 100 + 120 + 80 + 2 gaps = 320 <= 330
    expect(fitSections(W, 300, 60, 10, 3)).toEqual([0, 3]); // budget 230: 100 + 10 + 110 = 220
    // a row too narrow for anything but the current entry still shows it
    expect(fitSections(W, 100, 60, 10, 1)).toEqual([1]);
  });

  it('Marchés publics at 1300 px: 11 entries, one row, the active « Configuration » kept', () => {
    const marches = [112, 116, 98, 76, 78, 88, 88, 92, 162, 72, 112];
    const kept = fitSections(marches, 760, 64, 4, 10);
    expect(kept.at(-1)).toBe(10);
    const span = kept.reduce((sum, i, n) => sum + marches[i]! + (n ? 4 : 0), 0);
    expect(span + 4 + 64).toBeLessThanOrEqual(760);
  });
});

describe('activeSection', () => {
  const sections = [
    { action: 'appels-offres' },
    { children: [{ action: 'cautions' }, { children: [{ action: 'decomptes' }] }] },
    { action: 'configuration' },
  ];
  it('finds the entry of the current screen, inside a group too', () => {
    expect(activeSection(sections, 'appels-offres')).toBe(0);
    expect(activeSection(sections, 'decomptes')).toBe(1);
    expect(activeSection(sections, 'configuration')).toBe(2);
    expect(activeSection(sections, 'nope')).toBe(-1);
    expect(activeSection(sections, undefined)).toBe(-1);
  });
});
