// MONEY (1601): giving money back to a customer, on screen: from the credit note's payment window and from the customer's
// page. The amount is filled in from the server's figure; the method and the cash box are never chosen for the person, even
// when there is one box only; one event id per window, kept after a lost answer; a refund is cancelled with a reason; nothing
// is offered without the two rights the database asks for. The rules themselves: db/test/customer-refunds.test.ts.
import { customerRefundsList, customerRefundsOptions, customerRefundsRecord, customersGet, invoicesGet, mePermissions, paymentsGet } from '@erp/contract';
import { act, configure, getConfig, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { i18n, setLanguage } from '../../../i18n';
import arCompta from '../../../i18n/ar/compta.json';
import arVentes from '../../../i18n/ar/ventes.json';
import frCompta from '../../../i18n/fr/compta.json';
import frVentes from '../../../i18n/fr/ventes.json';
import { appRoutes } from '../../../router';
import { screensOf } from '../../../shell/app-screens';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { comptaServer, paymentId } from '../../comptabilite/fixtures';
import { todayIso } from '../../comptabilite/money';
import { companyServer } from '../../fixtures';
import { APPS } from '../../registry';
import { demoOrder, ordersServer, ordersState } from '../commandes.fixtures';
import { demoInvoice, invoicingServer } from '../factures.fixtures';
import { DEMO_CUSTOMERS, salesServer } from '../fixtures';
import { demoRefund, REFUND_BANK, REFUND_BOX, refundsServer, type RefundOptions } from '../refund.fixtures';
import { creditRepsServer, withRepFields } from '../wholesale/credit-reps.fixtures';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};
const LOOK = ['sales.view', 'sales.manage', 'partners.view', 'payments.view', 'payments.record'];
const MAY = [...LOOK, 'supplier_payments.record'];
const CREDIT = { creditCentimes: 30_000, refundableCentimes: 30_000, since: '2026-11-18' };

/** A paid invoice with a posted credit note of 300,00 DH on it. */
const original = { ...demoInvoice('posted', demoOrder('invoiced')), paymentState: 'paid' as const, openCentimes: 0 };
const note = {
  ...original, id: '00000000-0000-4000-8002-00000000e0a1', kind: 'credit_note' as const, displayNumber: 'AV-2026-0009', payments: [],
  corrects: { invoiceId: original.id, displayNumber: original.displayNumber, invoiceDate: original.invoiceDate }, openCentimes: null, paymentState: null, creditCentimes: null,
};
const NOTE_PATH = `/a/comptabilite/avoirs/${note.id}`;
const CUSTOMER_PATH = `/a/ventes/clients/${DEMO_CUSTOMERS[0]!.id}`;

function open(path: string, opts: { credit?: Partial<RefundOptions>; refunds?: ReturnType<typeof demoRefund>[]; permissions?: string[]; first?: FixtureEntry[]; figures?: FixtureEntry } = {}) {
  const server = refundsServer(opts.credit ?? CREDIT, opts.refunds);
  const orders = ordersState();
  const inv = invoicingServer(orders, { live: true });
  const sales = salesServer().entries;
  const reps = creditRepsServer();
  const own = new Set(server.entries.map((e) => e.op.name));
  const transport = fixtureTransport(
    [
      ...(opts.first ?? []),
      fixture(mePermissions, opts.permissions ?? MAY),
      ...server.entries.filter((e) => e.op !== opts.figures?.op),
      ...(opts.figures ? [opts.figures] : []),
      // the invoice's credit is the server's: it goes down with the refund, and comes back with its cancellation
      fixture(invoicesGet, (i) => (i.invoiceId === note.id ? note : { ...original, creditCentimes: server.options.creditCentimes })),
      ...[...companyServer({ invoicingLive: true }), ...ordersServer(undefined, orders), ...inv.entries, ...reps.entries,
        ...comptaServer({ invoices: inv.invoices }).entries, ...sales.map((e) => (e.op === customersGet ? withRepFields(e, reps) : e)), ...chatterServer().entries]
        .filter((e) => !own.has(e.op.name) && e.op !== invoicesGet),
    ],
    { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } } },
  );
  const client = createQueryClient();
  render(
    <SessionGate transport={transport} queryClient={client}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={createMemoryRouter(appRoutes(), { initialEntries: [path] })} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { user: userEvent.setup(), server, client, sent: (name: string) => transport.calls.filter((c) => c.name === name).map((c) => c.input as Record<string, unknown>) };
}
type User = ReturnType<typeof userEvent.setup>;
/** What a person reads: no-break spaces as spaces. */
const words = (el: Element) => (el.textContent ?? '').replace(/\s+/g, ' ');

