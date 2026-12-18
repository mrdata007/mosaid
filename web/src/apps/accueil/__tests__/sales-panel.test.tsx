// BTP-008 / EPI-008 (trade swarm 2026-11-26): the Accueil sales panel.
// "Ventes HT" = posted invoices minus posted credit notes (invoices.aggregate, openings left out);
// "Reste à facturer" = orders.aggregate notInvoicedHtCentimes (a credit note does not re-open an order).
import { invoicesAggregate, ordersAggregate } from '@erp/contract';
import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { createClient } from '../../../api/client';
import { ApiProvider, createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import '../../../i18n';
import { SalesPanel, salesMonths } from '../SalesPanel';

const cell = (rowKey: string, htCentimes: number, extra: object = {}) => ({ rowKey, rowLabel: rowKey, colKey: null, colLabel: null, count: 1, htCentimes, vatCentimes: 0, ttcCentimes: 0, ...extra });
const totals = { count: 0, htCentimes: 0, vatCentimes: 0, ttcCentimes: 0 };

function renderPanel(entries: FixtureEntry[]) {
  const transport = fixtureTransport(entries);
  render(
    <QueryClientProvider client={createQueryClient()}>
      <ApiProvider client={createClient(transport)}>
        <SalesPanel />
      </ApiProvider>
    </QueryClientProvider>,
  );
  return transport;
}

describe('salesMonths', () => {
  it('BTP case: November orders 2 080,00 invoiced, 1 931,00 credited -> Ventes 149,00; toInvoice re-opened 1 931,00 but Reste 0', () => {
    // invoices.aggregate posted: the credit note already counts negative (server)
    const months = salesMonths([cell('2026-11', 208_000 - 193_100)], [cell('2026-11', 208_000, { toInvoiceHtCentimes: 193_100, notInvoicedHtCentimes: 0 })]);
    expect(months).toEqual([{ month: '2026-11', salesHt: 14_900, unbilledHt: 0 }]);
  });

  it('months of either series, in order; empty months dropped', () => {
    expect(salesMonths([cell('2026-10', 5000), cell('2026-08', 0)], [cell('2026-09', 0, { notInvoicedHtCentimes: 1200 })])).toEqual([
      { month: '2026-09', salesHt: 0, unbilledHt: 1200 },
      { month: '2026-10', salesHt: 5000, unbilledHt: 0 },
    ]);
  });
});

describe('SalesPanel', () => {
  it('asks posted invoices and the orders of the period; EPI case: 1 246,90 - 73,64 = 1 173,26 HT, Reste 0', async () => {
    const transport = renderPanel([
      fixture(invoicesAggregate, { cells: [cell('2026-11', 124_690 - 7_364)], truncated: false, totals }),
      fixture(ordersAggregate, { cells: [cell('2026-11', 124_690, { toInvoiceHtCentimes: 7_364, notInvoicedHtCentimes: 0 })], truncated: false, totals }),
    ]);
    const table = await screen.findByRole('table');
    const row = within(table).getByRole('row', { name: /2026-11/ });
    expect(row.textContent?.replace(/\s/g, '')).toContain('1173,26');
    expect(row.textContent?.replace(/\s/g, '')).not.toContain('73,64');
    expect(transport.calls.find((c) => c.name === 'invoices.aggregate')?.input).toMatchObject({ rows: 'month', filters: ['posted'] });
    expect(transport.calls.find((c) => c.name === 'orders.aggregate')?.input).toMatchObject({ rows: 'month', filters: [] });
    // says what is counted (openings are not)
    expect(screen.getByText(/soldes d’ouverture importés ne sont pas comptés/)).toBeTruthy();
  });

  it('nothing in the period: the empty text', async () => {
    renderPanel([
      fixture(invoicesAggregate, { cells: [], truncated: false, totals }),
      fixture(ordersAggregate, { cells: [], truncated: false, totals }),
    ]);
    expect(await screen.findByText(/Aucune vente sur cette période/)).toBeTruthy();
  });

  it('one of the two reads fails: the error state with a retry', async () => {
    renderPanel([
      failure(invoicesAggregate, 500, 'internal'),
      fixture(ordersAggregate, { cells: [], truncated: false, totals }),
    ]);
    expect(await screen.findByRole('button', { name: /Réessayer/ }, { timeout: 10_000 })).toBeTruthy();
  });

  it('G5: the chart note is one short sentence; the full explanation sits behind a keyboard info button', async () => {
    renderPanel([
      fixture(invoicesAggregate, { cells: [cell('2026-11', 10_000)], truncated: false, totals }),
      fixture(ordersAggregate, { cells: [], truncated: false, totals }),
    ]);
    const short = await screen.findByText('Ventes HT = factures validées moins avoirs ; reste à facturer = commandes pas encore facturées.');
    const note = short.closest('.design-plot-note') as HTMLElement;
    const button = within(note).getByRole('button', { name: 'En savoir plus sur ces chiffres' });
    expect(button.getAttribute('aria-expanded')).toBe('false');
    const panel = document.getElementById(button.getAttribute('aria-controls')!) as HTMLElement;
    expect(panel.textContent).toContain('soldes d’ouverture importés ne sont pas comptés');
    expect(panel.hidden).toBe(true);
    const user = userEvent.setup();
    // the app's shared "i" (views/info/InfoHint): Tab reaches it, Enter / Space / a tap open it, Escape closes it
    await user.click(button);
    expect(button.getAttribute('aria-expanded')).toBe('true');
    expect(panel.hidden).toBe(false);
    button.focus();
    await user.keyboard('{Escape}');
    expect(button.getAttribute('aria-expanded')).toBe('false');
    expect(document.activeElement).toBe(button);
  });
});
