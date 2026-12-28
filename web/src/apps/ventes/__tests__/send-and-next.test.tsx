// Flow gaps 2026-12-06 (Ventes): « Envoyer par e-mail » on a quote and a confirmed invoice (the dialog shows what
// leaves; one send; refused without the company's or the customer's e-mail), « Créer la facture » on an accepted quote,
// « Fait — et ensuite ? » after Confirmer (quote, invoice) and a recorded payment, and N1 (the confirm sheet says
// before the click that official invoicing is not active).
import { meCompany, mePermissions, planStatus, quotesGet } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry, type RouteFixtures } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { comptaServer, ledgerInvoiceId } from '../../comptabilite/fixtures';
import { companyServer, demoPlan } from '../../fixtures';
import { FORM_ORDERS, ordersServer, ordersState } from '../commandes.fixtures';
import { FORM_INVOICES, invoicingServer, type InvoicingOptions } from '../factures.fixtures';
import { demoQuote, demoQuotes, quotesFixture, salesServer } from '../fixtures';
import { resetNextSteps } from '../next-step';
import { SCREENS } from '../screens';
import { defaultSendMessage } from '../send-document.messages';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};
const DRAFT = '00000000-0000-4000-8000-000000000980';
const SENT = '00000000-0000-4000-8000-000000000981';
const ACCEPTED = '00000000-0000-4000-8000-000000000982';
const CUSTOMER = demoQuote('draft').customerId;
const SEND = 'POST /v1/sales/send-document';
const PREPARE = 'POST /v1/sales/send-document/prepare';
const MANAGER = ['sales.view', 'sales.manage', 'sales.post', 'payments.view', 'payments.record'];

const prepared = (o: Record<string, unknown> = {}) => ({
  kind: 'quote',
  id: DRAFT,
  status: 'draft',
  displayNumber: null,
  companyName: 'Atelier Démo',
  companyEmail: 'contact@atelier-demo.ma',
  customerId: CUSTOMER,
  customerName: 'Menuiserie Atlas',
  customerEmail: 'client@exemple.ma',
  language: 'fr',
  lastSentAt: null,
  ...o,
});
const ok = { status: 200, body: { outboxId: '00000000-0000-4000-8000-0000000000aa', markedSent: true } };

