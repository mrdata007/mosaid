// 1593 (PIN gate of credit notes and supplier payments): when the database answers 401 pin_required (credit note TTC
// above 5 000 DH, supplier payment above 10 000 DH, no PIN in the last 60 minutes), the user gets the normal PIN
// dialog (FR and AR), never a raw error; the PIN once typed, the same request is sent again with the SAME event id.
import { creditNotesPost, mePermissions, supplierPaymentsRecord } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { setLanguage } from '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { ordersServer, ordersState } from '../../ventes/commandes.fixtures';
import { FORM_INVOICES, invoicingServer } from '../../ventes/factures.fixtures';
import { salesServer } from '../../ventes/fixtures';
import { comptaServer, FORM_BILLS } from '../fixtures';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

const ROUTES = {
  'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
  'POST /v1/auth/step-up': { status: 200, body: { ok: true } },
};

function mount(path: string, entries: FixtureEntry[]) {
  const transport = fixtureTransport(entries, ROUTES);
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

/** A posted invoice of the sales fixtures, the credit_notes.post answer refused once with 401 pin_required. */
function invoicePage() {
  const orders = ordersState();
  const inv = invoicingServer(orders, { live: true });
  return mount(`/a/ventes/factures/${FORM_INVOICES.posted}`, [
    failure(creditNotesPost, 401, 'pin_required'),
    fixture(mePermissions, ['sales.view', 'sales.manage', 'sales.post', 'payments.view']),
    ...companyServer({ invoicingLive: true }), ...ordersServer(undefined, orders), ...inv.entries, ...salesServer().entries, ...chatterServer().entries,
  ]);
}

/** A confirmed supplier bill with money owed, supplier_payments.record refused once with 401 pin_required. */
function billPage() {
  const compta = comptaServer();
  return mount(`/a/comptabilite/factures-fournisseurs/${FORM_BILLS.overdue}`, [
    failure(supplierPaymentsRecord, 401, 'pin_required'),
    fixture(mePermissions, ['sales.view', 'partners.view', 'purchases.view', 'purchases.post', 'supplier_payments.view', 'supplier_payments.record']),
    ...companyServer(), ...compta.entries, ...salesServer().entries, ...chatterServer().entries,
  ]);
}

afterEach(async () => {
  await setLanguage('fr');
});

describe('credit_notes.post refused with pin_required: the PIN dialog, then the same event again', () => {
  it('FR: Avoir -> Extourner -> Confirmer -> "Confirmez avec votre code PIN" -> Valider -> posted with one event id', async () => {
    const { user, calls } = invoicePage();
    await user.click(await screen.findByRole('button', { name: 'Avoir' }, { timeout: 15_000 }));
    await user.click(within(screen.getByRole('dialog', { name: 'Avoir' })).getByRole('button', { name: "Créer l'avoir" }));
    await user.click(await screen.findByRole('button', { name: 'Confirmer' }, { timeout: 15_000 }));
    const sheet = await screen.findByRole('dialog', { name: 'Confirmer cet avoir ?' });
    await user.click(within(sheet).getByRole('button', { name: "Confirmer l'avoir" }));
    expect(await screen.findByText('Confirmez avec votre code PIN')).toBeInTheDocument();
    expect(screen.getByText('Cette opération demande votre code PIN.')).toBeInTheDocument();
    await user.type(screen.getByLabelText(/^Code PIN/), '482913');
    await user.click(screen.getByRole('button', { name: 'Valider' }));
    expect(await screen.findByRole('heading', { level: 1, name: 'AV-2026-0001' }, { timeout: 15_000 })).toBeInTheDocument();
    const sent = calls('credit_notes.post').map((c) => c.input as { clientEventId: string; creditNoteId: string });
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    expect(calls('POST /v1/auth/step-up').map((c) => c.input)).toEqual([{ pin: '482913' }]);
  }, 60_000);
});

describe('supplier_payments.record refused with pin_required: the PIN dialog, then the same event again', () => {
  it('FR: Enregistrer le paiement -> the PIN dialog (no raw error) -> Valider -> recorded with one event id', async () => {
    const { user, calls } = billPage();
    await user.click(await screen.findByRole('button', { name: 'Enregistrer un paiement' }, { timeout: 15_000 }));
    const dialog = screen.getByRole('dialog', { name: 'Enregistrer un paiement' });
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer le paiement' }));
    expect(await screen.findByText('Confirmez avec votre code PIN')).toBeInTheDocument();
    expect(screen.queryByText(/pin_required/)).toBeNull();
    await user.type(screen.getByLabelText(/^Code PIN/), '482913');
    await user.click(screen.getByRole('button', { name: 'Valider' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const sent = calls('supplier_payments.record').map((c) => c.input as { clientEventId: string });
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    expect(calls('POST /v1/auth/step-up').map((c) => c.input)).toEqual([{ pin: '482913' }]);
  }, 60_000);

  it('AR: the same PIN dialog reads in Arabic (title, help, field, confirm button) and its confirm retries', async () => {
    const { user, calls } = billPage();
    await user.click(await screen.findByRole('button', { name: 'Enregistrer un paiement' }, { timeout: 15_000 }));
    await user.click(within(screen.getByRole('dialog', { name: 'Enregistrer un paiement' })).getByRole('button', { name: 'Enregistrer le paiement' }));
    await screen.findByText('Confirmez avec votre code PIN');
    await setLanguage('ar');
    expect(await screen.findByText('أكّد باستخدام رمز PIN')).toBeInTheDocument();
    expect(screen.getByText('تتطلب هذه العملية إدخال رمز PIN الخاص بك.')).toBeInTheDocument();
    await user.type(screen.getByLabelText(/^رمز PIN/), '482913');
    await user.click(screen.getByRole('button', { name: 'تأكيد' }));
    await waitFor(() => expect(calls('supplier_payments.record')).toHaveLength(2));
    const sent = calls('supplier_payments.record').map((c) => c.input as { clientEventId: string });
    expect(sent[1]).toEqual(sent[0]);
    expect(calls('POST /v1/auth/step-up').map((c) => c.input)).toEqual([{ pin: '482913' }]);
  }, 60_000);
});
