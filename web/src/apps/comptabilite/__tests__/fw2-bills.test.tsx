// FW2 (UX audit 2026-12-01) on supplier bills:
// - MOS-UX-007: a supplier's number already posted is said while it is typed, on the saved draft (with the bill and a
//   link), and Confirmer's 409 duplicate_document is a known refusal with its own dialog (it was "Réponse inattendue
//   du serveur"), in the plain Confirmer and in the "where the stock goes" dialog;
// - MOS-UX-016: a bill "À compléter" for that duplicate offers no Checker request (the approval was wasted).
// Only existing modules and the fixtures are imported here, so this file runs against main too (it fails there).
import { billsConfirm, billsGet, locationsList, mePermissions } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { ApiFailure } from '../../../api/errors';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { KanbanView } from '../../../views/kanban/KanbanView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { salesServer } from '../../ventes/fixtures';
import { billActions } from '../fournisseurs';
import { billId, comptaServer, DUPLICATE_BILLS, duplicateBills, fileUploadRoute } from '../fixtures';
import { refusalOf } from '../money';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  kanban: (p) => <KanbanView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

const BUYER = ['sales.view', 'partners.view', 'partners.edit', 'purchases.view', 'purchases.draft', 'purchases.manage', 'purchases.post', 'purchase_prices.view', 'supplier_payments.view', 'supplier_payments.record'];
const BILLS = '/a/comptabilite/factures-fournisseurs';