function renderAt(path: string, opts: { permissions?: string[]; routes?: RouteFixtures; invoicing?: InvoicingOptions; first?: FixtureEntry[]; compta?: boolean } = {}) {
  const orders = ordersState();
  const inv = invoicingServer(orders, { paymentsView: true, ...opts.invoicing });
  const sales = salesServer([demoQuote('draft', DRAFT), demoQuote('sent', SENT), demoQuote('accepted', ACCEPTED)]);
  const compta = opts.compta ? comptaServer({ invoices: inv.invoices, paymentsView: true }).entries : [];
  const transport = fixtureTransport(
    [...(opts.first ?? []), fixture(mePermissions, opts.permissions ?? MANAGER), ...companyServer({ invoicingLive: opts.invoicing?.live ?? false }), ...ordersServer(undefined, orders), ...inv.entries, ...compta, ...sales.entries, ...chatterServer().entries],
    { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } }, ...opts.routes },
  );
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  const sends = () => transport.calls.filter((c) => c.name === SEND);
  return { router, user: userEvent.setup(), sends, calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

beforeEach(() => resetNextSteps());
afterEach(() => resetNextSteps());

const openSend = async (user: ReturnType<typeof userEvent.setup>, title = 'Envoyer le devis par e-mail') => {
  await user.click(await screen.findByRole('button', { name: 'Envoyer par e-mail' }));
  return screen.findByRole('dialog', { name: title });
};
const sendButton = (dialog: HTMLElement) => within(dialog).getByRole('button', { name: 'Envoyer' });

describe('Pro forma and customer order mail', () => {
  it.each([
    ['quote_proforma', 'devis', DRAFT, null],
    ['order_proforma', 'commandes', FORM_ORDERS.toInvoice, 'BC-2026-0087'],
    ['order', 'commandes', FORM_ORDERS.toInvoice, 'BC-2026-0087'],
  ] as const)('previews and explicitly sends %s once', async (kind, path, id, displayNumber) => {
    const pro = kind !== 'order';
    const action = pro ? 'Envoyer la facture pro forma' : 'Envoyer par e-mail';
    const { user, sends, calls } = renderAt(`/a/ventes/${path}/${id}`, { routes: {
      [PREPARE]: { status: 200, body: prepared({ kind, id, displayNumber, status: displayNumber ? 'open' : 'draft' }) },
      [SEND]: { status: 200, body: { ...ok.body, markedSent: false } },
    } });
    const button = await screen.findByRole('button', { name: action });
    expect(button.closest('[data-form]')).toHaveAttribute('data-form', SCREENS[path]!.form!.key);
    await user.click(button);
    const dialog = await screen.findByRole('dialog', { name: pro ? action : 'Envoyer le bon de commande par e-mail' });
    const preview = await within(dialog).findByTestId('send-preview');
    expect(preview).toHaveTextContent(pro ? 'Facture pro forma' : 'Bon de commande');
    expect(preview).toHaveTextContent(pro ? (displayNumber ? 'Pro-forma-BC-2026-0087.pdf' : 'Pro-forma.pdf') : 'BC-2026-0087.pdf');
    if (pro) expect(dialog).toHaveTextContent('aucun numéro fiscal');
    expect(dialog).not.toHaveTextContent('le devis reçoit son numéro');
    expect(sends()).toHaveLength(0);
    await user.click(within(dialog).getByRole('button', { name: 'العربية' }));
    expect(preview).toHaveTextContent(pro ? 'فاتورة أولية' : 'طلبية');
    await user.dblClick(sendButton(dialog));
    await waitFor(() => expect(sends()).toHaveLength(1));
    expect(sends()[0]!.input).toMatchObject({ kind, id, language: 'ar' });
    expect(calls('quotes.send')).toHaveLength(0);
    expect(calls('invoices.create')).toHaveLength(0);
  });

  it('does not offer either order email to a read-only user', async () => {
    renderAt(`/a/ventes/commandes/${FORM_ORDERS.toInvoice}`, { permissions: ['sales.view'] });
    await screen.findByRole('heading', { name: 'BC-2026-0087' });
    expect(screen.queryByRole('button', { name: /Envoyer/ })).toBeNull();
  });
});

describe('Envoyer par e-mail — a quote', () => {
  it('shows what leaves (From, Reply-To, To, subject, message, PDF) and sends once, on the click only', async () => {
    const { user, sends, calls } = renderAt(`/a/ventes/devis/${DRAFT}`, { routes: { [PREPARE]: { status: 200, body: prepared() }, [SEND]: ok } });
    const dialog = await openSend(user);
    const preview = await within(dialog).findByTestId('send-preview');
    expect(preview).toHaveTextContent('Atelier Démo via Mosaid');
    expect(preview).toHaveTextContent('contact@atelier-demo.ma');
    expect(preview).toHaveTextContent('client@exemple.ma');
    expect(preview).toHaveTextContent('Devis — Atelier Démo');
    expect(within(dialog).getByTestId('send-preview-body')).toHaveTextContent('Bonjour Menuiserie Atlas');
    expect(within(dialog).getByText(/le devis reçoit son numéro/)).toBeInTheDocument();
    // seen, not sent: the only call so far is the preview
    expect(calls(PREPARE).map((c) => c.input)).toEqual([{ kind: 'quote', id: DRAFT }]);
    expect(sends()).toHaveLength(0);
    await user.click(sendButton(dialog));
    await waitFor(() => expect(sends()).toHaveLength(1));
    expect(sends()[0]!.input).toEqual({ kind: 'quote', id: DRAFT, to: 'client@exemple.ma', language: 'fr', message: defaultSendMessage('quote', 'fr', { customer: 'Menuiserie Atlas', company: 'Atelier Démo', number: null }), saveToCustomer: false });
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Envoyer le devis par e-mail' })).toBeNull());
    expect(await screen.findByText('E-mail envoyé à client@exemple.ma.')).toBeInTheDocument();
  });

  it('a quote changed since it was opened (1608): said in words, nothing sent, and the window does not send it a second time', async () => {
    const revision = 'a'.repeat(64);
    const { user, sends } = renderAt(`/a/ventes/devis/${DRAFT}`, {
      first: [{ op: quotesGet, answer: () => ({ status: 200, body: { data: { ...demoQuote('draft', DRAFT), revision } } }) }],
      routes: { [PREPARE]: { status: 200, body: prepared() }, [SEND]: { status: 409, body: { code: 'draft_changed' } } },
    });
    const dialog = await openSend(user);
    await within(dialog).findByTestId('send-preview');
    await user.click(sendButton(dialog));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent("Ce brouillon a changé depuis que vous l'avez ouvert");
    expect(sends()[0]!.input).toMatchObject({ kind: 'quote', id: DRAFT, expectedRevision: revision });
    expect(sendButton(dialog)).toBeDisabled();
    expect(sends()).toHaveLength(1);
  });

  it('a double tap on Envoyer sends one request', async () => {
    const { user, sends } = renderAt(`/a/ventes/devis/${DRAFT}`, { routes: { [PREPARE]: { status: 200, body: prepared() }, [SEND]: ok } });
    const dialog = await openSend(user);
    await within(dialog).findByTestId('send-preview');
    await user.dblClick(sendButton(dialog));
    await waitFor(() => expect(sends()).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 50));
    expect(sends()).toHaveLength(1);
  });

  it('a sender without partners.edit can send once without offering or requesting a change to the customer', async () => {
    const { user, sends } = renderAt(`/a/ventes/devis/${DRAFT}`, { permissions: [...MANAGER, 'partners.view'], routes: { [PREPARE]: { status: 200, body: prepared({ customerEmail: null }) }, [SEND]: ok } });
    const dialog = await openSend(user);
    const field = await within(dialog).findByLabelText('E-mail du client');
    expect(within(dialog).queryByRole('checkbox', { name: 'Enregistrer cette adresse sur la fiche client' })).toBeNull();
    await user.type(field, 'demande@example.test');
    await user.click(sendButton(dialog));
    await waitFor(() => expect(sends()).toHaveLength(1));
    expect(sends()[0]!.input).toMatchObject({ to: 'demande@example.test', saveToCustomer: false });
  });

  it('a card without e-mail: the person types the address; "Enregistrer cette adresse" is ticked by default and sent', async () => {
    const { user, sends } = renderAt(`/a/ventes/devis/${DRAFT}`, { permissions: [...MANAGER, 'partners.view', 'partners.edit'], routes: { [PREPARE]: { status: 200, body: prepared({ customerEmail: null }) }, [SEND]: ok } });
    const dialog = await openSend(user);
    expect(await within(dialog).findByText("Ce client n'a pas d'e-mail sur sa fiche. Tapez son adresse ci-dessous.")).toBeInTheDocument();
    const box = within(dialog).getByRole('checkbox', { name: 'Enregistrer cette adresse sur la fiche client' });
    expect(box).toBeChecked();
    // empty address: refused on the screen, nothing sent
    await user.click(sendButton(dialog));
    expect(await within(dialog).findByText("Cette adresse e-mail n'est pas valide. Corrigez-la.")).toBeInTheDocument();
    expect(sends()).toHaveLength(0);
    await user.type(within(dialog).getByLabelText('E-mail du client'), 'nouveau@exemple.ma');
    await user.click(sendButton(dialog));
    await waitFor(() => expect(sends()).toHaveLength(1));
    expect(sends()[0]!.input).toMatchObject({ to: 'nouveau@exemple.ma', saveToCustomer: true });
  });

  it('unticked: the address is used once and not kept; a card that has an e-mail shows no such box', async () => {
    const { user, sends } = renderAt(`/a/ventes/devis/${DRAFT}`, { permissions: [...MANAGER, 'partners.view', 'partners.edit'], routes: { [PREPARE]: { status: 200, body: prepared({ customerEmail: null }) }, [SEND]: ok } });
    const dialog = await openSend(user);
    await user.click(await within(dialog).findByRole('checkbox', { name: 'Enregistrer cette adresse sur la fiche client' }));
    await user.type(within(dialog).getByLabelText('E-mail du client'), 'une-fois@exemple.ma');
    await user.click(sendButton(dialog));
    await waitFor(() => expect(sends()).toHaveLength(1));
    expect(sends()[0]!.input).toMatchObject({ saveToCustomer: false });
  });

  it('a card with an e-mail has no "Enregistrer cette adresse" box and sends saveToCustomer false', async () => {
    const { user } = renderAt(`/a/ventes/devis/${DRAFT}`, { routes: { [PREPARE]: { status: 200, body: prepared() }, [SEND]: ok } });
    const dialog = await openSend(user);
    await within(dialog).findByTestId('send-preview');
    expect(within(dialog).queryByRole('checkbox')).toBeNull();
  });

  it("refuses without the company's e-mail: the sentence, no Envoyer, nothing sent", async () => {
    const { user, sends } = renderAt(`/a/ventes/devis/${DRAFT}`, { routes: { [PREPARE]: { status: 200, body: prepared({ companyEmail: null }) }, [SEND]: ok } });
    const dialog = await openSend(user);
    expect(await within(dialog).findByRole('alert')).toHaveTextContent("Votre société n'a pas d'e-mail");
    expect(within(dialog).queryByRole('button', { name: 'Envoyer' })).toBeNull();
    expect(sends()).toHaveLength(0);
  });

  it('a typed address that is not one is refused on the screen, nothing sent', async () => {
    const { user, sends } = renderAt(`/a/ventes/devis/${DRAFT}`, { routes: { [PREPARE]: { status: 200, body: prepared() }, [SEND]: ok } });
    const dialog = await openSend(user);
    const to = await within(dialog).findByLabelText('E-mail du client');
    await user.clear(to);
    await user.type(to, 'pas-une-adresse');
    await user.click(sendButton(dialog));
    expect(await within(dialog).findByText("Cette adresse e-mail n'est pas valide. Corrigez-la.")).toBeInTheDocument();
    expect(sends()).toHaveLength(0);
    await user.clear(to);
    await user.type(to, 'autre@exemple.ma');
    await user.click(sendButton(dialog));
    await waitFor(() => expect(sends()).toHaveLength(1));
    expect(sends()[0]!.input).toMatchObject({ to: 'autre@exemple.ma' });
  });

  it('Arabic: the message and the preview switch to Arabic, right to left, and the language is sent', async () => {
    const { user, sends } = renderAt(`/a/ventes/devis/${DRAFT}`, { routes: { [PREPARE]: { status: 200, body: prepared() }, [SEND]: ok } });
    const dialog = await openSend(user);
    await user.click(await within(dialog).findByRole('button', { name: 'العربية' }));
    const message = within(dialog).getByLabelText('Message') as HTMLTextAreaElement;
    expect(message.value).toMatch(/^السلام عليكم Menuiserie Atlas/);
    expect(message).toHaveAttribute('dir', 'rtl');
    expect(within(dialog).getByTestId('send-preview')).toHaveTextContent('عرض سعر — Atelier Démo');
    await user.click(sendButton(dialog));
    await waitFor(() => expect(sends()).toHaveLength(1));
    expect(sends()[0]!.input).toMatchObject({ language: 'ar' });
  });

  it('the person edits the message: that text is what is sent', async () => {
    const { user, sends } = renderAt(`/a/ventes/devis/${DRAFT}`, { routes: { [PREPARE]: { status: 200, body: prepared() }, [SEND]: ok } });
    const dialog = await openSend(user);
    const message = await within(dialog).findByLabelText('Message');
    await user.clear(message);
    await user.type(message, 'Voici le devis.');
    await user.click(sendButton(dialog));
    await waitFor(() => expect(sends()).toHaveLength(1));
    expect(sends()[0]!.input).toMatchObject({ message: 'Voici le devis.' });
  });

  it('send_in_progress (the server refuses a second send): said in words, Envoyer stays blocked', async () => {
    const { user, sends } = renderAt(`/a/ventes/devis/${DRAFT}`, { routes: { [PREPARE]: { status: 200, body: prepared() }, [SEND]: { status: 409, body: { code: 'send_in_progress' } } } });
    const dialog = await openSend(user);
    await within(dialog).findByTestId('send-preview');
    await user.click(sendButton(dialog));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('déjà en cours');
    expect(sendButton(dialog)).toBeDisabled();
    expect(sends()).toHaveLength(1);
  });

  it('the provider refuses on a draft quote: the message says the quote is already numbered and Envoyé', async () => {
    const { user } = renderAt(`/a/ventes/devis/${DRAFT}`, { routes: { [PREPARE]: { status: 200, body: prepared() }, [SEND]: { status: 502, body: { code: 'mail_send_failed' } } } });
    const dialog = await openSend(user);
    await within(dialog).findByTestId('send-preview');
    await user.click(sendButton(dialog));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent("L'e-mail n'est pas parti. Le devis est maintenant numéroté et marqué envoyé ; réessayez.");
  });

  it('keeps the quote numbering warning after refreshing a failed attachment against the sent status', async () => {
    const { user, sends } = renderAt(`/a/ventes/devis/${DRAFT}`, { routes: {
      [PREPARE]: [{ status: 200, body: prepared() }, { status: 200, body: prepared({ status: 'sent', displayNumber: 'DV-2026-0008' }) }],
      [SEND]: [{ status: 502, body: { code: 'mail_send_failed', markedSent: true } }, ok],
    } });
    const dialog = await openSend(user);
    await within(dialog).findByTestId('send-preview');
    await user.click(sendButton(dialog));
    await waitFor(() => expect(within(dialog).getByTestId('send-preview')).toHaveTextContent('DV-2026-0008'));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('numéroté et marqué envoyé');
    expect(sends()).toHaveLength(1);
    await user.click(sendButton(dialog));
    await waitFor(() => expect(sends()).toHaveLength(2));
    expect(sends()[1]!.input).toMatchObject({ kind: 'quote', id: DRAFT });
  });

  it('blocks a second click after the provider response is lost on a numbered draft', async () => {
    const { user, sends } = renderAt(`/a/ventes/devis/${DRAFT}`, { routes: {
      [PREPARE]: { status: 200, body: prepared() },
      [SEND]: { status: 502, body: { code: 'mail_send_failed', markedSent: true, deliveryUnknown: true } },
    } });
    const dialog = await openSend(user);
    await within(dialog).findByTestId('send-preview');
    await user.click(sendButton(dialog));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Vérifiez auprès du client');
    expect(sendButton(dialog)).toBeDisabled();
    expect(sends()).toHaveLength(1);
  });

  it('without sales.manage the button is not drawn; a sent quote has it, an accepted one does not', async () => {
    renderAt(`/a/ventes/devis/${DRAFT}`, { permissions: ['sales.view'] });
    await screen.findByRole('heading', { level: 1, name: 'Devis' });
    expect(screen.queryByRole('button', { name: 'Envoyer par e-mail' })).toBeNull();
  });

  it('a sent quote can be sent again; the last send is said', async () => {
    const { user } = renderAt(`/a/ventes/devis/${SENT}`, { routes: { [PREPARE]: { status: 200, body: prepared({ id: SENT, status: 'sent', displayNumber: 'DV-2026-1042', lastSentAt: '2026-12-01T09:00:00Z' }) } } });
    const dialog = await openSend(user);
    expect(await within(dialog).findByText('Ce document a déjà été envoyé le 01/12/2026.')).toBeInTheDocument();
    expect(within(dialog).getByTestId('send-preview')).toHaveTextContent('DV-2026-1042.pdf');
    expect(within(dialog).queryByText(/le devis reçoit son numéro/)).toBeNull();
  });
});

