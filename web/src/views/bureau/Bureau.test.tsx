import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import '../../i18n';
import '../../i18n/ns/views';
import { bureauView, DocumentFrame, ListSummary } from './Bureau';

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

  it('keeps the ordinary HT label when a column has no custom measure', () => {
    render(<ListSummary count={1} totals={{ htCentimes: 9153, ttcCentimes: null }} allowed={[{ groupSum: 'htCentimes' }]} />);
    expect(screen.getByText('Total HT')).toBeVisible();
    expect(screen.getByText('91,53 DH')).toBeVisible();
  });

  it('does not manufacture a sum when the document has no amount rows', () => {
    const { rerender } = render(<DocumentFrame rows={null}><article /></DocumentFrame>);
    expect(screen.queryByRole('complementary')).toBeNull();
    rerender(<DocumentFrame rows={[{ name: 'Total TTC', big: true, centimes: 2366231245 }]}><article /></DocumentFrame>);
    expect(within(screen.getByRole('complementary')).getByText('23 662 312,45 DH')).toHaveAttribute('dir', 'ltr');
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
});