/** Credit note -> « Enregistrer un paiement »: the window that says what the credit is. */
async function paymentWindow(user: User) {
  await user.click(await screen.findByRole('button', { name: 'Enregistrer un paiement' }));
  return within(await screen.findByRole('dialog', { name: 'Enregistrer un paiement' }));
}
/** … -> « Rembourser le client »: the refund window, filled in as it opens. */
async function refundWindow(user: User) {
  await user.click(await (await paymentWindow(user)).findByRole('button', { name: 'Rembourser le client' }));
  const dlg = within(await screen.findByRole('dialog', { name: 'Rembourser le client' }));
  await dlg.findByLabelText('Mode de paiement');
  return { dlg, confirm: (name = 'Rembourser') => user.click(dlg.getByRole('button', { name })) };
}
async function inCash(user: User, dlg: Awaited<ReturnType<typeof refundWindow>>['dlg']) {
  await user.selectOptions(dlg.getByLabelText('Mode de paiement'), 'cash');
  await user.selectOptions(dlg.getByLabelText('Caisse'), REFUND_BOX.id);
}

// As in livraison.test.tsx: on a loaded PC the first screen can take longer than the 5 s findBy* waits (test-setup.ts).
// Only the wait is longer; every assertion is unchanged.
const SETUP_WAIT = getConfig().asyncUtilTimeout;
beforeAll(async () => {
  configure({ asyncUtilTimeout: 20_000 });
  const [ventes, compta] = ['ventes', 'comptabilite'].map((id) => APPS.find((a) => a.id === id)!);
  await Promise.all([import('../../../shell/ActionPage'), import('../../../views/bureau/RecordDesk'), screensOf(ventes!, 'clients'), screensOf(compta!, 'avoirs'), screensOf(compta!, 'paiements')]);
}, 180_000);
afterAll(() => configure({ asyncUtilTimeout: SETUP_WAIT }));
afterEach(async () => {
  if (i18n.language !== 'fr') await setLanguage('fr', document, '');
});