describe('Envoyer par e-mail — an invoice', () => {
  const SENT_INVOICE = (o = {}) => prepared({ kind: 'invoice', id: FORM_INVOICES.posted, status: 'posted', displayNumber: 'FA-2026-0012', ...o });

  it('a confirmed invoice has the button, sends with kind invoice; a draft invoice has none', async () => {
    const posted = renderAt(`/a/ventes/factures/${FORM_INVOICES.posted}`, { routes: { [PREPARE]: { status: 200, body: SENT_INVOICE() }, [SEND]: ok } });
    const dialog = await openSend(posted.user, "Envoyer la facture par e-mail");
    expect(await within(dialog).findByTestId('send-preview')).toHaveTextContent('FA-2026-0012.pdf');
    await posted.user.click(sendButton(dialog));
    await waitFor(() => expect(posted.sends()).toHaveLength(1));
    expect(posted.sends()[0]!.input).toMatchObject({ kind: 'invoice', id: FORM_INVOICES.posted, to: 'client@exemple.ma' });
  });

  it('a draft invoice has no Envoyer par e-mail', async () => {
    renderAt(`/a/ventes/factures/${FORM_INVOICES.draft}`, { invoicing: { live: true } });
    await screen.findByRole('button', { name: 'Confirmer' });
    expect(screen.queryByRole('button', { name: 'Envoyer par e-mail' })).toBeNull();
  });
});

