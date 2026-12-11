// Function test 2026-12-11: the « Transférer de l'entrepôt au chantier » dialog said « Chaque ligne requiert un article, une unité,
// une quantité, un prix et un fournisseur » (the Commander dialog's message): a transfer has no price and no supplier.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import ar from '../../../i18n/ar/chantiers.json';
import fr from '../../../i18n/fr/chantiers.json';

describe('transfer dialog message', () => {
  it('has its own text in French and Arabic, without price or supplier', () => {
    expect(fr.transfer.invalid).toMatch(/article/);
    expect(fr.transfer.invalid).not.toMatch(/prix|fournisseur/);
    expect(ar.transfer.invalid.length).toBeGreaterThan(5);
    expect(ar.transfer.invalid).not.toBe(ar.order.invalid);
  });
  it('the transfer dialog shows it, the order dialog keeps its own', () => {
    const src = readFileSync('src/apps/chantiers/requests.tsx', 'utf8');
    const afterUnitHelp = src.slice(src.indexOf("ck('transfer.unitHelp')"));
    expect(afterUnitHelp.slice(0, 400)).toContain("ck('transfer.invalid')");
    expect(src).toContain("ck('order.invalid')");
  });
});
