// The Calculateur money pages leave the menu for a person who cannot price: no calc.price, or site-scoped (1446: a site
// person never sees Calculateur money even with calc.price ticked). Calculs stays for every calc.use holder.
import { describe, expect, it } from 'vitest';
import { grantsAction } from '../../registry';
import { CALCULATEUR } from '../app';

const shown = (codes: string[]) => Object.entries(CALCULATEUR.actions).filter(([, a]) => grantsAction(new Set(codes), a)).map(([id]) => id);

describe('Calculateur menu by rights', () => {
  it('owner-like office (calc.price, costs.view, purchase prices, all sites): every page', () => {
    expect(shown(['calc.use', 'calc.price', 'costs.view', 'purchase_prices.view', 'sites.view', 'sites.view_all'])).toEqual(['calculs', 'tarifs', 'sans-valeur', 'listes-prix', 'reglages']);
  });
  it('#443 pricer without costs.view: Calculs only (no money page)', () => {
    expect(shown(['calc.use', 'calc.price', 'purchase_prices.view', 'sites.view_all'])).toEqual(['calculs']);
  });
  it('métreur (calc.use only): Calculs only', () => {
    expect(shown(['calc.use'])).toEqual(['calculs']);
  });
  it('site-scoped with calc.price ticked: Calculs only (no Tarifs, Réglages, Articles sans valeur, Listes de prix)', () => {
    expect(shown(['calc.use', 'calc.price', 'purchase_prices.view', 'sites.view'])).toEqual(['calculs']);
    expect(shown(['calc.use', 'calc.price', 'site_requests.draft'])).toEqual(['calculs']);
  });
});
