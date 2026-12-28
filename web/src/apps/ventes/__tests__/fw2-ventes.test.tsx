// FW2 (UX audit 2026-12-01) in Ventes:
// - MOS-UX-005: the quote's client field offers "Créer « Nom »"; the short card is pre-filled with the typed name, saved
//   by customers.create (the same input as Clients › Nouveau), and the new customer is picked in the quote;
// - MOS-UX-011: the card says the address (and a company's ICE) is needed to confirm an invoice; a missing mention on
//   Confirmer links to the customer's card ("Compléter l'adresse du client");
// - MOS-UX-006: delivery_required names the undelivered lines and offers "Créer la livraison et confirmer"
//   (invoices.post with the chosen store as deliverLocationId).
// Only existing modules and the fixtures are imported, so this file also runs against main (it fails there).
import { invoicesPost, locationsList, mePermissions, stockByLocation } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { demoOrder, ordersServer, ordersState } from '../commandes.fixtures';
import { FORM_INVOICES, invoicingServer, type InvoicingOptions } from '../factures.fixtures';
import { salesServer } from '../fixtures';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};
const SELLER = ['sales.view', 'sales.manage', 'sales.post', 'payments.view', 'partners.view', 'partners.edit'];
const STORE = '00000000-0000-4000-8000-0000000fc001';
const OTHER = '00000000-0000-4000-8000-0000000fc002';

function renderAt(path: string, opts: { permissions?: string[]; invoicing?: InvoicingOptions; first?: FixtureEntry[] } = {}) {
  const orders = ordersState();
  const inv = invoicingServer(orders, opts.invoicing);
  const sales = salesServer();
  const transport = fixtureTransport(
    [...(opts.first ?? []), fixture(mePermissions, opts.permissions ?? SELLER), ...companyServer({ invoicingLive: opts.invoicing?.live ?? false }), ...ordersServer(undefined, orders), ...inv.entries, ...sales.entries, ...chatterServer().entries],
    { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } } },
  );
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { router, inv, sales, user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

/** FW1 (#245): Confirmer on a draft invoice asks first (number, totals, consequence); the answer goes on to invoices.post. */
async function confirmSheet(user: ReturnType<typeof userEvent.setup>) {
  const sheet = await screen.findByRole('dialog', { name: 'Confirmer cette facture ?' });
  await user.click(within(sheet).getByRole('button', { name: 'Confirmer la facture' }));
}

describe('FW2 MOS-UX-005 / 011: a new client from the quote', () => {
  it('"Créer « Nom »" opens the short card pre-filled; the customer is created and picked in the quote', async () => {
    const { user, calls, sales } = renderAt('/a/ventes/devis/new');
    const field = await screen.findByRole('combobox', { name: 'Client' }, { timeout: 10_000 });
    await user.type(field, 'Atlas Audit UX');
    await user.click(await screen.findByRole('option', { name: 'Créer « Atlas Audit UX »' }));
    const card = await screen.findByRole('dialog', { name: 'Nouveau client' });
    expect(within(card).getByRole('textbox', { name: 'Nom' })).toHaveValue('Atlas Audit UX');
    // MOS-UX-011: what an invoice will need is said at creation
    expect(within(card).getByText('Nécessaire pour confirmer une facture.')).toBeInTheDocument();
    expect(within(card).getByText('Nécessaire pour confirmer une facture à une société.')).toBeInTheDocument();
    await user.type(within(card).getByRole('textbox', { name: 'Adresse' }), '12 rue Atlas');
    expect(within(card).queryByText('Nécessaire pour confirmer une facture.')).toBeNull();
    await user.click(within(card).getByRole('button', { name: 'Créer et choisir' }));
    await waitFor(() => expect(sales.customers.creates).toHaveLength(1));
    expect(sales.customers.creates[0]).toEqual({ name: 'Atlas Audit UX', legal: { isCompany: true, legalName: 'Atlas Audit UX', address: '12 rue Atlas' } });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Nouveau client' })).toBeNull());
    expect(screen.getByRole('combobox', { name: 'Client' })).toHaveValue('Atlas Audit UX');
    expect(calls('quotes.create')).toHaveLength(0);
  });

  it('without partners.edit, no create choice (the list says who to ask)', async () => {
    const { user } = renderAt('/a/ventes/devis/new', { permissions: ['sales.view', 'sales.manage', 'partners.view'] });
    await user.type(await screen.findByRole('combobox', { name: 'Client' }, { timeout: 10_000 }), 'Zzz nouveau');
    expect(await screen.findByText("Demandez au responsable d'ajouter ce client.")).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /Créer/ })).toBeNull();
  });

  it('the client card marks the address as needed to confirm an invoice', async () => {
    renderAt('/a/ventes/clients/new');
    const address = await screen.findByRole('textbox', { name: 'Adresse' }, { timeout: 10_000 });
    expect(within(address.closest('.o-field') as HTMLElement).getByText('Nécessaire pour confirmer une facture.')).toBeInTheDocument();
  });

  it('a missing customer address on Confirmer links to the customer\'s card', async () => {
    const customer = demoOrder('invoiced').customerId;
    const { user, router } = renderAt(`/a/ventes/factures/${FORM_INVOICES.draft}`, { invoicing: { live: true, missingMentions: { [customer]: ['buyer.address'] } } });
    await user.click(await screen.findByRole('button', { name: 'Confirmer' }));
    await confirmSheet(user);
    const dlg = await screen.findByRole('dialog', { name: 'Mentions légales manquantes' });
    await user.click(await within(dlg).findByRole('link', { name: "Compléter l'adresse du client" }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`/a/ventes/clients/${customer}`));
    expect(screen.queryByRole('dialog', { name: 'Mentions légales manquantes' })).toBeNull();
  });
});

