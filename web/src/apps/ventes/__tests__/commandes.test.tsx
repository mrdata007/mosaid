// V4a: Ventes › Commandes › Commandes — the list (orders.list) and the read-only order form (orders.get).
import { mePermissions } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { demoOrders, FORM_ORDERS, ordersServer } from '../commandes.fixtures';
import { salesServer } from '../fixtures';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

function renderAt(path: string) {
  const transport = fixtureTransport([fixture(mePermissions, ['sales.view', 'sales.manage']), ...ordersServer(), ...salesServer().entries, ...chatterServer().entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { router, user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

describe('Commandes list (V-05)', () => {
  it('no default facet; BC numbers, invoice status pills; À facturer sends to_invoice; Nouveau starts a quote', async () => {
    const { user, calls, router } = renderAt('/a/ventes/commandes');
    expect(await screen.findByText('1-80 / 95')).toBeInTheDocument();
    expect(calls('orders.list')[0]!.input).toMatchObject({ filters: [], groupBy: null, sort: { field: 'date', dir: 'desc' } });
    expect(screen.getByText('Bons de commandes')).toBeInTheDocument();
    expect(screen.getAllByText(/^BC-2026-0\d{3}$/).length).toBe(80);
    expect(screen.getAllByText('À facturer', { selector: '.o-badge' }).length).toBeGreaterThan(0);
    expect(screen.getAllByText('Entièrement facturé', { selector: '.o-badge' }).length).toBeGreaterThan(0);
    await user.click(screen.getByRole('button', { name: 'Afficher les options de recherche' }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'À facturer' }));
    const toInvoice = demoOrders().filter((o) => o.invoiceStatus === 'to_invoice').length;
    await waitFor(() => expect(screen.getByText(`1-${toInvoice} / ${toInvoice}`)).toBeInTheDocument());
    expect(calls('orders.list').at(-1)!.input).toMatchObject({ filters: ['to_invoice'] });
    expect(screen.getByRole('link', { name: 'Nouveau' })).toHaveAttribute('href', '/a/ventes/devis/new');
    expect(router.state.location.pathname).toBe('/a/ventes/commandes');
  });
});

describe('Order form (V-03 order states)', () => {
  it('to invoice: number title, "Bon de commande" current, Livraison 1, read-only lines with Livré / Facturé, server totals', async () => {
    renderAt(`/a/ventes/commandes/${FORM_ORDERS.toInvoice}`);
    expect(await screen.findByRole('heading', { level: 1, name: 'BC-2026-0087' })).toBeInTheDocument();
    expect(screen.getByText('Bon de commande', { selector: '.o-statusbar__step' })).toHaveAttribute('aria-current', 'step');
    const smart = screen.getByRole('button', { name: /Livraison\s*1/ });
    expect(smart).toHaveAttribute('aria-disabled', 'true');
    expect(screen.queryByRole('button', { name: /Factures/ })).toBeNull();
    for (const h of ['Quantité', 'Livré', 'Facturé', 'Hors taxes']) expect(screen.getByRole('columnheader', { name: h })).toBeInTheDocument();
    const rows = screen.getAllByRole('row').filter((r) => r.classList.contains('o-lines__row'));
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Ajouter un produit' })).toBeNull();
    expect(screen.getByText('Total :').closest('.o-totals__row')!.textContent?.replace(/\s/g, ' ')).toContain('17 040,00 DH');
    // pilot build: every order button is a stub (no order op writes yet) -> none drawn
    expect(document.querySelectorAll('.o-statusbar__buttons button')).toHaveLength(0);
    // Nouveau on an order starts a quote (V-03)
    expect(screen.getByRole('link', { name: 'Nouveau' })).toHaveAttribute('href', '/a/ventes/devis/new');
  });

  it('fully invoiced: Livraison 1 and Factures 1', async () => {
    renderAt(`/a/ventes/commandes/${FORM_ORDERS.invoiced}`);
    expect(await screen.findByRole('button', { name: /Factures\s*1/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Livraison\s*1/ })).toBeInTheDocument();
  });

  it('cancelled: the Annulé step is current', async () => {
    renderAt(`/a/ventes/commandes/${FORM_ORDERS.cancelled}`);
    expect(await screen.findByText('Annulé', { selector: '.o-statusbar__step' })).toHaveAttribute('aria-current', 'step');
  });

  it('an unknown order shows the empty state with the way back', async () => {
    renderAt('/a/ventes/commandes/00000000-0000-4000-8000-000000009999');
    expect(await screen.findByRole('link', { name: 'Bons de commandes' })).toBeInTheDocument();
  });
});