describe('from the credit note', () => {
  it('amount and day filled in, method and box asked one after the other, one refund sent; then the credit is gone and the refund is listed', async () => {
    const { user, sent } = open(NOTE_PATH);
    const { dlg, confirm } = await refundWindow(user);
    expect(dlg.getByLabelText('Montant (DH)')).toHaveValue('300,00');
    expect(dlg.getByLabelText('Mode de paiement')).toHaveValue('');
    await confirm();
    expect(dlg.getByRole('alert')).toHaveTextContent('Choisissez le mode de paiement.');
    // a refund by cheque is not offered (the cheques the company writes are a supplier register)
    expect(within(dlg.getByLabelText('Mode de paiement')).getAllByRole('option').map((o) => o.textContent)).toEqual(['Choisir', 'Espèces', 'Virement']);
    await user.selectOptions(dlg.getByLabelText('Mode de paiement'), 'cash');
    const box = dlg.getByLabelText('Caisse');
    expect(box).toHaveValue(''); // the only box, and still not chosen for the person
    expect(words(box)).toContain('Caisse atelier : 5 000,00 DH en caisse');
    await confirm();
    expect(dlg.getByRole('alert')).toHaveTextContent('Choisissez la caisse d’où sort l’argent.');
    expect(sent('customer_refunds.record')).toEqual([]);
    await user.selectOptions(box, REFUND_BOX.id);
    await confirm();

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(await screen.findByText('Client remboursé.')).toBeInTheDocument();
    expect(sent('customer_refunds.record')).toEqual([{
      clientEventId: expect.any(String), customerId: note.customerId, creditNoteId: note.id, method: 'cash', amountCentimes: 30_000,
      refundedOn: todayIso(), cashRegisterId: REFUND_BOX.id, bankAccountId: null,
    }]);
    const again = await paymentWindow(user);
    expect(await again.findByRole('heading', { name: 'Remboursements au client' })).toBeInTheDocument();
    expect(words(again.getByText('2026/0001').closest('li')!)).toMatch(/^300,00 DH.*Espèces.*Caisse atelier.*2026\/0001/);
    expect(again.queryByRole('button', { name: 'Rembourser le client' })).toBeNull();
    expect(again.getByText(/^La facture est soldée\./)).toBeInTheDocument();
  }, 60_000);

  it('by transfer: the bank account is asked, and it is the one sent', async () => {
    const { user, sent } = open(NOTE_PATH);
    const { dlg, confirm } = await refundWindow(user);
    await user.selectOptions(dlg.getByLabelText('Mode de paiement'), 'transfer');
    expect(dlg.getByLabelText('Compte bancaire')).toHaveValue('');
    await confirm();
    expect(dlg.getByRole('alert')).toHaveTextContent('Choisissez le compte d’où part le virement.');
    await user.selectOptions(dlg.getByLabelText('Compte bancaire'), REFUND_BANK.id);
    await confirm();
    await waitFor(() => expect(sent('customer_refunds.record')).toEqual([expect.objectContaining({ method: 'transfer', cashRegisterId: null, bankAccountId: REFUND_BANK.id })]));
  }, 60_000);

  it('never more than the credit, nor an amount that is not one: said in words, nothing sent', async () => {
    const { user, sent } = open(NOTE_PATH);
    const { dlg, confirm } = await refundWindow(user);
    await inCash(user, dlg);
    const amount = dlg.getByLabelText('Montant (DH)');
    for (const [typed, said] of [['300,01', 'Montant trop élevé : vous pouvez rendre 300,00 DH au plus.'], ['0', 'Saisissez un montant (par exemple 1 250,00).'], ['abc', 'Saisissez un montant (par exemple 1 250,00).']] as const) {
      await user.clear(amount);
      await user.type(amount, typed);
      await confirm();
      expect(words(dlg.getByRole('alert'))).toBe(said);
      expect(amount).toHaveAttribute('aria-invalid', 'true');
    }
    expect(sent('customer_refunds.record')).toEqual([]);
  }, 60_000);

  it('a lost answer: « Réessayer » sends the same request again (the same event id), so the customer is paid once', async () => {
    const { user, sent, server } = open(NOTE_PATH, { first: [failure(customerRefundsRecord, 503, 'internal')] });
    const { dlg, confirm } = await refundWindow(user);
    await inCash(user, dlg);
    await confirm();
    expect(await dlg.findByRole('alert')).toBeInTheDocument();
    await confirm('Réessayer');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const [one, two, ...more] = sent('customer_refunds.record');
    expect(two).toEqual(one);
    expect(more).toEqual([]);
    expect(server.refunds).toHaveLength(1);
  }, 60_000);

  it('back from another app without network: the figures cannot be refreshed, and what was typed stays and is sent', async () => {
    let offline = false;
    const { options } = refundsServer(CREDIT);
    const figures: FixtureEntry = { op: customerRefundsOptions, answer: () => (offline ? { status: 400, body: { code: 'internal' } } : { status: 200, body: { data: options } }) };
    const { user, sent, client } = open(NOTE_PATH, { figures });
    const { dlg, confirm } = await refundWindow(user);
    await inCash(user, dlg);
    await user.clear(dlg.getByLabelText('Montant (DH)'));
    await user.type(dlg.getByLabelText('Montant (DH)'), '120,50');
    offline = true;
    act(() => { window.dispatchEvent(new Event('visibilitychange')); });
    await waitFor(() => expect(client.getQueryCache().find({ queryKey: ['customer_refunds.options'], exact: false })?.state.status).toBe('error'));
    expect(dlg.getByLabelText('Montant (DH)')).toHaveValue('120,50');
    await confirm();
    await waitFor(() => expect(sent('customer_refunds.record')).toEqual([expect.objectContaining({ amountCentimes: 12_050, cashRegisterId: REFUND_BOX.id })]));
  }, 60_000);

  it.each(['refund_above_credit', 'refund_before_credit', 'insufficient_cash', 'period_locked'] as const)('refused by the server (%s): said in words, the window stays, the next try is a new request', async (code) => {
    const { user, sent } = open(NOTE_PATH, { first: [failure(customerRefundsRecord, 409, code)] });
    const { dlg, confirm } = await refundWindow(user);
    await inCash(user, dlg);
    await confirm();
    expect(await dlg.findByRole('alert')).toHaveTextContent(frCompta.money.refusal[code]);
    expect(dlg.getByLabelText('Montant (DH)')).toHaveValue('300,00');
    await confirm();
    await waitFor(() => expect(sent('customer_refunds.record')).toHaveLength(2));
    const [one, two] = sent('customer_refunds.record');
    expect(two!.clientEventId).not.toBe(one!.clientEventId);
  }, 60_000);

  it('an advice from 20 000 DH in cash, and before the day the credit was complete; neither stops the person', async () => {
    const { user, sent } = open(NOTE_PATH, { credit: { ...CREDIT, creditCentimes: 2_500_000, refundableCentimes: 2_500_000, since: '2099-01-02' } });
    const { dlg, confirm } = await refundWindow(user);
    expect(dlg.getByText('Le crédit complet date du 02/01/2099.')).toBeVisible();
    expect(dlg.queryByText(/préférez un virement/)).toBeNull();
    await inCash(user, dlg);
    expect(dlg.getByText(/préférez un virement/)).toBeVisible();
    await user.clear(dlg.getByLabelText('Montant (DH)'));
    await user.type(dlg.getByLabelText('Montant (DH)'), '19 999,99');
    expect(dlg.queryByText(/préférez un virement/)).toBeNull();
    await confirm();
    await waitFor(() => expect(sent('customer_refunds.record')).toEqual([expect.objectContaining({ amountCentimes: 1_999_999 })]));
  }, 60_000);

  it('cancelled with a reason: the refund stays in the list with its reason, and the credit can be given back again', async () => {
    const { user, sent } = open(NOTE_PATH, { credit: { ...CREDIT, creditCentimes: 0, refundableCentimes: 0 }, refunds: [demoRefund({ creditNoteId: note.id })] });
    await user.click(await (await paymentWindow(user)).findByRole('button', { name: 'Annuler le remboursement 2026/0001' }));
    const dlg = within(await screen.findByRole('dialog', { name: 'Annuler le remboursement 2026/0001' }));
    expect(words(dlg.getByText(/reviennent sur/))).toBe('300,00 DH reviennent sur Caisse atelier et le client retrouve son crédit.');
    await user.click(dlg.getByRole('button', { name: 'Annuler le remboursement' }));
    expect(dlg.getByRole('alert')).toHaveTextContent('Écrivez le motif et la date.');
    await user.type(dlg.getByLabelText('Motif'), 'Mauvais client');
    await user.click(dlg.getByRole('button', { name: 'Annuler le remboursement' }));
    // back in the credit note's window: the figures are read again
    const back = within(await screen.findByRole('dialog', { name: 'Enregistrer un paiement' }));
    expect(await back.findByText(/^Annulé le .* : Mauvais client$/)).toBeVisible();
    expect(back.queryByRole('button', { name: 'Annuler le remboursement 2026/0001' })).toBeNull();
    expect(await back.findByRole('button', { name: 'Rembourser le client' })).toBeEnabled();
    expect(sent('customer_refunds.cancel')).toEqual([{ clientEventId: expect.any(String), refundId: demoRefund().id, cancelledOn: todayIso(), reason: 'Mauvais client' }]);
  }, 60_000);

  it('without the right to pay money out: the refunds are read, nothing is offered', async () => {
    const { user } = open(NOTE_PATH, { permissions: LOOK, refunds: [demoRefund()] });
    const dlg = await paymentWindow(user);
    expect(await dlg.findByText('2026/0001')).toBeVisible();
    expect(await dlg.findByText(/Crédit en faveur du client/)).toBeVisible();
    expect(dlg.queryByRole('button', { name: 'Rembourser le client' })).toBeNull();
    expect(dlg.queryByRole('button', { name: /^Annuler le remboursement/ })).toBeNull();
  }, 60_000);

  it('the list of refunds does not load: said, with a second try; the credit is still there', async () => {
    const { user } = open(NOTE_PATH, { first: [failure(customerRefundsList, 400, 'internal')], refunds: [demoRefund()] });
    const dlg = await paymentWindow(user);
    expect(await dlg.findByText(/n’ont pas pu être chargés/)).toBeVisible();
    await user.click(dlg.getByRole('button', { name: 'Réessayer' }));
    expect(await dlg.findByText('2026/0001')).toBeVisible();
  }, 60_000);

  it('in Arabic: the same steps in Arabic words, Western digits', async () => {
    for (const ns of ['ventes', 'views', 'shell', 'compta', 'common']) i18n.addResourceBundle('ar', ns, (await import(`../../../i18n/ar/${ns}.json`)).default, true, true);
    await setLanguage('ar', document, '');
    const { user, sent } = open(NOTE_PATH, { credit: { ...CREDIT, creditCentimes: 35_000, waitingCentimes: 5_000, openCentimes: 12_000 } });
    const title = arVentes.refund.title;
    await user.click(await screen.findByRole('button', { name: arVentes.factureForm.actions.payment }));
    await user.click(await within(await screen.findByRole('dialog')).findByRole('button', { name: title }));
    const dlg = within(await screen.findByRole('dialog', { name: title }));
    await user.selectOptions(await dlg.findByLabelText(arCompta.money.register.method), 'cash');
    await user.selectOptions(dlg.getByLabelText(arCompta.money.register.register), REFUND_BOX.id);
    expect(dlg.getByLabelText(arCompta.money.register.amount)).toHaveValue('300,00');
    const text = words(screen.getByRole('dialog'));
    expect(text).toMatch(/350,00.*50,00.*120,00/);
    expect(text).not.toMatch(/[\u0660-\u0669\u06f0-\u06f9]/);
    await user.click(dlg.getByRole('button', { name: arVentes.refund.confirm }));
    await waitFor(() => expect(sent('customer_refunds.record')).toHaveLength(1));
  }, 60_000);
});

