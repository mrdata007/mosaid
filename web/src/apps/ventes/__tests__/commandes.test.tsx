// V4a + verdict V4 Brief B: Ventes › Commandes › Commandes — the list (orders.list), the read-only order
// form (orders.get) with Aperçu / Annuler / Clôturer, the calendar (orders.calendar) and the aggregate filters.
import { mePermissions, ordersAggregate, ordersCancel, ordersClose } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport, type FixtureEntry, type RouteFixtures } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { ListView } from '../../../views/list/ListView';
import { PivotView } from '../../../views/pivot/PivotView';
import { chatterServer } from '../../chatter-fixtures';
import { aggregateFilters, COMMANDES_CALENDAR } from '../commandes.analysis';
import { demoOrders, FORM_ORDERS, ordersServer } from '../commandes.fixtures';
import { salesServer } from '../fixtures';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  pivot: (p) => <PivotView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

function renderAt(path: string, opts: { permissions?: string[]; routes?: RouteFixtures; ops?: FixtureEntry[] } = {}) {
  const transport = fixtureTransport([fixture(mePermissions, opts.permissions ?? ['sales.view', 'sales.manage']), ...(opts.ops ?? []), ...ordersServer(), ...salesServer().entries, ...chatterServer().entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
    ...opts.routes,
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
    // pilot build: live buttons only (invoicing, PRO FORMA and e-mail stay stubs): Aperçu, Annuler
    expect([...document.querySelectorAll('.o-statusbar__buttons button')].map((b) => b.textContent)).toEqual(['Aperçu', 'Annuler']);
    // Livré / Facturé in the line unit (line 1 sold in packs of 12: base 24 delivered = 2 packs), never the base figure
    const cells = within(rows[0]!).getAllByRole('cell').map((c) => c.textContent);
    expect(cells.filter((c) => c === '2,00')).toHaveLength(2);
    expect(cells).not.toContain('24,00');
    // Nouveau on an order starts a quote (V-03)
    expect(screen.getByRole('link', { name: 'Nouveau' })).toHaveAttribute('href', '/a/ventes/devis/new');
  });

  it('fully invoiced: Livraison 1 and Factures 1', async () => {
    renderAt(`/a/ventes/commandes/${FORM_ORDERS.invoiced}`);
    expect(await screen.findByRole('button', { name: /Factures\s*1/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Livraison\s*1/ })).toBeInTheDocument();
  });

  it('cancelled: the Annulé step is current; only Aperçu (no Annuler, no Mettre en devis, no Clôturer)', async () => {
    const { user } = renderAt(`/a/ventes/commandes/${FORM_ORDERS.cancelled}`);
    expect(await screen.findByText('Annulé', { selector: '.o-statusbar__step' })).toHaveAttribute('aria-current', 'step');
    expect([...document.querySelectorAll('.o-statusbar__buttons button')].map((b) => b.textContent)).toEqual(['Aperçu']);
    expect(screen.queryByText('Mettre en devis')).toBeNull();
    // pilot build: the gear holds stubs only -> not drawn at all
    expect(screen.queryByRole('button', { name: 'Actions' })).toBeNull();
    void user;
  });

  it('an unknown order shows the empty state with the way back', async () => {
    renderAt('/a/ventes/commandes/00000000-0000-4000-8000-000000009999');
    expect(await screen.findByRole('link', { name: 'Bons de commandes' })).toBeInTheDocument();
  });
});

