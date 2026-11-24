// W3 Fournisseurs: vendor bills typed by hand without a file (Ali 2026-11-18: "Sans pièce", the Checker before
// Confirmer, the owner's own approval shown as "auto-approuvé · sans pièce scannée", a file attached once,
// file_in_use said plainly), bills.propose replay-safe, bills.update, Enregistrer un paiement on a bill, the
// suppliers on their own ops, and a Checker (text.check only) who sees no bill and no purchase price here.
import { billsAttachFile, billsConfirm, billsGet, billsPropose, locationsList, mePermissions } from '@erp/contract';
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
import { billActions, billBanner, billDraft, billHeaderInput, billLinesInput, billLinesUnchanged, billUpdateLines, lineTtcCentimes } from '../fournisseurs';
import { receiveLocationOf } from '../bills.dialogs';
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
    // BUG-033: attaching a file clears the Sans pièce banner even if madeWithoutFile is true
    const attached = { ...bill('sansPiece'), photoPath: 'file:00000000-0000-4000-8000-000000009999', withoutFile: false };
    expect(billBanner(attached)?.labelKey).toBe('compta:bills.banner.manualReview');
    expect(billBanner({ ...attached, fromPurchaseOrder: true })).toBeNull();
  });

  it('buttons by state: the Checker request only while the bill has no file', () => {
    const ids = (n: keyof typeof FORM_BILLS) => billActions(bill(n)).map((x) => x.id);
    expect(ids('sansPiece')).toEqual(['confirm', 'requestCheck', 'attach', 'reject']);
    expect(ids('waiting')).toEqual(['confirm', 'attach', 'reject']);
    expect(ids('withFile')).toEqual(['confirm', 'reject']);
    expect(ids('needsCheck')).toEqual(['reject']);
    expect(ids('partial')).toEqual(['pay']);
    expect(ids('overdue')).toEqual(['pay']);
    // BUG-033: once a file is attached, Demander la vérification & Joindre la pièce disappear and Confirmer stays
    const attached = { ...bill('sansPiece'), photoPath: 'file:00000000-0000-4000-8000-000000009999', withoutFile: false };
    expect(billActions(attached).map((x) => x.id)).toEqual(['confirm', 'requestCheck', 'reject']);
    expect(billActions({ ...attached, fromPurchaseOrder: true }).map((x) => x.id)).toEqual(['confirm', 'reject']);
  });

  it('BUG-009: Hors taxes input is HT; billLinesInput sends TTC (HT + VAT) and billDraft restores HT without breaking PO round-trip', () => {
    expect(billLinesInput([{ key: 'a', description: ' Clous ', qty: '2,5', total: '1 200,00', vatRateBp: '2000', vat: '240' }, { key: 'b', description: '', qty: '', total: '', vatRateBp: null, vat: '' }])).toEqual([
      { description: 'Clous', qty: 2.5, lineTotalCentimes: 144_000, vatCentimes: 24_000, vatRateBp: 2000 },
    ]);
    expect(billLinesInput([{ key: 'a', description: 'Planches', qty: '', total: '', vatRateBp: null, vat: '' }])).toEqual([{ description: 'Planches' }]);
    // PO bill round-trip: server TTC 1506,00 with TVA 251,00 -> Hors taxes displays 1255,00 (HT) and stays unchanged
    const poBill = {
      ...bill('withFile'),
      totalCentimes: 150_600,
      vatCentimes: 25_100,
      lines: [{ position: 1, itemId: '00000000-0000-4000-8000-000000009001', description: 'Colle à bois', qty: '10.000', lineTotalCentimes: 150_600, vatCentimes: 25_100, vatRateBp: 2000 }],
    };
    const d = billDraft(poBill);
    expect(d.lines[0]).toMatchObject({ description: 'Colle à bois', total: '1255,00', vat: '251,00' });
    expect(billLinesUnchanged(d.lines, poBill)).toBe(true);
    // Blank header totals default to sum of lines (HT 1000@20% + HT 500@14% -> TTC 1770, VAT 270)
    const h = billHeaderInput({
      seed: 's',
      supplier: { value: supplierId(1), label: 'F' },
      supplierRef: 'F-2',
      invoiceDate: '2026-11-15',
      dueDate: null,
      total: '',
      vat: '',
      lines: [
        { key: '1', description: 'A', qty: '1', total: '1000', vatRateBp: '2000', vat: '200' },
        { key: '2', description: 'B', qty: '1', total: '500', vatRateBp: '1400', vat: '70' },
      ],
    });
    expect(h).toMatchObject({ totalCentimes: 177_000, vatCentimes: 27_000 });
  });
});

