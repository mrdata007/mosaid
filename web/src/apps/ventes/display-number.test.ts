import { describe, expect, it } from 'vitest';
import { displayNumber, listNumber, titleNumber } from './display-number';

describe('display numbers (W10c-4)', () => {
  it('prints the server string when the record has one', () => {
    expect(displayNumber({ number: 211, year: 2026, displayNumber: 'DV-2026-0211' })).toBe('DV-2026-0211');
    // the server's string wins even if the fallback would build something else
    expect(displayNumber({ number: 1, year: 2025, displayNumber: 'DV-2026-0211' })).toBe('DV-2026-0211');
    expect(displayNumber({ number: null, year: null, displayNumber: null })).toBeNull();
  });

  it('fallback (until the API field lands) has the same fixed format', () => {
    expect(displayNumber({ number: 211, year: 2026 })).toBe('DV-2026-0211');
    expect(displayNumber({ number: 1, year: 2027 })).toBe('DV-2027-0001');
    expect(displayNumber({ number: 10000, year: 2026 })).toBe('DV-2026-10000');
    expect(displayNumber({ number: 7, year: 2026 }, 'BC')).toBe('BC-2026-0007');
    expect(displayNumber({ number: null, year: null })).toBeNull();
  });

  it('drafts: "Brouillon" in the list, "Nouveau" as the title', () => {
    expect(listNumber({ number: null, year: null })).toBe('Brouillon');
    expect(titleNumber({ number: null, year: null })).toBe('Nouveau');
    expect(listNumber({ number: 5, year: 2026 })).toBe('DV-2026-0005');
  });
});

describe('number search in the fixtures (same rule as the server)', () => {
  it.each(['DV-2026-0211', 'dv-2026-0211', '2026-211', '211', '0211'])('%s finds quote 211 of 2026', async (text) => {
    const { numberMatches } = await import('./fixtures');
    expect(numberMatches({ number: 211, year: 2026 }, text)).toBe(true);
  });

  it.each(['DV-2025-0211', '212', 'BC-2026-0211', ''])('%s does not', async (text) => {
    const { numberMatches } = await import('./fixtures');
    expect(numberMatches({ number: 211, year: 2026 }, text)).toBe(false);
  });
});
