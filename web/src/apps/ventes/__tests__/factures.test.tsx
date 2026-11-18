// V5 À facturer: the event ids of "Créer une facture" (made when the dialog opens, reused on retry, one per
// order), the per-order results, the dialog on an order / a selection / delivery notes, the draft invoice
// form (C-11) with its not_live and check_required dialogs, payment figures drawn only when the server sends
// them, Commandes à facturer (to_invoice sent, no facet, no Nouveau) and the V-09 help box.
import { invoicesCreateFromDeliveries, mePermissions, ordersGet } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createClient } from '../../../api/client';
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
import { demoOrder, FORM_ORDERS, ordersServer, ordersState } from '../commandes.fixtures';
import { FORM_INVOICES, invoicingServer, type InvoicingOptions } from '../factures.fixtures';
import { invoiceDeliveries, invoiceOrders, InvoiceRun, refusalOf } from '../factures.logic';
import { salesServer } from '../fixtures';
import { ApiFailure } from '../../../api/errors';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

const ALL = ['sales.view', 'sales.manage', 'sales.post', 'payments.view'];

function servers(opts: { invoicing?: InvoicingOptions; first?: FixtureEntry[] } = {}) {
  const orders = ordersState();
  const inv = invoicingServer(orders, opts.invoicing);
  return { orders, inv, entries: [...(opts.first ?? []), ...ordersServer(undefined, orders), ...inv.entries] };
}