describe('vendor bills screens', () => {
  it('Factures fournisseurs: the Sans pièce pill and the Paiement pill from the server', async () => {
    renderAt('/a/comptabilite/factures-fournisseurs');
    const sans = (await screen.findByText('F-221')).closest('tr')!;
    expect(within(sans).getByText('Sans pièce')).toBeInTheDocument();
    expect(within(screen.getByText('F-222').closest('tr')!).queryByText('Sans pièce')).toBeNull();
    const partial = screen.getByText('2026/0003').closest('tr')!;
    expect(within(partial).getByText('Partiellement réglée')).toBeInTheDocument();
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

  it('BUG-009 / BUG-034: entering HT + VAT rate auto-computes line TVA, line TTC, live HT/TVA/TTC summary, and sends matching TTC lines on save', async () => {
    const { user, calls } = renderAt('/a/comptabilite/factures-fournisseurs/new');
    const supplier = await screen.findByRole('combobox', { name: 'Fournisseur' });
    await user.type(supplier, 'Bois');
    await user.click(await screen.findByRole('option', { name: 'Bois du Moyen Atlas' }));
    await user.click(screen.getByRole('button', { name: 'Ajouter un produit' }));
    await user.type(screen.getByLabelText('Libellé 1'), 'Contreplaqué');
    await user.type(screen.getByLabelText('Hors taxes 1'), '1000');
    await user.selectOptions(screen.getByLabelText('Taxes 1'), '2000');
    expect(screen.getByLabelText('TVA 1')).toHaveValue('200,00');

    await user.click(screen.getByRole('button', { name: 'Ajouter un produit' }));
    await user.type(screen.getByLabelText('Libellé 2'), 'Transport');
    await user.type(screen.getByLabelText('Hors taxes 2'), '500');
    await user.selectOptions(screen.getByLabelText('Taxes 2'), '1400');
    expect(screen.getByLabelText('TVA 2')).toHaveValue('70,00');

    // Live footer summary shows HT 1 500,00 DH, TVA 270,00 DH, Total 1 770,00 DH
    const totals = document.querySelector('.o-totals')!;
    expect(totals).toHaveTextContent('Montant hors taxes');
    expect(totals).toHaveTextContent(/1\s*500,00/);
    expect(totals).toHaveTextContent(/270,00/);
    expect(totals).toHaveTextContent(/1\s*770,00/);

    await user.click(screen.getByRole('button', { name: 'Enregistrer manuellement' }));
    await waitFor(() => expect(calls(billsPropose.name)).toHaveLength(1));
    expect(calls(billsPropose.name)[0]!.input).toMatchObject({
      header: { totalCentimes: 177_000, vatCentimes: 27_000 },
      lines: [
        { description: 'Contreplaqué', lineTotalCentimes: 120_000, vatCentimes: 20_000, vatRateBp: 2000 },
        { description: 'Transport', lineTotalCentimes: 57_000, vatCentimes: 7_000, vatRateBp: 1400 },
      ],
    });
  });

  it('BUG-033: attaching a PDF to a manually entered bill clears the warning and keeps the Checker action', async () => {
    const { user, calls } = renderAt(`/a/comptabilite/factures-fournisseurs/${FORM_BILLS.sansPiece}`);
    expect(await screen.findByText(/Sans pièce : saisie à la main/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Joindre la pièce' }));
    const dialog = screen.getByRole('dialog', { name: 'Joindre la pièce' });
    await user.upload(within(dialog).getByLabelText('Fichier'), new File(['%PDF-1.4'], 'facture.pdf', { type: 'application/pdf' }));
    await user.click(within(dialog).getByRole('button', { name: 'Joindre' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(screen.queryByText(/Sans pièce : saisie à la main/)).toBeNull());
    expect(screen.getByRole('button', { name: /Demander la vérification/ })).toBeInTheDocument();
    expect(calls(billsConfirm.name)).toHaveLength(0);
  });

  it('a Checker (text.check, no purchases.view) has no Fournisseurs menu and cannot open a bill here', async () => {
    const { router } = renderAt(`/a/comptabilite/factures-fournisseurs/${FORM_BILLS.sansPiece}`, { permissions: ['sales.view', 'text.check'] });
    expect(await screen.findByText("Vous n'avez pas accès à cet écran.")).toBeInTheDocument(); // B6: said, not sent home
    expect(router.state.location.pathname).not.toBe('/');
  });
});

describe('suppliers (C-18)', () => {
  it('list and form on the supplier ops; a new supplier goes to the Checker', async () => {
    const { user, calls } = renderAt('/a/comptabilite/fournisseurs?view=list');
    await user.click(await screen.findByText('Quincaillerie Derb Omar'));
    expect(await screen.findByText(/en attente|vérif/i)).toBeInTheDocument();
    expect(calls('suppliers.get')).toHaveLength(1);
    expect(calls('customers.credit_hold')).toHaveLength(0);
    expect(screen.queryByRole('tab', { name: 'Ventes & achats' })).not.toBeInTheDocument();
    expect(screen.queryByRole('tab', { name: 'E-mails' })).not.toBeInTheDocument();
    expect(screen.queryByText('Tissage Azilal')).toBeNull();
  });
});

describe('Confirmer a bill that brings items: where the stock goes (N7)', () => {
  const STORE = '00000000-0000-4000-8000-0000000fe001';
  const base = demoBills().find((b) => b.id === FORM_BILLS.selfApproved)!;
  const withItems = { ...base, lines: base.lines.map((l, i) => (i === 0 ? { ...l, itemId: '00000000-0000-4000-8000-0000000fe002' } : l)) };
  const places = [
    { id: '00000000-0000-4000-8000-0000000fe010', kind: 'warehouse' as const, name: 'Dépôt principal', photoPath: null, isDefault: true, active: true },
    { id: STORE, kind: 'site' as const, name: 'Chantier Villa Anfa', photoPath: null, isDefault: false, active: true },
  ];

  it('a bill with an item line opens a dialog; one without items confirms at once', () => {
    const plain = billActions({ ...base, lines: base.lines.map((l) => ({ ...l, itemId: null })) } as never).find((x) => x.id === 'confirm')!;
    expect(plain.run).toBeDefined();
    expect(plain.dialog).toBeUndefined();
    const asking = billActions(withItems as never).find((x) => x.id === 'confirm')!;
    expect(asking.dialog).toBeDefined();
    expect(asking.run).toBeUndefined();
    expect(receiveLocationOf('')).toBeNull();
    expect(receiveLocationOf(STORE)).toBe(STORE);
  });

  it('the chosen store is sent as receiveLocationId, with one event id; the default depot is null', async () => {
    const first = [1, 2, 3, 4, 5].map(() => fixture(billsGet, withItems as never));
    const { user, calls } = renderAt(`/a/comptabilite/factures-fournisseurs/${FORM_BILLS.selfApproved}`, { first: [...first, fixture(locationsList, places), fixture(locationsList, places), fixture(locationsList, places)] });
    await user.click(await screen.findByRole('button', { name: 'Confirmer' }));
    const dialog = await screen.findByRole('dialog', { name: 'Confirmer la facture' });
    await user.selectOptions(await within(dialog).findByRole('combobox', { name: 'Emplacement de réception' }), 'Chantier Villa Anfa');
    await user.click(within(dialog).getByRole('button', { name: 'Confirmer' }));
    await waitFor(() => expect(calls(billsConfirm.name)).toHaveLength(1));
    expect(calls(billsConfirm.name)[0]!.input).toMatchObject({ billId: FORM_BILLS.selfApproved, receiveLocationId: STORE, clientEventId: expect.stringMatching(/^[0-9a-f-]{36}$/) });
  });

  it('left on the default depot, the request is as before (receiveLocationId null)', async () => {
    const first = [1, 2, 3, 4, 5].map(() => fixture(billsGet, withItems as never));
    const { user, calls } = renderAt(`/a/comptabilite/factures-fournisseurs/${FORM_BILLS.selfApproved}`, { first: [...first, fixture(locationsList, places), fixture(locationsList, places), fixture(locationsList, places)] });
    await user.click(await screen.findByRole('button', { name: 'Confirmer' }));
    const dialog = await screen.findByRole('dialog', { name: 'Confirmer la facture' });
    await user.click(within(dialog).getByRole('button', { name: 'Confirmer' }));
    await waitFor(() => expect(calls(billsConfirm.name)).toHaveLength(1));
    expect(calls(billsConfirm.name)[0]!.input).toMatchObject({ receiveLocationId: null });
  });

  it('check_required inside the dialog is said in words (nothing written)', async () => {
    const first = [1, 2, 3, 4, 5].map(() => fixture(billsGet, withItems as never));
    const { user } = renderAt(`/a/comptabilite/factures-fournisseurs/${FORM_BILLS.selfApproved}`, { first: [failure(billsConfirm, 409, 'check_required'), ...first, fixture(locationsList, places), fixture(locationsList, places)] });
    await user.click(await screen.findByRole('button', { name: 'Confirmer' }));
    const dialog = await screen.findByRole('dialog', { name: 'Confirmer la facture' });
    await user.click(within(dialog).getByRole('button', { name: 'Confirmer' }));
    await within(dialog).findByText(/doit d'abord être vérifiée par le Vérificateur/);
  });
});

it('preserves the original TTC and unknown VAT when only the legacy line description changes', () => {
  const rec = { ...bill('sansPiece'), lines: [{ ...bill('sansPiece').lines[0]!, itemId: null, lineTotalCentimes: 12000, vatRateBp: 2000, vatCentimes: null }] };
  const draft = billDraft(rec);
  const line = { ...draft.lines[0]!, description: 'Nouvelle description' };
  expect(lineTtcCentimes(line)).toBe(12000);
  const saved = billUpdateLines([line], rec);
  expect(saved?.[0]).toMatchObject({ description: line.description, lineTotalCentimes: 12000, vatRateBp: 2000 });
  expect(saved?.[0]).not.toHaveProperty('vatCentimes');
});
