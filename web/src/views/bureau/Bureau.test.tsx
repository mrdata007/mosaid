import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import '../../i18n';
import '../../i18n/ns/views';
import { bureauView, DocumentFrame, ListSummary, summaryFigures } from './Bureau';

describe('Bureau', () => {
  it('keeps gated modules, closing views and the shell out of the commercial document layout', () => {
    for (const app of ['calculateur', 'inventaire', 'employes', 'paie', 'pointage', 'inbox', 'verification', 'parametres']) {
      expect(bureauView(app, app + '.list')).toBe(false);
    }
    expect(bureauView('comptabilite', 'comptabilite.ledger.list')).toBe(false);
    for (const key of ['compta.taxes.list', 'compta.cloture.form', 'compta.ledger.list', 'compta.vat.list']) {
      expect(bureauView('comptabilite', key)).toBe(false);
    }
    for (const key of ['compta.invoices.list', 'compta.bills.invoice.form', 'compta.paiements.in.list']) {
      expect(bureauView('comptabilite', key)).toBe(true);
    }
    expect(bureauView('ventes', 'ventes.devis.form')).toBe(true);
    expect(bureauView('achats', 'achats.bons.list')).toBe(true);
  });

  it('only shows permitted server totals and preserves zero', () => {
    const totals = { htCentimes: 9153, ttcCentimes: 0, openCentimes: null };
    const { rerender } = render(<ListSummary count={14} totals={totals} allowed={[]} />);
    expect(screen.queryByRole('region')).toBeNull();
    rerender(<ListSummary count={14} totals={totals} allowed={[{ groupSum: 'ttcCentimes' }, { groupSum: 'openCentimes' }]} />);
    const block = within(screen.getByRole('region', { name: 'Récapitulatif' }));
    expect(block.getByText('14')).toBeVisible();
    expect(block.getByText('0,00 DH')).toHaveAttribute('dir', 'ltr');
    expect(block.queryByText('Total HT')).toBeNull();
    expect(block.queryByText('Reste à payer')).toBeNull();
  });

  it('opening balances: HT and TTC cover the same invoices, the openings come apart (invoices.list / bills.list)', () => {
    const totals = { htCentimes: 14_900, ttcCentimes: 31_120_380, openingCentimes: 31_102_500, openCentimes: 31_120_380 };
    expect(summaryFigures(totals)).toEqual([
      { key: 'htCentimes', amount: 14_900 },
      { key: 'ttcCentimes', amount: 17_880 },
      { key: 'openingCentimes', amount: 31_102_500 },
      { key: 'openCentimes', amount: 31_120_380 },
    ]);
    // only openings: no HT, so no TTC beside it; the openings alone
    expect(summaryFigures({ htCentimes: null, ttcCentimes: 7000, openingCentimes: 7000 }).map((f) => f.amount)).toEqual([null, null, 7000, undefined]);
    // no opening (0 or absent: every other list): unchanged
    expect(summaryFigures({ htCentimes: 1000, ttcCentimes: 1200, openingCentimes: 0 }).map((f) => f.amount)).toEqual([1000, 1200, null, undefined]);
    expect(summaryFigures({ htCentimes: 1000, ttcCentimes: 1200 }).map((f) => f.amount)).toEqual([1000, 1200, null, undefined]);

    const allowed = [{ groupSum: 'htCentimes' }, { groupSum: 'ttcCentimes' }, { groupSum: 'openCentimes' }] as const;
    const { rerender } = render(<ListSummary count={3} totals={totals} allowed={allowed} only="posted" />);
    const block = within(screen.getByRole('region', { name: 'Récapitulatif' }));
    const dd = (name: string) => block.getByText(name).closest('div')!.querySelector('dd')!.textContent;
    expect(dd('Total HT')).toMatch(/^149,00\sDH$/);
    expect(dd('Total TTC')).toMatch(/^178,80\sDH$/);
    expect(dd("Soldes d'ouverture")).toMatch(/^311\s025,00\sDH$/);
    expect(dd('Reste à payer')).toMatch(/^311\s203,80\sDH$/);
    // the openings follow the Total column: not shown without it
    rerender(<ListSummary count={3} totals={totals} allowed={[{ groupSum: 'htCentimes' }]} />);
    expect(screen.queryByText("Soldes d'ouverture")).toBeNull();
  });

  it('keeps the ordinary HT label when a column has no custom measure', () => {
    render(<ListSummary count={1} totals={{ htCentimes: 9153, ttcCentimes: null }} allowed={[{ groupSum: 'htCentimes' }]} />);
    expect(screen.getByText('Total HT')).toBeVisible();
    expect(screen.getByText('91,53 DH')).toBeVisible();
  });

  it('A-30: folds HT behind a toggle inside the totals card', () => {
    const allowed = [{ groupSum: 'htCentimes' as const }, { groupSum: 'ttcCentimes' as const }];
    render(<ListSummary collapseNet count={2} totals={{ htCentimes: 1000, ttcCentimes: 1200 }} allowed={allowed} />);
    const toggle = screen.getByRole('button', { name: 'Total HT' });
    expect(toggle.closest('dl [data-sum="ttcCentimes"]')).not.toBeNull();
    expect(screen.queryByText('10,00 DH')).toBeNull();
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('10,00 DH')).toBeVisible();
  });

  it('does not manufacture a sum when the document has no amount rows', () => {
    const { rerender } = render(<DocumentFrame rows={null}><article /></DocumentFrame>);
    expect(screen.queryByRole('complementary')).toBeNull();
    rerender(<DocumentFrame rows={[{ name: 'Total TTC', big: true, centimes: 2366231245 }]}><article /></DocumentFrame>);
    expect(within(screen.getByRole('complementary')).getByText('23 662 312,45 DH')).toHaveAttribute('dir', 'ltr');
  });
  it('T5: a deposit row keeps its document number whole and is marked as a deduction', () => {
    const rows = [{ name: 'Montant TTC :', centimes: 1200000 }, { name: 'Acompte FA-2026-0013 du 01/12/2026', centimes: -360000, keep: 'FA-2026-0013', deduction: true }, { name: 'Net à payer :', centimes: 840000, big: true }];
    const { container } = render(<DocumentFrame rows={rows}><article /></DocumentFrame>);
    const keep = container.querySelector('.o-totals__keep')!;
    expect(keep.textContent).toBe('FA-2026-0013');
    expect(keep.closest('dt')!.textContent).toBe('Acompte FA-2026-0013 du 01/12/2026');
    expect(container.querySelectorAll('.o-totals__row[data-deduction]')).toHaveLength(1);
    // a keep that is not in the label: the label alone, unchanged
    const { container: other } = render(<DocumentFrame rows={[{ name: 'TVA', centimes: 1, keep: 'X-1' }, { name: 'TTC', centimes: 1, big: true }]}><article /></DocumentFrame>);
    expect(other.querySelector('.o-totals__keep')).toBeNull();
    expect(readFileSync(resolve(__dirname, 'bureau.css'), 'utf8')).toMatch(/\.o-totals__keep\s*\{\s*white-space:\s*nowrap;/);
  });

  it('a credit note row is marked wide; on a phone, what comes off Net à payer is under it, not between it and the deposit', () => {
    const rows = [
      { name: 'Montant TTC :', centimes: 1200000 }, { name: 'Acompte FA-2026-0013 du 01/12/2026', centimes: -360000, keep: 'FA-2026-0013', deduction: true }, { name: 'Net à payer :', centimes: 840000, big: true },
      { name: 'Avoir AV-2026-0001 du 16/12/2026', centimes: -120000, keep: 'AV-2026-0001', wide: true }, { name: 'Montant dû :', centimes: 720000, due: true },
    ];
    const { container } = render(<DocumentFrame rows={rows}><article /></DocumentFrame>);
    const wide = container.querySelectorAll('.o-totals__row[data-wide]');
    expect([...wide].map((x) => x.textContent)).toEqual([expect.stringMatching(/^Avoir AV-2026-0001 du 16\/12\/2026-1\s200,00\sDH$/)]);
    expect(wide[0]!.querySelector('.o-totals__keep')!.textContent).toBe('AV-2026-0001');
    // the order itself is checked in a real browser (e2e/facture-avoirs.spec.ts); here, that the rules are still written
    const css = readFileSync(resolve(__dirname, 'bureau.css'), 'utf8');
    expect(css).toMatch(/:has\(\.o-totals__row\[data-deduction\]\) \.o-totals__row\[data-big\] ~ \.o-totals__row\s*\{\s*order:\s*2;/);
    expect(css).toMatch(/\.o-totals__row\[data-wide\]\s*\{\s*grid-column:\s*1 \/ -1;/);
  });

  it('B03: an amount still to pay is marked so the folded phone bar pins it instead of the total', () => {
    const rows = (open: number) => [{ name: 'Total :', centimes: 1704000, big: true }, { name: 'Montant dû :', centimes: open, due: true }];
    const { rerender } = render(<DocumentFrame rows={rows(704000)}><article /></DocumentFrame>);
    expect(screen.getByRole('complementary')).toHaveAttribute('data-owed');
    rerender(<DocumentFrame rows={rows(0)}><article /></DocumentFrame>);
    expect(screen.getByRole('complementary')).not.toHaveAttribute('data-owed');
    const css = readFileSync(resolve(__dirname, 'bureau.css'), 'utf8');
    expect(css).toMatch(/\[data-owed\]:not\(\[data-expanded\]\) \.o-totals__row\[data-big\]\s*\{\s*display:\s*none;/);
  });

  it('opens the editor breakdown without replacing the current input or altering the stored figures', () => {
    const rows = [{ name: 'HT', centimes: 1000 }, { name: 'TVA', centimes: 200 }, { name: 'TTC', centimes: 1200, big: true }];
    render(<DocumentFrame rows={rows}><input defaultValue="3" /></DocumentFrame>);
    const input = screen.getByRole('textbox');
    const toggle = screen.getByRole('button', { name: 'Récapitulatif' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByText('12,00 DH')).toHaveAttribute('dir', 'ltr');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('textbox')).toBe(input);
  });

  it('BUG-048/BUG-049/BUG-052/BUG-055: hides unmeasured fitting tables, un-gates phone form breadcrumbs for /new, spaces summary toggle button, and avoids nested Bureau empty card borders', () => {
    const bureauCss = readFileSync(resolve(__dirname, 'bureau.css'), 'utf8');
    const contactsCss = readFileSync(resolve(__dirname, '../../apps/contacts/contacts.css'), 'utf8');
    const listCss = readFileSync(resolve(__dirname, '../list/list.css'), 'utf8');
    expect(listCss).toMatch(/\.o-list\[data-measuring\]\s*\{\s*visibility:\s*hidden;/);
    expect(bureauCss).toMatch(/\[data-bureau="form"\]\s*\{[\s\S]*?>\s*\.o-cp[\s\S]*?\.o-form-crumbs:has\(\.o-form-crumbs__parent\)/);
    expect(bureauCss).not.toMatch(/\[data-bureau="form"\]:has\(\.o-sheet__saved\)\s*\{[\s\S]*?\.o-form-crumbs:has\(\.o-form-crumbs__parent\)/);
    expect(bureauCss).toMatch(/\[data-bureau\]\s+\.o-list-empty\s*>\s*\.o-state--empty\s*\{[^}]*border:\s*0/s);
    expect(bureauCss).toMatch(/\[data-bureau\]\s+\.o-list-empty\s*>\s*\.o-btn\s*\{[^}]*margin-block-start:/s);
    expect(bureauCss).not.toMatch(/\.o-kanban-view\[data-bureau="list"\]\s*\{[^}]*\.o-list-empty/s);
    expect(contactsCss).not.toMatch(/\[data-bureau\]:has\(\.o-directory-filters\)\s+\.o-list-empty/);
  });
});
