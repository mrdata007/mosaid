// FW1 (UX audit 2026-12-01), the invoice form. Each block fails on main:
// - MOS-UX-001: the "Nouvelle facture" dialog asks before typed lines are lost (Échap, Annuler, an in-app link,
//   Back) and the browser warns on reload / close (beforeunload); "Enregistrer le brouillon" makes the draft.
// - MOS-UX-013: the quote form's defaults (VAT 20 %, today, the customer's payment terms), still sent empty.
// - MOS-UX-008: every problem at once, each on its line and field (aria-invalid / aria-describedby), focus on the first.
// - MOS-UX-004: Confirmer on a draft invoice / credit note asks once with the number, the totals and the consequence.
// - MOS-UX-018: refused because invoicing is off, the owner gets a link to the switch.
// - MOS-UI-009: the draft-cancel question focuses and highlights the safe answer, the destructive one is a danger.
import { invoicesCreate, mePermissions } from '@erp/contract';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { dateText } from '../../../views/form/parse';
import { FormView } from '../../../views/form/FormView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { todayIso } from '../../comptabilite/money';
import { comptaServer } from '../../comptabilite/fixtures';
import { companyServer } from '../../fixtures';
import { demoCustomers } from '../clients.fixtures';
import { ordersServer, ordersState } from '../commandes.fixtures';
import { addDays, checkNewInvoice, lineFieldProblems, linesToSend, type TypedLine } from '../factures.draft';
import { FORM_INVOICES, invoicingServer, type InvoicingOptions } from '../factures.fixtures';
import { salesServer } from '../fixtures';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

const ALL = ['sales.view', 'sales.manage', 'sales.post', 'payments.view', 'partners.view'];
const CUSTOMER = demoCustomers()[0]!;

function renderAt(entries: string[], opts: { permissions?: string[]; invoicing?: InvoicingOptions; companyLive?: boolean } = {}) {
  const orders = ordersState();
  const inv = invoicingServer(orders, opts.invoicing);
  const transport = fixtureTransport(
    [fixture(mePermissions, opts.permissions ?? ALL), ...companyServer({ invoicingLive: opts.companyLive ?? opts.invoicing?.live ?? false }), ...ordersServer(undefined, orders), ...inv.entries, ...salesServer().entries, ...chatterServer().entries],
    { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } } },
  );
  const router = createMemoryRouter(appRoutes(), { initialEntries: entries, initialIndex: entries.length - 1 });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { router, user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name).map((c) => c.input as Record<string, unknown>) };
}

async function openDialog(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: 'Nouveau' }));
  return screen.findByRole('dialog', { name: 'Nouvelle facture' });
}

async function pickCustomer(user: ReturnType<typeof userEvent.setup>, dialog: HTMLElement) {
  await user.type(within(dialog).getByRole('searchbox', { name: 'Client' }), 'Atelier');
  await user.click(await within(dialog).findByRole('button', { name: CUSTOMER.name }));
}

const box = (dialog: HTMLElement, name: string) => within(dialog).getByRole('textbox', { name });
const LEAVE = 'Facture pas encore créée';

describe('FW1 pure: every problem by line and field (MOS-UX-008)', () => {
  const l = (key: string, patch: Partial<TypedLine> = {}): TypedLine & { key: string } => ({ key, itemId: null, description: 'Pose', qty: '1', unitId: null, price: '100', vatRateBp: '2000', ...patch });

  it('all the problems of all the lines at once; a negative price is said apart; untouched lines are left out', () => {
    const lines = [l('a'), l('b', { description: '', price: '', vatRateBp: null }), l('c', { price: '-50' }), l('d', { description: 'Transport', price: '', vatRateBp: null })];
    const c = checkNewInvoice('cust', { invoiceDate: null, dueDate: null }, lines);
    // line b is untouched (no item, no description, no price): left out, never an error
    expect(c.lines).toEqual({ c: { price: 'priceNegative' }, d: { price: 'price', vat: 'vat' } });
    expect(c).toMatchObject({ customer: false, dates: false, list: null, count: 3 });
    expect(linesToSend(lines).map((x) => x.key)).toEqual(['a', 'c', 'd']);
  });

  it('the customer, the dates and an empty list are counted too', () => {
    const c = checkNewInvoice(null, { invoiceDate: '2026-12-02', dueDate: '2026-12-01' }, [l('a', { description: '', price: '' })]);
    expect(c).toMatchObject({ customer: true, dates: true, list: 'noLines', count: 3, lines: {} });
  });

  it('each field keeps its own rule (same as lineInput)', () => {
    expect(lineFieldProblems(l('x', { description: 'x'.repeat(301) }))).toEqual({ description: 'descriptionLong' });
    expect(lineFieldProblems(l('x', { qty: '0', price: '12.500' }))).toEqual({ qty: 'qty', price: 'priceDot' });
    expect(lineFieldProblems(l('x', { itemId: 'i', description: '' }))).toEqual({});
    expect(addDays('2026-12-31', 30)).toBe('2027-01-30');
  });
});

