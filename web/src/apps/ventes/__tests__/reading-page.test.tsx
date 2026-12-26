/** The reading page inside the app frame, and what goes with it: the side list's marks, chart figures, "Créer la facture". */
import { invoicesGet, mePermissions, ordersGet, quotesGet } from '@erp/contract';
import { render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { tickLabel } from '../../../views/graph/GraphView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { demoOrder, FORM_ORDERS, ordersServer, ordersState } from '../commandes.fixtures';
import { demoInvoice, FORM_INVOICES, invoicingServer } from '../factures.fixtures';
import { FACTURES_LIST } from '../factures.list';
import { demoQuote, salesServer } from '../fixtures';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};
const ALL = ['sales.view', 'sales.manage', 'sales.post', 'payments.view'];

function renderAt(path: string, first: FixtureEntry[] = []) {
  const orders = ordersState();
  const transport = fixtureTransport(
    [fixture(mePermissions, ALL), ...first, ...companyServer({ invoicingLive: true }), ...ordersServer(undefined, orders), ...invoicingServer(orders, { live: true }).entries, ...salesServer().entries, ...chatterServer().entries],
    { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } } },
  );
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={createMemoryRouter(appRoutes(), { initialEntries: [path] })} />
      </ShellConfigProvider>
    </SessionGate>,
  );
}

describe('reading page', () => {
  it('a posted invoice opened by its address: the reading page inside the app frame, with its skip link', async () => {
    renderAt(`/a/ventes/factures/${FORM_INVOICES.posted}`);
    expect(await screen.findByRole('heading', { level: 1, name: 'FA-2026-0012' }, { timeout: 15_000 })).toHaveClass('o-sheet__title');
    expect(document.querySelector('.o-desk[data-framed]')).not.toBeNull();
    expect(document.querySelector('.o-desk-logo')).toBeNull();
    expect(screen.getByRole('link', { name: 'Aller au contenu' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Détails et historique' })).toBeInTheDocument();
    // no list, no neighbours
    expect(document.querySelector('.o-desk-rail')).toBeNull();
  }, 30_000);

  it('a draft opened by its address: the full form, ready to edit', async () => {
    renderAt(`/a/ventes/factures/${FORM_INVOICES.draft}`, [fixture(invoicesGet, demoInvoice('draft', demoOrder('toInvoice')))]);
    expect(await screen.findByRole('textbox', { name: 'Prix 1' }, { timeout: 15_000 })).toBeInTheDocument();
    expect(document.querySelector('.o-desk')).toBeNull();
  }, 30_000);
});

describe('a quote whose order is fully invoiced', () => {
  it('no longer offers "Créer la facture"', async () => {
    renderAt('/a/ventes/devis/00000000-0000-4000-8000-000000000980', [
      fixture(quotesGet, { ...demoQuote('accepted', '00000000-0000-4000-8000-000000000980'), orderId: FORM_ORDERS.invoiced }),
    ]);
    expect(await screen.findByRole('button', { name: 'Aperçu' }, { timeout: 15_000 })).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Créer la facture' })).toBeNull());
  }, 30_000);
});

describe('a discounted line on the reading page', () => {
  it('says the rate beside the price before discount, so quantity x price can be checked', async () => {
    const order = demoOrder('invoiced');
    const lines = order.lines.map((l, i) => (i === 0 ? { ...l, unitPriceCentimes: 405_000, listPriceCentimes: 450_000, discountBp: 1000, htCentimes: 810_000 } : l));
    renderAt(`/a/ventes/commandes/${order.id}`, [fixture(ordersGet, { ...order, lines })]);
    const note = await screen.findByText(/Rem\.|Remise/, { selector: '.o-desk small' }, { timeout: 15_000 });
    expect(note.textContent!.replace(/\s/g, ' ')).toMatch(/10 %/);
    expect(note.closest('.o-desk')!.textContent!.replace(/\s/g, ' ')).toContain('4 500,00');
  }, 30_000);
});

describe('side list and chart figures', () => {
  it('an opening balance shows its reference and payment state, never "Brouillon"', () => {
    const row = { id: 'x', customerName: 'Atelier', kind: 'opening', status: 'draft', displayNumber: null, openingRef: 'F-2025-88', paymentState: 'partial' } as unknown as Parameters<NonNullable<typeof FACTURES_LIST.recordPreview>>[0];
    const preview = FACTURES_LIST.recordPreview!(row);
    expect(preview.number).toBe('F-2025-88');
    expect(preview.status).not.toBe('draft');
    expect(preview.badge).toBeTruthy();
  });

  it('chart money as everywhere: thousands space, two decimals, DH', () => {
    expect(tickLabel('ht' as Parameters<typeof tickLabel>[0], 1_200_000).replace(/\s/g, ' ')).toBe('12 000,00 DH');
  });
});