function renderAt(path: string, opts: { first?: FixtureEntry[] } = {}) {
  const compta = comptaServer({ extraBills: duplicateBills() });
  const transport = fixtureTransport(
    [...(opts.first ?? []), fixture(mePermissions, BUYER), ...companyServer(), ...compta.entries, ...salesServer().entries, ...chatterServer().entries],
    { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } }, 'POST /v1/files': fileUploadRoute },
  );
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { router, compta, user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

const dup = (n: keyof typeof DUPLICATE_BILLS) => duplicateBills().find((b) => b.id === DUPLICATE_BILLS[n])!;

describe('FW2 MOS-UX-007: a duplicate supplier number', () => {
  it('409 duplicate_document is a known refusal of the money dialogs, not "other" (Réponse inattendue)', () => {
    expect(refusalOf(new ApiFailure(409, 'duplicate_document'))).toBe('duplicate_document');
  });

  it('the saved draft says which bill already carries the number, with a link to it and the way out', async () => {
    const { user, router } = renderAt(`${BILLS}/${DUPLICATE_BILLS.draft}`);
    const notice = await screen.findByTestId('bill-duplicate');
    expect(notice).toHaveTextContent('Ce numéro existe déjà : facture 2026/0002 du 06/10/2026, 2 400,00 DH, comptabilisée.');
    expect(notice).toHaveTextContent('Corrigez le numéro, ou annulez cette facture.');
    await user.click(within(notice).getByRole('link', { name: 'Ouvrir la facture' }));
    await waitFor(() => expect(router.state.location.pathname).toBe(`${BILLS}/${billId(7)}`));
  });

  // a saved draft with a free number: the line under the field speaks only for a number the banner does not already say
  const free = () => ({ first: [1, 2, 3].map(() => fixture(billsGet, { ...dup('draft'), supplierRef: 'F-100' } as never)) });

  it('typing the number of a posted bill warns under "Référence de la facture", before any save', async () => {
    const { user, calls } = renderAt(`${BILLS}/${DUPLICATE_BILLS.draft}`, free());
    const ref = await screen.findByRole('textbox', { name: 'Référence de la facture' });
    const field = ref.closest('.o-field') as HTMLElement;
    await user.clear(ref);
    await user.type(ref, 'F-227');
    expect(await within(field).findByText(/Ce numéro existe déjà : facture 2026\/0002/, {}, { timeout: 3000 })).toBeInTheDocument();
    await user.clear(ref);
    await user.type(ref, 'F-999');
    await waitFor(() => expect(within(field).queryByText(/Ce numéro existe déjà/)).toBeNull(), { timeout: 3000 });
    expect(calls('bills.update')).toHaveLength(0);
  });

  it('the number typed in another case and with spaces is the same number (as the server compares it)', async () => {
    const { user } = renderAt(`${BILLS}/${DUPLICATE_BILLS.draft}`, free());
    const ref = await screen.findByRole('textbox', { name: 'Référence de la facture' });
    const field = ref.closest('.o-field') as HTMLElement;
    await user.clear(ref);
    await user.type(ref, '  f-227 ');
    expect(await within(field).findByText(/Ce numéro existe déjà : facture 2026\/0002/, {}, { timeout: 3000 })).toBeInTheDocument();
  });

  it('C33: the saved duplicate is said once (the banner), not again under the field', async () => {
    renderAt(`${BILLS}/${DUPLICATE_BILLS.draft}`);
    const ref = await screen.findByRole('textbox', { name: 'Référence de la facture' });
    await screen.findByTestId('bill-duplicate');
    expect(within(ref.closest('.o-field') as HTMLElement).queryByText(/Ce numéro existe déjà/)).toBeNull();
  });

  it('Confirmer refused 409 duplicate_document: its own dialog names the posted bill, offers to open it or cancel this draft', async () => {
    const { user, calls } = renderAt(`${BILLS}/${DUPLICATE_BILLS.draft}`);
    await user.click(await screen.findByRole('button', { name: 'Confirmer' }));
    const dialog = await screen.findByRole('dialog', { name: 'Numéro de facture déjà comptabilisé' });
    expect(await within(dialog).findByTestId('bill-duplicate-detail')).toHaveTextContent('facture 2026/0002');
    // C32: opening the posted bill is the main answer; cancelling this one is named for what it does, in red
    expect(within(dialog).getByRole('link', { name: 'Ouvrir la facture' })).toHaveClass('o-btn--primary');
    const cancel = within(dialog).getByRole('button', { name: 'Annuler la facture' });
    expect(cancel).toHaveClass('o-btn--secondary');
    expect(cancel).toHaveAttribute('data-destructive');
    expect(screen.queryByText(/Réponse inattendue/)).toBeNull();
    expect(calls(billsConfirm.name)).toHaveLength(1);
    // the follow-up: cancel this draft (its own question first)
    await user.click(cancel);
    const ask = await screen.findByRole('dialog', { name: 'Annulation de la facture' });
    await user.click(within(ask).getByRole('button', { name: 'Annuler la facture' }));
    await waitFor(() => expect(calls('bills.reject')).toHaveLength(1));
  });

  it('the "where the stock goes" dialog says the duplicate in words, with the bill already posted', async () => {
    const withItem = { ...dup('draft'), lines: dup('draft').lines.map((l) => ({ ...l, itemId: '00000000-0000-4000-8000-0000000fe002' })) };
    const places = [{ id: '00000000-0000-4000-8000-0000000fe010', kind: 'warehouse' as const, name: 'Dépôt principal', photoPath: null, isDefault: true, active: true }];
    const first = [1, 2, 3, 4, 5].map(() => fixture(billsGet, withItem as never));
    const { user } = renderAt(`${BILLS}/${DUPLICATE_BILLS.draft}`, { first: [...first, fixture(locationsList, places), fixture(locationsList, places)] });
    await user.click(await screen.findByRole('button', { name: 'Confirmer' }));
    const dialog = await screen.findByRole('dialog', { name: 'Confirmer la facture' });
    await user.click(within(dialog).getByRole('button', { name: 'Confirmer' }));
    expect(await within(dialog).findByText(/Ce numéro existe déjà\. Rien n'a été enregistré/)).toBeInTheDocument();
    expect(within(dialog).queryByText(/Réponse inattendue/)).toBeNull();
    expect(await within(dialog).findByRole('link', { name: 'Ouvrir la facture' })).toBeInTheDocument();
  });
});

describe('FW2 MOS-UX-016: no Checker loop for a duplicate', () => {
  it('a bill "À compléter" for a duplicate number offers no "Demander la vérification"', () => {
    const ids = billActions(dup('needsCheck')).map((x) => x.id);
    expect(ids).not.toContain('requestCheck');
    expect(ids).toContain('reject');
    // the same bill for another reason still asks the Checker (sans pièce)
    expect(billActions({ ...dup('needsCheck'), checkReason: 'invalid_date' }).map((x) => x.id)).toContain('requestCheck');
  });

  it('its screen shows the posted bill and the way out instead', async () => {
    renderAt(`${BILLS}/${DUPLICATE_BILLS.needsCheck}`);
    expect(await screen.findByTestId('bill-duplicate')).toHaveTextContent('facture 2026/0002');
    expect(screen.queryByRole('button', { name: 'Demander la vérification' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Annuler la facture' })).toBeInTheDocument();
  });
});