describe('FW1 "Nouvelle facture" dialog', () => {
  it('MOS-UX-013: a new line has VAT 20 %; the dates show today and the customer terms, and are still sent empty', async () => {
    const { user, router, calls } = renderAt(['/a/ventes/factures']);
    const dialog = await openDialog(user);
    expect(within(dialog).getByRole('combobox', { name: 'TVA, ligne 1' })).toHaveValue('2000');
    const today = todayIso();
    expect(box(dialog, 'Date de facturation')).toHaveValue(dateText(today));
    await pickCustomer(user, dialog);
    await waitFor(() => expect(box(dialog, "Date d'échéance")).toHaveValue(dateText(addDays(today, CUSTOMER.paymentTermsDays!))));
    expect(within(dialog).getByText(`Échéance proposée selon le délai de paiement du client : ${CUSTOMER.paymentTermsDays} jours.`)).toBeInTheDocument();
    await user.type(box(dialog, 'Libellé, ligne 1'), 'Pose');
    await user.type(box(dialog, 'Prix unitaire, ligne 1'), '100');
    await user.click(within(dialog).getByRole('button', { name: 'Créer la facture en brouillon' }));
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/a\/ventes\/factures\/0{8}-0000-4000-8002-/));
    // left as proposed: the database decides (posting day, customer terms), exactly as before
    expect(calls(invoicesCreate.name)[0]).toMatchObject({ invoiceDate: null, dueDate: null, lines: [{ description: 'Pose', qty: 1, unitPriceCentimes: 10000, vatRateBp: 2000 }] });
  });

  it('MOS-UX-008: every problem at once, on its line and field, with the focus on the first; nothing is sent', async () => {
    const { user, calls } = renderAt(['/a/ventes/factures']);
    const dialog = await openDialog(user);
    await pickCustomer(user, dialog);
    await user.type(box(dialog, 'Libellé, ligne 1'), 'Pose');
    await user.type(box(dialog, 'Prix unitaire, ligne 1'), '100');
    await user.click(within(dialog).getByRole('button', { name: 'Ajouter une ligne' }));
    await user.click(within(dialog).getByRole('button', { name: 'Ajouter une ligne' }));
    await user.click(within(dialog).getByRole('button', { name: 'Ajouter une ligne' }));
    // line 2 left untouched (dropped), line 3: no price and no rate, line 4: a negative price
    await user.type(box(dialog, 'Libellé, ligne 3'), 'Transport');
    await user.selectOptions(within(dialog).getByRole('combobox', { name: 'TVA, ligne 3' }), '');
    await user.type(box(dialog, 'Libellé, ligne 4'), 'Remise');
    await user.type(box(dialog, 'Prix unitaire, ligne 4'), '-50');
    await user.click(within(dialog).getByRole('button', { name: 'Créer la facture en brouillon' }));

    expect(await within(dialog).findByRole('alert')).toHaveTextContent('À corriger avant de créer la facture : 3 (en rouge ci-dessus).');
    const said = (field: HTMLElement) => {
      expect(field).toHaveAttribute('aria-invalid', 'true');
      const id = field.getAttribute('aria-describedby');
      return id ? document.getElementById(id)?.textContent : null;
    };
    expect(said(box(dialog, 'Prix unitaire, ligne 3'))).toBe('Ligne 3 : prix manquant ou non valide (ex. 1 250,50).');
    expect(said(within(dialog).getByRole('combobox', { name: 'TVA, ligne 3' }))).toBe('Ligne 3 : choisissez le taux de TVA.');
    expect(said(box(dialog, 'Prix unitaire, ligne 4'))).toBe('Ligne 4 : le prix ne peut pas être négatif. Pour corriger une facture confirmée, faites un avoir.');
    // the untouched line and the good fields are not marked
    for (const name of ['Prix unitaire, ligne 1', 'Libellé, ligne 2', 'Prix unitaire, ligne 2', 'Libellé, ligne 3']) expect(box(dialog, name)).not.toHaveAttribute('aria-invalid');
    expect(box(dialog, 'Prix unitaire, ligne 3')).toHaveFocus();
    expect(calls(invoicesCreate.name)).toHaveLength(0);

    // fixed fields lose their mark as they are typed; the rest stay
    await user.type(box(dialog, 'Prix unitaire, ligne 3'), '30');
    expect(box(dialog, 'Prix unitaire, ligne 3')).not.toHaveAttribute('aria-invalid');
    expect(within(dialog).getByRole('alert')).toHaveTextContent(': 2 (');
  });

  it('MOS-UX-001: Échap with typed lines asks first; Rester keeps them; Ne pas enregistrer closes', async () => {
    const { user } = renderAt(['/a/ventes/factures']);
    const dialog = await openDialog(user);
    await user.type(box(dialog, 'Libellé, ligne 1'), 'Pose sur chantier');
    await user.keyboard('{Escape}');
    const ask = await screen.findByRole('dialog', { name: LEAVE });
    expect(within(ask).getByRole('button', { name: 'Enregistrer le brouillon' })).toHaveFocus();
    await user.click(within(ask).getByRole('button', { name: 'Rester' }));
    expect(screen.queryByRole('dialog', { name: LEAVE })).toBeNull();
    expect(box(screen.getByRole('dialog', { name: 'Nouvelle facture' }), 'Libellé, ligne 1')).toHaveValue('Pose sur chantier');
    await user.click(within(screen.getByRole('dialog', { name: 'Nouvelle facture' })).getByRole('button', { name: 'Annuler' }));
    await user.click(within(await screen.findByRole('dialog', { name: LEAVE })).getByRole('button', { name: 'Ne pas enregistrer' }));
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Nouvelle facture' })).toBeNull());
  });

  it('MOS-UX-001: an empty dialog closes without a question', async () => {
    const { user } = renderAt(['/a/ventes/factures']);
    await openDialog(user);
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Nouvelle facture' })).toBeNull());
    expect(screen.queryByRole('dialog', { name: LEAVE })).toBeNull();
  });

  it('MOS-UX-001: Back with typed lines is held and asked; the browser warns on reload while lines are typed', async () => {
    const { user, router } = renderAt(['/a/ventes/devis', '/a/ventes/factures']);
    const dialog = await openDialog(user);
    const unload = () => {
      const e = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(e);
      return e.defaultPrevented;
    };
    expect(unload()).toBe(false);
    await user.type(box(dialog, 'Libellé, ligne 1'), 'Pose');
    expect(unload()).toBe(true);
    await act(async () => {
      await router.navigate(-1);
    });
    const ask = await screen.findByRole('dialog', { name: LEAVE });
    expect(router.state.location.pathname).toBe('/a/ventes/factures');
    await user.click(within(ask).getByRole('button', { name: 'Ne pas enregistrer' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/a/ventes/devis'));
  });

  it('MOS-UX-001: Enregistrer le brouillon from the question makes the draft and opens it', async () => {
    const { user, router, calls } = renderAt(['/a/ventes/factures']);
    const dialog = await openDialog(user);
    await pickCustomer(user, dialog);
    await user.type(box(dialog, 'Libellé, ligne 1'), 'Pose');
    await user.type(box(dialog, 'Prix unitaire, ligne 1'), '100');
    await user.keyboard('{Escape}');
    await user.click(within(await screen.findByRole('dialog', { name: LEAVE })).getByRole('button', { name: 'Enregistrer le brouillon' }));
    await waitFor(() => expect(router.state.location.pathname).toMatch(/^\/a\/ventes\/factures\/0{8}-0000-4000-8002-/));
    expect(calls(invoicesCreate.name)).toHaveLength(1);
  });
});

describe('FW1 posting and cancelling a draft', () => {
  it('MOS-UX-004: Confirmer asks once with the number, the customer, the totals and the consequence; Retour posts nothing, Enter posts', async () => {
    const { user, calls } = renderAt([`/a/ventes/factures/${FORM_INVOICES.draft}`], { invoicing: { live: true } });
    await user.click(await screen.findByRole('button', { name: 'Confirmer' }));
    const sheet = await screen.findByRole('dialog', { name: 'Confirmer cette facture ?' });
    const facts = within(sheet).getByTestId('post-confirm');
    expect(await within(facts).findByText('FA-2026-0012')).toBeInTheDocument();
    expect(facts).toHaveTextContent("Numéro qu'elle recevra");
    expect(facts).toHaveTextContent('Total TTC');
    expect(facts).toHaveTextContent('Une fois confirmée, elle ne peut plus être modifiée ni supprimée.');
    expect(facts).toHaveTextContent('Pour la corriger ensuite, créez un avoir');
    expect(calls('invoices.next_number')).toEqual([{ invoiceId: FORM_INVOICES.draft }]);
    await user.click(within(sheet).getByRole('button', { name: 'Retour' }));
    expect(calls('invoices.post')).toHaveLength(0);
    await user.click(screen.getByRole('button', { name: 'Confirmer' }));
    const again = await screen.findByRole('dialog', { name: 'Confirmer cette facture ?' });
    expect(within(again).getByRole('button', { name: 'Confirmer la facture' })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(await screen.findByRole('heading', { level: 1, name: 'FA-2026-0012' })).toBeInTheDocument();
    expect(calls('invoices.post')).toEqual([{ invoiceId: FORM_INVOICES.draft, deliverLocationId: null }]);
  });

  it('Confirmer with changes not saved yet: the sheet shows the new totals before anything is saved, the ones the invoice then gets', async () => {
    const { user, calls } = renderAt([`/a/ventes/factures/${FORM_INVOICES.draft}`], { invoicing: { live: true, freeDraft: true } });
    await user.click(await screen.findByRole('button', { name: 'Confirmer' }));
    const facts = async () => [...within(await screen.findByRole('dialog', { name: 'Confirmer cette facture ?' })).getByTestId('post-confirm').querySelectorAll('.o-post-confirm__row')]
      .slice(-3).map((r) => r.querySelector('dd')!.textContent!.replace(/\s/g, ' '));
    const saved = await facts();
    await user.click(screen.getByRole('button', { name: 'Retour' }));
    const qty = screen.getByRole('textbox', { name: 'Quantité 1' });
    await user.clear(qty);
    await user.type(qty, '7');
    await user.click(screen.getByRole('button', { name: 'Confirmer' }));
    const shown = await facts();
    expect(shown).not.toEqual(saved);
    const sheet = screen.getByRole('dialog', { name: 'Confirmer cette facture ?' });
    expect(sheet).toHaveTextContent('Les montants ci-dessus comprennent vos modifications.');
    expect(calls('invoices.update')).toHaveLength(0);
    await user.click(within(sheet).getByRole('button', { name: 'Confirmer la facture' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'FA-2026-0012' })).toBeInTheDocument();
    expect(calls('invoices.update')).toHaveLength(1);
    const totals = [...document.querySelectorAll('.o-totals__row dd')].map((x) => x.textContent!.replace(/\s/g, ' '));
    for (const x of shown) expect(totals).toContain(x);
  });

  it('Confirmer with changes not saved yet on an invoice of an order: the saved totals and the note that says so (the database works out deposits and discounts)', async () => {
    const { user } = renderAt([`/a/ventes/factures/${FORM_INVOICES.draft}`], { invoicing: { live: true } });
    await user.click(await screen.findByRole('button', { name: 'Confirmer' }));
    const facts = async () => (await screen.findByRole('dialog', { name: 'Confirmer cette facture ?' })).querySelector('[data-testid="post-confirm"] dl')!.textContent;
    await within(await screen.findByRole('dialog', { name: 'Confirmer cette facture ?' })).findByText('FA-2026-0012');
    const saved = await facts();
    await user.click(screen.getByRole('button', { name: 'Retour' }));
    const qty = screen.getByRole('textbox', { name: 'Quantité 1' });
    await user.clear(qty);
    await user.type(qty, '7');
    await user.click(screen.getByRole('button', { name: 'Confirmer' }));
    await within(await screen.findByRole('dialog', { name: 'Confirmer cette facture ?' })).findByText('FA-2026-0012');
    expect(await facts()).toBe(saved);
    expect(screen.getByRole('dialog', { name: 'Confirmer cette facture ?' })).toHaveTextContent('les montants ci-dessus sont ceux du dernier enregistrement.');
  });

  it('MOS-UX-018: refused because invoicing is off, the owner gets a link to the switch', async () => {
    // the screen still thinks invoicing is on (B19 disables Confirmer when it knows it is not): the server refuses
    const { user, router } = renderAt([`/a/ventes/factures/${FORM_INVOICES.draft}`], { companyLive: true });
    await user.click(await screen.findByRole('button', { name: 'Confirmer' }));
    await user.click(within(await screen.findByRole('dialog', { name: 'Confirmer cette facture ?' })).getByRole('button', { name: 'Confirmer la facture' }));
    const refused = await screen.findByRole('dialog', { name: "La facturation n'est pas encore active" });
    expect(within(refused).getByText(/la facture reste un brouillon, sans numéro/)).toBeInTheDocument();
    const link = await within(refused).findByRole('link', { name: 'Activer la facturation officielle' });
    expect(link).toHaveAttribute('href', '/a/comptabilite/parametres');
    await user.click(link);
    await waitFor(() => expect(router.state.location.pathname).toBe('/a/comptabilite/parametres'));
  });

  it('MOS-UI-009: Annuler on a draft: the safe answer has the focus and the primary style; the destructive one reads as a danger', async () => {
    const { user, calls } = renderAt([`/a/ventes/factures/${FORM_INVOICES.draft}`]);
    await user.click(await screen.findByRole('button', { name: 'Actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Annuler' }));
    const dlg = await screen.findByRole('dialog', { name: /Annuler la facture en brouillon de/ });
    const back = within(dlg).getByRole('button', { name: 'Retour' });
    const destroy = within(dlg).getByRole('button', { name: 'Annuler le brouillon' });
    expect(back).toHaveFocus();
    expect(back).toHaveClass('o-btn--primary');
    expect(destroy).not.toHaveClass('o-btn--primary');
    expect(destroy).toHaveAttribute('data-destructive', 'true');
    await user.keyboard('{Enter}');
    await waitFor(() => expect(screen.queryByRole('dialog', { name: /Annuler la facture en brouillon de/ })).toBeNull());
    expect(calls('invoices.cancel_draft')).toHaveLength(0);
  });
});

describe('FW1 form buttons (MOS-UI-004)', () => {
  it('a new supplier invoice: Enregistrer is the primary button, Nouveau is not', async () => {
    const buyer = ['sales.view', 'partners.view', 'partners.edit', 'purchases.view', 'purchases.draft', 'purchases.manage', 'purchases.post', 'purchase_prices.view', 'supplier_payments.view', 'supplier_payments.record'];
    const transport = fixtureTransport([fixture(mePermissions, buyer), ...companyServer(), ...comptaServer().entries, ...salesServer().entries, ...chatterServer().entries], {
      'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
    });
    render(
      <SessionGate transport={transport} queryClient={createQueryClient()}>
        <ShellConfigProvider views={VIEWS}>
          <RouterProvider router={createMemoryRouter(appRoutes(), { initialEntries: ['/a/comptabilite/factures-fournisseurs/new'] })} />
        </ShellConfigProvider>
      </SessionGate>,
    );
    await screen.findByRole('combobox', { name: 'Fournisseur' });
    const save = screen.getByRole('button', { name: 'Enregistrer' });
    expect(save).toHaveClass('o-btn', 'o-btn--primary');
    expect(save).toHaveTextContent('Enregistrer');
    for (const link of screen.queryAllByRole('link', { name: 'Nouveau' })) expect(link).not.toHaveClass('o-btn--primary');
    expect(document.querySelectorAll('.o-form-view .o-btn--primary')).toHaveLength(1);
  });
});