describe('FW2 MOS-UX-006: a stocked item not delivered yet', () => {
  const places = [
    { id: STORE, kind: 'warehouse' as const, name: 'Entrepôt principal', photoPath: null, isDefault: true, active: true },
    { id: OTHER, kind: 'warehouse' as const, name: 'Dépôt Ain Sebaâ', photoPath: null, isDefault: false, active: true },
  ];

  it('Confirmer refused: the lines are named, "Créer la livraison et confirmer" posts with the chosen store', async () => {
    const { user, inv, calls } = renderAt(`/a/ventes/factures/${FORM_INVOICES.draft}`, {
      invoicing: { live: true },
      first: [1, 2, 3].flatMap(() => [fixture(locationsList, places), fixture(stockByLocation, [])]),
    });
    // a counter sale: the draft's item lines come from no order line and no delivery note
    const draft = inv.invoices.get(FORM_INVOICES.draft)!;
    draft.lines = draft.lines.map((l) => ({ ...l, salesOrderLineId: null }));
    draft.salesOrderId = null;
    await user.click(await screen.findByRole('button', { name: 'Confirmer' }));
    await confirmSheet(user);
    const dlg = await screen.findByRole('dialog', { name: 'Produits pas encore livrés' });
    const lines = within(dlg).getByTestId('undelivered-lines');
    const named = draft.lines.filter((l) => l.itemId !== null);
    expect(within(lines).getAllByRole('listitem')).toHaveLength(named.length);
    expect(lines).toHaveTextContent(named[0]!.description);
    expect(screen.queryByText("Des produits de cette facture ne sont pas encore livrés. Validez d'abord leur bon de livraison.")).toBeNull();
    await user.click(within(dlg).getByRole('button', { name: 'Créer la livraison et confirmer' }));
    const deliver = await screen.findByRole('dialog', { name: 'Créer la livraison et confirmer' });
    await user.selectOptions(await within(deliver).findByRole('combobox', { name: 'Livrer depuis' }), 'Dépôt Ain Sebaâ');
    await user.click(within(deliver).getByRole('button', { name: 'Livrer et confirmer' }));
    await waitFor(() => expect(calls(invoicesPost.name).map((c) => c.input)).toEqual([
      { invoiceId: FORM_INVOICES.draft, deliverLocationId: null },
      { invoiceId: FORM_INVOICES.draft, deliverLocationId: OTHER },
    ]));
    expect(await screen.findByText('Facture confirmée et livraison enregistrée.')).toBeInTheDocument();
  });
});