describe("on the customer's page", () => {
  const openTab = async (user: User) => {
    await user.click(await screen.findByRole('tab', { name: 'Comptabilité' }));
    await screen.findByTestId('credit-colour');
    return within(screen.getByRole('tabpanel'));
  };

  it('the credit, what cannot be given back yet and why, what the customer owes elsewhere; the refund is not tied to a credit note', async () => {
    const { user, sent } = open(CUSTOMER_PATH, { credit: { creditCentimes: 50_000, refundableCentimes: 30_000, waitingCentimes: 20_000, since: '2026-11-18', openCentimes: 12_000 } });
    const tab = await openTab(user);
    expect(words((await tab.findByText('Crédit en faveur du client')).closest('p')!)).toContain('500,00 DH');
    expect(words(tab.getByText(/ne peuvent pas encore être rendus/))).toMatch(/^200,00 DH/);
    expect(words(tab.getByText(/doit aussi/))).toBe('Ce client doit aussi 120,00 DH sur d’autres factures.');
    await user.click(tab.getByRole('button', { name: 'Rembourser le client' }));
    const dlg = within(await screen.findByRole('dialog', { name: 'Rembourser le client' }));
    // the window says the same credit as the page: 500,00, of which 200,00 wait, so 300,00 are filled in
    expect(await dlg.findByLabelText('Montant (DH)')).toHaveValue('300,00');
    expect(words(dlg.getByText('Hôtel Atlas (exemple)').closest('p')!)).toContain('Crédit en faveur du client 500,00 DH');
    expect(words(dlg.getByText(/ne peuvent pas encore être rendus/))).toMatch(/^200,00 DH/);
    await inCash(user, dlg);
    await user.click(dlg.getByRole('button', { name: 'Rembourser' }));
    await waitFor(() => expect(sent('customer_refunds.record')).toEqual([expect.objectContaining({ customerId: DEMO_CUSTOMERS[0]!.id, creditNoteId: null })]));
    expect(await tab.findByText('2026/0001')).toBeVisible();
  }, 60_000);

  it('money given back on a payment the bank returned since: what the customer owes again is said, and only the rest can be given back', async () => {
    const { user } = open(CUSTOMER_PATH, { credit: { creditCentimes: 100_000, refundableCentimes: 40_000, owedCentimes: 60_000, since: '2026-11-18' } });
    const tab = await openTab(user);
    expect(words(await tab.findByText(/Un paiement déjà remboursé est revenu impayé/))).toBe('Un paiement déjà remboursé est revenu impayé de la banque : le client vous doit 600,00 DH.');
    expect(tab.queryByText(/ne peuvent pas encore/)).toBeNull();
    await user.click(tab.getByRole('button', { name: 'Rembourser le client' }));
    expect(await screen.findByLabelText('Montant (DH)')).toHaveValue('400,00');
  }, 60_000);

  it('nothing to give back and nothing given back: the page is as before', async () => {
    const { user, sent } = open(CUSTOMER_PATH, { credit: {} });
    const tab = await openTab(user);
    await waitFor(() => expect([sent('customer_refunds.options'), sent('customer_refunds.list')].map((x) => x.length)).toEqual([1, 1]));
    await waitFor(() => expect(tab.queryByRole('status')).toBeNull());
    expect(tab.queryByText('Crédit en faveur du client')).toBeNull();
    expect(tab.queryByText('Remboursements au client')).toBeNull();
    expect(tab.queryByRole('button', { name: 'Rembourser le client' })).toBeNull();
  }, 60_000);
});