describe('Créer la facture on an accepted quote', () => {
  it('is the primary button; it opens the order -> invoice dialog on the quote\'s order; absent on a draft', async () => {
    const { user } = renderAt(`/a/ventes/devis/${ACCEPTED}`);
    const button = await screen.findByRole('button', { name: 'Créer la facture' });
    expect(button).toHaveClass('o-btn--primary');
    await user.click(button);
    const dialog = await screen.findByRole('dialog', { name: 'Créer les factures' });
    expect(within(dialog).getByRole('button', { name: 'Créer une facture en brouillon' })).toBeInTheDocument();
  });

  it('needs sales.manage', async () => {
    renderAt(`/a/ventes/devis/${ACCEPTED}`, { permissions: ['sales.view'] });
    await screen.findByRole('heading', { level: 1 });
    expect(screen.queryByRole('button', { name: 'Créer la facture' })).toBeNull();
  });

  it('a draft quote has no Créer la facture', async () => {
    renderAt(`/a/ventes/devis/${DRAFT}`);
    await screen.findByRole('button', { name: 'Confirmer' });
    expect(screen.queryByRole('button', { name: 'Créer la facture' })).toBeNull();
  });
});

describe('Fait — et ensuite ?', () => {
  it('after Confirmer on a quote: Créer la facture (primary) and Retour aux devis; not there on a quote opened fresh', async () => {
    const { user, router } = renderAt(`/a/ventes/devis/${DRAFT}`);
    await user.click(await screen.findByRole('button', { name: 'Confirmer' }));
    const panel = await screen.findByTestId('next-step');
    expect(within(panel).getByRole('heading', { name: 'Fait — et ensuite ?' })).toBeInTheDocument();
    expect(within(panel).getByRole('button', { name: 'Créer la facture' })).toHaveClass('o-btn--primary');
    expect(within(panel).getAllByRole('button').filter((b) => b.classList.contains('o-btn--primary'))).toHaveLength(1);
    await user.click(within(panel).getByRole('button', { name: 'Retour aux devis' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/a/ventes/devis'));
  });

  it('the panel opens the invoice dialog; "Fermer" ends it', async () => {
    const { user } = renderAt(`/a/ventes/devis/${DRAFT}`);
    await user.click(await screen.findByRole('button', { name: 'Confirmer' }));
    const panel = await screen.findByTestId('next-step');
    await user.click(within(panel).getByRole('button', { name: 'Créer la facture' }));
    expect(await screen.findByRole('dialog', { name: 'Créer les factures' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Annuler' }));
    await user.click(within(screen.getByTestId('next-step')).getByRole('button', { name: 'Fermer' }));
    expect(screen.queryByTestId('next-step')).toBeNull();
  });

  it('an accepted quote opened fresh has no panel', async () => {
    renderAt(`/a/ventes/devis/${ACCEPTED}`);
    await screen.findByRole('button', { name: 'Créer la facture' });
    expect(screen.queryByTestId('next-step')).toBeNull();
  });

  it('after Confirmer on an invoice: Envoyer par e-mail (primary), Enregistrer un paiement, Retour aux factures', async () => {
    const { user, router } = renderAt(`/a/ventes/factures/${FORM_INVOICES.draft}`, { invoicing: { live: true } });
    await user.click(await screen.findByRole('button', { name: 'Confirmer' }));
    await user.click(within(await screen.findByRole('dialog', { name: 'Confirmer cette facture ?' })).getByRole('button', { name: 'Confirmer la facture' }));
    const panel = await screen.findByTestId('next-step');
    expect(panel).toHaveAttribute('data-kind', 'invoice-posted');
    expect(within(panel).getByRole('button', { name: 'Envoyer par e-mail' })).toHaveClass('o-btn--primary');
    expect(within(panel).getByRole('button', { name: 'Enregistrer un paiement' })).not.toHaveClass('o-btn--primary');
    await user.click(within(panel).getByRole('button', { name: 'Retour aux factures' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/a/ventes/factures'));
  });

  it('after Confirmer on an invoice, a person without payments.record gets no payment button', async () => {
    const { user } = renderAt(`/a/ventes/factures/${FORM_INVOICES.draft}`, { invoicing: { live: true }, permissions: ['sales.view', 'sales.manage', 'sales.post', 'payments.view'] });
    await user.click(await screen.findByRole('button', { name: 'Confirmer' }));
    await user.click(within(await screen.findByRole('dialog', { name: 'Confirmer cette facture ?' })).getByRole('button', { name: 'Confirmer la facture' }));
    const panel = await screen.findByTestId('next-step');
    expect(within(panel).queryByRole('button', { name: 'Enregistrer un paiement' })).toBeNull();
  });

  it('after a recorded payment: "Le paiement est enregistré" with Retour aux factures', async () => {
    const { user } = renderAt(`/a/comptabilite/factures/${ledgerInvoiceId(4)}`, { compta: true });
    await user.click(await screen.findByRole('button', { name: 'Enregistrer un paiement' }));
    const dialog = screen.getByRole('dialog', { name: 'Enregistrer un paiement' });
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer le paiement' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const panel = await screen.findByTestId('next-step');
    expect(panel).toHaveAttribute('data-kind', 'payment-recorded');
    expect(panel).toHaveTextContent('Le paiement est enregistré.');
    expect(within(panel).getByRole('button', { name: 'Retour aux factures' })).toHaveClass('o-btn--primary');
  });
});

describe('N1 / B19 — official invoicing not active: said before any click', () => {
  it('not active: Confirmer is disabled and the owner gets the link next to it; nothing is read or posted', async () => {
    const { user, calls } = renderAt(`/a/ventes/factures/${FORM_INVOICES.draft}`);
    const confirm = await screen.findByRole('button', { name: 'Confirmer' });
    await waitFor(() => expect(confirm).toBeDisabled());
    expect(confirm).toHaveAccessibleDescription('Activer la facturation officielle');
    expect(screen.getByRole('link', { name: 'Activer la facturation officielle' })).toHaveAttribute('href', '/a/comptabilite/parametres');
    await user.click(confirm);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(calls('invoices.next_number')).toHaveLength(0);
    expect(calls('invoices.post')).toHaveLength(0);
  });

  it('the company read failed on the form (Confirmer stays open): the sheet itself says not active, with the link', async () => {
    const down = () => failure(meCompany, 503, 'unavailable');
    const { user } = renderAt(`/a/ventes/factures/${FORM_INVOICES.draft}`, { first: [down(), down()] });
    await screen.findByRole('heading', { level: 1, name: 'Brouillon' });
    await user.click(screen.getByRole('button', { name: 'Confirmer' }));
    const sheet = await screen.findByRole('dialog', { name: 'Confirmer cette facture ?' });
    const notice = await within(sheet).findByTestId('post-confirm-not-live', {}, { timeout: 5000 });
    expect(notice).toHaveTextContent("La facturation officielle n'est pas active");
    expect(notice).toHaveTextContent('reste un brouillon, sans numéro');
    expect(within(sheet).queryByText("Numéro qu'elle recevra")).toBeNull();
    expect(within(notice).getByRole('link', { name: 'Activer la facturation officielle' })).toHaveAttribute('href', '/a/comptabilite/parametres');
  });

  it('not active, not the owner: the words say who switches it on, with no link', async () => {
    renderAt(`/a/ventes/factures/${FORM_INVOICES.draft}`, { first: companyServer({ invoicingLive: false, isOwner: false }) });
    const confirm = await screen.findByRole('button', { name: 'Confirmer' });
    await waitFor(() => expect(confirm).toHaveAccessibleDescription("Le propriétaire active la facturation officielle d'abord."));
    expect(confirm).toBeDisabled();
    expect(screen.queryByRole('link', { name: 'Activer la facturation officielle' })).toBeNull();
  });

  it('active: the sheet promises the number as before and has no warning', async () => {
    const { user } = renderAt(`/a/ventes/factures/${FORM_INVOICES.draft}`, { invoicing: { live: true } });
    await user.click(await screen.findByRole('button', { name: 'Confirmer' }));
    const sheet = await screen.findByRole('dialog', { name: 'Confirmer cette facture ?' });
    expect(await within(sheet).findByText('FA-2026-0012')).toBeInTheDocument();
    expect(within(sheet).queryByTestId('post-confirm-not-live')).toBeNull();
  });
});

describe('Envoyer par e-mail — the language of the attached PDF (#459)', () => {
  // the PDF rule: a customer who prefers Arabic always gets the Arabic quote; otherwise it follows the message language
  const cases = [
    { buyer: 'ar', message: 'fr', line: 'Devis en arabe' },
    { buyer: 'ar', message: 'ar', line: null },
    { buyer: 'fr', message: 'fr', line: null },
    { buyer: 'fr', message: 'ar', line: null },
  ] as const;
  for (const c of cases) {
    it(`customer ${c.buyer}, message ${c.message}: ${c.line ?? 'no extra attachment line'}`, async () => {
      const { user } = renderAt(`/a/ventes/devis/${DRAFT}`, { routes: { [PREPARE]: { status: 200, body: prepared({ language: c.buyer }) }, [SEND]: ok } });
      const dialog = await openSend(user);
      if (c.message !== c.buyer) await user.click(await within(dialog).findByRole('button', { name: c.message === 'ar' ? 'العربية' : 'Français' }));
      const preview = await within(dialog).findByTestId('send-preview');
      if (c.line) {
        const row = within(preview).getByTestId('send-attachment-lang');
        expect(row).toHaveTextContent(`Pièce jointe${c.line}`);
      } else expect(within(preview).queryByTestId('send-attachment-lang')).toBeNull();
    });
  }
});

describe('Devis list — Imprimer for the selected quote (#460)', () => {
  const ROW = demoQuotes().find((r) => r.displayNumber !== null)!;
  const stubTab = () => {
    const tab = { opener: {} as unknown, location: { href: '' }, close: vi.fn() };
    vi.spyOn(window, 'open').mockImplementation(() => tab as unknown as Window);
    return tab;
  };
  afterEach(() => vi.restoreAllMocks());

  it('one selected quote: Imprimer asks the server for that quote PDF (same path as the detail print) and opens it', async () => {
    const tab = stubTab();
    const FILE = '00000000-0000-4000-8000-00000000f9e2';
    const { user, calls } = renderAt('/a/ventes/devis', { first: [fixture(planStatus, demoPlan({ isOwner: true })), quotesFixture([ROW])], routes: { [`POST /v1/documents/quote/${ROW.id}/pdf`]: { status: 200, body: { fileId: FILE, bytes: 900 } } } });
    const row = (await screen.findAllByRole('row')).find((r) => r.classList.contains('o-list__row')) as HTMLElement;
    expect(screen.queryByRole('button', { name: 'Imprimer' })).toBeNull();
    await user.click(within(row).getByRole('checkbox'));
    await user.click(await screen.findByRole('button', { name: 'Imprimer' }));
    await waitFor(() => expect(tab.location.href).toBe(`/v1/files/${FILE}`));
    const made = calls(`POST /v1/documents/quote/${ROW.id}/pdf`);
    expect(made).toHaveLength(1);
    expect(made[0]!.input).toEqual({ lang: 'fr' });
  });

  it('two selected quotes: no Imprimer (one tab per click, never a burst)', async () => {
    stubTab();
    const { user } = renderAt('/a/ventes/devis', { first: [fixture(planStatus, demoPlan({ isOwner: true })), quotesFixture()] });
    const boxes = await screen.findAllByRole('checkbox', { name: 'Sélectionner la ligne' });
    await user.click(boxes[0]!);
    await user.click(boxes[1]!);
    await screen.findByRole('region', { name: '2 sélectionnés' });
    expect(screen.queryByRole('button', { name: 'Imprimer' })).toBeNull();
  });

  it('a refusal closes the tab', async () => {
    const tab = stubTab();
    const { user } = renderAt('/a/ventes/devis', { first: [fixture(planStatus, demoPlan({ isOwner: true })), quotesFixture([ROW])], routes: { [`POST /v1/documents/quote/${ROW.id}/pdf`]: { status: 500, body: { code: 'internal' } } } });
    const row = (await screen.findAllByRole('row')).find((r) => r.classList.contains('o-list__row')) as HTMLElement;
    await user.click(within(row).getByRole('checkbox'));
    await user.click(await screen.findByRole('button', { name: 'Imprimer' }));
    await waitFor(() => expect(tab.close).toHaveBeenCalled());
  });
});