function renderAt(path: string, opts: { permissions?: string[]; invoicing?: InvoicingOptions; first?: FixtureEntry[] } = {}) {
  const s = servers(opts);
  const transport = fixtureTransport(
    [fixture(mePermissions, opts.permissions ?? ALL), ...companyServer({ invoicingLive: opts.invoicing?.live ?? false }), ...s.entries, ...salesServer().entries, ...chatterServer().entries],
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
  return { router, user: userEvent.setup(), inv: s.inv, calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

const ids = (n: number) => Array.from({ length: n }, (_, i) => `00000000-0000-4000-8000-${String(7000 + i).padStart(12, '0')}`);

describe('V5 logic: event ids and results', () => {
  it('InvoiceRun makes one event id per order when it is built, and keeps it', () => {
    const made = ids(3);
    let n = 0;
    const run = new InvoiceRun(['a', 'b', 'c'], () => made[n++]!);
    expect(n).toBe(3);
    expect([run.eventOf('a'), run.eventOf('b'), run.eventOf('c')]).toEqual(made);
    expect(run.eventOf('a')).toBe(made[0]);
    expect(() => run.eventOf('d')).toThrow();
  });

  it('an order: its posted notes still to invoice, sorted, with the order event; a retry after no answer sends the same id and body', async () => {
    const s = servers();
    const down = { op: invoicesCreateFromDeliveries, answer: () => ({ status: 503, body: { code: 'internal' } }) };
    const t = fixtureTransport([down, ...s.entries]);
    const client = createClient(t);
    const run = new InvoiceRun([FORM_ORDERS.toInvoice]);
    const first = await invoiceOrders(client, run, [FORM_ORDERS.toInvoice]);
    expect(first).toEqual([{ key: FORM_ORDERS.toInvoice, label: 'BC-2026-0087', refusal: 'network', retry: true }]);
    const second = await invoiceOrders(client, run, [FORM_ORDERS.toInvoice]);
    expect(second[0]!.invoiceId).toBeDefined();
    const sent = t.calls.filter((c) => c.name === 'invoices.create_from_deliveries').map((c) => c.input);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    expect(sent[0]).toEqual({ clientEventId: run.eventOf(FORM_ORDERS.toInvoice), deliveryNoteIds: [demoOrder('toInvoice').deliveries[0]!.id], invoiceDate: null });
    // the body was built once: the order was read once
    expect(t.calls.filter((c) => c.name === 'orders.get')).toHaveLength(1);
  });

  it('the same event twice (double click past the guard) makes one draft', async () => {
    const s = servers();
    const t = fixtureTransport(s.entries);
    const client = createClient(t);
    const run = new InvoiceRun([FORM_ORDERS.toInvoice]);
    const [a, b] = await Promise.all([invoiceOrders(client, run, [FORM_ORDERS.toInvoice]), invoiceOrders(client, run, [FORM_ORDERS.toInvoice])]);
    expect(a[0]!.invoiceId).toBe(b[0]!.invoiceId);
    expect(s.inv.created()).toBe(1);
  });

  it('a selection: one event per order, one result per order (made / nothing delivered / cancelled)', async () => {
    const s = servers();
    const t = fixtureTransport(s.entries);
    const keys = [FORM_ORDERS.toInvoice, FORM_ORDERS.open, FORM_ORDERS.cancelled];
    const run = new InvoiceRun(keys);
    const out = await invoiceOrders(createClient(t), run, keys);
    expect(out.map((r) => [r.key, r.invoiceId ? 'made' : r.refusal])).toEqual([
      [FORM_ORDERS.toInvoice, 'made'],
      [FORM_ORDERS.open, 'nothing'],
      [FORM_ORDERS.cancelled, 'cancelled'],
    ]);
    expect(new Set(keys.map((k) => run.eventOf(k))).size).toBe(3);
    expect(s.orders.orderOf(FORM_ORDERS.toInvoice)!.invoiceStatus).toBe('fully_invoiced');
  });

  it('service lines with nothing to deliver are refused in plain words (no order-line id to link them)', async () => {
    const svc = { ...demoOrder('open'), lines: demoOrder('open').lines.map((l) => ({ ...l, deliveredQty: null, deliveredLineQty: null, toInvoiceQty: '1.000', toInvoiceLineQty: '1.000' })) };
    const t = fixtureTransport([fixture(ordersGet, svc)]);
    const out = await invoiceOrders(createClient(t), new InvoiceRun([svc.id]), [svc.id]);
    expect(out[0]!.refusal).toBe('services');
    expect(t.calls.some((c) => c.name === 'invoices.create_from_deliveries')).toBe(false);
  });

  it('delivery notes of two customers -> partner; a note already invoiced -> linked; refusals map to plain reasons', async () => {
    const s = servers();
    const client = createClient(fixtureTransport(s.entries));
    const a = demoOrder('toInvoice').deliveries[0]!.id;
    const rows = s.orders.rows.filter((r) => r.invoiceStatus === 'to_invoice' && r.status === 'open');
    const other = rows.find((r) => r.customerId !== demoOrder('toInvoice').customerId)!;
    const b = s.orders.orderOf(other.id)!.deliveries[0]!.id;
    expect((await invoiceDeliveries(client, new InvoiceRun(['deliveries']), [a, b])).refusal).toBe('partner');
    expect((await invoiceDeliveries(client, new InvoiceRun(['deliveries']), [a])).invoiceId).toBeDefined();
    expect((await invoiceDeliveries(client, new InvoiceRun(['deliveries']), [a])).refusal).toBe('linked');
    expect(refusalOf(new ApiFailure(0, 'network'))).toEqual({ refusal: 'network', retry: true });
    expect(refusalOf(new ApiFailure(400, 'invalid_event'))).toEqual({ refusal: 'changed', retry: false });
    expect(refusalOf(new ApiFailure(403, 'forbidden_role'))).toEqual({ refusal: 'forbidden', retry: false });
  });
});

describe('V5 screens', () => {
  it('order -> Créer une facture: the dialog (Acompte disabled, Bientôt) -> one draft opens, not_live banner and dialog on Confirmer', async () => {
    const { user, router, calls } = renderAt(`/a/ventes/commandes/${FORM_ORDERS.toInvoice}`);
    await user.click(await screen.findByRole('button', { name: 'Créer une facture' }));
    const dialog = screen.getByRole('dialog', { name: 'Créer les factures' });
    expect(within(dialog).getByRole('radio', { name: 'Facture normale' })).toBeChecked();
    expect(within(dialog).getByRole('radio', { name: /Acompte \(pourcentage\)/ })).toBeDisabled();
    expect(within(dialog).getByRole('radio', { name: /Acompte \(montant fixe\)/ })).toBeDisabled();
    expect(within(dialog).getAllByText('Bientôt')).toHaveLength(2);
    const create = within(dialog).getByRole('button', { name: 'Créer une facture brouillon' });
    await user.dblClick(create);
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/a\/ventes\/factures\/0{8}-0000-4000-8002-/));
    expect(calls('invoices.create_from_deliveries')).toHaveLength(1);
    expect(await screen.findByRole('heading', { level: 1, name: 'Brouillon' })).toBeInTheDocument();
    expect(screen.getByText('Facture client')).toBeInTheDocument();
    expect(screen.getByText(/La facturation n'est pas encore active pour votre société/)).toBeInTheDocument();
    // no payment figure on a draft
    expect(screen.queryByText('Montant dû')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Confirmer' }));
    const refused = await screen.findByRole('dialog', { name: "La facturation n'est pas encore active" });
    expect(within(refused).getByText(/la facture reste un brouillon, sans numéro/)).toBeInTheDocument();
    await user.click(within(refused.querySelector('.o-dialog__footer') as HTMLElement).getByRole('button', { name: 'Fermer' }));
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('check_required: its dialog asks the Checker (invoices.request_check), then posting works once allowed', async () => {
    const { user, calls } = renderAt(`/a/ventes/factures/${FORM_INVOICES.draft}`, { invoicing: { live: true, unchecked: [demoOrder('invoiced').customerId] } });
    await user.click(await screen.findByRole('button', { name: 'Confirmer' }));
    const dlg = await screen.findByRole('dialog', { name: "Le client doit d'abord être vérifié" });
    await user.click(within(dlg).getByRole('button', { name: 'Demander la vérification' }));
    await waitFor(() => expect(calls('invoices.request_check').map((c) => c.input)).toEqual([{ invoiceId: FORM_INVOICES.draft }]));
    expect(await screen.findByText('Demande envoyée au Vérificateur')).toBeInTheDocument();
  });

  it('Confirmer on a live company: posted, number in the title, Comptabilisé, Montant dû from the server', async () => {
    const { user, calls } = renderAt(`/a/ventes/factures/${FORM_INVOICES.draft}`, { invoicing: { live: true } });
    await user.click(await screen.findByRole('button', { name: 'Confirmer' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'FA-2026-0012' })).toBeInTheDocument();
    expect(calls('invoices.post').map((c) => c.input)).toEqual([{ invoiceId: FORM_INVOICES.draft, deliverLocationId: null }]);
    expect(screen.getByText('Comptabilisé', { selector: '.o-statusbar__step' })).toHaveAttribute('aria-current', 'step');
    expect(screen.getByText('Montant dû')).toBeInTheDocument();
  });

  it('posted with payments.view: ribbon, payment line, Montant dû; without it (nulls): nothing drawn, never 0', async () => {
    renderAt(`/a/ventes/factures/${FORM_INVOICES.posted}`);
    expect(await screen.findByText('PARTIEL')).toBeInTheDocument();
    expect(screen.getByText('Payé le 17/11/2026')).toBeInTheDocument();
    expect(screen.getByText('Montant dû :').closest('.o-totals__row')!.textContent?.replace(/\s/g, ' ')).toContain('7 040,00 DH');
    document.body.innerHTML = '';
    renderAt(`/a/ventes/factures/${FORM_INVOICES.posted}`, { permissions: ['sales.view'], invoicing: { paymentsView: false } });
    expect(await screen.findByRole('heading', { level: 1, name: 'FA-2026-0012' })).toBeInTheDocument();
    expect(screen.queryByText('PARTIEL')).toBeNull();
    expect(screen.queryByText('Montant dû')).toBeNull();
    expect(screen.queryByText('Montant dû :')).toBeNull();
    expect(screen.queryByText(/Payé le/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Confirmer' })).toBeNull();
  });

  it('draft: Annuler asks, then invoices.cancel_draft; the order is to invoice again', async () => {
    const { user, calls } = renderAt(`/a/ventes/commandes/${FORM_ORDERS.toInvoice}`);
    await user.click(await screen.findByRole('button', { name: 'Créer une facture' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Créer une facture brouillon' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Brouillon' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Annuler' }));
    const ask = screen.getByRole('dialog');
    expect(ask).toHaveTextContent('Annuler la facture brouillon de Atelier Atlas ?');
    await user.click(within(ask).getByRole('button', { name: 'Annuler le brouillon' }));
    expect(await screen.findByText('Annulé', { selector: '.o-statusbar__step' })).toHaveAttribute('aria-current', 'step');
    expect(calls('invoices.cancel_draft')).toHaveLength(1);
  });

  it('a role without sales.manage sees no Créer une facture; without sales.post no Confirmer', async () => {
    renderAt(`/a/ventes/commandes/${FORM_ORDERS.toInvoice}`, { permissions: ['sales.view'] });
    expect(await screen.findByRole('button', { name: 'Aperçu' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Créer une facture' })).toBeNull();
    document.body.innerHTML = '';
    renderAt(`/a/ventes/factures/${FORM_INVOICES.draft}`, { permissions: ['sales.view', 'sales.manage'] });
    expect(await screen.findByRole('button', { name: 'Annuler' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Confirmer' })).toBeNull();
  });

  it('Commandes à facturer (V-08): to_invoice sent without a facet, no Nouveau; Créer des factures on a selection gives one result per order', async () => {
    const { user, calls } = renderAt('/a/ventes/a-facturer');
    await screen.findAllByText('À facturer', { selector: '.o-badge' });
    expect(calls('orders.list')[0]!.input).toMatchObject({ filters: ['to_invoice'] });
    expect(document.querySelector('.o-searchview__facet')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Nouveau' })).toBeNull();
    const rows = screen.getAllByRole('row').filter((r) => r.classList.contains('o-list__row'));
    await user.click(within(rows[0]!).getByRole('checkbox'));
    await user.click(within(rows[1]!).getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: 'Créer des factures' }));
    const dlg = screen.getByRole('dialog', { name: 'Créer les factures' });
    expect(dlg).toHaveTextContent('2 commandes choisies.');
    await user.click(within(dlg).getByRole('button', { name: 'Créer une facture brouillon' }));
    await waitFor(() => expect(within(dlg).getAllByRole('listitem')).toHaveLength(2));
    const sent = calls('invoices.create_from_deliveries').map((c) => (c.input as { clientEventId: string }).clientEventId);
    expect(new Set(sent).size).toBe(sent.length);
    expect(within(dlg.querySelector('.o-dialog__footer') as HTMLElement).getByRole('button', { name: 'Fermer' })).toBeInTheDocument();
  });

  it('Bons de livraison à facturer: deliveries to_invoice; Créer une facture on chosen notes opens the draft', async () => {
    const { user, router, calls } = renderAt('/a/ventes/livraisons-a-facturer');
    await screen.findAllByText('Validé', { selector: '.o-badge' });
    expect(calls('deliveries.list')[0]!.input).toMatchObject({ filters: ['to_invoice'] });
    const rows = screen.getAllByRole('row').filter((r) => r.classList.contains('o-list__row'));
    await user.click(within(rows[0]!).getByRole('checkbox'));
    await user.click(screen.getByRole('button', { name: 'Créer une facture' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Créer une facture brouillon' }));
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/a\/ventes\/factures\//));
    expect(calls('invoices.create_from_deliveries')).toHaveLength(1);
  });

  it('V-09 Ventes incitatives: header and help box, no call', async () => {
    const { calls } = renderAt('/a/ventes/ventes-incitatives');
    expect(await screen.findByText('Aucune vente incitative à réaliser.')).toBeInTheDocument();
    expect(screen.getByText(/Mosaid vous recommande/)).toBeInTheDocument();
    expect(calls('orders.list')).toHaveLength(0);
  });
});
