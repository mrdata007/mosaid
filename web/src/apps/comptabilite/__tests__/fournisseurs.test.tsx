// W3 Fournisseurs: vendor bills typed by hand without a file (Ali 2026-11-18: "Sans pièce", the Checker before
// Confirmer, the owner's own approval shown as "auto-approuvé · sans pièce scannée", a file attached once,
// file_in_use said plainly), bills.propose replay-safe, bills.update, Enregistrer un paiement on a bill, the
// suppliers on their own ops, and a Checker (text.check only) who sees no bill and no purchase price here.
import { billsAttachFile, billsConfirm, billsGet, billsPropose, billsUpdate, ledgerDocumentOptionSet, locationsList, mePermissions, paymentsWriteWarning, supplierPaymentsRecord, supplierPaymentsReleaseAllocation } from '@erp/contract';
import arCompta from '../../../i18n/ar/compta.json';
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
import { KanbanView } from '../../../views/kanban/KanbanView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { salesServer } from '../../ventes/fixtures';
import { billActions, billBanner, billDraft, checkReasonText, billHeaderInput, billLinesInput, billLinesUnchanged, billUpdateLines, FACTURES_FOURNISSEURS_LIST, lineTtcCentimes } from '../fournisseurs';
import { receiveLocationOf } from '../bills.dialogs';
import { art193Warns, billId, comptaServer, demoBills, demoTaxCertificate, fileUploadRoute, FORM_BILLS, supplierId, type DemoBill } from '../fixtures';
import { billNumber } from '../money';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  kanban: (p) => <KanbanView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};

const BUYER = ['sales.view', 'partners.view', 'partners.edit', 'purchases.view', 'purchases.draft', 'purchases.manage', 'purchases.post', 'purchase_prices.view', 'supplier_payments.view', 'supplier_payments.record'];

