// First invoice in fewer steps (live test 2026-12-15).
// 1. The customer's address (and a company's ICE) is asked on the draft itself, before Confirmer refuses for it.
// 2. The company owner approves his own customer / first-invoice checks in the check_required dialog, in one tap, and
//    the invoice is confirmed at once; a non-owner (or an owner without text.check) keeps the request button only.
import { checksDecide, mePermissions } from '@erp/contract';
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
import { ownerMaySelfApprove } from '../checks';
import { demoCustomers, type DemoCustomer } from '../clients.fixtures';
import { demoOrder, ordersServer, ordersState } from '../commandes.fixtures';
import { invoiceNeeds, needsInput } from '../customer-needs';
import { FORM_INVOICES, invoicingServer, type InvoicingOptions } from '../factures.fixtures';
import { quotesFixture, salesServer } from '../fixtures';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

const ALL = ['sales.view', 'sales.manage', 'sales.post', 'payments.view'];
const DRAFT = `/a/ventes/factures/${FORM_INVOICES.draft}`;
const CUSTOMER = demoOrder('invoiced').customerId;

function renderAt(opts: { permissions?: string[]; isOwner?: boolean; invoicing?: InvoicingOptions; first?: FixtureEntry[]; customers?: DemoCustomer[] }) {
  const orders = ordersState();
  const sales = salesServer([], opts.customers);
  const inv = invoicingServer(orders, opts.invoicing);
  const transport = fixtureTransport(
    [
      fixture(mePermissions, opts.permissions ?? ALL),
      ...companyServer({ invoicingLive: opts.invoicing?.live ?? false, isOwner: opts.isOwner ?? true }),
      ...(opts.first ?? []),
      ...ordersServer(undefined, orders),
      ...inv.entries,
      ...sales.entries,
      ...chatterServer().entries,
    ],
    { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } } },
  );
  const router = createMemoryRouter(appRoutes(), { initialEntries: [DRAFT] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { user: userEvent.setup(), sales, calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

async function confirmSheet(user: ReturnType<typeof userEvent.setup>) {
  const sheet = await screen.findByRole('dialog', { name: 'Confirmer cette facture ?' });
  await user.click(within(sheet).getByRole('button', { name: 'Confirmer la facture' }));
}

describe('invoiceNeeds (mirror of app._missing_mentions for the buyer)', () => {
  it('asks the address of every customer and the ICE of a company only', () => {
    expect(invoiceNeeds({ address: null, ice: null, isCompany: true })).toEqual(['address', 'ice']);
    expect(invoiceNeeds({ address: '  ', ice: '', isCompany: true })).toEqual(['address', 'ice']);
    expect(invoiceNeeds({ address: null, ice: null, isCompany: false })).toEqual(['address']);
    expect(invoiceNeeds({ address: '12 rue X', ice: '001234567000089', isCompany: true })).toEqual([]);
    expect(invoiceNeeds({ address: '12 rue X', ice: null, isCompany: false })).toEqual([]);
  });
  it('sends only the needed fields that were typed, trimmed', () => {
    expect(needsInput(['address', 'ice'], { address: ' 12 rue X ', ice: '' })).toEqual({ address: '12 rue X' });
    expect(needsInput(['address'], { address: 'A', ice: '001234567000089' })).toEqual({ address: 'A' });
  });
});

describe('ownerMaySelfApprove', () => {
  const both = { companyLegal: false, customer: true, customerStatus: 'none' as const, firstInvoice: true, firstInvoiceStatus: 'waiting' as const };
  const perms = new Set(['text.check', 'sales.manage']);
  it('the owner with text.check, open checks only', () => {
    expect(ownerMaySelfApprove(both, true, perms)).toBe(true);
    expect(ownerMaySelfApprove({ ...both, customer: false, customerStatus: 'approved' }, true, perms)).toBe(true);
  });
  it('never for a non-owner, without text.check, with the company legal details, or a rejected check', () => {
    expect(ownerMaySelfApprove(both, false, perms)).toBe(false);
    expect(ownerMaySelfApprove(both, true, new Set(['sales.manage']))).toBe(false);
    expect(ownerMaySelfApprove({ ...both, companyLegal: true }, true, perms)).toBe(false);
    expect(ownerMaySelfApprove({ ...both, customerStatus: 'rejected' }, true, perms)).toBe(false);
    expect(ownerMaySelfApprove({ ...both, customer: false, firstInvoice: false }, true, perms)).toBe(false);
  });
});

describe('the owner approves his own first invoice on the spot', () => {
  const missingChecks = {
    [FORM_INVOICES.draft]: { companyLegal: false, companyLegalStatus: 'approved' as const, customer: true, customerStatus: 'none' as const, firstInvoice: true, firstInvoiceStatus: 'none' as const, customerId: CUSTOMER },
  };

  it('one tap: both checks opened and approved, then the invoice is confirmed', async () => {
    const unchecked = [CUSTOMER];
    const decided: string[] = [];
    const decide: FixtureEntry = {
      op: checksDecide,
      answer: (i) => {
        decided.push((i as { checkId: string }).checkId);
        // the fixture server's check_required lifts once both checks are approved
        if (decided.length === 2) unchecked.splice(0);
        return { status: 200, body: { data: { ok: true } } };
      },
    };
    const { user, calls } = renderAt({ permissions: [...ALL, 'text.check'], invoicing: { live: true, unchecked, missingChecks }, first: [decide] });
    await user.click(await screen.findByRole('button', { name: 'Confirmer' }, { timeout: 15_000 }));
    await confirmSheet(user);
    const dlg = await screen.findByRole('dialog', { name: 'Vérification requise avant confirmation' });
    expect(await within(dlg).findByText(/Vous êtes le gérant/)).toBeInTheDocument();
    expect(within(dlg).queryByRole('button', { name: 'Demander les deux vérifications' })).toBeNull();
    await user.click(within(dlg).getByRole('button', { name: 'Valider et confirmer la facture' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'FA-2026-0012' })).toBeInTheDocument();
    expect(calls('customers.request_check').map((c) => c.input)).toEqual([{ customerId: CUSTOMER }]);
    expect(calls('invoices.request_check').map((c) => c.input)).toEqual([{ invoiceId: FORM_INVOICES.draft }]);
    expect(calls('checks.decide').map((c) => c.input)).toEqual([
      { checkId: '00000000-0000-4000-8005-000000000001', approve: true, note: null },
      { checkId: '00000000-0000-4000-8004-000000000002', approve: true, note: null },
    ]);
    // the confirmation sheet is not asked twice: the second post comes straight from the dialog
    expect(calls('invoices.post')).toHaveLength(2);
    expect(screen.queryByRole('dialog', { name: 'Confirmer cette facture ?' })).toBeNull();
  });

  it('a refused self-approval says so and posts nothing more', async () => {
    const refuse: FixtureEntry = { op: checksDecide, answer: () => ({ status: 403, body: { code: 'forbidden_role' } }) };
    const { user, calls } = renderAt({ permissions: [...ALL, 'text.check'], invoicing: { live: true, unchecked: [CUSTOMER], missingChecks }, first: [refuse] });
    await user.click(await screen.findByRole('button', { name: 'Confirmer' }, { timeout: 15_000 }));
    await confirmSheet(user);
    const dlg = await screen.findByRole('dialog', { name: 'Vérification requise avant confirmation' });
    await user.click(await within(dlg).findByRole('button', { name: 'Valider et confirmer la facture' }));
    expect(await within(dlg).findByText(/Votre rôle ne permet pas de valider vous-même/)).toBeInTheDocument();
    expect(calls('invoices.post')).toHaveLength(1);
  });

  it('the first approval passes, the second is refused: the message shows, the invoice check stays open, no second post', async () => {
    const answers: { checkId: string; ok: boolean }[] = [];
    const halfway: FixtureEntry = {
      op: checksDecide,
      answer: (i) => {
        const ok = answers.length === 0;
        answers.push({ checkId: (i as { checkId: string }).checkId, ok });
        return ok ? { status: 200, body: { data: { ok: true } } } : { status: 403, body: { code: 'forbidden_role' } };
      },
    };
    const { user, calls } = renderAt({ permissions: [...ALL, 'text.check'], invoicing: { live: true, unchecked: [CUSTOMER], missingChecks }, first: [halfway] });
    await user.click(await screen.findByRole('button', { name: 'Confirmer' }, { timeout: 15_000 }));
    await confirmSheet(user);
    const dlg = await screen.findByRole('dialog', { name: 'Vérification requise avant confirmation' });
    await user.click(await within(dlg).findByRole('button', { name: 'Valider et confirmer la facture' }));
    expect(await within(dlg).findByText(/Votre rôle ne permet pas de valider vous-même/)).toBeInTheDocument();
    // the customer check was approved, then the first-invoice check was refused
    expect(answers).toEqual([
      { checkId: '00000000-0000-4000-8005-000000000001', ok: true },
      { checkId: '00000000-0000-4000-8004-000000000002', ok: false },
    ]);
    // the dialog stays, the first invoice is still listed as needing its check, and nothing is posted again
    expect(within(dlg).getByTestId('missing-checks')).toHaveTextContent(/Première facture de ce client/);
    expect(within(dlg).getByRole('button', { name: 'Valider et confirmer la facture' })).toBeEnabled();
    expect(calls('checks.decide')).toHaveLength(2);
    expect(calls('invoices.post')).toHaveLength(1);
  });

  it('a non-owner keeps today\'s request button, and never decides a check', async () => {
    const { user, calls } = renderAt({ isOwner: false, permissions: [...ALL, 'text.check'], invoicing: { live: true, unchecked: [CUSTOMER], missingChecks } });
    await user.click(await screen.findByRole('button', { name: 'Confirmer' }, { timeout: 15_000 }));
    await confirmSheet(user);
    const dlg = await screen.findByRole('dialog', { name: 'Vérification requise avant confirmation' });
    await user.click(await within(dlg).findByRole('button', { name: 'Demander les deux vérifications' }));
    expect(await screen.findByText('Demande envoyée au Vérificateur')).toBeInTheDocument();
    expect(within(dlg).queryByRole('button', { name: 'Valider et confirmer la facture' })).toBeNull();
    expect(calls('checks.decide')).toHaveLength(0);
    expect(calls('invoices.post')).toHaveLength(1);
  });

  it('an owner without text.check keeps the request button too', async () => {
    const { user, calls } = renderAt({ invoicing: { live: true, unchecked: [CUSTOMER], missingChecks } });
    await user.click(await screen.findByRole('button', { name: 'Confirmer' }, { timeout: 15_000 }));
    await confirmSheet(user);
    const dlg = await screen.findByRole('dialog', { name: 'Vérification requise avant confirmation' });
    expect(await within(dlg).findByRole('button', { name: 'Demander les deux vérifications' })).toBeInTheDocument();
    expect(within(dlg).queryByRole('button', { name: 'Valider et confirmer la facture' })).toBeNull();
    expect(calls('checks.decide')).toHaveLength(0);
  });
});

describe('the customer address is asked on the draft, before Confirmer', () => {
  /** The demo customers, the invoice's own customer (the first one) changed by `over`. */
  const withCustomer = (over: Partial<DemoCustomer>) => demoCustomers().map((c) => (c.id === CUSTOMER ? { ...c, ...over } : c));
  const EDIT = [...ALL, 'partners.view', 'partners.edit'];

  it('a company without address nor ICE: both asked under the customer and saved on its card', async () => {
    const { user, sales } = renderAt({ permissions: EDIT, invoicing: { live: true }, customers: withCustomer({ address: null, ice: null }) });
    const box = await screen.findByTestId('invoice-needs', {}, { timeout: 15_000 });
    expect(box).toHaveTextContent(/il manque : Adresse du client, ICE du client/);
    await user.click(within(box).getByRole('button', { name: 'Enregistrer sur la fiche client' }));
    expect(within(box).getAllByText('Ce champ est nécessaire pour confirmer la facture.')).toHaveLength(2);
    expect(sales.customers.updates).toHaveLength(0);
    await user.type(within(box).getByLabelText('Adresse du client'), '12 rue Allal Ben Abdellah, Casablanca');
    await user.type(within(box).getByLabelText('ICE du client'), '001234567000089');
    await user.click(within(box).getByRole('button', { name: 'Enregistrer sur la fiche client' }));
    await waitFor(() => expect(sales.customers.updates).toEqual([{ customerId: CUSTOMER, fields: { address: '12 rue Allal Ben Abdellah, Casablanca', ice: '001234567000089' } }]));
    await waitFor(() => expect(screen.queryByTestId('invoice-needs')).toBeNull());
  });

  it('a private customer is asked the address only', async () => {
    renderAt({ permissions: EDIT, invoicing: { live: true }, customers: withCustomer({ address: null, ice: null, isCompany: false }) });
    const box = await screen.findByTestId('invoice-needs');
    expect(within(box).getByLabelText('Adresse du client')).toBeInTheDocument();
    expect(within(box).queryByLabelText('ICE du client')).toBeNull();
  });

  it('a complete customer: nothing shown', async () => {
    const { calls } = renderAt({ permissions: EDIT, invoicing: { live: true } });
    expect(await screen.findByRole('button', { name: 'Confirmer' })).toBeInTheDocument();
    await waitFor(() => expect(calls('customers.get').length).toBeGreaterThan(0));
    expect(screen.queryByTestId('invoice-needs')).toBeNull();
  });

  it('without partners.edit: says what is missing, no field to type', async () => {
    renderAt({ permissions: [...ALL, 'partners.view'], invoicing: { live: true }, customers: withCustomer({ address: null }) });
    const box = await screen.findByTestId('invoice-needs');
    expect(box).toHaveTextContent(/Adresse du client\. Demandez au responsable de compléter la fiche client/);
    expect(within(box).queryByRole('textbox')).toBeNull();
  });
});

describe('the customer address is asked as soon as the customer is picked on a new quote', () => {
  function renderNewQuote(permissions: string[]) {
    const server = salesServer([]);
    const transport = fixtureTransport([fixture(mePermissions, permissions), quotesFixture(), ...server.entries, ...chatterServer().entries], {
      'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
    });
    const router = createMemoryRouter(appRoutes(), { initialEntries: ['/a/ventes/devis/new'] });
    render(
      <SessionGate transport={transport} queryClient={createQueryClient()}>
        <ShellConfigProvider views={VIEWS}>
          <RouterProvider router={router} />
        </ShellConfigProvider>
      </SessionGate>,
    );
    return { user: userEvent.setup(), server };
  }

  it('picking a company without address nor ICE shows both fields above the quote', async () => {
    const { user, server } = renderNewQuote(['sales.view', 'sales.manage', 'partners.view', 'partners.edit']);
    const client = await screen.findByRole('combobox', { name: 'Client' }, { timeout: 5000 });
    expect(screen.queryByTestId('invoice-needs')).toBeNull();
    await user.type(client, 'Ourika');
    await user.click(await screen.findByRole('option', { name: 'Tapis Ourika' }));
    const box = await screen.findByTestId('invoice-needs');
    expect(within(box).getByLabelText('Adresse du client')).toBeInTheDocument();
    expect(within(box).getByLabelText('ICE du client')).toBeInTheDocument();
    await user.type(within(box).getByLabelText('Adresse du client'), 'Route de l\'Ourika km 5');
    await user.type(within(box).getByLabelText('ICE du client'), '001234567000089');
    await user.click(within(box).getByRole('button', { name: 'Enregistrer sur la fiche client' }));
    await waitFor(() => expect(server.customers.updates).toHaveLength(1));
    await waitFor(() => expect(screen.queryByTestId('invoice-needs')).toBeNull());
  });
});
