// 0727 (GA-01 phase 1): the Accueil warning for the owner of a company valued TTC that charges VAT on its sales.
// Owner only, a link to Comptabilité > Paramètres, "J'ai compris" hides it for 30 days in this browser.
import type { meCompany, OpOutput } from '@erp/contract';
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import '../../../i18n';
import { COST_BASIS_PREF, CostBasisNotice, costBasisNoticeDue } from '../CostBasisNotice';

type Company = OpOutput<typeof meCompany>;

const company = (o: { isOwner?: boolean; costBasis?: 'ht' | 'ttc'; vatOnSales?: boolean } = {}): Company => ({
  id: '00000000-0000-4000-8000-000000000001',
  name: 'Atelier Démo',
  invoicingLive: true,
  pricesIncludeVat: false,
  lockConfirmedOrders: false,
  invoiceNumberFormat: '{kind_prefix}-{year}-{number:0000}',
  isOwner: o.isOwner ?? true,
  constructionPack: false,
  costBasis: o.costBasis ?? 'ttc',
  costBasisStatus: { locked: true, vatOnSales: o.vatOnSales ?? true, ledgerLive: false, vatProrataBp: 10000 },
});

beforeEach(() => localStorage.clear());
afterEach(() => cleanup());

describe('costBasisNoticeDue', () => {
  it('owner + ttc + VAT on sales, never hidden -> due', () => {
    expect(costBasisNoticeDue(company(), '', '2026-11-27')).toBe(true);
  });
  it('not the owner, the ht basis, or no VAT on sales -> not due; no company yet -> not due', () => {
    expect(costBasisNoticeDue(company({ isOwner: false }), '', '2026-11-27')).toBe(false);
    expect(costBasisNoticeDue(company({ costBasis: 'ht' }), '', '2026-11-27')).toBe(false);
    expect(costBasisNoticeDue(company({ vatOnSales: false }), '', '2026-11-27')).toBe(false);
    expect(costBasisNoticeDue(undefined, '', '2026-11-27')).toBe(false);
  });
  it('hidden for 30 days, back on the 30th day; a broken or future day shows it', () => {
    expect(costBasisNoticeDue(company(), '2026-11-27', '2026-11-27')).toBe(false);
    expect(costBasisNoticeDue(company(), '2026-10-29', '2026-11-27')).toBe(false);
    expect(costBasisNoticeDue(company(), '2026-10-28', '2026-11-27')).toBe(true);
    expect(costBasisNoticeDue(company(), 'pas une date', '2026-11-27')).toBe(true);
    expect(costBasisNoticeDue(company(), '2026-12-25', '2026-11-27')).toBe(true);
  });
});

describe('CostBasisNotice', () => {
  const draw = (c: Company | undefined, path: string | null = '/a/comptabilite/parametres') =>
    render(
      <MemoryRouter>
        <CostBasisNotice company={c} settingsPath={path} />
      </MemoryRouter>,
    );

  it('the owner sees the warning in plain words with a link to the setting; "J\'ai compris" hides it and remembers the day', async () => {
    const user = userEvent.setup();
    draw(company());
    expect(screen.getByRole('heading', { name: 'Stock valorisé TTC' })).toBeInTheDocument();
    expect(screen.getByText(/Votre stock est valorisé TTC alors que vous facturez la TVA/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Voir le réglage' })).toHaveAttribute('href', '/a/comptabilite/parametres');
    await user.click(screen.getByRole('button', { name: "J'ai compris" }));
    expect(screen.queryByRole('heading', { name: 'Stock valorisé TTC' })).toBeNull();
    expect(localStorage.getItem(`mosaid.v1.${COST_BASIS_PREF}`)).toMatch(/^"\d{4}-\d{2}-\d{2}"$/);
    cleanup();
    draw(company());
    expect(screen.queryByRole('heading', { name: 'Stock valorisé TTC' })).toBeNull();
  });

  it('no link when the setting cannot be opened; nothing at all for a non-owner', () => {
    draw(company(), null);
    expect(screen.getByRole('heading', { name: 'Stock valorisé TTC' })).toBeInTheDocument();
    expect(screen.queryByRole('link')).toBeNull();
    cleanup();
    draw(company({ isOwner: false }));
    expect(screen.queryByRole('heading')).toBeNull();
  });
});
