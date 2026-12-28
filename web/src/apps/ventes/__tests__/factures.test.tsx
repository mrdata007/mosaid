// V5 À facturer: the event ids of "Créer une facture" (made when the dialog opens, reused on retry, one per
// order), the per-order results, the dialog on an order / a selection / delivery notes, the draft invoice
// form (C-11) with its not_live and check_required dialogs, payment figures drawn only when the server sends
// them, Commandes à facturer (to_invoice sent, no facet, no Nouveau) and the V-09 help box.
import { creditNotesCreate, creditNotesReturnLots, invoicesCreate, invoicesGet, invoicesPost, mePermissions, ordersGet } from '@erp/contract';
import { cleanup, act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../../../api/client';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { setLanguage } from '../../../i18n';
import arCompta from '../../../i18n/ar/compta.json';
import arVentes from '../../../i18n/ar/ventes.json';
import arViews from '../../../i18n/ar/views.json';
import frCompta from '../../../i18n/fr/compta.json';
import frVentes from '../../../i18n/fr/ventes.json';
import frViews from '../../../i18n/fr/views.json';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { driveServer } from '../../documents/fixtures';
import { demoOrder, demoOrderLineId, demoPolicyOrder, FORM_ORDERS, ordersServer, ordersState } from '../commandes.fixtures';
import { creditPlan, creditRefusalOf, defaultEdits, defaultLot } from '../factures.avoir';

/** The whole-invoice credit note body (the dialog's starting point). */
const creditInput = (rec: Parameters<typeof defaultEdits>[0], clientEventId: string) => ({ clientEventId, invoiceId: rec.id, ...(creditPlan(rec, defaultEdits(rec)) as { lines: { invoiceLineId: string; qty: number }[] }), date: null });
import { demoInvoice, FORM_INVOICES, invoicingServer, type InvoicingOptions } from '../factures.fixtures';
import { invoiceDeliveries, invoiceOrders, InvoiceRun, refusalOf } from '../factures.logic';
import { copiedInvoiceLines } from '../factures.new';
import { salesServer } from '../fixtures';
import { ApiFailure } from '../../../api/errors';
import { fullForm } from './full-form';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

const ALL = ['sales.view', 'sales.manage', 'sales.post', 'payments.view'];

afterEach(async () => {
  await setLanguage('fr', document, '');
});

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
  const queryClient = createQueryClient();
  render(
    <SessionGate transport={transport} queryClient={queryClient}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { router, queryClient, user: userEvent.setup(), inv: s.inv, calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

const ids = (n: number) => Array.from({ length: n }, (_, i) => `00000000-0000-4000-8000-${String(7000 + i).padStart(12, '0')}`);

/** FW1 (MOS-UX-004): Confirmer now asks once (number, totals, consequence) before posting; this answers it. */
async function confirmSheet(user: ReturnType<typeof userEvent.setup>, kind: 'invoice' | 'credit' = 'invoice', number?: string) {
  const sheet = await screen.findByRole('dialog', { name: kind === 'invoice' ? 'Confirmer cette facture ?' : 'Confirmer cet avoir ?' });
  if (number) expect(await within(sheet).findByText(number)).toBeInTheDocument();
  await user.click(within(sheet).getByRole('button', { name: kind === 'invoice' ? 'Confirmer la facture' : "Confirmer l'avoir" }));
}

describe('invoice sources', () => {
  const posted = demoInvoice('posted', demoOrder('invoiced'));
  const path = '/a/comptabilite/factures/' + posted.id;
  const [delivery, entry] = ids(2);
  const linked = {
    ...posted, paymentTermsText: 'Fin du mois',
    deliveryNotes: [{ id: delivery!, displayNumber: 'BL-2026-0005' }],
    ledgerEntries: [{ id: entry!, journal: 'VT', number: null, seq: 82, date: '2026-11-16' }],
  };
  it('opens the exact journal day and delivery, shows the payment terms and returns to lines', async () => {
    const { user } = renderAt(path, { permissions: [...ALL, 'stock.view_movements', 'ledger.view'], first: [fixture(invoicesGet, linked)] });
    await fullForm(user);
    await user.click(await screen.findByRole('tab', { name: 'Écritures comptables' }));
    expect(await screen.findByRole('link', { name: /VT #82/ })).toHaveAttribute('href',
      '/a/comptabilite/journal-cgnc?from=2026-11-16&to=2026-11-16&entry=' + entry);
    await user.click(screen.getByRole('tab', { name: 'Autres informations' }));
    expect(await screen.findByRole('link', { name: 'BL-2026-0005' })).toHaveAttribute('href', '/a/inventaire/livraisons/' + delivery);
    expect(screen.getByText('Fin du mois')).toBeVisible();
    await user.click(screen.getByRole('tab', { name: 'Lignes de facture' }));
    expect(screen.queryByText('Fin du mois')).toBeNull();
  });
  it('1620: says what the customer withheld in excess after a credit note, nothing otherwise', async () => {
    const { user } = renderAt(path, { first: [fixture(invoicesGet, { ...linked, withheldExcessCentimes: 25_000 })] });
    await fullForm(user);
    expect(await screen.findByText(/^250,00\s+DH retenus en trop/)).toBeVisible();
    cleanup();
    const second = renderAt(path, { first: [fixture(invoicesGet, linked)] });
    await fullForm(second.user);
    await screen.findByRole('tab', { name: 'Autres informations' });
    expect(screen.queryByText(/retenus en trop/)).toBeNull();
  });
  it('does not offer finance and stock links to a salesperson without those rights', async () => {
    const { user } = renderAt(path, { first: [fixture(invoicesGet, linked)] });
    await fullForm(user);
    await user.click(await screen.findByRole('tab', { name: 'Autres informations' }));
    expect(screen.queryByRole('tab', { name: 'Écritures comptables' })).toBeNull();
    expect(await screen.findByText('BL-2026-0005')).toBeVisible();
    expect(screen.queryByRole('link', { name: 'BL-2026-0005' })).toBeNull();
  });
  it('never invents a posting for an opening balance', async () => {
    const { user } = renderAt(path, { permissions: [...ALL, 'ledger.view'],
      first: [fixture(invoicesGet, { ...posted, kind: 'opening', ledgerEntries: [], lines: [] })] });
    await user.click(await screen.findByRole('tab', { name: 'Écritures comptables' }));
    expect(await screen.findByText(/Aucune écriture/)).toBeVisible();
    await user.click(screen.getByRole('tab', { name: 'Autres informations' }));
    expect(screen.getByText('Création du document')).toBeVisible();
    expect(screen.queryByText('Prix saisis')).toBeNull();
  });
});

describe('scan a draft invoice', () => {
  const path = '/a/ventes/factures/';
  const permissions = [...ALL, 'drive.view', 'drive.upload'];
  it('uses the exact invoice as its target and offers both a camera and a file without an identity prompt', async () => {
    const drive = driveServer({ permissions, withIdentityFolder: true });
    const { calls, user } = renderAt(path + FORM_INVOICES.draft, { permissions, first: drive.entries });
    await user.click(await screen.findByRole('button', { name: 'Numériser le document' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Numériser le document' }));
    expect(await dialog.findByLabelText('Prendre une photo')).toHaveAttribute('capture', 'environment');
    expect(dialog.getByLabelText('Joindre un fichier')).not.toHaveAttribute('capture');
    expect(dialog.queryByRole('button', { name: 'Ajouter une pièce d’identité' })).toBeNull();
    expect(dialog.queryByRole('option', { name: /Pièces d'identité/ })).toBeNull();
    expect(calls('drive.record_documents')[0]!.input).toEqual({ recordType: 'invoice', recordId: FORM_INVOICES.draft });
    await user.click(dialog.getByRole('button', { name: 'Terminé' }));
    expect(calls('drive_documents.create')).toHaveLength(0);
    expect(screen.queryByRole('dialog')).toBeNull();
  });
  it.each(['drive.view', 'drive.upload', 'sales.manage'])('does not offer a scan without %s', async missing => {
    const { calls } = renderAt(path + FORM_INVOICES.draft, { permissions: permissions.filter(p => p !== missing) });
    await screen.findByRole('button', { name: 'Aperçu' });
    expect(screen.queryByRole('button', { name: 'Numériser le document' })).toBeNull();
    expect(calls('drive.record_documents')).toHaveLength(0);
  });
  it('keeps posted invoices out of this draft action', async () => {
    renderAt(path + FORM_INVOICES.posted, { permissions });
    await screen.findByRole('button', { name: 'Aperçu' });
    expect(screen.queryByRole('button', { name: 'Numériser le document' })).toBeNull();
  });
});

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

  it('an order: one invoices.create with its lines still to invoice, copied from orders.get; a retry after no answer sends the same id and body', async () => {
    const s = servers();
    const down = { op: invoicesCreate, answer: () => ({ status: 503, body: { code: 'internal' } }) };
    const t = fixtureTransport([down, ...s.entries]);
    const client = createClient(t);
    const run = new InvoiceRun([FORM_ORDERS.toInvoice]);
    const first = await invoiceOrders(client, run, [FORM_ORDERS.toInvoice]);
    expect(first).toEqual([{ key: FORM_ORDERS.toInvoice, label: 'BC-2026-0087', refusal: 'network', retry: true }]);
    const second = await invoiceOrders(client, run, [FORM_ORDERS.toInvoice]);
    expect(second[0]!.invoiceId).toBeDefined();
    const sent = t.calls.filter((c) => c.name === 'invoices.create').map((c) => c.input);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    const o = demoOrder('toInvoice');
    expect(sent[0]).toEqual({
      clientEventId: run.eventOf(FORM_ORDERS.toInvoice),
      customerId: o.customerId,
      salesOrderId: o.id,
      invoiceDate: null,
      dueDate: null,
      lines: o.lines.map((l) => ({ itemId: l.itemId, description: l.description, unitId: l.unitId, qty: Number(l.toInvoiceLineQty), unitPriceCentimes: l.unitPriceCentimes, vatRateBp: l.vatRateBp, salesOrderLineId: l.orderLineId })),
    });
    // the body was built once: the order was read once; no delivery note read, no create_from_deliveries
    expect(t.calls.filter((c) => c.name === 'orders.get')).toHaveLength(1);
    expect(t.calls.some((c) => c.name === 'deliveries.get' || c.name === 'invoices.create_from_deliveries')).toBe(false);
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

  describe('by order lines (Verdict 0077, like Odoo)', () => {
    const id = FORM_ORDERS.open;
    type Kind = Parameters<typeof demoPolicyOrder>[0][number];

    function withOrder(kinds: Kind[], invoicing: InvoicingOptions = {}) {
      const s = servers({ invoicing });
      s.orders.put(demoPolicyOrder(kinds));
      const t = fixtureTransport(s.entries);
      return { s, t, client: createClient(t), sent: () => t.calls.filter((c) => c.name === 'invoices.create').map((c) => c.input as { lines: { qty: number; salesOrderLineId: string }[] }) };
    }

    it("an 'order' item not delivered -> one draft with the ordered quantity, which posts without a location", async () => {
      const { client, s, sent } = withOrder(['order'], { live: true });
      const out = await invoiceOrders(client, new InvoiceRun([id]), [id]);
      expect(out[0]!.invoiceId).toBeDefined();
      expect(sent()[0]!.lines).toEqual([expect.objectContaining({ qty: 8, salesOrderLineId: demoOrderLineId(id, 1) })]);
      expect(s.inv.created()).toBe(1);
      await expect(client.callOp(invoicesPost, { invoiceId: out[0]!.invoiceId!, deliverLocationId: null })).resolves.toEqual({ number: 12 });
      // nothing was delivered by posting (0077: stock moves only on a delivery note)
      expect(s.orders.orderOf(id)!.lines[0]!.deliveredQty).toBe('0.000');
    });

    it("a 'delivery' item not delivered -> nothing, no request", async () => {
      const { client, sent } = withOrder(['delivery']);
      const out = await invoiceOrders(client, new InvoiceRun([id]), [id]);
      expect(out[0]).toMatchObject({ refusal: 'nothing', retry: false });
      expect(out[0]!.link).toBeUndefined();
      expect(sent()).toHaveLength(0);
    });

    it("a 'delivery' item half delivered -> a draft for the delivered half", async () => {
      const { client, sent } = withOrder(['half']);
      const out = await invoiceOrders(client, new InvoiceRun([id]), [id]);
      expect(out[0]!.invoiceId).toBeDefined();
      expect(sent()[0]!.lines.map((l) => l.qty)).toEqual([4]);
    });

    it('a second click on a fully drafted order -> over with a link to its draft, no second draft', async () => {
      const { client, s, sent } = withOrder(['order']);
      const made = (await invoiceOrders(client, new InvoiceRun([id]), [id]))[0]!.invoiceId!;
      const again = await invoiceOrders(client, new InvoiceRun([id]), [id]);
      expect(again[0]).toEqual({ key: id, label: 'BC-2026-0087', refusal: 'over', retry: false, link: `/a/ventes/factures/${made}` });
      expect(sent()).toHaveLength(1);
      expect(s.inv.created()).toBe(1);
    });

    it('the server ceiling (a draft made meanwhile elsewhere) -> over, nothing made', async () => {
      const { client, s, t } = withOrder(['order']);
      const run = new InvoiceRun([id]);
      // this dialog read the order before another one made its draft
      const stale = s.orders.orderOf(id)!;
      await invoiceOrders(client, new InvoiceRun([id]), [id]);
      const t2 = fixtureTransport([fixture(ordersGet, stale), ...s.entries]);
      const out = await invoiceOrders(createClient(t2), run, [id]);
      expect(out[0]).toMatchObject({ refusal: 'over', retry: false, link: `/a/ventes/commandes/${id}` });
      expect(s.inv.created()).toBe(1);
      expect(t.calls.filter((c) => c.name === 'invoices.create')).toHaveLength(1);
    });

    it("a mixed order (service + 'order' item + 'delivery' item not delivered) -> one draft with the service and the 'order' line", async () => {
      const { client, s, sent } = withOrder(['service', 'order', 'delivery']);
      const out = await invoiceOrders(client, new InvoiceRun([id]), [id]);
      expect(out[0]!.invoiceId).toBeDefined();
      expect(s.inv.created()).toBe(1);
      const lines = sent()[0]!.lines;
      expect(lines.map((l) => [l.salesOrderLineId, l.qty])).toEqual([
        [demoOrderLineId(id, 1), 1],
        [demoOrderLineId(id, 2), 8],
      ]);
      // the service line has no item / unit: they are left out, not sent as null
      expect(lines[0]).toEqual({ description: 'Pose sur chantier', qty: 1, unitPriceCentimes: 150000, vatRateBp: 2000, salesOrderLineId: demoOrderLineId(id, 1) });
      // the order keeps the undelivered 'delivery' line to invoice later: nothing now
      expect((await invoiceOrders(client, new InvoiceRun([id]), [id]))[0]!.refusal).toBe('over');
    });

    it('over_invoiced maps to over', () => {
      expect(refusalOf(new ApiFailure(400, 'over_invoiced'))).toEqual({ refusal: 'over', retry: false });
    });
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
  it('order -> Créer une facture: the dialog (Acompte live on one open order, Facture normale chosen) -> one draft opens, not_live banner, Confirmer disabled with the way to the switch', async () => {
    const { user, router, calls } = renderAt(`/a/ventes/commandes/${FORM_ORDERS.toInvoice}`);
    await user.click(await screen.findByRole('button', { name: 'Créer une facture' }));
    const dialog = screen.getByRole('dialog', { name: 'Créer les factures' });
    expect(within(dialog).getByRole('radio', { name: 'Facture normale' })).toBeChecked();
    // 2026-12-18 info sweep: the native title tooltip became the shared "i"; the radiogroup keeps its own name
    expect(within(dialog).getByRole('radiogroup', { name: 'Créer une facture' })).toBeInTheDocument();
    const policy = within(dialog).getByText(/Une facture normale reprend toutes les lignes/);
    expect(policy).not.toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: 'Information : Lignes facturées' }));
    expect(policy).toBeVisible();
    await user.click(within(dialog).getByRole('button', { name: 'Information : Lignes facturées' }));
    // 1568: one open order: the two Acompte choices are live (deposit.test.tsx covers them)
    await waitFor(() => expect(within(dialog).getByRole('radio', { name: /Acompte \(pourcentage\)/ })).toBeEnabled());
    expect(within(dialog).getByRole('radio', { name: /Acompte \(montant fixe\)/ })).toBeEnabled();
    expect(within(dialog).queryByText('Bientôt')).toBeNull();
    const create = within(dialog).getByRole('button', { name: 'Créer une facture en brouillon' });
    await user.dblClick(create);
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/a\/ventes\/factures\/0{8}-0000-4000-8002-/));
    expect(calls('invoices.create')).toHaveLength(1);
    expect(await screen.findByRole('heading', { level: 1, name: 'Brouillon' })).toBeInTheDocument();
    expect(screen.getByText('Facture client')).toBeInTheDocument();
    expect(screen.getByText(/La facturation n'est pas encore active pour votre société/)).toBeInTheDocument();
    // no payment figure on a draft
    expect(screen.queryByText('Montant dû')).toBeNull();
    // B19: the button cannot be pressed, and the words next to it say what to do
    const confirm = screen.getByRole('button', { name: 'Confirmer' });
    expect(confirm).toBeDisabled();
    expect(confirm).toHaveAccessibleDescription('Activer la facturation officielle');
    expect(screen.getByRole('link', { name: 'Activer la facturation officielle' })).toHaveAttribute('href', '/a/comptabilite/parametres');
  });

  it('check_required: its dialog asks the Checker (invoices.request_check), then posting works once allowed', async () => {
    const { user, calls } = renderAt(`/a/ventes/factures/${FORM_INVOICES.draft}`, { invoicing: { live: true, unchecked: [demoOrder('invoiced').customerId] } });
    await user.click(await screen.findByRole('button', { name: 'Confirmer' }));
    await confirmSheet(user);
    const dlg = await screen.findByRole('dialog', { name: 'Vérification requise avant confirmation' });
    await user.click(await within(dlg).findByRole('button', { name: 'Demander la vérification' }));
    await waitFor(() => expect(calls('invoices.request_check').map((c) => c.input)).toEqual([{ invoiceId: FORM_INVOICES.draft }]));
    expect(await screen.findByText('Demande envoyée au Vérificateur')).toBeInTheDocument();
  });

  it('Block B5a: when both customer and first-invoice checks are missing, offers requesting both in one click', async () => {
    const customerId = demoOrder('invoiced').customerId;
    const { user, calls } = renderAt(`/a/ventes/factures/${FORM_INVOICES.draft}`, {
      invoicing: {
        live: true,
        unchecked: [customerId],
        missingChecks: {
          [FORM_INVOICES.draft]: {
            companyLegal: false,
            companyLegalStatus: 'approved',
            customer: true,
            customerStatus: 'none',
            firstInvoice: true,
            firstInvoiceStatus: 'none',
            customerId,
          },
        },
      },
    });
    await user.click(await screen.findByRole('button', { name: 'Confirmer' }));
    await confirmSheet(user);
    const dlg = await screen.findByRole('dialog', { name: 'Vérification requise avant confirmation' });
    const list = await within(dlg).findByTestId('missing-checks');
    expect(list).toHaveTextContent(/Fiche client/);
    expect(list).toHaveTextContent(/Première facture/);
    await user.click(within(dlg).getByRole('button', { name: 'Demander les deux vérifications' }));
    await waitFor(() => expect(calls('customers.request_check').map((c) => c.input)).toEqual([{ customerId }]));
    await waitFor(() => expect(calls('invoices.request_check').map((c) => c.input)).toEqual([{ invoiceId: FORM_INVOICES.draft }]));
    expect(await screen.findByText('Demande envoyée au Vérificateur')).toBeInTheDocument();
  });

  it('missing_mentions (EPI-002): the dialog names each missing field and whose it is (customer vs our company)', async () => {
    const customer = demoOrder('invoiced').customerId;
    const { user, calls } = renderAt(`/a/ventes/factures/${FORM_INVOICES.draft}`, {
      invoicing: { live: true, missingMentions: { [customer]: ['buyer.ice', 'buyer.legal_name', 'seller.tax_id'] } },
    });
    await user.click(await screen.findByRole('button', { name: 'Confirmer' }));
    await confirmSheet(user);
    const dlg = await screen.findByRole('dialog', { name: 'Mentions légales manquantes' });
    const list = await within(dlg).findByTestId('missing-mentions');
    const items = within(list).getAllByRole('listitem').map((li) => li.textContent);
    expect(items).toEqual([
      'Votre société : identifiant fiscal (IF) (Paramètres › Société).',
      expect.stringMatching(/^Client « .+ » : ICE, raison sociale \(fiche du client\)\. Un client Particulier n'a besoin ni de raison sociale ni d'ICE/),
    ]);
    expect(within(dlg).queryByText(/de votre société \(ICE, IF, RC…\)/)).toBeNull();
    expect(calls('invoices.missing_mentions').map((c) => c.input)).toEqual([{ invoiceId: FORM_INVOICES.draft }]);
  });

  it('missing_mentions with only a customer field: our company is not blamed', async () => {
    const customer = demoOrder('invoiced').customerId;
    const { user } = renderAt(`/a/ventes/factures/${FORM_INVOICES.draft}`, { invoicing: { live: true, missingMentions: { [customer]: ['buyer.address'] } } });
    await user.click(await screen.findByRole('button', { name: 'Confirmer' }));
    await confirmSheet(user);
    const dlg = await screen.findByRole('dialog', { name: 'Mentions légales manquantes' });
    const list = await within(dlg).findByTestId('missing-mentions');
    expect(within(list).getAllByRole('listitem')).toHaveLength(1);
    expect(list.textContent).toMatch(/^Client « .+ » : adresse/);
    expect(list.textContent).not.toMatch(/Votre société/);
  });

  it('explains the restored numbering hold when the owner confirms a draft', async () => {
    const { user, calls } = renderAt(`/a/ventes/factures/${FORM_INVOICES.draft}`, {
      invoicing: { live: true },
      first: [{ op: invoicesPost, answer: () => ({ status: 409, body: { code: 'recovery_numbering_hold' } }) }],
    });
    await user.click(await screen.findByRole('button', { name: 'Confirmer' }));
    await confirmSheet(user);
    const alert = await screen.findByText(/La num\u00e9rotation est suspendue apr\u00e8s la restauration/);
    expect(alert.closest('[role="alert"]')).toBeInTheDocument();
    expect(calls('invoices.post')).toHaveLength(1);
  });

  it('Confirmer on a live company: posted, number in the title, Comptabilisée, Montant dû from the server', async () => {
    const { user, calls } = renderAt(`/a/ventes/factures/${FORM_INVOICES.draft}`, { invoicing: { live: true } });
    await user.click(await screen.findByRole('button', { name: 'Confirmer' }));
    await confirmSheet(user);
    expect(await screen.findByRole('heading', { level: 1, name: 'FA-2026-0012' })).toBeInTheDocument();
    expect(calls('invoices.post').map((c) => c.input)).toEqual([{ invoiceId: FORM_INVOICES.draft, deliverLocationId: null }]);
    expect(screen.getByText('Comptabilisée', { selector: '.o-statusbar__step' })).toHaveAttribute('aria-current', 'step');
    expect(document.querySelector('.mo-due-strip')).not.toBeNull();
    expect(screen.getAllByText('Montant dû').length).toBeGreaterThan(0);
  });

  it('shows the recorded D7 bucket and the issued proof on a historical line under review', async () => {
    const { inv } = renderAt(`/a/ventes/factures/${FORM_INVOICES.draft}`, { invoicing: { live: true, draftZeroVat: true } });
    const line = inv.invoices.get(FORM_INVOICES.draft)!.lines[0]!;
    line.legacyVatKindForReview = 'art92_with_deduction';
    line.vatExemptionNote = 'Art. 91 CGI — REF-HIST';
    expect(await screen.findByText(/Classement D7 historique.*Art. 92.*Art. 91 CGI — REF-HIST/)).toBeInTheDocument();
  });

  it('GA-09: a line kept with its list price and Rem.% shows both read-only; retyping the same price keeps them, another price hides them (N4)', async () => {
    const { inv, user } = renderAt(`/a/ventes/factures/${FORM_INVOICES.draft}`, { invoicing: { live: true } });
    const line = inv.invoices.get(FORM_INVOICES.draft)!.lines[0]!;
    // 4,20 at 6 % -> net 3,95 (the stored unit price)
    line.unitPriceCentimes = 395;
    line.listPriceCentimes = 420;
    line.discountBp = 600;
    expect(await screen.findByRole('columnheader', { name: 'Prix avant remise' })).toBeInTheDocument();
    expect(screen.getByRole('columnheader', { name: 'Rem. %' })).toBeInTheDocument();
    expect(screen.getByText('6')).toBeInTheDocument();
    const price = screen.getByRole('textbox', { name: 'Prix 1' });
    await user.clear(price);
    await user.type(price, '3,95');
    expect(screen.getByRole('columnheader', { name: 'Rem. %' })).toBeInTheDocument();
    await user.clear(price);
    await user.type(price, '4,00');
    expect(screen.queryByRole('columnheader', { name: 'Rem. %' })).toBeNull();
  });

  // Live test 2026-12-14: « Prix 30,00 | Prix catalogue 33,33 | Rem 10 | 89,99 » — 33,33 was the price typed before the
  // discount (the item's catalogue price was 64,00) and 3 × 30,00 is not 89,99. The columns now read left to right
  // (price before discount, Rem.%, net Prix) and the HT cell says the real sum. Stored figures untouched.
  it('a discounted line reads: Prix avant remise 33,33, Rem.% 10, Prix 30,00, HT 89,99 = 3 × 33,33 − 10 %', async () => {
    const { inv } = renderAt(`/a/ventes/factures/${FORM_INVOICES.draft}`, { invoicing: { live: true } });
    const line = inv.invoices.get(FORM_INVOICES.draft)!.lines[0]!;
    line.qty = '3.000';
    line.unitPriceCentimes = 3000;
    line.listPriceCentimes = 3333;
    line.discountBp = 1000;
    line.htCentimes = 8999;
    expect(await screen.findByRole('columnheader', { name: 'Prix avant remise' })).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'Prix catalogue' })).toBeNull();
    const heads = screen.getAllByRole('columnheader').map((h) => h.textContent?.trim());
    expect(heads.indexOf('Prix avant remise')).toBeLessThan(heads.indexOf('Rem. %'));
    expect(heads.indexOf('Rem. %')).toBeLessThan(heads.indexOf('Prix HT'));
    const row = screen.getByRole('textbox', { name: 'Prix 1' }).closest('tr')!;
    expect(screen.getByRole('textbox', { name: 'Prix 1' })).toHaveValue('30,00');
    expect(within(row).getByText(/^33,33\s+DH$/)).toBeInTheDocument();
    expect(within(row).getByText('10')).toBeInTheDocument();
    const ht = row.querySelector('td[data-col="ht"]')!;
    expect(ht.textContent).toMatch(/89,99/);
    expect(ht).toHaveAttribute('data-mark', 'warning');
    expect(ht).toHaveAttribute('title', 'Calcul de la ligne : 3 × 33,33 − 10 % = 89,99. Le prix 30,00 est arrondi au centime.');
  });

  it('a discounted line whose net price times the quantity is exact: no sum note on the HT', async () => {
    const { inv } = renderAt(`/a/ventes/factures/${FORM_INVOICES.draft}`, { invoicing: { live: true } });
    const line = inv.invoices.get(FORM_INVOICES.draft)!.lines[0]!;
    line.qty = '2.000';
    line.unitPriceCentimes = 9000;
    line.listPriceCentimes = 10000;
    line.discountBp = 1000;
    line.htCentimes = 18000;
    expect(await screen.findByRole('columnheader', { name: 'Prix avant remise' })).toBeInTheDocument();
    const row = screen.getByRole('textbox', { name: 'Prix 1' }).closest('tr')!;
    expect(row.querySelector('td[data-col="ht"]')).not.toHaveAttribute('data-mark');
  });

  it('GA-09: no discounted line -> no Prix avant remise / Rem.% column', async () => {
    renderAt(`/a/ventes/factures/${FORM_INVOICES.draft}`, { invoicing: { live: true } });
    expect(await screen.findByRole('columnheader', { name: 'Total HT' })).toBeInTheDocument();
    expect(screen.queryByRole('columnheader', { name: 'Prix avant remise' })).toBeNull();
    expect(screen.queryByRole('columnheader', { name: 'Prix catalogue' })).toBeNull();
    expect(screen.queryByRole('columnheader', { name: 'Rem. %' })).toBeNull();
  });

  it.each(['92', 'out_of_scope'])('saves the chosen 0% treatment %s and reference before retrying confirmation', async (treatment) => {
    const { user, calls, inv } = renderAt(`/a/ventes/factures/${FORM_INVOICES.draft}`, { invoicing: { live: true, draftZeroVat: true } });
    const invoice = inv.invoices.get(FORM_INVOICES.draft)!;
    const zeroLine = invoice.lines[0]!;
    await user.click(await screen.findByRole('button', { name: 'Confirmer' }, { timeout: 15_000 }));
    await confirmSheet(user);
    const refused = await screen.findByRole('dialog', { name: 'Justifier la TVA à 0 %' });
    await user.click(within(refused).getByRole('button', { name: 'Renseigner les justificatifs' }));
    const dialog = screen.getByRole('dialog', { name: 'Justifier la TVA à 0 %' });
    const save = within(dialog).getByRole('button', { name: 'Enregistrer les justificatifs' });
    expect(save).toBeDisabled();
    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Traitement fiscal' }), treatment);
    expect(save).toBeDisabled();
    await user.type(within(dialog).getByRole('textbox', { name: 'Motif ou référence du justificatif' }), 'REF-EXPORT-TEST');
    await user.click(save);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Justifier la TVA à 0 %' })).toBeNull());
    expect(calls('invoices.update').map((call) => call.input)).toEqual([
      { invoiceId: invoice.id, vatExemptions: [{ lineId: zeroLine.lineId, ...(treatment === '92' ? { article: '92' } : { outOfScope: true }), reference: 'REF-EXPORT-TEST' }], clientEventId: expect.any(String) },
    ]);
    await user.click(screen.getByRole('button', { name: 'Confirmer' }));
    await confirmSheet(user);
    expect(await screen.findByRole('heading', { name: 'FA-2026-0012' }, { timeout: 15_000 })).toBeInTheDocument();
    expect(calls('invoices.post').map((call) => call.input)).toEqual([
      { invoiceId: invoice.id, deliverLocationId: null },
      { invoiceId: invoice.id, deliverLocationId: null },
    ]);
  }, 25_000);

  it('posted with payments.view: ribbon, payment line, Montant dû; without it (nulls): nothing drawn, never 0', async () => {
    const { user } = renderAt(`/a/ventes/factures/${FORM_INVOICES.posted}`);
    await fullForm(user);
    // still owed: the list's own chip (its words, colour and shape), never the "done" green
    const ribbon = (await screen.findByText('Partiellement payée')).closest('.o-ribbon') as HTMLElement;
    expect(ribbon.dataset.tone).toBe('warning');
    expect(ribbon.querySelector('.mo-shape[data-s="info"]')).not.toBeNull();
    expect(screen.getByText('Payé le 17/11/2026')).toBeInTheDocument();
    expect(screen.getByText('Montant dû', { selector: 'dt' }).closest('.o-totals__row')!.textContent?.replace(/\s/g, ' ')).toContain('7 040,00 DH');
    // the top strip: amount due from the same figures, amount in a bdi
    const strip = document.querySelector('.mo-due-strip') as HTMLElement;
    expect(strip.textContent?.replace(/\s/g, ' ')).toContain('7 040,00 DH');
    expect(strip.querySelector('bdi')).not.toBeNull();
    document.body.innerHTML = '';
    renderAt(`/a/ventes/factures/${FORM_INVOICES.posted}`, { permissions: ['sales.view'], invoicing: { paymentsView: false } });
    expect(await screen.findByRole('heading', { level: 1, name: 'FA-2026-0012' })).toBeInTheDocument();
    expect(screen.queryByText('Partiellement payée')).toBeNull();
    expect(document.querySelector('.mo-due-strip')).toBeNull();
    expect(screen.queryByText('Montant dû')).toBeNull();
    expect(screen.queryByText(/Payé le/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Confirmer' })).toBeNull();
  });

  it('Avoir on a posted invoice: the dialog, the button -> one draft credit note of every line (line ids), Note de crédit client, Confirmer = credit_notes.post', async () => {
    const { user, router, calls } = renderAt(`/a/ventes/factures/${FORM_INVOICES.posted}`, { invoicing: { live: true } });
    await user.click(await screen.findByRole('button', { name: 'Avoir' }));
    const dlg = screen.getByRole('dialog', { name: 'Avoir' });
    expect(dlg).toHaveTextContent('les lignes de la facture FA-2026-0012');
    // no op behind it: not drawn in the pilot build
    expect(within(dlg).queryByRole('button', { name: 'Extourner et créer une facture' })).toBeNull();
    await user.dblClick(within(dlg).getByRole('button', { name: "Créer l'avoir" }));
    // L14: the credit note opens under Comptabilité › Notes de crédit (not the invoices-only list)
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/a\/comptabilite\/avoirs\/0{8}-0000-4000-8002-/));
    const sent = calls('credit_notes.create').map((c) => c.input as { clientEventId: string });
    expect(new Set(sent.map((c) => c.clientEventId)).size).toBe(1);
    const inv = demoInvoice('posted', demoOrder('invoiced'));
    expect(sent[0]).toEqual({ clientEventId: sent[0]!.clientEventId, invoiceId: FORM_INVOICES.posted, lines: inv.lines.map((l) => ({ invoiceLineId: l.lineId, qty: Number(l.qty) })), date: null });
    expect(await screen.findByRole('heading', { level: 1, name: 'Brouillon' })).toBeInTheDocument();
    expect(screen.getByText('Avoir client')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Avoir' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Confirmer' }));
    await confirmSheet(user, 'credit', 'AV-2026-0001');
    expect(await screen.findByRole('heading', { level: 1, name: 'AV-2026-0001' })).toBeInTheDocument();
    expect(calls('credit_notes.post')).toHaveLength(1);
    expect(calls('invoices.post')).toHaveLength(0);
  });

  it.each([
    ['paid', 0, 0, 'La facture est soldée'],
    ['in_payment', 0, 0, 'Un paiement en cours'],
    ['paid', 0, 10000, 'Crédit en faveur du client'],
    ['partial', 8500, 0, 'Montant dû'],
  ] as const)('checks the invoice for a credit with state %s due %i and credit %i', async (paymentState, openCentimes, creditCentimes, text) => {
    const original = { ...demoInvoice('posted', demoOrder('invoiced')), paymentState, openCentimes, creditCentimes };
    const note = { ...original, id: ids(1)[0]!, kind: 'credit_note' as const, displayNumber: 'AV-2026-0009',
      corrects: { invoiceId: original.id, displayNumber: original.displayNumber, invoiceDate: original.invoiceDate },
      openCentimes: null, paymentState: null, creditCentimes: null };
    const { user, calls } = renderAt(`/a/comptabilite/avoirs/${note.id}`, {
      permissions: [...ALL, 'payments.record'],
      first: [fixture(invoicesGet, note), fixture(invoicesGet, original)],
    });
    expect(await screen.findByRole('button', { name: 'Envoyer et imprimer' })).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Enregistrer un paiement' }));
    const dlg = within(screen.getByRole('dialog'));
    expect(await dlg.findByText(new RegExp(text))).toBeVisible();
    expect(dlg.getByRole('link')).toHaveAttribute('href', expect.stringContaining(original.id));
    expect(calls('invoices.get').map((c) => c.input)).toEqual([{ invoiceId: note.id, withRevision: true }, { invoiceId: original.id }]);
    expect(dlg.queryAllByRole('button', { name: 'Enregistrer un paiement' })).toHaveLength(openCentimes > 0 ? 1 : 0);
    // the way to use the credit on another invoice is said only when there is one
    expect(dlg.queryAllByRole('listitem')).toHaveLength(creditCentimes > 0 ? 3 : 0);
    expect(calls('payments.record')).toHaveLength(0);
  });

  // The steps themselves run on the database in db/test/document-open-and-money-once.test.ts; here: each button and menu
  // the text sends to is written as it is on the screen, in both languages.
  it.each([
    ['fr', frViews, frVentes, frCompta],
    ['ar', arViews, arVentes, arCompta],
  ] as const)('a credit owed to the customer: how to use it on another invoice, with the names of the real buttons (%s)', async (lang, views, ventes, compta) => {
    await setLanguage(lang, document, '');
    const original = { ...demoInvoice('posted', demoOrder('invoiced')), paymentState: 'paid' as const, openCentimes: 0, creditCentimes: 10000 };
    const note = { ...original, id: ids(1)[0]!, kind: 'credit_note' as const, displayNumber: 'AV-2026-0009',
      corrects: { invoiceId: original.id, displayNumber: original.displayNumber, invoiceDate: original.invoiceDate },
      openCentimes: null, paymentState: null, creditCentimes: null };
    const { user } = renderAt(`/a/comptabilite/avoirs/${note.id}`, {
      permissions: [...ALL, 'payments.record'],
      first: [fixture(invoicesGet, note), fixture(invoicesGet, original)],
    });
    await user.click(await screen.findByRole('button', { name: ventes.factureForm.actions.payment }));
    const dlg = within(screen.getByRole('dialog'));
    const steps = (await dlg.findAllByRole('listitem')).map((li) => li.textContent);
    expect(steps).toHaveLength(3);
    // 1. the invoice's Actions menu
    expect(steps[0]).toContain(views.actions);
    expect(steps[0]).toContain(ventes.factureForm.gear.release);
    // 2. the payment, by the menu
    expect(steps[1]).toContain(compta.app);
    expect(steps[1]).toContain(compta.menu['clients-menu']);
    expect(steps[1]).toContain(compta.menu.paiements);
    // 3. what the old invoice still owes, then the other invoice
    expect(steps[2]!.split(compta.paiements.actions.allocate)).toHaveLength(3);
  });

  it('N3: a credit note by line: a lower quantity, a skipped line, goods back to stock; nothing sent when it is not valid', async () => {
    const inv = demoInvoice('posted', demoOrder('invoiced'));
    const [l1, l2] = inv.lines;
    const start = defaultEdits(inv);
    // the starting point is the whole invoice, no stock return: the same body as always
    expect(creditPlan(inv, start)).toEqual({ lines: inv.lines.map((l) => ({ invoiceLineId: l.lineId, qty: Number(l.qty) })) });
    expect(creditPlan(inv, { ...start, [l1!.lineId]: { qty: '1', returnTo: 'stock' }, [l2!.lineId]: { qty: '0', returnTo: 'none' } })).toEqual({ lines: [{ invoiceLineId: l1!.lineId, qty: 1, returnTo: 'stock' }] });
    expect(creditPlan(inv, { ...start, [l1!.lineId]: { qty: '1,5', returnTo: 'damaged' }, [l2!.lineId]: { qty: '', returnTo: 'none' } })).toEqual({ lines: [{ invoiceLineId: l1!.lineId, qty: 1.5, returnTo: 'damaged' }] });
    expect(creditPlan(inv, { ...start, [l1!.lineId]: { qty: '3', returnTo: 'none' } })).toEqual({ error: 'too_much' });
    expect(creditPlan(inv, { ...start, [l1!.lineId]: { qty: 'x', returnTo: 'none' } })).toEqual({ error: 'invalid' });
    expect(creditPlan(inv, { [l1!.lineId]: { qty: '0', returnTo: 'none' } })).toEqual({ error: 'nothing' });
    // a quantity that rounds to 0 is skipped, never sent as 0
    expect(creditPlan(inv, { [l1!.lineId]: { qty: '0,0004', returnTo: 'none' } })).toEqual({ error: 'nothing' });
    // a text line (no item) never carries a stock return
    const textLine = { ...l1!, itemId: null };
    expect(creditPlan({ ...inv, lines: [textLine] }, { [textLine.lineId]: { qty: '1', returnTo: 'stock' } })).toEqual({ lines: [{ invoiceLineId: textLine.lineId, qty: 1 }] });
    // F18 (1604): neither does a service
    const service = { ...l1!, isService: true };
    expect(creditPlan({ ...inv, lines: [service] }, { [service.lineId]: { qty: '1', returnTo: 'stock' } })).toEqual({ lines: [{ invoiceLineId: service.lineId, qty: 1 }] });
  });

  it('F18: the credit note asks no return place for a service, only for the goods', async () => {
    const { user, inv, calls } = renderAt(`/a/ventes/factures/${FORM_INVOICES.posted}`, { invoicing: { live: true } });
    const rec = inv.invoices.get(FORM_INVOICES.posted)!;
    const [goods, service] = rec.lines;
    rec.lines = rec.lines.map((l) => (l.lineId === service!.lineId ? { ...l, isService: true } : l));
    await user.click(await screen.findByRole('button', { name: 'Avoir' }));
    const dlg = screen.getByRole('dialog', { name: 'Avoir' });
    expect(within(dlg).getAllByRole('textbox', { name: /Quantité à créditer/ })).toHaveLength(rec.lines.length);
    const places = within(dlg).getAllByRole('combobox', { name: /Retour en stock/ });
    expect(places.map((x) => x.getAttribute('aria-label'))).toEqual([expect.stringContaining(goods!.description)]);
    await user.selectOptions(places[0]!, 'stock');
    await user.click(within(dlg).getByRole('button', { name: "Créer l'avoir" }));
    await waitFor(() => expect(calls('credit_notes.create')).toHaveLength(1));
    const sent = calls('credit_notes.create')[0]!.input as { lines: { invoiceLineId: string; returnTo?: string }[] };
    expect(sent.lines.map((l) => [l.invoiceLineId, l.returnTo])).toEqual([[goods!.lineId, 'stock'], [service!.lineId, undefined]]);
  });

  it('N3: the dialog sends the lowered quantity and the stock return; a wrong quantity is said and nothing is sent', async () => {
    const { user, calls } = renderAt(`/a/ventes/factures/${FORM_INVOICES.posted}`, { invoicing: { live: true } });
    await user.click(await screen.findByRole('button', { name: 'Avoir' }));
    const dlg = screen.getByRole('dialog', { name: 'Avoir' });
    const first = within(dlg).getByRole('textbox', { name: /Quantité à créditer : Table en noyer/ });
    await user.clear(first);
    await user.type(first, '5');
    await user.click(within(dlg).getByRole('button', { name: "Créer l'avoir" }));
    await within(dlg).findByText('Une quantité dépasse celle de la facture. Réduisez-la.');
    expect(calls('credit_notes.create')).toHaveLength(0);
    await user.clear(first);
    await user.type(first, '1');
    await user.selectOptions(within(dlg).getByRole('combobox', { name: /Retour en stock : Table en noyer/ }), 'stock');
    await user.click(within(dlg).getByRole('button', { name: "Créer l'avoir" }));
    await waitFor(() => expect(calls('credit_notes.create')).toHaveLength(1));
    const sent = calls('credit_notes.create')[0]!.input as { lines: { qty: number; returnTo?: string }[] };
    expect(sent.lines[0]).toMatchObject({ qty: 1, returnTo: 'stock' });
    expect(sent.lines[1]).toMatchObject({ qty: 8 });
    expect(sent.lines[1]).not.toHaveProperty('returnTo');
  });

  it('EPI-004: a lot-tracked line going back to stock asks its lot, the delivered one first; "Les lots livrés" sends none', async () => {
    const line = servers().inv.invoices.get(FORM_INVOICES.posted)!.lines[0]!;
    const LOT_A = '00000000-0000-4000-8000-0000000a0001';
    const LOT_B = '00000000-0000-4000-8000-0000000a0002';
    const lots = fixture(creditNotesReturnLots, [
      { invoiceLineId: line.lineId, itemId: line.itemId!, lots: [{ batchId: LOT_A, batchNumber: 'LOT-HUILE-A', expiryDate: '2027-06-30', deliveredQtyBase: '1.000' }, { batchId: LOT_B, batchNumber: 'LOT-HUILE-B', expiryDate: null, deliveredQtyBase: null }] },
    ]);
    expect(defaultLot(undefined)).toBe('');
    expect(defaultLot([{ batchId: LOT_A, batchNumber: 'A', expiryDate: null, deliveredQtyBase: '1.000' }, { batchId: LOT_B, batchNumber: 'B', expiryDate: null, deliveredQtyBase: '2.000' }])).toBe('');
    const { user, calls } = renderAt(`/a/ventes/factures/${FORM_INVOICES.posted}`, { invoicing: { live: true }, first: [lots] });
    await user.click(await screen.findByRole('button', { name: 'Avoir' }));
    const dlg = screen.getByRole('dialog', { name: 'Avoir' });
    const qty = within(dlg).getByRole('textbox', { name: new RegExp(`Quantité à créditer : ${line.description}`) });
    await user.clear(qty);
    await user.type(qty, '1');
    // no lot choice while nothing goes back to stock
    expect(within(dlg).queryByRole('combobox', { name: new RegExp(`Lot : ${line.description}`) })).toBeNull();
    await user.selectOptions(within(dlg).getByRole('combobox', { name: new RegExp(`Retour en stock : ${line.description}`) }), 'stock');
    const lot = await within(dlg).findByRole('combobox', { name: new RegExp(`Lot : ${line.description}`) });
    expect(lot).toHaveValue(LOT_A);
    expect(within(lot).getAllByRole('option').map((o) => o.textContent)).toEqual(['Les lots livrés', 'LOT-HUILE-A · livré 1 · exp. 30/06/2027', 'LOT-HUILE-B']);
    await user.click(within(dlg).getByRole('button', { name: "Créer l'avoir" }));
    await waitFor(() => expect(calls('credit_notes.create')).toHaveLength(1));
    const sent = calls('credit_notes.create')[0]!.input as { lines: { qty: number; returnTo?: string; batchId?: string }[] };
    expect(sent.lines[0]).toEqual({ invoiceLineId: line.lineId, qty: 1, returnTo: 'stock', batchId: LOT_A });
    expect(sent.lines[1]).not.toHaveProperty('batchId');
  });

  it('Avoir twice on the same invoice: the server refuses the second (over_credit), the dialog says so; no Avoir without sales.manage', async () => {
    const s = servers();
    const client = createClient(fixtureTransport(s.entries));
    const rec = s.inv.invoices.get(FORM_INVOICES.posted)!;
    const [e1, e2] = ids(2);
    expect((await client.callOp(creditNotesCreate, creditInput(rec, e1!))).id).toBeDefined();
    await expect(client.callOp(creditNotesCreate, creditInput(rec, e2!))).rejects.toMatchObject({ code: 'over_credit' });
    expect(creditRefusalOf(new ApiFailure(400, 'over_credit'))).toBe('over');
    expect(creditRefusalOf(new ApiFailure(0, 'network'))).toBe('network');

    const over = { op: creditNotesCreate, answer: () => ({ status: 400, body: { code: 'over_credit' } }) };
    const { user } = renderAt(`/a/ventes/factures/${FORM_INVOICES.posted}`, { first: [over] });
    await user.click(await screen.findByRole('button', { name: 'Avoir' }));
    const dlg = screen.getByRole('dialog', { name: 'Avoir' });
    await user.click(within(dlg).getByRole('button', { name: "Créer l'avoir" }));
    expect(await within(dlg).findByRole('alert')).toHaveTextContent('Cette facture est déjà couverte par des avoirs');
    // nothing was written: the quantities may be lowered and sent again with a new event id
    expect(within(dlg).getByRole('button', { name: "Créer l'avoir" })).toBeInTheDocument();
    document.body.innerHTML = '';
    renderAt(`/a/ventes/factures/${FORM_INVOICES.posted}`, { permissions: ['sales.view', 'sales.post'] });
    expect(await screen.findByRole('heading', { level: 1, name: 'FA-2026-0012' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Avoir' })).toBeNull();
  });

  it('copies only editable line values and never reinterprets an HT price as TTC or vice versa', () => {
    const invoice = demoInvoice('posted', demoOrder('invoiced'));
    for (const basis of [false, true]) {
      const source = { ...invoice, pricesIncludeVat: basis };
      const lines = copiedInvoiceLines(source, basis);
      expect(lines).toHaveLength(source.lines.length);
      expect(lines[0]!.price).not.toBe('');
      expect(lines[0]!.description).toBe(source.lines[0]!.description);
      expect(lines[0]).not.toHaveProperty('salesOrderLineId');
      expect(lines[0]).not.toHaveProperty('deliveryNoteLineId');
      expect(lines[0]).not.toHaveProperty('lineId');
      expect(copiedInvoiceLines(source, !basis).every((l) => l.price === '')).toBe(true);
    }
  });

  it('a refreshed company while Dupliquer is open invalidates both prices before even a double click', async () => {
    const invoice = { ...demoInvoice('posted', demoOrder('invoiced')), pricesIncludeVat: false };
    const { user, calls, queryClient } = renderAt(`/a/ventes/factures/${FORM_INVOICES.posted}`,
      { first: [fixture(invoicesGet, invoice)] });
    await user.click(await screen.findByRole('button', { name: 'Actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Dupliquer' }));
    const copy = within(await screen.findByRole('dialog'));
    const fields = () => copy.getAllByLabelText(/^Prix unitaire, ligne/);
    expect(fields()).toHaveLength(2);
    for (const field of fields()) expect(field).not.toHaveValue('');
    await act(async () => {
      queryClient.setQueriesData({ queryKey: ['me.company'] }, (current: unknown) =>
        current && typeof current === 'object' ? { ...current, pricesIncludeVat: true } : current);
    });
    expect(await copy.findByText(/Le mode HT ou TTC a changé/)).toBeVisible();
    await waitFor(() => { for (const field of fields()) expect(field).toHaveValue(''); });
    await user.dblClick(copy.getByRole('button', { name: 'Créer la facture en brouillon' }));
    expect(calls('invoices.create')).toHaveLength(0);
  });

  it('a basis change while the copy is open clears the prices before another write', async () => {
    const invoice = { ...demoInvoice('posted', demoOrder('invoiced')), pricesIncludeVat: false };
    const { user, calls } = renderAt(`/a/ventes/factures/${FORM_INVOICES.posted}`, {
      first: [fixture(invoicesGet, invoice), failure(invoicesCreate, 409, 'price_basis_changed')],
    });
    await user.click(await screen.findByRole('button', { name: 'Actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Dupliquer' }));
    const copy = within(await screen.findByRole('dialog'));
    const prices = () => copy.getAllByLabelText(/^Prix unitaire, ligne/);
    expect(prices()[0]).not.toHaveValue('');
    await user.click(copy.getByRole('button', { name: 'Créer la facture en brouillon' }));
    expect(await copy.findByText(/Le mode HT ou TTC a changé/)).toBeVisible();
    expect(calls('invoices.create')[0]!.input).toMatchObject({ expectedPricesIncludeVat: false });
    for (const input of prices()) expect(input).toHaveValue('');
    await user.click(copy.getByRole('button', { name: 'Créer la facture en brouillon' }));
    expect(calls('invoices.create')).toHaveLength(1);
  });

  it('the gear offers a draft copy and a private link on posted invoices, never removal', async () => {
    const { user, calls } = renderAt(`/a/ventes/factures/${FORM_INVOICES.posted}`);
    await user.click(await screen.findByRole('button', { name: 'Actions' }));
    expect(screen.getByRole('menuitem', { name: 'Partager' })).toBeVisible();
    expect(screen.queryByRole('menuitem', { name: 'Supprimer' })).toBeNull();
    await user.click(screen.getByRole('menuitem', { name: 'Dupliquer' }));
    expect(await screen.findByRole('dialog')).toHaveTextContent('Nouvelle facture indépendante');
    expect(calls('invoices.create')).toHaveLength(0);
  });

  it('a reader can share a draft link without being able to remove or duplicate it', async () => {
    const { user } = renderAt(`/a/ventes/factures/${FORM_INVOICES.draft}`, { permissions: ['sales.view'] });
    await user.click(await screen.findByRole('button', { name: 'Actions' }));
    expect(screen.queryByRole('menuitem', { name: /Dupliquer|Supprimer/ })).toBeNull();
    expect(screen.getByRole('menuitem', { name: 'Partager' })).toBeVisible();
  });

  it('removal cancels a draft once, only after confirmation', async () => {
    const { user, calls } = renderAt(`/a/ventes/factures/${FORM_INVOICES.draft}`);
    await user.click(await screen.findByRole('button', { name: 'Actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Supprimer' }));
    expect(calls('invoices.cancel_draft')).toHaveLength(0);
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Annuler le brouillon' }));
    await waitFor(() => expect(calls('invoices.cancel_draft').map((c) => c.input)).toEqual([{ invoiceId: FORM_INVOICES.draft }]));
  });

  it('draft: Annuler asks, then invoices.cancel_draft; the order is to invoice again', async () => {
    const { user, calls } = renderAt(`/a/ventes/commandes/${FORM_ORDERS.toInvoice}`);
    await user.click(await screen.findByRole('button', { name: 'Créer une facture' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Créer une facture en brouillon' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Brouillon' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Annuler' }));
    const ask = screen.getByRole('dialog');
    expect(ask).toHaveTextContent('Annuler la facture en brouillon de Atelier Atlas ?');
    await user.click(within(ask).getByRole('button', { name: 'Annuler le brouillon' }));
    expect(await screen.findByText('Annulée', { selector: '.o-statusbar__step' })).toHaveAttribute('aria-current', 'step');
    expect(calls('invoices.cancel_draft')).toHaveLength(1);
  });

  it('a role without sales.manage sees no Créer une facture; without sales.post no Confirmer', async () => {
    renderAt(`/a/ventes/commandes/${FORM_ORDERS.toInvoice}`, { permissions: ['sales.view'] });
    expect(await screen.findByRole('button', { name: 'Aperçu' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Créer une facture' })).toBeNull();
    document.body.innerHTML = '';
    const { user } = renderAt(`/a/ventes/factures/${FORM_INVOICES.draft}`, { permissions: ['sales.view', 'sales.manage'] });
    await user.click(await screen.findByRole('button', { name: 'Actions' }));
    expect(screen.getByRole('menuitem', { name: 'Annuler' })).toBeInTheDocument();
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
    await user.click(within(dlg).getByRole('button', { name: 'Créer une facture en brouillon' }));
    await waitFor(() => expect(within(dlg).getAllByRole('listitem')).toHaveLength(2));
    const sent = calls('invoices.create').map((c) => (c.input as { clientEventId: string }).clientEventId);
    expect(sent).toHaveLength(2);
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
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Créer une facture en brouillon' }));
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/a\/ventes\/factures\//));
    expect(calls('invoices.create_from_deliveries')).toHaveLength(1);
  });

  it('N09: on a phone a delivery card has the customer, the number, one status chip and the date, unlabelled', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('48em') || query.includes('64em'), media: query, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false }));
    try {
      renderAt('/a/ventes/livraisons-a-facturer');
      await screen.findAllByText('Validé', { selector: '.o-badge' });
      const row = screen.getAllByRole('row').find((r) => r.classList.contains('o-list__row'))!;
      expect(row.closest('table')).toHaveAttribute('data-phone-cards');
      expect([...row.querySelectorAll('td[data-col]')].map((td) => td.getAttribute('data-col'))).toEqual(['number', 'status', 'date', 'customer']);
      expect(row.querySelectorAll('.o-badge')).toHaveLength(1);
      expect(row).not.toHaveTextContent('À facturer');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('V-09 Ventes incitatives: header and help box, no call', async () => {
    const { calls } = renderAt('/a/ventes/ventes-incitatives');
    expect(await screen.findByText('Aucune vente complémentaire')).toBeInTheDocument();
    expect(screen.getByText(/Vérifiez ici les quantités livrées/)).toBeInTheDocument();
    expect(screen.getByText(/Mosaid vous recommande/).closest('details')).not.toHaveAttribute('open');
    expect(screen.getByText(/Mosaid vous recommande/)).toBeInTheDocument();
    expect(calls('orders.list')).toHaveLength(0);
  });

  it('N16: on a phone the never-filled list draws the help box without a table header', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query.includes('48em') || query.includes('64em'), media: query, onchange: null, addEventListener: () => {}, removeEventListener: () => {}, addListener: () => {}, removeListener: () => {}, dispatchEvent: () => false }));
    try {
      renderAt('/a/ventes/ventes-incitatives');
      expect(await screen.findByText('Aucune vente complémentaire')).toBeInTheDocument();
      expect(screen.queryByRole('table')).not.toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('D5: draft invoice with blank dates displays today and computed due date "(à la confirmation)" without altering stored null dates', async () => {
    const { formatDateValue } = await import('../../../views/list/widgets');
    const { todayIso } = await import('../../comptabilite/money');
    const { addIsoDays } = await import('../factures.form');
    const today = todayIso();
    // FORM_INVOICES.draft belongs to DEMO_CUSTOMERS[0] (paymentTermsDays = 30) and has invoiceDate: null, dueDate: null
    renderAt(`/a/ventes/factures/${FORM_INVOICES.draft}`, { permissions: [...ALL, 'partners.view'] });
    expect(await screen.findByText(`le ${formatDateValue(today)} (à la confirmation)`)).toBeInTheDocument();
    expect(await screen.findByText(`le ${formatDateValue(addIsoDays(today, 30))} (à la confirmation)`)).toBeInTheDocument();
    // Inputs themselves stay blank (null) so posting behaviour is unchanged
    expect(screen.getByLabelText('Date de facturation')).toHaveValue('');
    expect(screen.getByLabelText("Date d'échéance")).toHaveValue('');
  });
});