describe('Order writes (verdict V4 Brief B + addendum)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('Annuler asks first naming the order and the customer, with the draft-delivery sentence; Retour sends nothing; confirm cancels and shows Annulé', async () => {
    const { user, calls } = renderAt(`/a/ventes/commandes/${FORM_ORDERS.open}`);
    await screen.findByRole('heading', { level: 1, name: 'BC-2026-0087' });
    await user.click(screen.getByRole('button', { name: 'Annuler' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Annuler la commande BC-2026-0087 de Atelier Atlas ?')).toBeInTheDocument();
    expect(within(dialog).getByText('Elle garde son numéro. Un bon de livraison en brouillon reste à annuler à la main.')).toBeInTheDocument();
    // no PIN box
    expect(within(dialog).queryByLabelText(/PIN|code/i)).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Retour' }));
    expect(calls('orders.cancel')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Annuler' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Annuler la commande' }));
    expect(await screen.findByText('Annulé', { selector: '.o-statusbar__step' })).toHaveAttribute('aria-current', 'step');
    expect(calls('orders.cancel').map((c) => c.input)).toEqual([{ orderId: FORM_ORDERS.open }]);
    // the BC number stays
    expect(screen.getByRole('heading', { level: 1, name: 'BC-2026-0087' })).toBeInTheDocument();
  });

  it('document_linked: the plain sentence, no generic error', async () => {
    const { user } = renderAt(`/a/ventes/commandes/${FORM_ORDERS.toInvoice}`);
    await screen.findByRole('heading', { level: 1, name: 'BC-2026-0087' });
    await user.click(screen.getByRole('button', { name: 'Annuler' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Annuler la commande' }));
    expect(await screen.findByText('Un bon de livraison ou une facture existe déjà pour cette commande.')).toBeInTheDocument();
    expect(screen.getByText('Bon de commande', { selector: '.o-statusbar__step' })).toHaveAttribute('aria-current', 'step');
  });

  it('invalid_transition (closed elsewhere meanwhile): reload and show the real state, no error box', async () => {
    const { user, calls } = renderAt(`/a/ventes/commandes/${FORM_ORDERS.open}`, {
      ops: [{ op: ordersClose, answer: () => ({ status: 409, body: { code: 'invalid_transition' } }) }],
    });
    await screen.findByRole('heading', { level: 1, name: 'BC-2026-0087' });
    const gets = calls('orders.get').length;
    await user.click(screen.getByRole('button', { name: 'Actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Clôturer' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Clôturer' }));
    await waitFor(() => expect(calls('orders.get').length).toBeGreaterThan(gets));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('gear Clôturer: exact dialog texts, buttons Clôturer / Retour; confirm closes: step "Clôturée", Annuler gone', async () => {
    const { user, calls } = renderAt(`/a/ventes/commandes/${FORM_ORDERS.open}`);
    await screen.findByRole('heading', { level: 1, name: 'BC-2026-0087' });
    await user.click(screen.getByRole('button', { name: 'Actions' }));
    expect(screen.queryByRole('menuitem', { name: 'Verrouiller' })).toBeNull();
    await user.click(screen.getByRole('menuitem', { name: 'Clôturer' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Clôturer la commande BC-2026-0087 de Atelier Atlas ?')).toBeInTheDocument();
    expect(
      within(dialog).getByText(
        'Plus aucune livraison sur cette commande : pas de nouveau bon de livraison, et un bon en brouillon ne pourra plus être validé. Ce qui est déjà livré reste facturable. Pas de réouverture.',
      ),
    ).toBeInTheDocument();
    expect(within(dialog).getAllByRole('button').map((b) => b.textContent)).toEqual(expect.arrayContaining(['Clôturer', 'Retour']));
    await user.click(within(dialog).getByRole('button', { name: 'Clôturer' }));
    expect(await screen.findByText('Clôturée', { selector: '.o-statusbar__step' })).toHaveAttribute('aria-current', 'step');
    expect(calls('orders.close').map((c) => c.input)).toEqual([{ orderId: FORM_ORDERS.open }]);
    expect(screen.queryByRole('button', { name: 'Annuler' })).toBeNull();
  });

  it('without sales.manage: no Annuler, no Clôturer (Aperçu stays)', async () => {
    const { user } = renderAt(`/a/ventes/commandes/${FORM_ORDERS.open}`, { permissions: ['sales.view'] });
    await screen.findByRole('heading', { level: 1, name: 'BC-2026-0087' });
    expect([...document.querySelectorAll('.o-statusbar__buttons button')].map((b) => b.textContent)).toEqual(['Aperçu']);
    const gear = screen.queryByRole('button', { name: 'Actions' });
    if (gear) {
      await user.click(gear);
      expect(screen.queryByRole('menuitem', { name: 'Clôturer' })).toBeNull();
    }
  });

  it('buttons are disabled while the write is sending', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((r) => (release = r));
    const { user } = renderAt(`/a/ventes/commandes/${FORM_ORDERS.open}`, {
      ops: [{ op: ordersCancel, answer: (() => held.then(() => ({ status: 200, body: { data: { ok: true } } }))) as never }],
    });
    await screen.findByRole('heading', { level: 1, name: 'BC-2026-0087' });
    await user.click(screen.getByRole('button', { name: 'Annuler' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Annuler la commande' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Aperçu' })).toBeDisabled());
    release();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Aperçu' })).not.toBeDisabled());
  });

  it('Aperçu opens the tab inside the click, then the order PDF (kind order)', async () => {
    const fileId = '00000000-0000-4000-8000-00000000f12e';
    const post = `POST /v1/documents/order/${FORM_ORDERS.open}/pdf`;
    const tab = { opener: {} as unknown, location: { href: '' }, close: vi.fn() };
    vi.spyOn(window, 'open').mockImplementation(() => tab as unknown as Window);
    const { user, calls } = renderAt(`/a/ventes/commandes/${FORM_ORDERS.open}`, { routes: { [post]: { status: 200, body: { fileId, bytes: 900 } } } });
    await screen.findByRole('heading', { level: 1, name: 'BC-2026-0087' });
    await user.click(screen.getByRole('button', { name: 'Aperçu' }));
    await waitFor(() => expect(tab.location.href).toBe(`/v1/files/${fileId}`));
    expect(calls(post)).toHaveLength(1);
  });
});

describe('Commandes aggregate filters (addendum A3)', () => {
  it('no status picked: open + closed are added (cancelled orders are not sales); a status picked by hand is kept as it is', () => {
    expect(aggregateFilters([])).toEqual(['open', 'closed']);
    expect(aggregateFilters(['mine', 'to_invoice'])).toEqual(['mine', 'to_invoice', 'open', 'closed']);
    expect(aggregateFilters(['cancelled'])).toEqual(['cancelled']);
    expect(aggregateFilters(['mine', 'open'])).toEqual(['mine', 'open']);
  });

  it('the contract takes several statuses at once (orders.aggregate input)', () => {
    const input = ordersAggregate.input.parse({ rows: 'month', cols: null, filters: aggregateFilters(['mine']), search: null, dateFrom: null, dateTo: null });
    expect(input.filters).toEqual(['mine', 'open', 'closed']);
  });

  it('pivot sends open + closed with no status filter', async () => {
    const { calls } = renderAt('/a/ventes/commandes?view=pivot');
    await waitFor(() => expect(calls('orders.aggregate').length).toBeGreaterThan(0));
    for (const c of calls('orders.aggregate')) expect((c.input as { filters: string[] }).filters).toEqual(['open', 'closed']);
  });
});

describe('Commandes calendar (orders.calendar)', () => {
  it('is the list op of a period: filters and search go through as the list sends them', () => {
    expect(COMMANDES_CALENDAR.op.name).toBe('orders.calendar');
    expect(COMMANDES_CALENDAR.opFilters).toEqual(['mine', 'to_invoice']);
    expect(COMMANDES_CALENDAR.maxDays).toBe(92);
    const row = { id: 'x', date: '2026-10-01', number: 1, displayNumber: 'BC-2026-0001', status: 'cancelled' as const, customerName: 'A', ttcCentimes: 1, invoiceStatus: 'to_invoice' as const };
    expect(COMMANDES_CALENDAR.tone(row)).toBe('neutral');
    expect(COMMANDES_CALENDAR.tone({ ...row, status: 'open' })).toBe('info');
    expect(COMMANDES_CALENDAR.label(row)).toContain('BC-2026-0001');
  });
});
