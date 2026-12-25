// V4a + verdict V4 Brief B + plan 4b Brief W: Ventes › Commandes › Commandes — the list (orders.list), the
// read-only order form (orders.get) with Aperçu / Annuler / Verrouiller / Déverrouiller, the calendar
// (orders.calendar), the aggregate, and Configuration › Paramètres (V-20) with its one live tick.
import { mePermissions, ordersCancel, ordersGet, ordersLock, quotesCreate } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry, type RouteFixtures } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { ListView } from '../../../views/list/ListView';
import { PivotView } from '../../../views/pivot/PivotView';
import { SettingsPage } from '../../../views/settings/SettingsPage';
import fr from '../../../i18n/fr/ventes.json';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { COMMANDES_CALENDAR } from '../commandes.analysis';
import { COMMANDES_LIST } from '../commandes.list';
import { demoOrder, demoOrders, FORM_ORDERS, ordersServer } from '../commandes.fixtures';
import { draftFromSale } from '../order-copy';
import { salesServer } from '../fixtures';
import { fullForm } from './full-form';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  pivot: (p) => <PivotView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
  settings: (p) => (p.action.settings ? <SettingsPage def={p.action.settings} /> : null),
};

function renderAt(path: string, opts: { permissions?: string[]; routes?: RouteFixtures; ops?: FixtureEntry[]; lockSetting?: boolean } = {}) {
  const transport = fixtureTransport([fixture(mePermissions, opts.permissions ?? ['sales.view', 'sales.manage']), ...(opts.ops ?? []), ...companyServer({ lockConfirmedOrders: opts.lockSetting ?? false }), ...ordersServer(), ...salesServer().entries, ...chatterServer().entries], {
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
  it('N15: Rien à facturer is a plain grey tag, without the draft shape', () => {
    const b = COMMANDES_LIST.columns.find((c) => c.id === 'invoiceStatus')!.badge!({ invoiceStatus: 'nothing_to_invoice', status: 'open' } as never);
    expect(b).toMatchObject({ tone: 'neutral' });
    expect(b!.s).toBeUndefined();
  });

  it('no default facet; BC numbers, invoice status pills; À facturer sends to_invoice; Nouveau starts a quote', async () => {
    const { user, calls, router } = renderAt('/a/ventes/commandes');
    expect(await screen.findByText('1-80 / 95')).toBeInTheDocument();
    expect(calls('orders.list')[0]!.input).toMatchObject({ filters: [], groupBy: null, sort: { field: 'date', dir: 'desc' } });
    expect(screen.getByText('Commandes clients')).toBeInTheDocument();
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

// N1: an open order with something left to deliver offers "Créer une livraison" first
const DELIVER = 'Créer une livraison';
// 1568: an open order (locked too) not fully invoiced offers Créer une facture (a facture d'acompte before delivery)
const INVOICE = 'Créer une facture';
const buttons = () => [...document.querySelectorAll('.o-statusbar__buttons button')].map((b) => b.textContent);

describe('Order form (V-03 order states)', () => {
  it('to invoice: number title, "Bon de commande" current, Livraison 1, read-only lines with Livré / Facturé, server totals', async () => {
    const { user } = renderAt(`/a/ventes/commandes/${FORM_ORDERS.toInvoice}`);
    await fullForm(user);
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
    expect(screen.getByText('Total TTC :').closest('.o-totals__row')!.textContent?.replace(/\s/g, ' ')).toContain('17 040,00 DH');
    // Both mail actions are available next to invoicing. Preview stays last.
    expect([...document.querySelectorAll('.o-statusbar__buttons button')].map((b) => b.textContent)).toEqual(['Créer une facture', 'Envoyer la facture pro forma', 'Envoyer par e-mail', 'Aperçu']);
    // Livré / Facturé in the line unit (line 1 sold in packs of 12: base 24 delivered = 2 packs), never the base figure
    const cells = within(rows[0]!).getAllByRole('cell').map((c) => c.textContent);
    expect(cells.filter((c) => c === '2')).toHaveLength(2);
    expect(cells).not.toContain('24');
    // Nouveau on an order starts a quote (V-03)
    expect(screen.getByRole('link', { name: 'Nouveau' })).toHaveAttribute('href', '/a/ventes/devis/new');
    expect(screen.getByText('À facturer', { selector: '.o-sheet__title-chip .o-badge' })).toHaveAttribute('data-s', 'info');
  });

  it('fully invoiced: Livraison 1 and Factures 1 (V5: opens the invoice)', async () => {
    renderAt(`/a/ventes/commandes/${FORM_ORDERS.invoiced}`);

    expect(await screen.findByRole('link', { name: /Factures\s*1/ })).toHaveAttribute('href', '/a/ventes/factures/00000000-0000-4000-8000-000000003960');
    expect(screen.getByRole('button', { name: /Livraison\s*1/ })).toBeInTheDocument();
    // the invoice status in words, the list's chip
    expect(screen.getByText('Entièrement facturé', { selector: '.o-sheet__title-chip .o-badge' })).toHaveAttribute('data-s', 'ok');
  });

  it('fully invoiced, nothing left to do: no action is promoted to the filled / pinned button', async () => {
    renderAt(`/a/ventes/commandes/${FORM_ORDERS.invoiced}`);
    await screen.findByRole('button', { name: 'Aperçu' });
    expect(document.querySelector('.o-statusbar__buttons .o-btn--primary')).toBeNull();
  });

  it('cancelled: the Annulé step is current; only Aperçu (no Annuler, no Mettre en devis, no lock), even with the setting on', async () => {
    const { user } = renderAt(`/a/ventes/commandes/${FORM_ORDERS.cancelled}`, { lockSetting: true });
    expect(await screen.findByText('Annulé', { selector: '.o-statusbar__step' })).toHaveAttribute('aria-current', 'step');
    // next to the number: the word with the red square, not only the step dot
    expect(screen.getByText('Annulé', { selector: '.o-sheet__badge' }).querySelector('.mo-shape')).toHaveAttribute('data-s', 'danger');
    expect(document.querySelector('.o-sheet__title-chip')).toBeNull();
    expect([...document.querySelectorAll('.o-statusbar__buttons button')].map((b) => b.textContent)).toEqual(['Aperçu']);
    expect(screen.queryByText('Mettre en devis')).toBeNull();
    // The cancelled record can be printed, copied and linked. It cannot be revived or deleted.
    await user.click(screen.getByRole('button', { name: 'Actions' }));
    expect(screen.getAllByRole('menuitem').map((m) => m.textContent)).toEqual(['Imprimer', 'Dupliquer', 'Partager']);
  });

  it('copies line units, net amounts and discounts without order links, and refuses a change of price basis', () => {
    const o = demoOrder('invoiced');
    const order = { ...o, pricesIncludeVat: false, lines: [{ ...o.lines[0]!, qty: '1.125', orderedQty: '1125.000',
      listPriceCentimes: 3000, discountBp: 1000, unitPriceCentimes: 2700 }] };
    const copy = draftFromSale(order, false, 'retry');
    expect(copy).toMatchObject({ customerId: o.customerId, clientEventId: 'retry', projectId: null, validUntil: null,
      lines: [{ qty: 1.125, priceSource: 'manual', listPriceCentimes: 3000, discountBp: 1000, unitPriceCentimes: 2700 }] });
    expect(copy!.lines[0]).not.toHaveProperty('orderLineId');
    expect(copy!.lines[0]).not.toHaveProperty('priceRuleId');
    expect(draftFromSale(order, true, 'other')).toBeNull();
    expect(draftFromSale({ ...order, pricesIncludeVat: undefined }, true, 'old')).toBeNull();
  });

  it('requires fresh pricing when the company changes to TTC between preview and save', async () => {
    const o = { ...demoOrder('cancelled'), pricesIncludeVat: false };
    const { user, calls } = renderAt(`/a/ventes/commandes/${o.id}`, {
      ops: [fixture(ordersGet, o), failure(quotesCreate, 409, 'price_basis_changed')],
    });
    await user.click(await screen.findByRole('button', { name: 'Actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Dupliquer' }));
    await user.click(await screen.findByRole('button', { name: 'Mettre en devis' }));
    expect(await screen.findByText(/Vérifiez le mode HT ou TTC de la commande/)).toBeVisible();
    expect(calls('quotes.create')).toHaveLength(1);
    expect(calls('quotes.create')[0]!.input).toMatchObject({ expectedPricesIncludeVat: false });
    expect(screen.queryByRole('button', { name: 'Mettre en devis' })).toBeNull();
    expect(within(screen.getByRole('dialog')).getByRole('link', { name: /devis/i })).toBeVisible();
  });

  it('a cancelled order only proposes a new draft, never a second order or a deletion', async () => {
    const o = { ...demoOrder('cancelled'), pricesIncludeVat: false };
    const { user, calls } = renderAt(`/a/ventes/commandes/${o.id}`, { ops: [fixture(ordersGet, o)] });
    await user.click(await screen.findByRole('button', { name: 'Actions' }));
    expect(screen.queryByRole('menuitem', { name: 'Supprimer' })).toBeNull();
    await user.click(screen.getByRole('menuitem', { name: 'Dupliquer' }));
    expect(await screen.findByRole('button', { name: 'Mettre en devis' })).toBeVisible();
    await user.keyboard('{Escape}');
    expect(calls('quotes.create')).toHaveLength(0);
    expect(calls('orders.cancel')).toHaveLength(0);
  });

  it('read-only users can share a link but cannot make a copy', async () => {
    const { user } = renderAt(`/a/ventes/commandes/${FORM_ORDERS.open}`, { permissions: ['sales.view'] });
    await user.click(await screen.findByRole('button', { name: 'Actions' }));
    expect(screen.getByRole('menuitem', { name: 'Partager' })).toBeVisible();
    expect(screen.queryByRole('menuitem', { name: /Dupliquer|Supprimer/ })).toBeNull();
  });

  it('an unknown order shows the empty state with the way back', async () => {
    renderAt('/a/ventes/commandes/00000000-0000-4000-8000-000000009999');
    expect(await screen.findByRole('link', { name: 'Retour à la liste' })).toHaveAttribute('href', '/a/ventes/commandes');
  });
});

describe('Order writes (verdict V4 Brief B + addendum)', () => {
  afterEach(() => vi.restoreAllMocks());

  it('Annuler asks first naming the order and the customer, with the draft-delivery sentence; Retour sends nothing; confirm cancels and shows Annulé', async () => {
    const { user, calls } = renderAt(`/a/ventes/commandes/${FORM_ORDERS.open}`);
    await screen.findByRole('heading', { level: 1, name: 'BC-2026-0087' });
    await user.click(screen.getByRole('button', { name: 'Actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Annuler' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Annuler la commande BC-2026-0087 de Atelier Atlas ?')).toBeInTheDocument();
    expect(within(dialog).getByText('Elle garde son numéro. Un bon de livraison en brouillon est annulé avec elle.')).toBeInTheDocument();
    // no PIN box
    expect(within(dialog).queryByLabelText(/PIN|code/i)).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Retour' }));
    expect(calls('orders.cancel')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Annuler' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Annuler la commande' }));
    expect(await screen.findByText('Annulé', { selector: '.o-statusbar__step' })).toHaveAttribute('aria-current', 'step');
    expect(calls('orders.cancel').map((c) => c.input)).toEqual([{ orderId: FORM_ORDERS.open }]);
    // the BC number stays
    expect(screen.getByRole('heading', { level: 1, name: 'BC-2026-0087' })).toBeInTheDocument();
  });

  it('document_linked: the plain sentence, no generic error', async () => {
    const { user } = renderAt(`/a/ventes/commandes/${FORM_ORDERS.toInvoice}`);
    await screen.findByRole('heading', { level: 1, name: 'BC-2026-0087' });
    await user.click(screen.getByRole('button', { name: 'Actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Annuler' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Annuler la commande' }));
    expect(await screen.findByText('Un bon de livraison ou une facture existe déjà pour cette commande.')).toBeInTheDocument();
    expect(screen.getByText('Bon de commande', { selector: '.o-statusbar__step' })).toHaveAttribute('aria-current', 'step');
  });

  it('without sales.manage: no Annuler, no Verrouiller (Aperçu stays), even with the setting on', async () => {
    renderAt(`/a/ventes/commandes/${FORM_ORDERS.open}`, { permissions: ['sales.view'], lockSetting: true });
    await screen.findByRole('heading', { level: 1, name: 'BC-2026-0087' });
    expect(buttons()).toEqual(['Aperçu']);
  });

  it('buttons are disabled while the write is sending', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((r) => (release = r));
    const { user } = renderAt(`/a/ventes/commandes/${FORM_ORDERS.open}`, {
      ops: [{ op: ordersCancel, answer: (() => held.then(() => ({ status: 200, body: { data: { ok: true } } }))) as never }],
    });
    await screen.findByRole('heading', { level: 1, name: 'BC-2026-0087' });
    await user.click(screen.getByRole('button', { name: 'Actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Annuler' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Annuler la commande' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Aperçu' })).toBeDisabled());
    release();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Aperçu' })).not.toBeDisabled());
  });

  it('Imprimer (gear) opens the tab inside the click, then the order PDF (kind order)', async () => {
    const fileId = '00000000-0000-4000-8000-00000000f12e';
    const post = `POST /v1/documents/order/${FORM_ORDERS.open}/pdf`;
    const tab = { opener: {} as unknown, location: { href: '' }, close: vi.fn() };
    vi.spyOn(window, 'open').mockImplementation(() => tab as unknown as Window);
    const { user, calls } = renderAt(`/a/ventes/commandes/${FORM_ORDERS.open}`, { routes: { [post]: { status: 200, body: { fileId, bytes: 900 } } } });
    await screen.findByRole('heading', { level: 1, name: 'BC-2026-0087' });
    await user.click(screen.getByRole('button', { name: 'Actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Imprimer' }));
    await waitFor(() => expect(tab.location.href).toBe(`/v1/files/${fileId}`));
    expect(calls(post)).toHaveLength(1);
  });
});

describe('Commandes aggregate (0058: the server leaves cancelled orders out)', () => {
  it('pivot sends the picked filters as they are: none picked = none sent (no web helper any more)', async () => {
    const { calls } = renderAt('/a/ventes/commandes?view=pivot');
    await waitFor(() => expect(calls('orders.aggregate').length).toBeGreaterThan(0));
    for (const c of calls('orders.aggregate')) expect((c.input as { filters: string[] }).filters).toEqual([]);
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

describe('Order lock as Odoo 17 (plan 4b Brief W, 0059)', () => {
  it('setting off (default): an open order shows no Verrouiller and no badge (form = catalogued V-03)', async () => {
    const { calls } = renderAt(`/a/ventes/commandes/${FORM_ORDERS.open}`);
    await screen.findByRole('heading', { level: 1, name: 'BC-2026-0087' });
    await waitFor(() => expect(calls('me.company').length).toBeGreaterThan(0));
    expect(buttons()).toEqual([DELIVER, INVOICE, 'Envoyer la facture pro forma', 'Envoyer par e-mail', 'Aperçu']);
    expect(screen.queryByText('Verrouillé')).toBeNull();
  });

  it('setting on: Verrouiller after Annuler; one click locks, no dialog: badge, Déverrouiller, Annuler gone, still "Bon de commande"', async () => {
    const { user, calls } = renderAt(`/a/ventes/commandes/${FORM_ORDERS.open}`, { lockSetting: true });
    await screen.findByRole('heading', { level: 1, name: 'BC-2026-0087' });
    await waitFor(() => expect(buttons()).toEqual([DELIVER, INVOICE, 'Envoyer la facture pro forma', 'Envoyer par e-mail', 'Aperçu', 'Verrouiller']));
    expect(screen.queryByText('Verrouillé')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Verrouiller' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(buttons()).toEqual([DELIVER, INVOICE, 'Envoyer la facture pro forma', 'Envoyer par e-mail', 'Aperçu', 'Déverrouiller']));
    expect(calls('orders.lock').map((c) => c.input)).toEqual([{ orderId: FORM_ORDERS.open }]);
    expect(screen.getByText('Verrouillé').closest('.o-sheet__badge')).not.toBeNull();
    expect(screen.queryByRole('button', { name: 'Annuler' })).toBeNull();
    expect(screen.getByText('Bon de commande', { selector: '.o-statusbar__step' })).toHaveAttribute('aria-current', 'step');
  });

  it('locked (setting off): badge + Déverrouiller where Annuler was; one click unlocks, no dialog, Annuler is back', async () => {
    const { user, calls } = renderAt(`/a/ventes/commandes/${FORM_ORDERS.locked}`);
    await screen.findByRole('heading', { level: 1, name: 'BC-2026-0087' });
    expect(buttons()).toEqual([DELIVER, INVOICE, 'Envoyer la facture pro forma', 'Envoyer par e-mail', 'Aperçu', 'Déverrouiller']);
    expect(screen.getByText('Verrouillé')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Déverrouiller' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    await waitFor(() => expect(buttons()).toEqual([DELIVER, INVOICE, 'Envoyer la facture pro forma', 'Envoyer par e-mail', 'Aperçu']));
    expect(calls('orders.unlock').map((c) => c.input)).toEqual([{ orderId: FORM_ORDERS.locked }]);
    expect(screen.queryByText('Verrouillé')).toBeNull();
  });

  it('locked without sales.manage: no Déverrouiller, no Annuler; the badge stays', async () => {
    renderAt(`/a/ventes/commandes/${FORM_ORDERS.locked}`, { permissions: ['sales.view'] });
    await screen.findByRole('heading', { level: 1, name: 'BC-2026-0087' });
    expect(buttons()).toEqual(['Aperçu']);
    expect(screen.getByText('Verrouillé')).toBeInTheDocument();
  });

  it('shop phone permission set (draft-only role, never sales.manage): no lock button with the setting on', async () => {
    renderAt(`/a/ventes/commandes/${FORM_ORDERS.open}`, { permissions: ['sales.view', 'chatter.post'], lockSetting: true });
    await screen.findByRole('heading', { level: 1, name: 'BC-2026-0087' });
    expect(buttons()).toEqual(['Aperçu']);
  });

  it('invalid_transition on Verrouiller (locked elsewhere meanwhile): reload, no error box, no dialog', async () => {
    const { user, calls } = renderAt(`/a/ventes/commandes/${FORM_ORDERS.open}`, {
      lockSetting: true,
      ops: [{ op: ordersLock, answer: () => ({ status: 409, body: { code: 'invalid_transition' } }) }],
    });
    await screen.findByRole('heading', { level: 1, name: 'BC-2026-0087' });
    await waitFor(() => expect(buttons()).toContain('Verrouiller'));
    const gets = calls('orders.get').length;
    await user.click(screen.getByRole('button', { name: 'Verrouiller' }));
    await waitFor(() => expect(calls('orders.get').length).toBeGreaterThan(gets));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('Verrouiller is disabled while it is sending', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((r) => (release = r));
    renderAt(`/a/ventes/commandes/${FORM_ORDERS.open}`, {
      lockSetting: true,
      ops: [{ op: ordersLock, answer: (() => held.then(() => ({ status: 200, body: { data: { ok: true } } }))) as never }],
    });
    const user = userEvent.setup();
    await screen.findByRole('heading', { level: 1, name: 'BC-2026-0087' });
    await waitFor(() => expect(buttons()).toContain('Verrouiller'));
    await user.click(screen.getByRole('button', { name: 'Verrouiller' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Verrouiller' })).toBeDisabled());
    release();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Aperçu' })).not.toBeDisabled());
  });

  it('no "Clôturer" anywhere: not on the form, not in the French texts (the old "Clôturée" step label stays for old rows)', async () => {
    renderAt(`/a/ventes/commandes/${FORM_ORDERS.open}`, { lockSetting: true });
    await screen.findByRole('heading', { level: 1, name: 'BC-2026-0087' });
    expect(screen.queryByText(/Clôturer/)).toBeNull();
    expect(JSON.stringify(fr)).not.toMatch(/Clôturer/);
    expect(fr.commandeForm.steps.closed).toBe('Clôturée');
  });
});

describe('Ventes › Configuration › Paramètres (V-20)', () => {
  const ADMIN = ['sales.view', 'sales.manage', 'company.edit'];

  it('the tick "Verrouiller les ventes confirmées" is a draft until Enregistrer; then company.set_lock_confirmed_orders and me.company is read again', async () => {
    const { user, calls } = renderAt('/a/ventes/parametres', { permissions: ADMIN });
    const tick = await screen.findByRole('checkbox', { name: 'Verrouiller les ventes confirmées' });
    expect(tick).not.toBeChecked();
    expect(screen.getByText('Ne plus modifier les commandes une fois confirmées')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Devis & Commandes' })).toBeInTheDocument();
    // pilot build: the stub settings are not drawn
    expect(screen.queryByText('Variantes')).toBeNull();
    await user.click(tick);
    expect(tick).toBeChecked();
    expect(calls('company.set_lock_confirmed_orders')).toHaveLength(0);
    const reads = calls('me.company').length;
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('company.set_lock_confirmed_orders').map((c) => c.input)).toEqual([{ on: true }]));
    await waitFor(() => expect(calls('me.company').length).toBeGreaterThan(reads));
    expect(await screen.findByText('Enregistré')).toBeInTheDocument();
    expect(screen.getByRole('checkbox', { name: 'Verrouiller les ventes confirmées' })).toBeChecked();
  });

  it('Ignorer drops the draft; Enregistrer with nothing changed sends nothing', async () => {
    const { user, calls } = renderAt('/a/ventes/parametres', { permissions: ADMIN, lockSetting: true });
    const tick = await screen.findByRole('checkbox', { name: 'Verrouiller les ventes confirmées' });
    expect(tick).toBeChecked();
    await user.click(tick);
    expect(tick).not.toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Annuler' }));
    expect(tick).toBeChecked();
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(calls('company.set_lock_confirmed_orders')).toHaveLength(0);
  });

  it('without company.edit the lock tick is not drawn; the read-only Facturation boxes are (V8)', async () => {
    renderAt('/a/ventes/parametres', { permissions: ['sales.view', 'sales.manage'] });
    expect(await screen.findByRole('checkbox', { name: 'Prix TTC' })).toBeDisabled();
    expect(screen.queryByRole('checkbox', { name: 'Verrouiller les ventes confirmées' })).toBeNull();
    expect(screen.queryByRole('heading', { level: 2, name: 'Devis & Commandes' })).toBeNull();
  });

  it('after Enregistrer the order form shows Verrouiller (same me.company)', async () => {
    const { user, router } = renderAt('/a/ventes/parametres', { permissions: ADMIN });
    await user.click(await screen.findByRole('checkbox', { name: 'Verrouiller les ventes confirmées' }));
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await screen.findByText('Enregistré');
    await router.navigate(`/a/ventes/commandes/${FORM_ORDERS.open}`);
    await screen.findByRole('heading', { level: 1, name: 'BC-2026-0087' });
    await waitFor(() => expect(buttons()).toEqual([DELIVER, INVOICE, 'Envoyer la facture pro forma', 'Envoyer par e-mail', 'Aperçu', 'Verrouiller']));
  });
});