function renderAt(path: string, opts: { permissions?: string[]; first?: FixtureEntry[]; overrides?: FixtureEntry[]; extraBills?: DemoBill[] } = {}) {
  const compta = comptaServer({ extraBills: opts.extraBills });
  const transport = fixtureTransport(
    [...(opts.first ?? []), fixture(mePermissions, opts.permissions ?? BUYER), ...companyServer(), ...compta.entries, ...salesServer().entries, ...chatterServer().entries]
      .filter((e) => !opts.overrides?.some((o) => o.op.name === e.op.name)).concat(opts.overrides ?? []),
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
  it('list: the reference is said once, and the invoice date keeps its label on a phone card', () => {
    const column = (id: string) => FACTURES_FOURNISSEURS_LIST.columns.find((c) => c.id === id)!;
    const row = { kind: 'invoice', status: 'rejected', number: null, year: null, supplierRef: 'F-229', openingRef: null };
    const reference = (r: object) => column('reference').value(r as never);
    expect(reference(row)).toBeNull();
    expect(reference({ ...row, status: 'proposed' })).toBe('F-229');
    expect(reference({ ...row, status: 'confirmed', number: 1, year: 2026 })).toBe('F-229');
    expect(column('invoiceDate').phoneLabel).toBe(true);
  });
  it('banner: sans pièce, waiting, approved, the owner\'s own approval, content changed', () => {
    expect(billBanner(bill('sansPiece'))!.labelKey).toBe('compta:bills.banner.sansPiece');
    expect(billBanner(bill('waiting'))!.text).toBe('Sans pièce · en attente du Vérificateur (demandé par Samir Démo).');
    expect(billBanner(bill('selfApproved'))!.text).toBe('Auto-approuvée · sans pièce scannée (Samir Démo).');
    const changed = { ...bill('selfApproved'), fileCheck: { ...bill('selfApproved').fileCheck!, matchesCurrent: false } };
    expect(billBanner(changed)!.labelKey).toBe('compta:bills.banner.changed');
    expect(billBanner(bill('withFile'))).toBeNull();
    // BTP-011 / EPI-010: the database's reason code in words, never the raw code
    expect(billBanner(bill('needsCheck'))!.text).toBe('À compléter : le total TTC ou la TVA saisis ne correspondent pas à la somme des lignes');
    expect(billBanner({ ...bill('needsCheck'), checkReason: 'invalid_date' })!.text).toBe('À compléter : la date de la facture manque (ou elle est dans le futur)');
    expect(billBanner({ ...bill('needsCheck'), checkReason: 'something_new' })!.text).toBe('À compléter : une information est à vérifier');
    expect(checkReasonText('no_reference')).toBe('le numéro de la facture du fournisseur manque');
    // BUG-033: attaching a file clears the Sans pièce banner even if madeWithoutFile is true
    const attached = { ...bill('sansPiece'), photoPath: 'file:00000000-0000-4000-8000-000000009999', withoutFile: false };
    expect(billBanner(attached)?.labelKey).toBe('compta:bills.banner.manualReview');
    expect(billBanner({ ...attached, fromPurchaseOrder: true })).toBeNull();
  });

  it('keeps the Checker request on a manual bill when its PDF is attached later', () => {
    const ids = (n: keyof typeof FORM_BILLS) => billActions(bill(n)).map((x) => x.id);
    expect(ids('sansPiece')).toEqual(['requestCheck', 'confirm', 'attach', 'reject']);
    expect(ids('waiting')).toEqual(['confirm', 'attach', 'reject']);
    expect(ids('withFile')).toEqual(['confirm', 'reject']);
    expect(ids('needsCheck')).toEqual(['reject']);
    expect(ids('partial')).toEqual(['pay']);
    expect(ids('overdue')).toEqual(['pay']);
    // After attachment the manual bill still needs approval. A bill from a purchase order can be confirmed.
    const attached = { ...bill('sansPiece'), photoPath: 'file:00000000-0000-4000-8000-000000009999', withoutFile: false };
    expect(billActions(attached).map((x) => x.id)).toEqual(['requestCheck', 'confirm', 'reject']);
    // C34: the request is the big button while the check is still to be asked, not Confirmer
    expect(billActions(attached).filter((x) => x.primary).map((x) => x.id)).toEqual(['requestCheck']);
    expect(billActions({ ...attached, fromPurchaseOrder: true }).map((x) => x.id)).toEqual(['confirm', 'reject']);
  });

  it('L3: a draft credit note offers "Retours fournisseur liés"; a confirmed one or an invoice does not', () => {
    const draft = { ...bill('withFile'), kind: 'credit_note' as const };
    expect(billActions(draft).map((x) => x.id)).toContain('linkSupplierReturn');
    expect(billActions(bill('withFile')).map((x) => x.id)).not.toContain('linkSupplierReturn');
    expect(billActions({ ...bill('partial'), kind: 'credit_note' as const }).map((x) => x.id)).not.toContain('linkSupplierReturn');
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
  it('C30: supplier cards draw initials, and only a card with a number has a call button', async () => {
    renderAt('/a/comptabilite/fournisseurs?view=kanban');
    const calls = await screen.findAllByRole('link', { name: /^Appeler / });
    expect(calls.length).toBeGreaterThan(0);
    expect(calls[0]!.getAttribute('href')).toMatch(/^tel:\+?\d+$/);
    // H7: the one supplier card of every app (Contacts' card)
    expect(document.querySelectorAll('.o-directory-avatar').length).toBeGreaterThan(calls.length);
  });

  it('Factures fournisseurs: the Sans pièce pill and the Paiement pill from the server', async () => {
    renderAt('/a/comptabilite/factures-fournisseurs');
    const sans = (await screen.findByText('F-221')).closest('tr')!;
    expect(within(sans).getByText('Sans pièce')).toBeInTheDocument();
    expect(within(screen.getByText('F-222').closest('tr')!).queryByText('Sans pièce')).toBeNull();
    const partial = screen.getByText('2026/0003').closest('tr')!;
    expect(within(partial).getByText('Partiellement réglée')).toBeInTheDocument();
  });

  it('Factures fournisseurs asks for the opening balances apart (bills.list withOpening: true, #668)', async () => {
    const { calls } = renderAt('/a/comptabilite/factures-fournisseurs');
    await screen.findByText('F-221');
    expect(calls('bills.list').length).toBeGreaterThan(0);
    expect(calls('bills.list').every((c) => (c.input as { withOpening?: boolean }).withOpening === true)).toBe(true);
  });

  it('the footer sums only the CONFIRMED bills and is labelled so (FR "Total confirmé", AR "مجموع المؤكَّد")', async () => {
    renderAt('/a/comptabilite/factures-fournisseurs');
    await screen.findByText('F-221');
    const foot = document.querySelector('tfoot')!;
    expect(foot).toHaveTextContent('Total confirmé');
    try {
      await setLanguage('ar');
      await waitFor(() => expect(document.querySelector('tfoot')).toHaveTextContent('مجموع المؤكَّد'));
    } finally {
      await setLanguage('fr');
    }
  });

  it('Créer manuellement: a bill without a file (fileId null); a double save sends one event id', async () => {
    const { user, calls, router } = renderAt('/a/comptabilite/factures-fournisseurs/new');
    const supplier = await screen.findByRole('combobox', { name: 'Fournisseur' });
    await user.type(supplier, 'Bois');
    await user.click(await screen.findByRole('option', { name: 'Bois du Moyen Atlas' }));
    await user.type(screen.getByLabelText('Référence de la facture'), 'F-9001');
    await user.type(screen.getByLabelText('Total TTC (imprimé)'), '1 200,00');
    await user.type(screen.getByLabelText('TVA (imprimée)'), '200');
    await user.dblClick(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(router.state.location.pathname).not.toMatch(/\/new$/));
    const sent = calls(billsPropose.name).map((c) => c.input as { clientEventId: string; fileId: unknown; header: { supplierId: string; totalCentimes: number } });
    expect(new Set(sent.map((s) => s.clientEventId)).size).toBe(1);
    expect(sent[0]).toMatchObject({ fileId: null, header: { supplierId: supplierId(1), supplierRef: 'F-9001', totalCentimes: 120_000, vatCentimes: 20_000 } });
    // no line typed: the server keeps it "À compléter" (needs_check); the Pièce field says Sans pièce
    expect(await screen.findByText('À compléter : le total TTC ou la TVA saisis ne correspondent pas à la somme des lignes')).toBeInTheDocument();
    expect(screen.getAllByText('Sans pièce').length).toBeGreaterThan(0);
  });

  it('Créer manuellement after a network failure: the edited retry keeps the SAME event id (it may be saved)', async () => {
    const { user, calls } = renderAt('/a/comptabilite/factures-fournisseurs/new', { first: [failure(billsPropose, 503, 'internal')] });
    const supplier = await screen.findByRole('combobox', { name: 'Fournisseur' });
    await user.type(supplier, 'Bois');
    await user.click(await screen.findByRole('option', { name: 'Bois du Moyen Atlas' }));
    await user.type(screen.getByLabelText('Référence de la facture'), 'F-1');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls(billsPropose.name)).toHaveLength(1));
    await user.type(screen.getByLabelText('Référence de la facture'), '2');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls(billsPropose.name)).toHaveLength(2));
    const ids = calls(billsPropose.name).map((c) => (c.input as { clientEventId: string }).clientEventId);
    expect(ids[1]).toBe(ids[0]);
    // the fixture never saw the first (503): the edited content under the same id is simply saved
  });

  // Live test 2026-12-22: a bill typed 31/11/2026, due 30/02/2027, was stored with the date typed before (15/12/2026)
  // and no due date. The date decides the VAT month.
  it('Créer manuellement with mistyped dates: nothing is saved, the cursor goes to each in turn; corrected, those dates are sent', async () => {
    const { user, calls } = renderAt('/a/comptabilite/factures-fournisseurs/new');
    const supplier = await screen.findByRole('combobox', { name: 'Fournisseur' });
    await user.type(supplier, 'Bois');
    await user.click(await screen.findByRole('option', { name: 'Bois du Moyen Atlas' }));
    const day = screen.getByRole('textbox', { name: 'Date de facturation' });
    const due = screen.getByRole('textbox', { name: "Date d'échéance" });
    const type = async (box: HTMLElement, text: string) => {
      await user.clear(box);
      await user.type(box, text);
    };
    await type(day, '15/12/2026');
    await user.tab(); // the box is left: this date is taken
    await type(day, '31/11/2026');
    await type(due, '30/02/2027');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(calls(billsPropose.name).map((c) => c.input)).toEqual([]);
    expect(day).toHaveFocus();
    expect(day).toHaveValue('31/11/2026');
    expect(due).toHaveValue('30/02/2027');
    expect(screen.getAllByText('Date invalide (jj/mm/aaaa)')).toHaveLength(2);
    await type(day, '30/11/2026');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    expect(due).toHaveFocus();
    expect(calls(billsPropose.name)).toHaveLength(0);
    await type(due, '28/02/2027');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls(billsPropose.name)).toHaveLength(1));
    expect(calls(billsPropose.name)[0]!.input).toMatchObject({ header: { invoiceDate: '2026-11-30', dueDate: '2027-02-28' } });
  });

  it.each(['Confirmer', 'Demander la vérification'])('a mistyped date holds "%s" back too: the bill never goes on with the date before it', async (button) => {
    const { user, calls } = renderAt(`/a/comptabilite/factures-fournisseurs/${FORM_BILLS.sansPiece}`);
    const day = await screen.findByRole('textbox', { name: 'Date de facturation' });
    await user.clear(day);
    await user.type(day, '31/11/2026');
    await user.click(screen.getByRole('button', { name: button }));
    expect(day).toHaveFocus();
    expect(day).toHaveValue('31/11/2026');
    for (const op of ['bills.update', 'bills.request_check', billsConfirm.name]) expect(calls(op)).toHaveLength(0);
  });

  it('a purchases.draft-only role cannot edit an existing bill (bills.update needs purchases.manage)', async () => {
    renderAt(`/a/comptabilite/factures-fournisseurs/${FORM_BILLS.withFile}`, { permissions: ['sales.view', 'purchases.view', 'purchases.draft'] });
    await screen.findByText('F-222');
    expect(screen.queryByRole('textbox', { name: 'Référence de la facture' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Enregistrer' })).toBeDisabled();
  });

  it('Confirmer a bill without approval: the check_required dialog offers the Checker request', async () => {
    const { user, calls } = renderAt(`/a/comptabilite/factures-fournisseurs/${FORM_BILLS.sansPiece}`, { first: [failure(billsConfirm, 409, 'check_required')] });
    await user.click(await screen.findByRole('button', { name: 'Confirmer' }));
    const dialog = await screen.findByRole('dialog', { name: 'Vérification nécessaire' });
    await user.click(within(dialog).getByRole('button', { name: 'Demander la vérification' }));
    expect(await screen.findByText(/en attente du Vérificateur/)).toBeInTheDocument();
    expect(calls('bills.request_check')).toHaveLength(1);
  });

  // G10 (Ali's live test 2026-11-30): a bill without its invoice date went to the Checker and was approved, then
  // was blocked only at posting. Now the date field says it is needed and the request is refused in words.
  it('no invoice date: the date field says it is needed; Demander la vérification is refused in words, no check', async () => {
    const { user, calls } = renderAt(`/a/comptabilite/factures-fournisseurs/${FORM_BILLS.sansPiece}`);
    const date = await screen.findByRole('textbox', { name: 'Date de facturation' });
    const field = date.closest('.o-field') as HTMLElement;
    expect(within(field).queryByText('Obligatoire pour demander la vérification et pour confirmer.')).toBeNull();
    await user.clear(date);
    await user.tab();
    expect(within(field).getByText('Obligatoire pour demander la vérification et pour confirmer.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Demander la vérification' }));
    expect(await screen.findByText('Pas fait : corrigez la date de facturation.')).toBeInTheDocument();
    expect((calls('bills.update')[0]!.input as { header: { invoiceDate?: string | null } }).header.invoiceDate).toBeNull();
    expect(calls('bills.request_check')).toHaveLength(1);
    expect(screen.queryByText(/en attente du Vérificateur/)).toBeNull();
    expect(screen.queryByText('Une erreur est survenue. Réessayez.')).toBeNull();
  });

  it('the owner\'s own approval is shown; Confirmer then confirms (PIN op, one event id)', async () => {
    const { user, calls } = renderAt(`/a/comptabilite/factures-fournisseurs/${FORM_BILLS.selfApproved}`);
    expect(await screen.findByText('Auto-approuvée · sans pièce scannée (Samir Démo).')).toBeInTheDocument();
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
    expect(within(dialog).getByLabelText('Montant (DH)')).toHaveValue('2400,00');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer le paiement' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls('supplier_payments.record').map((c) => c.input)).toEqual([expect.objectContaining({ supplierId: supplierId(2), allocations: [{ documentId: FORM_BILLS.overdue, amountCentimes: 240_000 }] })]);
    expect(compta.bills.get(FORM_BILLS.overdue)!.paymentState).toBe('paid');
  });

  it('Espèces is offered on a supplier payment even without cash.view or a till; the server picks the till (no register sent)', async () => {
    const { user, calls } = renderAt(`/a/comptabilite/factures-fournisseurs/${FORM_BILLS.overdue}`);
    await user.click(await screen.findByRole('button', { name: 'Enregistrer un paiement' }));
    const dialog = screen.getByRole('dialog', { name: 'Enregistrer un paiement' });
    const method = within(dialog).getByLabelText('Mode de paiement');
    expect(within(method).getByRole('option', { name: 'Espèces' })).toBeInTheDocument();
    await user.selectOptions(method, 'cash');
    expect(within(dialog).getByText(/caisse par défaut ou la seule caisse active/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer le paiement' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(calls('supplier_payments.record').map((c) => c.input)).toEqual([expect.objectContaining({ method: 'cash', cashRegisterId: null, supplierId: supplierId(2) })]);
  });

  it('Espèces with several tills and none designated: the server refusal is said in plain French', async () => {
    const { user } = renderAt(`/a/comptabilite/factures-fournisseurs/${FORM_BILLS.overdue}`, {
      first: [{ op: supplierPaymentsRecord, answer: () => ({ status: 409, body: { code: 'cash_default_required' } }) }],
    });
    await user.click(await screen.findByRole('button', { name: 'Enregistrer un paiement' }));
    const dialog = screen.getByRole('dialog', { name: 'Enregistrer un paiement' });
    await user.selectOptions(within(dialog).getByLabelText('Mode de paiement'), 'cash');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer le paiement' }));
    expect(await within(dialog).findByText(/Plusieurs caisses sont actives/)).toBeInTheDocument();
  });

  it('a supplier payment dated in a closed month says so (not "Réponse inattendue"), without "Réessayer"', async () => {
    const { user } = renderAt(`/a/comptabilite/factures-fournisseurs/${FORM_BILLS.overdue}`, { first: [failure(supplierPaymentsRecord, 409, 'period_locked')] });
    await user.click(await screen.findByRole('button', { name: 'Enregistrer un paiement' }));
    const dialog = screen.getByRole('dialog', { name: 'Enregistrer un paiement' });
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer le paiement' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(/Ce mois est verrouillé : choisissez une date dans un mois ouvert/);
    expect(within(dialog).queryByRole('button', { name: 'Réessayer' })).toBeNull();
    expect(arCompta.money.refusal.period_locked).toBe(arCompta.ledgerErrors.period_locked);
    expect(arCompta.money.refusal.year_closed).toBe(arCompta.ledgerErrors.year_closed);
  });

  it('a mistyped date stops a supplier payment too; corrected, it is recorded with that date', async () => {
    const { user, calls } = renderAt(`/a/comptabilite/factures-fournisseurs/${FORM_BILLS.overdue}`);
    await user.click(await screen.findByRole('button', { name: 'Enregistrer un paiement' }));
    const dialog = screen.getByRole('dialog', { name: 'Enregistrer un paiement' });
    const day = within(dialog).getByRole('textbox', { name: 'Date de paiement' });
    await user.clear(day);
    await user.type(day, '31/11/2026');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer le paiement' }));
    expect(calls(supplierPaymentsRecord.name).map((c) => c.input)).toEqual([]);
    expect(day).toHaveFocus();
    await user.clear(day);
    await user.type(day, '30/11/2026');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer le paiement' }));
    await waitFor(() => expect(calls(supplierPaymentsRecord.name)).toHaveLength(1));
    expect(calls(supplierPaymentsRecord.name)[0]!.input).toMatchObject({ paidOn: '2026-11-30' });
  });

  it('Art. 193 (ledger off): the payment is recorded and the dialog stays open on the warning until Fermer', async () => {
    const { user } = renderAt(`/a/comptabilite/factures-fournisseurs/${FORM_BILLS.overdue}`, {
      first: [fixture(paymentsWriteWarning, { art193Warning: true })],
    });
    await user.click(await screen.findByRole('button', { name: 'Enregistrer un paiement' }));
    const dialog = screen.getByRole('dialog', { name: 'Enregistrer un paiement' });
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer le paiement' }));
    expect(await within(screen.getByRole('dialog')).findByRole('alert')).toHaveTextContent(/article 193 du CGI/);
    await user.click(within(screen.getByRole('dialog')).getAllByRole('button', { name: 'Fermer' }).at(-1)!);
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });

  it('keeps a committed cash payment open after a 503 and retries just its Art. 193 warning', async () => {
    let unavailable = true;
    const { user, compta, calls } = renderAt(`/a/comptabilite/factures-fournisseurs/${FORM_BILLS.overdue}`, {
      first: [{ op: paymentsWriteWarning, answer: () => unavailable
        ? { status: 503, body: { code: 'unavailable' } }
        : { status: 200, body: { data: { art193Warning: true } } } }],
      permissions: [...BUYER, 'cash.view'],
    });
    compta.bills.get(FORM_BILLS.overdue)!.totalCentimes = 2_400_000;
    await user.click(await screen.findByRole('button', { name: 'Enregistrer un paiement' }));
    const form = screen.getByRole('dialog');
    await user.selectOptions(within(form).getByLabelText('Mode de paiement'), 'cash');
    const till = await within(form).findByRole<HTMLOptionElement>('option', { name: 'Caisse atelier' });
    await user.click(within(form).getByText('Retenue de TVA ou justificatif espèces'));
    await user.type(within(form).getByLabelText(/TTC réglé/), '2400');
    await user.click(within(form).getByRole('button', { name: 'Enregistrer le paiement' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Opération enregistrée. La vérification');
    unavailable = false;
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Réessayer' }));
    expect(await screen.findByTestId('art193-warning')).toHaveTextContent(/article 193 du CGI/);
    const input = calls('supplier_payments.record')[0]!.input;
    expect(calls('supplier_payments.record')).toHaveLength(1);
    expect(input).toMatchObject({ cashRegisterId: till.value, allocations: [{ documentId: FORM_BILLS.overdue, fiscal: { grossCentimes: 240_000 } }] });
    const event = { clientEventId: (input as { clientEventId: string }).clientEventId };
    expect(calls('payments.write_warning').map(call => call.input)).toEqual([event, event]);
  });

  it('the certificate expiry of the fixture matches the database: six months, 90 days when issued from 2027 (1611)', () => {
    const expiry = (issued: string) => demoTaxCertificate(issued).taxCertificateExpiresOn;
    expect(expiry('2026-08-31')).toBe('2027-02-28');
    expect(expiry('2026-12-31')).toBe('2027-06-30');
    expect(expiry('2027-01-01')).toBe('2027-04-01');
    expect(expiry('2027-12-15')).toBe('2028-03-14');
  });

  it('Art. 193 in the fixture matches the database: an exception counts only when documented, RAW_AGRI not between traders', () => {
    const big = 2_400_000;
    expect(art193Warns('cash', big, undefined)).toBe(true);
    expect(art193Warns('cash', big, { cashException: 'RETURNED_CHECK' })).toBe(true); // no reference
    expect(art193Warns('cash', big, { cashException: 'RETURNED_CHECK', exceptionReference: ' ' })).toBe(true);
    expect(art193Warns('cash', big, { cashException: 'RETURNED_CHECK', exceptionReference: 'Ch-12' })).toBe(false);
    expect(art193Warns('cash', big, { cashException: 'DEPOT_BANCAIRE_JUSTIFIE', exceptionReference: 'Dép-3' })).toBe(false);
    expect(art193Warns('cash', big, { cashException: 'RAW_AGRI', exceptionReference: 'P-76', betweenTraders: true })).toBe(true);
    expect(art193Warns('cash', big, { cashException: 'RAW_AGRI', exceptionReference: 'P-76', betweenTraders: false })).toBe(false);
    expect(art193Warns('cash', 1_999_999, undefined)).toBe(false);
    expect(art193Warns('transfer', big, undefined)).toBe(false);
  });

  it('BUG-009 / BUG-034: entering HT + VAT rate auto-computes line TVA, line TTC, live HT/TVA/TTC summary, and sends matching TTC lines on save', async () => {
    const { user, calls } = renderAt('/a/comptabilite/factures-fournisseurs/new');
    const supplier = await screen.findByRole('combobox', { name: 'Fournisseur' });
    await user.type(supplier, 'Bois');
    await user.click(await screen.findByRole('option', { name: 'Bois du Moyen Atlas' }));
    await user.click(screen.getByRole('button', { name: 'Ajouter un produit' }));
    await user.type(screen.getByLabelText('Libellé 1'), 'Contreplaqué');
    await user.type(screen.getByLabelText('Hors taxes 1'), '1000');
    await user.selectOptions(screen.getByLabelText('Taux de TVA 1'), '2000');
    expect(screen.getByLabelText('TVA 1')).toHaveValue('200,00');

    await user.click(screen.getByRole('button', { name: 'Ajouter un produit' }));
    await user.type(screen.getByLabelText('Libellé 2'), 'Transport');
    await user.type(screen.getByLabelText('Hors taxes 2'), '500');
    await user.selectOptions(screen.getByLabelText('Taux de TVA 2'), '1400');
    expect(screen.getByLabelText('TVA 2')).toHaveValue('70,00');

    // Live footer summary shows HT 1 500,00 DH, TVA 270,00 DH, Total 1 770,00 DH
    const totals = document.querySelector('.o-totals')!;
    expect(totals).toHaveTextContent('Montant hors taxes');
    expect(totals).toHaveTextContent(/1\s*500,00/);
    expect(totals).toHaveTextContent(/270,00/);
    expect(totals).toHaveTextContent(/1\s*770,00/);

    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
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
    expect(await screen.findByText(/Sans pièce \(saisie à la main\)/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Joindre la pièce' }));
    const dialog = screen.getByRole('dialog', { name: 'Joindre la pièce' });
    await user.upload(within(dialog).getByLabelText('Fichier'), new File(['%PDF-1.4'], 'facture.pdf', { type: 'application/pdf' }));
    await user.click(within(dialog).getByRole('button', { name: 'Joindre' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(screen.queryByText(/Sans pièce \(saisie à la main\)/)).toBeNull());
    expect(screen.getByRole('button', { name: /Demander la vérification/ })).toBeInTheDocument();
    expect(calls(billsConfirm.name)).toHaveLength(0);
  });

  it('P1-18: Annuler le lettrage of a handed-over cheque is refused in words (issued_paper_managed), the bill stays paid', async () => {
    const { user, calls, compta } = renderAt(`/a/comptabilite/factures-fournisseurs/${FORM_BILLS.partial}`, { first: [failure(supplierPaymentsReleaseAllocation, 409, 'issued_paper_managed')] });
    await user.click(await screen.findByRole('button', { name: 'Actions' }));
    await user.click(screen.getByRole('menuitem', { name: 'Annuler le lettrage' }));
    const dialog = screen.getByRole('dialog', { name: 'Annuler le lettrage' });
    await user.click(within(dialog).getByRole('button', { name: 'Annuler le lettrage' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent("Ce chèque ou cette LCN a déjà été remis au fournisseur : rien n'a été modifié.");
    expect(calls(supplierPaymentsReleaseAllocation.name)).toHaveLength(1);
    expect(compta.bills.get(FORM_BILLS.partial)!.payments.every((p) => !p.released)).toBe(true);
    expect(arCompta.money.refusal.issued_paper_managed).toContain('وحدة الشيكات');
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

  it('shows a missing certificate alongside the Checker warning, and shows an expired certificate to readers', async () => {
    const { router } = renderAt(`/a/comptabilite/fournisseurs/${supplierId(2)}`, { permissions: BUYER.filter((p) => p !== 'partners.edit') });
    expect(await screen.findByText('Attestation de régularité fiscale manquante. Travaux ou équipement : sans attestation valable, retenez toute la TVA.')).toBeInTheDocument();
    expect(screen.getByText(/en attente du Vérificateur/i)).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: /Date d.attestation/ })).not.toBeInTheDocument();
    await router.navigate(`/a/comptabilite/fournisseurs/${supplierId(1)}`);
    expect(await screen.findByText('Attestation de régularité fiscale expirée depuis le 28/02/2025. Services : sans attestation valable, retenez toute la TVA.')).toBeInTheDocument();
    expect(screen.getByText('31/08/2024')).toBeInTheDocument();
    // 1614: nothing about the certificate for a supplier who sends neither works nor services
    await router.navigate(`/a/comptabilite/fournisseurs/${supplierId(3)}`);
    expect(await screen.findByText('Cuivrerie Fès', { selector: 'h1, h1 *, .o-form-title, .o-form-title *' })).toBeInTheDocument();
    expect(screen.queryByText(/Attestation de régularité fiscale manquante/)).toBeNull();
  });

  it('saves the date on creation and explicitly clears it on edit', async () => {
    const { user, calls } = renderAt('/a/comptabilite/fournisseurs/new');
    await user.type(await screen.findByRole('textbox', { name: 'Nom' }), 'Atelier test');
    const label = /Date d.attestation de régularité fiscale/;
    await user.type(screen.getByRole('textbox', { name: label }), '31/08/2024');
    const save = () => screen.getByRole('button', { name: 'Enregistrer' });
    await user.click(save());
    await waitFor(() => expect(calls('suppliers.create')).toHaveLength(1));
    expect(calls('suppliers.create')[0]!.input).toMatchObject({ name: 'Atelier test', legal: { taxCertificateDate: '2024-08-31' } });
    // 1614: a new supplier has sent no bill: his certificate is not asked for yet
    await waitFor(() => expect(calls('suppliers.get')).not.toHaveLength(0));
    expect(screen.queryByText(/Attestation de régularité fiscale/)).toBeNull();
    await waitFor(() => expect(screen.getByRole('textbox', { name: label })).toBeEnabled());
    await user.clear(screen.getByRole('textbox', { name: label }));
    await user.tab();
    const reason = () => screen.getByRole('combobox', { name: 'Motif du changement de date' });
    await user.click(save());
    expect(calls('suppliers.update')).toHaveLength(0);
    await user.selectOptions(reason(), 'correction');
    await user.click(save());
    await waitFor(() => expect(calls('suppliers.update')).toHaveLength(1));
    expect(calls('suppliers.update')[0]!.input).toMatchObject({ fields: { taxCertificateDate: null, taxCertificateChange: 'correction' } });
    await waitFor(() => expect(screen.queryByRole('combobox', { name: 'Motif du changement de date' })).toBeNull());
    await user.type(screen.getByRole('textbox', { name: label }), '31/08/2024');
    await user.tab();
    expect(reason()).toHaveValue('');
    await user.selectOptions(reason(), 'correction');
    await user.click(save());
    await waitFor(() => expect(calls('suppliers.update')).toHaveLength(2));
    expect(calls('suppliers.update')[1]!.input).toMatchObject({
      fields: { taxCertificateDate: '2024-08-31', taxCertificateChange: 'correction' },
    });
  });

  it('says the last valid day of a valid certificate, for the saved date only', async () => {
    const { user, calls } = renderAt(`/a/comptabilite/fournisseurs/${supplierId(3)}`);
    const date = () => screen.getByRole('textbox', { name: /Date d.attestation de régularité fiscale/ });
    await waitFor(() => expect(date()).toBeEnabled());
    await user.type(date(), '01/09/2026');
    await user.tab();
    expect(screen.queryByText(/Attestation valable/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('suppliers.update')).toHaveLength(1));
    // the server's date, 01/03/2027, is the first expired day
    expect(await screen.findByText('Attestation valable jusqu’au 28/02/2027.')).toBeInTheDocument();
  });

  it('requires a fresh renewal or correction choice each time a later date is entered', async () => {
    const { user, calls } = renderAt(`/a/comptabilite/fournisseurs/${supplierId(1)}`);
    const date = await screen.findByRole('textbox', { name: /Date d.attestation de régularité fiscale/ });
    const choice = () => screen.getByRole('combobox', { name: 'Motif du changement de date' });
    const save = () => screen.getByRole('button', { name: 'Enregistrer' });
    expect(screen.queryByRole('combobox', { name: 'Motif du changement de date' })).not.toBeInTheDocument();
    await user.clear(date);
    await user.type(date, '01/09/2024');
    await user.tab();
    expect(within(choice()).getByRole('option', { name: /Renouvellement/ })).toBeInTheDocument();
    await user.selectOptions(choice(), 'renewal');
    await user.clear(date);
    await user.type(date, '02/09/2024');
    await user.tab();
    expect(choice()).toHaveValue('');
    await user.click(save());
    expect(calls('suppliers.update')).toHaveLength(0);
    await user.selectOptions(choice(), 'correction');
    await user.click(save());
    await waitFor(() => expect(calls('suppliers.update')).toHaveLength(1));
    expect(calls('suppliers.update')[0]!.input).toMatchObject({
      fields: { taxCertificateDate: '2024-09-02', taxCertificateChange: 'correction' },
    });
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

  it('F18 (1604): services alone put nothing in stock: said, the place is still asked (a site takes their cost)', async () => {
    const services = { ...withItems, lines: withItems.lines.map((l) => (l.itemId === null ? l : { ...l, isService: true })) };
    const first = [1, 2, 3, 4, 5].map(() => fixture(billsGet, services as never));
    const { user, calls } = renderAt(`/a/comptabilite/factures-fournisseurs/${FORM_BILLS.selfApproved}`, { first: [...first, fixture(locationsList, places), fixture(locationsList, places), fixture(locationsList, places)] });
    await user.click(await screen.findByRole('button', { name: 'Confirmer' }));
    const dialog = await screen.findByRole('dialog', { name: 'Confirmer la facture' });
    expect(within(dialog).getByText(/^Seuls des services sont reçus avec cette facture : rien n'entre en stock\./)).toBeInTheDocument();
    expect(within(dialog).queryByText(/choisissez l'emplacement où ils entrent en stock/)).toBeNull();
    await user.selectOptions(await within(dialog).findByRole('combobox', { name: 'Emplacement de réception' }), 'Chantier Villa Anfa');
    await user.click(within(dialog).getByRole('button', { name: 'Confirmer' }));
    await waitFor(() => expect(calls(billsConfirm.name)).toHaveLength(1));
    expect(calls(billsConfirm.name)[0]!.input).toMatchObject({ receiveLocationId: STORE });
  });

  it("F18 (1604): a supplier's credit note on services alone asks no place", async () => {
    const services = { ...withItems, kind: 'credit_note', lines: withItems.lines.map((l) => (l.itemId === null ? l : { ...l, isService: true })) };
    const first = [1, 2, 3, 4, 5].map(() => fixture(billsGet, services as never));
    const { user, calls } = renderAt(`/a/comptabilite/factures-fournisseurs/${FORM_BILLS.selfApproved}`, { first });
    await user.click(await screen.findByRole('button', { name: 'Confirmer' }));
    const dialog = await screen.findByRole('dialog', { name: 'Confirmer la facture' });
    expect(within(dialog).getByText('Cet avoir ne porte que sur des services : le stock ne change pas.')).toBeInTheDocument();
    expect(within(dialog).queryByRole('combobox', { name: 'Emplacement de réception' })).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Confirmer' }));
    await waitFor(() => expect(calls(billsConfirm.name)).toHaveLength(1));
    expect(calls(billsConfirm.name)[0]!.input).toMatchObject({ receiveLocationId: null });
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

  // The server moves a late bill to the first open day instead of refusing it; were it to refuse, this dialog says why.
  it('a closed month is said in words in this dialog too', async () => {
    const first = [1, 2, 3, 4, 5].map(() => fixture(billsGet, withItems as never));
    const { user } = renderAt(`/a/comptabilite/factures-fournisseurs/${FORM_BILLS.selfApproved}`, { first: [failure(billsConfirm, 409, 'period_locked'), ...first, fixture(locationsList, places), fixture(locationsList, places)] });
    await user.click(await screen.findByRole('button', { name: 'Confirmer' }));
    const dialog = await screen.findByRole('dialog', { name: 'Confirmer la facture' });
    await user.click(within(dialog).getByRole('button', { name: 'Confirmer' }));
    await within(dialog).findByText(/Ce mois est verrouillé/);
    expect(within(dialog).queryByRole('button', { name: 'Réessayer' })).toBeNull();
  });

  // Live test 2026-12-14: the dialog said the bill must first be checked, with only Confirmer / Annuler (a dead end).
  // It now offers the same « Demander la vérification » as the Confirmer without a store (same op, same right).
  const sansPieceItems = (() => {
    const b0 = demoBills().find((b) => b.id === FORM_BILLS.sansPiece)!;
    return { ...b0, lines: b0.lines.map((l, i) => (i === 0 ? { ...l, itemId: '00000000-0000-4000-8000-0000000fe002' } : l)) };
  })();
  const askCheck = async (perms?: string[], rec: object = sansPieceItems, waiting = false) => {
    const first = [1, 2, 3, 4, 5].map(() => fixture(billsGet, rec as never));
    const r = renderAt(`/a/comptabilite/factures-fournisseurs/${FORM_BILLS.sansPiece}`, {
      permissions: perms,
      first: [failure(billsConfirm, 409, 'check_required'), ...first, fixture(locationsList, places), fixture(locationsList, places)],
    });
    await r.user.click(await screen.findByRole('button', { name: 'Confirmer' }));
    const dialog = await screen.findByRole('dialog', { name: 'Confirmer la facture' });
    await r.user.click(within(dialog).getByRole('button', { name: 'Confirmer' }));
    if (waiting) await within(dialog).findByText(/La vérification est déjà demandée/);
    else await within(dialog).findByText(/doit d'abord être vérifiée par le Vérificateur/);
    return { ...r, dialog };
  };

  it('check_required in the store dialog: « Demander la vérification » replaces the dead Confirmer and sends bills.request_check', async () => {
    const { user, calls, dialog } = await askCheck();
    expect(within(dialog).queryByRole('button', { name: 'Confirmer' })).toBeNull();
    const ask = within(dialog).getByRole('button', { name: 'Demander la vérification' });
    expect(ask).toHaveClass('o-btn--primary');
    await user.click(ask);
    await waitFor(() => expect(calls('bills.request_check')).toHaveLength(1));
    expect(calls('bills.request_check')[0]!.input).toEqual({ billId: FORM_BILLS.sansPiece });
    expect(calls(billsConfirm.name)).toHaveLength(1);
    expect(screen.queryByRole('dialog', { name: 'Confirmer la facture' })).toBeNull();
    expect(await screen.findByText('Vérification demandée.')).toBeInTheDocument();
  });

  it('without purchases.manage (the right of « Demander la vérification »): no request button, Confirmer stays off', async () => {
    const { calls, dialog } = await askCheck(BUYER.filter((p) => p !== 'purchases.manage'));
    expect(within(dialog).queryByRole('button', { name: 'Demander la vérification' })).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Confirmer' })).toBeDisabled();
    expect(calls('bills.request_check')).toHaveLength(0);
  });

  it('a request already waiting: no second request, the link to open it in Vérification', async () => {
    const waiting = demoBills().find((b) => b.id === FORM_BILLS.waiting)!;
    const { dialog } = await askCheck(undefined, { ...sansPieceItems, fileCheck: waiting.fileCheck }, true);
    expect(within(dialog).queryByRole('button', { name: 'Demander la vérification' })).toBeNull();
    expect(within(dialog).getByRole('link', { name: 'Ouvrir la demande de vérification' })).toHaveAttribute('href', expect.stringContaining('/a/verification/attente?c='));
    expect(within(dialog).queryByText(/doit d'abord être vérifiée par le Vérificateur/)).toBeNull();
  });

  it('one link per source, including two partial receipts of the same order', async () => {
    const po = '00000000-0000-4000-8099-000000000042';
    const lines = [1, 1, 2].map((n, i) => ({
      ...withItems.lines[0]!, id: `00000000-0000-4000-8099-00000000001${i}`, position: i + 1,
      purchaseOrderId: po, purchaseOrderNumber: 'BCF-2026-0042',
      receiptId: `00000000-0000-4000-8099-00000000000${n}`, receiptNumber: `BRF-2026-000${n}`,
    }));
    const first = [1, 2, 3].map(() => fixture(billsGet, { ...withItems, lines } as never));
    renderAt(`/a/comptabilite/factures-fournisseurs/${FORM_BILLS.selfApproved}`, { first });
    const nav = within(await screen.findByRole('navigation', { name: 'Documents à l’origine de la facture' }));
    expect(nav.getAllByRole('link')).toHaveLength(3);
    expect(nav.getByRole('link', { name: /BCF-2026-0042/ })).toHaveAttribute('href', `/a/achats/bons/${po}`);
    for (const n of [1, 2]) {
      expect(nav.getByRole('link', { name: new RegExp(`BRF-2026-000${n}`) })).toHaveAttribute('href', `/a/achats/receptions/00000000-0000-4000-8099-00000000000${n}`);
    }
  });

  it('C5: when every item line was already received on a PO, skips the store picker and shows "Stock déjà reçu sur BCF-…"', async () => {
    const alreadyReceived = {
      ...withItems,
      lines: withItems.lines.map((l) => ({ ...l, receiptLineId: '00000000-0000-4000-8099-000000000001', receiptSourceNumber: 'BCF-2026-0041' })),
    };
    const first = [1, 2, 3, 4, 5].map(() => fixture(billsGet, alreadyReceived as never));
    const { user, calls } = renderAt(`/a/comptabilite/factures-fournisseurs/${FORM_BILLS.selfApproved}`, { first });
    await user.click(await screen.findByRole('button', { name: 'Confirmer' }));
    const dialog = await screen.findByRole('dialog', { name: 'Confirmer la facture' });
    expect(within(dialog).queryByRole('combobox', { name: 'Emplacement de réception' })).toBeNull();
    expect(within(dialog).queryByText(/Le stock n'est mis à jour qu'à la confirmation/)).toBeNull();
    expect(within(dialog).getByText('Stock déjà reçu sur BCF-2026-0041 : le stock ne change pas.')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Confirmer' }));
    await waitFor(() => expect(calls(billsConfirm.name)).toHaveLength(1));
    expect(calls(billsConfirm.name)[0]!.input).toMatchObject({ billId: FORM_BILLS.selfApproved, receiveLocationId: null });
  });
});

it('saves the commercial discount reason from the draft supplier credit form', async () => {
  const credit = { ...bill('selfApproved'), kind: 'credit_note' as const, creditNoteReason: 'return' as const, correctsId: FORM_BILLS.withFile };
  const { user, calls } = renderAt(`/a/comptabilite/remboursements/${credit.id}`, {
    first: [fixture(billsGet, credit), fixture(ledgerDocumentOptionSet, { id: credit.id })],
  });
  await user.click(await screen.findByRole('button', { name: 'Motif de l’avoir' }));
  const dialog = await screen.findByRole('dialog', { name: 'Motif de l’avoir' });
  await user.selectOptions(within(dialog).getByRole('combobox', { name: 'Motif de l’avoir' }), 'discount');
  await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
  await waitFor(() => expect(calls(ledgerDocumentOptionSet.name)).toHaveLength(1));
  expect(calls(ledgerDocumentOptionSet.name)[0]!.input).toMatchObject({
    targetType: 'supplier_invoice', targetId: credit.id, option: 'credit_note_reason', value: 'discount',
  });
});

describe('the reason of a supplier credit (1608): two writes, checked before the first', () => {
  const rev = (n: number) => String(n).repeat(64);
  const original = { ...bill('withFile'), id: billId(901), supplierRef: 'X', status: 'confirmed' as const };
  /** The server's rule: every write leaves a new revision, an old one is refused. `lose`: the ops whose next answers never arrive. */
  function server(lose: string[] = []) {
    const st = { at: 1, reason: 'return' as 'return' | 'discount', correctsId: null as string | null, supplierRef: 'AV-1' };
    const events = new Set<string>();
    const written: string[] = [];
    const answered = (name: string, data: unknown) => {
      const i = lose.indexOf(name);
      if (i < 0) return { status: 200, body: { data } };
      lose.splice(i, 1);
      throw new Error('dropped');
    };
    const once = (name: string, raw: unknown, write: () => void) => {
      const event = (raw as { clientEventId: string }).clientEventId;
      if (!events.has(event)) { write(); st.at += 1; written.push(name); }
      events.add(event);
    };
    const entries: FixtureEntry[] = [
      { op: billsGet, answer: (raw) => {
        const asked = raw as { billId: string; withRevision?: boolean };
        if (asked.billId !== credit.id) return { status: 200, body: { data: original } };
        return { status: 200, body: { data: { ...credit, creditNoteReason: st.reason, correctsId: st.correctsId, supplierRef: st.supplierRef, ...(asked.withRevision ? { revision: rev(st.at) } : {}) } } };
      } },
      { op: ledgerDocumentOptionSet, answer: (raw) => {
        once('reason', raw, () => { st.reason = (raw as { value: 'return' | 'discount' }).value; });
        return answered(ledgerDocumentOptionSet.name, { id: credit.id });
      } },
      { op: billsUpdate, answer: (raw) => {
        const sent = raw as { clientEventId: string; expectedRevision?: string; header: { correctsId: string } };
        if (!events.has(sent.clientEventId) && sent.expectedRevision !== rev(st.at)) return { status: 409, body: { code: 'draft_changed' } };
        once('link', raw, () => { st.correctsId = sent.header.correctsId; });
        return answered(billsUpdate.name, { ok: true, revision: rev(st.at) });
      } },
    ];
    return { st, entries, written };
  }
  const credit = { ...bill('selfApproved'), kind: 'credit_note' as const, creditNoteReason: 'return' as const, correctsId: null };
  async function fill(s: ReturnType<typeof server>) {
    const page = renderAt(`/a/comptabilite/remboursements/${credit.id}`, { overrides: s.entries, extraBills: [{ ...original, supplierId: credit.supplierId }] });
    await page.user.click(await screen.findByRole('button', { name: 'Motif de l’avoir' }));
    const dialog = within(await screen.findByRole('dialog', { name: 'Motif de l’avoir' }));
    await page.user.selectOptions(dialog.getByRole('combobox', { name: 'Motif de l’avoir' }), 'discount');
    await page.user.type(dialog.getByRole('textbox', { name: 'Référence de la facture fournisseur' }), 'X');
    await dialog.findByRole('option', { name: 'X' });
    await page.user.selectOptions(dialog.getByRole('combobox', { name: 'Facture d’origine' }), original.id);
    return { ...page, dialog, save: () => page.user.click(dialog.getByRole('button', { name: /Enregistrer|Réessayer/ })) };
  }

  it('the bill changed since the window opened: refused before the first write, nothing is half saved', async () => {
    const s = server();
    const { dialog, save, calls } = await fill(s);
    s.st.supplierRef = 'AV-2';
    s.st.at += 1;
    await save();
    expect(await dialog.findByText(/Ce brouillon a changé/)).toBeInTheDocument();
    expect(calls(ledgerDocumentOptionSet.name)).toHaveLength(0);
    expect(calls(billsUpdate.name)).toHaveLength(0);
    expect(s.st).toMatchObject({ reason: 'return', correctsId: null });
  }, 60_000);

  it.each([['nothing lost', []], ['the answer of the reason lost twice', [ledgerDocumentOptionSet.name, ledgerDocumentOptionSet.name]], ['the answer of the link lost twice', [billsUpdate.name, billsUpdate.name]]])(
    'alone, %s: the reason then the link, never refused for one\'s own write', async (_how, lose) => {
      const s = server([...lose]);
      const { save, calls } = await fill(s);
      await save();
      if (lose.length) {
        await waitFor(() => expect(calls(lose[0]!)).toHaveLength(2), { timeout: 5000 });
        await waitFor(() => expect(screen.getByRole('dialog').querySelector('[role="alert"]')).not.toBeNull());
        await save();
      }
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), { timeout: 5000 });
      expect(s.st).toMatchObject({ reason: 'discount', correctsId: original.id });
      // the reason always first, and the link written once
      expect(s.written[0]).toBe('reason');
      expect(s.written.filter((w) => w === 'link')).toHaveLength(1);
    }, 60_000);

  it('someone changes the bill between the two writes: the link is not written on it', async () => {
    const s = server();
    const set = s.entries[1]!;
    s.entries[1] = { op: set.op, answer: (raw) => { const a = set.answer(raw); s.st.supplierRef = 'AV-3'; s.st.at += 1; return a; } };
    const { dialog, save, calls } = await fill(s);
    await save();
    expect(await dialog.findByText(/Ce brouillon a changé/)).toBeInTheDocument();
    expect(calls(billsUpdate.name)).toHaveLength(0);
    expect(s.st).toMatchObject({ reason: 'discount', correctsId: null, supplierRef: 'AV-3' });
  }, 60_000);
});

it('the links of a supplier credit (1608): a link given up after an unanswered save is not left behind by the next one', async () => {
  const line = (n: number) => ({ ...bill('withFile').lines[0]!, id: billId(910 + n), position: n, description: `Ligne ${n}`, originalLineId: null as string | null });
  const source = { ...bill('withFile'), id: billId(905), status: 'confirmed' as const, lines: [line(1), line(2)] };
  const rec = { ...bill('selfApproved'), kind: 'credit_note' as const, creditNoteReason: 'return' as const, correctsId: source.id, lines: [line(3), line(4)] };
  let at = 1;
  let lose = 2;
  const events = new Map<string, number>();
  const rev = (n: number) => String(n).repeat(64);
  const { user, calls } = renderAt(`/a/comptabilite/remboursements/${rec.id}`, { overrides: [
    { op: billsGet, answer: (raw) => ({ status: 200, body: { data: (raw as { billId: string }).billId === rec.id ? structuredClone({ ...rec, revision: rev(at) }) : source } }) },
    { op: billsUpdate, answer: (raw) => {
      const sent = raw as { clientEventId: string; expectedRevision?: string; originalLineLinks: { lineId: string; originalLineId: string | null }[] };
      if (!events.has(sent.clientEventId)) {
        if (sent.expectedRevision !== rev(at)) return { status: 409, body: { code: 'draft_changed' } };
        for (const l of sent.originalLineLinks) rec.lines.find((x) => x.id === l.lineId)!.originalLineId = l.originalLineId;
        at += 1;
        events.set(sent.clientEventId, at);
      }
      if (lose-- > 0) throw new Error('dropped');
      return { status: 200, body: { data: { ok: true, revision: rev(events.get(sent.clientEventId)!) } } };
    } },
  ] });
  const window = async () => {
    await user.click(await screen.findByRole('button', { name: 'Associer les lignes à la facture d’origine' }));
    const dialog = within(await screen.findByRole('dialog'));
    const boxes = await dialog.findAllByRole('combobox');
    return { dialog, first: boxes[0]!, second: boxes[1]!, save: dialog.getByRole('button', { name: 'Enregistrer' }) };
  };
  const one = await window();
  await user.selectOptions(one.first, billId(911));
  await user.click(one.save);
  await waitFor(() => expect(calls(billsUpdate.name)).toHaveLength(2), { timeout: 5000 });
  await one.dialog.findByRole('alert');
  expect(rec.lines[0]!.originalLineId).toBe(billId(911));
  await user.click(one.dialog.getByRole('button', { name: 'Annuler' }));

  const two = await window();
  expect(two.first).toHaveValue('');
  await user.selectOptions(two.second, billId(912));
  await user.click(two.save);
  await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  expect(rec.lines.map((l) => l.originalLineId)).toEqual([null, billId(912)]);
}, 60_000);

it('preserves the original TTC and unknown VAT when only the legacy line description changes', () => {
  const rec = { ...bill('sansPiece'), lines: [{ ...bill('sansPiece').lines[0]!, itemId: null, lineTotalCentimes: 12000, vatRateBp: 2000, vatCentimes: null }] };
  const draft = billDraft(rec);
  const line = { ...draft.lines[0]!, description: 'Nouvelle description' };
  expect(lineTtcCentimes(line)).toBe(12000);
  const saved = billUpdateLines([line], rec);
  expect(saved?.[0]).toMatchObject({ description: line.description, lineTotalCentimes: 12000, vatRateBp: 2000 });
  expect(saved?.[0]).not.toHaveProperty('vatCentimes');
});

describe('UX-06: opening supplier bills title (list & detail, FR & AR)', () => {
  afterEach(async () => {
    await setLanguage('fr');
  });

  const openingWithRef: DemoBill = {
    ...bill('overdue'),
    id: billId(51),
    kind: 'opening',
    status: 'confirmed',
    number: null,
    year: null,
    supplierRef: 'TM-2026-0094',
    overdueDays: 233,
  };
  const openingNoRef: DemoBill = {
    ...bill('overdue'),
    id: billId(52),
    kind: 'opening',
    status: 'confirmed',
    number: null,
    year: null,
    supplierRef: null,
    overdueDays: 234,
  };

  it('billNumber never returns Brouillon / مسودة for opening or confirmed bills; genuine drafts still do', async () => {
    expect(billNumber(openingWithRef)).toBe('TM-2026-0094');
    expect(billNumber(openingNoRef)).toBe("Solde d'ouverture");
    expect(billNumber({ number: null, year: null, kind: 'invoice', status: 'confirmed', supplierRef: 'OLD-FF-2026-0081' })).toBe('OLD-FF-2026-0081');
    expect(billNumber({ number: null, year: null, kind: 'invoice', status: 'confirmed', supplierRef: null })).toBe("Solde d'ouverture");
    expect(billNumber({ number: null, year: null, kind: 'invoice', status: 'proposed', supplierRef: 'F-DRAFT' })).toBe('Brouillon');
    expect(billNumber({ number: null, year: null, kind: 'invoice', status: 'needs_check', supplierRef: 'F-CHECK' })).toBe('Brouillon');
    expect(billNumber({ number: 3, year: 2026, kind: 'invoice', status: 'confirmed', supplierRef: 'F-226' })).toBe('2026/0003');

    await setLanguage('ar');
    expect(billNumber(openingWithRef)).toBe('TM-2026-0094');
    expect(billNumber(openingNoRef)).toBe('رصيد افتتاحي');
    expect(billNumber({ number: null, year: null, kind: 'invoice', status: 'proposed', supplierRef: 'F-DRAFT' })).toBe('مسودة');
  });

  it('Factures fournisseurs list renders opening bills with supplierRef or Solde d\'ouverture in neutral text (never red Brouillon)', async () => {
    renderAt('/a/comptabilite/factures-fournisseurs', { extraBills: [openingWithRef, openingNoRef] });

    const openingRefCell = (await screen.findAllByText('TM-2026-0094'))[0]!;
    const openingRefRow = openingRefCell.closest('tr')!;
    expect(within(openingRefRow).queryByText('Brouillon')).toBeNull();
    expect(within(openingRefRow).getByText('Comptabilisé')).toBeInTheDocument();
    // Title cell (first data column) must NOT be styled red (data-danger) on opening bills
    expect(openingRefCell.closest('td')).not.toHaveAttribute('data-danger');

    const openingLabelCell = screen.getByText("Solde d'ouverture");
    const openingLabelRow = openingLabelCell.closest('tr')!;
    expect(within(openingLabelRow).queryByText('Brouillon')).toBeNull();
    expect(within(openingLabelRow).getByText('Comptabilisé')).toBeInTheDocument();
    expect(openingLabelCell.closest('td')).not.toHaveAttribute('data-danger');

    // Genuine draft row still displays Brouillon
    const draftRow = screen.getByText('F-221').closest('tr')!;
    expect(within(draftRow).getAllByText('Brouillon').length).toBeGreaterThan(0);
  });

  it('Factures fournisseurs list & detail in Arabic show supplierRef / رصيد افتتاحي and never مسودة for opening bills', async () => {
    await setLanguage('ar');
    renderAt('/a/comptabilite/factures-fournisseurs', { extraBills: [openingWithRef, openingNoRef] });

    const openingArCell = await screen.findByText('رصيد افتتاحي');
    const openingArRow = openingArCell.closest('tr')!;
    expect(within(openingArRow).queryByText('مسودة')).toBeNull();
    expect(within(openingArRow).getByText('مقيّدة محاسبياً')).toBeInTheDocument();
    expect(openingArCell.closest('td')).not.toHaveAttribute('data-danger');

    const refArCell = screen.getAllByText('TM-2026-0094')[0]!;
    expect(within(refArCell.closest('tr')!).queryByText('مسودة')).toBeNull();
  });

  it('Opening bill detail form shows supplierRef / Solde d\'ouverture as its title (never Brouillon)', async () => {
    renderAt(`/a/comptabilite/factures-fournisseurs/${openingNoRef.id}`, { extraBills: [openingNoRef] });
    expect(await screen.findByRole('heading', { name: "Solde d'ouverture" })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Brouillon' })).toBeNull();
  });

  it('shows both references and a balance instead of printed figures and an invented tax breakdown', async () => {
    const item = { ...openingWithRef, openingRef: 'TEST-F-01', totalCentimes: 7325, vatCentimes: 0, openCentimes: 4325 };
    renderAt(`/a/comptabilite/factures-fournisseurs/${item.id}`, { first: [fixture(billsGet, item)] });
    expect(await screen.findByRole('heading', { name: 'TEST-F-01' })).toBeInTheDocument();
    expect(screen.getByText('TM-2026-0094')).toBeInTheDocument();
    const panel = screen.getByRole('tabpanel');
    expect(panel).toHaveTextContent("Solde d'ouverture");
    expect(panel).toHaveTextContent('73,25');
    expect(panel).toHaveTextContent('43,25');
    expect(panel).not.toHaveTextContent(/hors taxes|\bHT\b|TVA|TTC/i);
    expect(screen.queryByText(/Total TTC \(imprimé\)|TVA \(imprimée\)/)).toBeNull();
  });
});

it('filters the original by supplier before the 30-row limit and recovers from an empty search', async () => {
  const credit = { ...bill('selfApproved'), kind: 'credit_note' as const, creditNoteReason: 'return' as const, correctsId: null };
  const original = { ...bill('withFile'), id: billId(901), supplierRef: 'X', supplierId: credit.supplierId, status: 'confirmed' as const, invoiceDate: '2025-04-01' };
  const others = Array.from({ length: 40 }, (_, i) => ({ ...original, supplierId: supplierId(950 + i), id: billId(950 + i), invoiceDate: '2026-04-01' }));
  const { user, calls } = renderAt('/a/comptabilite/remboursements/' + credit.id, {
    first: [fixture(billsGet, credit)], extraBills: [...others, original],
  });
  await user.click(await screen.findByRole('button', { name: 'Motif de l’avoir' }));
  const dialog = within(await screen.findByRole('dialog', { name: 'Motif de l’avoir' }));
  await user.selectOptions(dialog.getByRole('combobox', { name: 'Motif de l’avoir' }), 'discount');
  const ref = dialog.getByRole('textbox', { name: 'Référence de la facture fournisseur' });
  await user.type(ref, 'Z');
  await dialog.findByText(/Aucune facture de ce fournisseur/);
  await user.clear(ref);
  await user.type(ref, 'X');
  expect(await dialog.findByRole('option', { name: 'X' })).toHaveValue(original.id);
  expect(calls('bills.list').at(-1)?.input).toMatchObject({ supplierId: credit.supplierId, limit: 30 });
});

it('A3: creating a new supplier shows "Fournisseur créé." (not "Client créé.")', async () => {
  const { user } = renderAt('/a/comptabilite/fournisseurs/new');
  await user.type(await screen.findByRole('textbox', { name: 'Nom' }), 'Acier Maghreb');
  await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
  expect(await screen.findByText(/Fournisseur créé/)).toBeInTheDocument();
  expect(screen.queryByText(/Client créé/)).toBeNull();
});
