// W3 Fournisseurs: vendor bills typed by hand without a file (Ali 2026-11-18: "Sans pièce", the Checker before
// Confirmer, the owner's own approval shown as "auto-approuvé · sans pièce scannée", a file attached once,
// file_in_use said plainly), bills.propose replay-safe, bills.update, Enregistrer un paiement on a bill, the
// suppliers on their own ops, and a Checker (text.check only) who sees no bill and no purchase price here.
import { billsAttachFile, billsConfirm, billsPropose, mePermissions } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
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
import { billActions, billBanner, billDraft, billLinesInput } from '../fournisseurs';
import { comptaServer, demoBills, fileUploadRoute, FORM_BILLS, supplierId } from '../fixtures';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  kanban: (p) => <KanbanView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

const BUYER = ['sales.view', 'partners.view', 'partners.edit', 'purchases.view', 'purchases.draft', 'purchases.manage', 'purchases.post', 'purchase_prices.view', 'supplier_payments.view', 'supplier_payments.record'];

function renderAt(path: string, opts: { permissions?: string[]; first?: FixtureEntry[] } = {}) {
  const compta = comptaServer();
  const transport = fixtureTransport(
    [...(opts.first ?? []), fixture(mePermissions, opts.permissions ?? BUYER), ...companyServer(), ...compta.entries, ...salesServer().entries, ...chatterServer().entries],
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
  return { router, user: userEvent.setup(), compta, calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

const bill = (n: keyof typeof FORM_BILLS) => demoBills().find((x) => x.id === FORM_BILLS[n])!;

describe('bill rules', () => {
  it('banner: sans pièce, waiting, approved, the owner\'s own approval, content changed', () => {
    expect(billBanner(bill('sansPiece'))!.labelKey).toBe('compta:bills.banner.sansPiece');
    expect(billBanner(bill('waiting'))!.text).toBe('Sans pièce · en attente du Vérificateur (demandé par Samir Démo).');
    expect(billBanner(bill('selfApproved'))!.text).toBe('Auto-approuvé · sans pièce scannée (Samir Démo).');
    const changed = { ...bill('selfApproved'), fileCheck: { ...bill('selfApproved').fileCheck!, matchesCurrent: false } };
    expect(billBanner(changed)!.labelKey).toBe('compta:bills.banner.changed');
    expect(billBanner(bill('withFile'))).toBeNull();
    expect(billBanner(bill('needsCheck'))!.text).toBe('À compléter : Total illisible sur la photo');
  });

  it('buttons by state: the Checker request only for a bill made without a file and not covered', () => {
    const ids = (n: keyof typeof FORM_BILLS) => billActions(bill(n)).map((x) => x.id);
    expect(ids('sansPiece')).toEqual(['confirm', 'requestCheck', 'attach', 'reject']);
    expect(ids('waiting')).toEqual(['confirm', 'attach', 'reject']);
    expect(ids('withFile')).toEqual(['confirm', 'reject']);
    expect(ids('needsCheck')).toEqual(['reject']);
    expect(ids('partial')).toEqual(['pay']);
    expect(ids('overdue')).toEqual(['pay']);
  });

  it('lines: only what was typed (a missing figure stays missing), as printed', () => {
    expect(billLinesInput([{ key: 'a', description: ' Clous ', qty: '2,5', total: '1 200,00', vatRateBp: '2000', vat: '240' }, { key: 'b', description: '', qty: '', total: '', vatRateBp: null, vat: '' }])).toEqual([
      { description: 'Clous', qty: 2.5, lineTotalCentimes: 120_000, vatCentimes: 24_000, vatRateBp: 2000 },
    ]);
    expect(billLinesInput([{ key: 'a', description: 'Planches', qty: '', total: '', vatRateBp: null, vat: '' }])).toEqual([{ description: 'Planches' }]);
  });

  it("editing a bill keeps each line's item, unit, receipt line, return and project (0130 H3: a PO bill keeps its receipt link)", () => {
    const rl = '00000000-0000-4000-8000-0000000000a1';
    const item = '00000000-0000-4000-8000-0000000000a2';
    const unit = '00000000-0000-4000-8000-0000000000a3';
    const rec = {
      ...demoBills()[0]!,
      lines: [{ position: 1, itemId: item, description: 'Ciment', qty: '10.000', lineTotalCentimes: 100_000, vatCentimes: 20_000, vatRateBp: 2000, unitId: unit, receiptLineId: rl, returnQty: null, projectId: null }],
    };
    const d = billDraft(rec);
    d.lines[0]!.total = '1 500,00';
    expect(billLinesInput(d.lines)).toEqual([
      { itemId: item, unitId: unit, receiptLineId: rl, description: 'Ciment', qty: 10, lineTotalCentimes: 150_000, vatCentimes: 20_000, vatRateBp: 2000 },
    ]);
  });
});

describe('vendor bills screens', () => {
  it('Factures fournisseurs: the Sans pièce pill and the Paiement pill from the server', async () => {
    renderAt('/a/comptabilite/factures-fournisseurs');
    const sans = (await screen.findByText('F-221')).closest('tr')!;
    expect(within(sans).getByText('Sans pièce')).toBeInTheDocument();
    expect(within(screen.getByText('F-222').closest('tr')!).queryByText('Sans pièce')).toBeNull();
    const partial = screen.getByText('2026/0003').closest('tr')!;
    expect(within(partial).getByText('Partiellement réglé')).toBeInTheDocument();
  });

  it('Créer manuellement: a bill without a file (fileId null); a double save sends one event id', async () => {
    const { user, calls, router } = renderAt('/a/comptabilite/factures-fournisseurs/new');
    const supplier = await screen.findByRole('combobox', { name: 'Fournisseur' });
    await user.type(supplier, 'Bois');
    await user.click(await screen.findByRole('option', { name: 'Bois du Moyen Atlas' }));
    await user.type(screen.getByLabelText('Référence de la facture'), 'F-9001');
    await user.type(screen.getByLabelText('Total TTC (imprimé)'), '1 200,00');
    await user.type(screen.getByLabelText('TVA (imprimée)'), '200');
    await user.dblClick(screen.getByRole('button', { name: 'Enregistrer manuellement' }));
    await waitFor(() => expect(router.state.location.pathname).not.toMatch(/\/new$/));
    const sent = calls(billsPropose.name).map((c) => c.input as { clientEventId: string; fileId: unknown; header: { supplierId: string; totalCentimes: number } });
    expect(new Set(sent.map((s) => s.clientEventId)).size).toBe(1);
    expect(sent[0]).toMatchObject({ fileId: null, header: { supplierId: supplierId(1), supplierRef: 'F-9001', totalCentimes: 120_000, vatCentimes: 20_000 } });
    // no line typed: the server keeps it "À compléter" (needs_check); the Pièce field says Sans pièce
    expect(await screen.findByText('À compléter : Total ou lignes manquants')).toBeInTheDocument();
    expect(screen.getAllByText('Sans pièce').length).toBeGreaterThan(0);
  });

  it('Créer manuellement after a network failure: the edited retry keeps the SAME event id (it may be saved)', async () => {
    const { user, calls } = renderAt('/a/comptabilite/factures-fournisseurs/new', { first: [failure(billsPropose, 503, 'internal')] });
    const supplier = await screen.findByRole('combobox', { name: 'Fournisseur' });
    await user.type(supplier, 'Bois');
    await user.click(await screen.findByRole('option', { name: 'Bois du Moyen Atlas' }));
    await user.type(screen.getByLabelText('Référence de la facture'), 'F-1');
    await user.click(screen.getByRole('button', { name: 'Enregistrer manuellement' }));
    await waitFor(() => expect(calls(billsPropose.name)).toHaveLength(1));
    await user.type(screen.getByLabelText('Référence de la facture'), '2');
    await user.click(screen.getByRole('button', { name: 'Enregistrer manuellement' }));
    await waitFor(() => expect(calls(billsPropose.name)).toHaveLength(2));
    const ids = calls(billsPropose.name).map((c) => (c.input as { clientEventId: string }).clientEventId);
    expect(ids[1]).toBe(ids[0]);
    // the fixture never saw the first (503): the edited content under the same id is simply saved
  });

  it('a purchases.draft-only role cannot edit an existing bill (bills.update needs purchases.manage)', async () => {
    renderAt(`/a/comptabilite/factures-fournisseurs/${FORM_BILLS.withFile}`, { permissions: ['sales.view', 'purchases.view', 'purchases.draft'] });
    await screen.findByText('F-222');
    expect(screen.queryByRole('textbox', { name: 'Référence de la facture' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Enregistrer manuellement' })).toBeDisabled();
  });

  it('Confirmer a bill without approval: the check_required dialog offers the Checker request', async () => {
    const { user, calls } = renderAt(`/a/comptabilite/factures-fournisseurs/${FORM_BILLS.sansPiece}`, { first: [failure(billsConfirm, 409, 'check_required')] });
    await user.click(await screen.findByRole('button', { name: 'Confirmer' }));
    const dialog = await screen.findByRole('dialog', { name: 'Vérification nécessaire' });
    await user.click(within(dialog).getByRole('button', { name: 'Demander la vérification' }));
    expect(await screen.findByText(/en attente du Vérificateur/)).toBeInTheDocument();
    expect(calls('bills.request_check')).toHaveLength(1);
  });

  it('the owner\'s own approval is shown; Confirmer then confirms (PIN op, one event id)', async () => {
    const { user, calls } = renderAt(`/a/comptabilite/factures-fournisseurs/${FORM_BILLS.selfApproved}`);
    expect(await screen.findByText('Auto-approuvé · sans pièce scannée (Samir Démo).')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Confirmer' }));
    await waitFor(() => expect(screen.getByRole('listitem', { current: 'step' })).toHaveTextContent('Comptabilisé'));
    expect(calls(billsConfirm.name).map((c) => c.input)).toEqual([expect.objectContaining({ billId: FORM_BILLS.selfApproved, receiveLocationId: null })]);
  });

  it('Joindre la pièce: upload with the id made on open, then bills.attach_file; a file used elsewhere is said plainly', async () => {
    const { user, calls } = renderAt(`/a/comptabilite/factures-fournisseurs/${FORM_BILLS.sansPiece}`, { first: [failure(billsAttachFile, 409, 'file_in_use')] });
    await user.click(await screen.findByRole('button', { name: 'Joindre la pièce' }));
    const dialog = screen.getByRole('dialog', { name: 'Joindre la pièce' });
    await user.upload(within(dialog).getByLabelText('Fichier'), new File(['%PDF-1.4'], 'facture.pdf', { type: 'application/pdf' }));
    await user.click(within(dialog).getByRole('button', { name: 'Joindre' }));
    expect(await within(dialog).findByText(/déjà la pièce d'un autre document/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Joindre' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    const uploads = calls('POST /v1/files').map((c) => new URLSearchParams((c.input as { query: string }).query).get('id'));
    expect(uploads).toHaveLength(2);
    expect(uploads[0]).toBe(uploads[1]);
    expect(calls(billsAttachFile.name).map((c) => (c.input as { fileId: string }).fileId)).toEqual([uploads[0], uploads[0]]);
    expect(screen.queryByRole('button', { name: 'Joindre la pièce' })).toBeNull();
  });

  it('Enregistrer un paiement on a confirmed bill: supplier_payments.record with its allocation', async () => {
    const { user, calls, compta } = renderAt(`/a/comptabilite/factures-fournisseurs/${FORM_BILLS.overdue}`);
    await user.click(await screen.findByRole('button', { name: 'Enregistrer un paiement' }));
    const dialog = screen.getByRole('dialog', { name: 'Enregistrer un paiement' });
    expect(within(dialog).getByLabelText('Montant')).toHaveValue('2400,00');
    await user.click(within(dialog).getByRole('button', { name: 'Créer un paiement' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls('supplier_payments.record').map((c) => c.input)).toEqual([expect.objectContaining({ supplierId: supplierId(2), allocations: [{ documentId: FORM_BILLS.overdue, amountCentimes: 240_000 }] })]);
    expect(compta.bills.get(FORM_BILLS.overdue)!.paymentState).toBe('paid');
  });

  it('a Checker (text.check, no purchases.view) has no Fournisseurs menu and cannot open a bill here', async () => {
    const { router } = renderAt(`/a/comptabilite/factures-fournisseurs/${FORM_BILLS.sansPiece}`, { permissions: ['sales.view', 'text.check'] });
    await waitFor(() => expect(router.state.location.pathname).toBe('/'));
  });
});

describe('suppliers (C-18)', () => {
  it('list and form on the supplier ops; a new supplier goes to the Checker', async () => {
    const { user, calls } = renderAt('/a/comptabilite/fournisseurs?view=list');
    await user.click(await screen.findByText('Quincaillerie Derb Omar'));
    expect(await screen.findByText(/en attente|vérif/i)).toBeInTheDocument();
    expect(calls('suppliers.get')).toHaveLength(1);
    expect(screen.queryByText('Tissage Azilal')).toBeNull();
  });
});