describe('on the payment it was taken from', () => {
  it('the part given back is shown, and only the rest is offered to another invoice', async () => {
    const compta = comptaServer({ invoices: new Map() });
    const answer = compta.entries.find((e) => e.op === paymentsGet)!.answer({ paymentId: paymentId(12) }).body as { data: Record<string, unknown> };
    // 3 000,00 received and not used yet; 1 000,00 of it given back
    const { user } = open(`/a/comptabilite/paiements/${paymentId(12)}`, { first: [fixture(paymentsGet, paymentsGet.output.parse({ ...answer.data, refundedCentimes: 100_000 }))] });
    const refunded = (await screen.findByText(frCompta.paiements.fields.refunded)).closest('.o-field')!;
    expect(words(refunded)).toContain('1 000,00');
    await user.click(screen.getByRole('button', { name: frCompta.paiements.actions.allocate }));
    expect(words(await screen.findByRole('dialog'))).toContain('2 000,00');
  }, 60_000);
});

describe('the words', () => {
  it('every sentence exists in both languages, with the same figures in it', () => {
    const flat = (o: object, at = ''): [string, string][] => Object.entries(o).flatMap(([k, v]) => (typeof v === 'string' ? [[at + k, v] as [string, string]] : flat(v as object, `${at}${k}.`)));
    const holes = (s: string) => (s.match(/\{\{\w+\}\}/g) ?? []).sort();
    const [fr, ar] = [new Map(flat(frVentes.refund)), new Map(flat(arVentes.refund))];
    expect([...ar.keys()].sort()).toEqual([...fr.keys()].sort());
    for (const [key, text] of fr) expect(holes(ar.get(key)!), key).toEqual(holes(text));
    // plain words: the feature has one name, never the supplier credit notes' « Remboursements » alone
    expect(frVentes.refund.list.title).toBe('Remboursements au client');
  });
});
