import { describe, expect, it } from 'vitest';
import { listNumber, titleNumber } from './display-number';

describe('display numbers (W10c-4): the server string, never built here', () => {
  it('prints displayNumber as given', () => {
    expect(listNumber({ displayNumber: 'DV-2026-0211' })).toBe('DV-2026-0211');
    expect(titleNumber({ displayNumber: 'DV-2026-10000' })).toBe('DV-2026-10000');
  });

  it('drafts: "Brouillon" in the list, "Devis" as the saved title', () => {
    expect(listNumber({ displayNumber: null })).toBe('Brouillon');
    expect(titleNumber({ displayNumber: null })).toBe('Devis');
  });

  it('no web code builds a DV- number (only the fixtures, which stand in for the server)', async () => {
    const { readFileSync } = await import('node:fs');
    const { join } = await import('node:path');
    for (const f of ['display-number.ts', 'devis.list.ts', 'devis.form.ts']) {
      expect(readFileSync(join(process.cwd(), 'src/apps/ventes', f), 'utf8')).not.toMatch(/padStart|DV-${/);
    }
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
