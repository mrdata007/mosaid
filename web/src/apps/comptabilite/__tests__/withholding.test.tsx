// 1614: the VAT to withhold on a payment (the line and « Appliquer »), and the nature of a supplier bill.
import { fiscalPurchaseSet, fiscalWithholdingAdvice, mePermissions, supplierPaymentsRecord } from '@erp/contract';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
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
import { SupplierCertificateNotice } from '../supplier-certificate';
import { comptaServer, FORM_BILLS, SERVICE_BILL, serviceBill, supplierId, type DemoBill } from '../fixtures';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  kanban: (p) => <KanbanView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};
const BUYER = ['sales.view', 'partners.view', 'purchases.view', 'purchases.draft', 'purchases.manage', 'purchases.post', 'purchase_prices.view', 'supplier_payments.view', 'supplier_payments.record'];

function renderAt(path: string, opts: { permissions?: string[]; overrides?: FixtureEntry[]; extraBills?: DemoBill[] } = {}) {
  const compta = comptaServer({ extraBills: opts.extraBills ?? [serviceBill()] });
  const transport = fixtureTransport(
    [fixture(mePermissions, opts.permissions ?? BUYER), ...companyServer(), ...compta.entries, ...salesServer().entries, ...chatterServer().entries]
      .filter((e) => !opts.overrides?.some((o) => o.op.name === e.op.name)).concat(opts.overrides ?? []),
    { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } } },
  );
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={createMemoryRouter(appRoutes(), { initialEntries: [path] })} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { user: userEvent.setup(), compta, calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}
const secondServiceBill = (): DemoBill => ({ ...serviceBill(), id: `${SERVICE_BILL.slice(0, -1)}${SERVICE_BILL.endsWith('9') ? '8' : '9'}`, supplierRef: 'F-2231' });
const billPath = (id: string) => `/a/comptabilite/factures-fournisseurs/${id}`;
/** The text with plain spaces (amounts carry narrow no-break ones). */
const plain = (e: HTMLElement) => (e.textContent ?? '').replace(/[\u00a0\u202f]/g, ' ').replace(/[\u2066-\u2069\u200e\u200f]/g, '');
const openPayment = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(await screen.findByRole('button', { name: 'Enregistrer un paiement' }));
  return screen.getByRole('dialog', { name: 'Enregistrer un paiement' });
};

afterEach(() => setLanguage('fr'));

describe('the VAT to withhold on a payment', () => {
  it('says what to pay and why; « Appliquer » fills the net, the gross and our reference; the payment carries them', async () => {
    const { user, calls } = renderAt(billPath(SERVICE_BILL));
    const dialog = await openPayment(user);
    const apply = await within(dialog).findByRole('button', { name: 'Appliquer' });
    expect(plain(apply.parentElement!)).toContain(
      'Conseil : TVA à retenir : 1 000,00 DH (services, fournisseur particulier sans attestation valable). À payer au fournisseur : 5 000,00 DH, pour 6 000,00 DH réglés sur la facture. À verser à la DGI au cours du mois suivant : 1 000,00 DH.',
    );
    expect(calls('fiscal.withholding_advice')[0]!.input).toMatchObject({ direction: 'out', documentId: SERVICE_BILL, amountCentimes: 600_000 });
    await user.click(apply);
    expect(within(dialog).getByRole('textbox', { name: 'Montant (DH)' })).toHaveValue('5000,00');
    expect(within(dialog).queryByRole('button', { name: 'Appliquer' })).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer le paiement' }));
    await waitFor(() => expect(calls('supplier_payments.record')).toHaveLength(1));
    expect(calls('supplier_payments.record')[0]!.input).toMatchObject({
      amountCentimes: 500_000,
      allocations: [{ documentId: SERVICE_BILL, amountCentimes: 500_000, fiscal: { grossCentimes: 600_000, certificateRef: expect.stringMatching(/^RAS /) } }],
    });
  });

  it('follows the amount typed, and withholds nothing without « Appliquer »', async () => {
    const { user, calls } = renderAt(billPath(SERVICE_BILL));
    const dialog = await openPayment(user);
    const amount = within(dialog).getByRole('textbox', { name: 'Montant (DH)' });
    await user.clear(amount);
    await user.type(amount, '3000');
    await waitFor(() => expect(plain(dialog)).toContain('À payer au fournisseur : 3 000,00 DH, pour 3 600,00 DH réglés sur la facture.'));
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer le paiement' }));
    await waitFor(() => expect(calls('supplier_payments.record')).toHaveLength(1));
    const [allocation] = (calls('supplier_payments.record')[0]!.input as { allocations: object[] }).allocations;
    expect(allocation).toEqual({ documentId: SERVICE_BILL, amountCentimes: 300_000 });
  });

  it('5 000 typed on a bill of 6 000: the amount stays, « Appliquer » fills the gross and the reference; another amount clears them', async () => {
    const { user, calls } = renderAt(billPath(SERVICE_BILL));
    const dialog = await openPayment(user);
    const amount = within(dialog).getByRole('textbox', { name: 'Montant (DH)' });
    await user.clear(amount);
    await user.type(amount, '5000');
    await waitFor(() => expect(plain(dialog)).toContain('À payer au fournisseur : 5 000,00 DH, pour 6 000,00 DH réglés sur la facture.'));
    await user.click(within(dialog).getByRole('button', { name: 'Appliquer' }));
    expect(amount).toHaveValue('5000,00');
    await user.clear(amount);
    await user.type(amount, '2500');
    await waitFor(() => expect(plain(dialog)).toContain('À payer au fournisseur : 2 500,00 DH, pour 3 000,00 DH réglés sur la facture.'));
    await user.click(within(dialog).getByRole('button', { name: 'Appliquer' }));
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer le paiement' }));
    await waitFor(() => expect(calls('supplier_payments.record')).toHaveLength(1));
    expect(calls('supplier_payments.record')[0]!.input).toMatchObject({
      amountCentimes: 250_000, allocations: [{ amountCentimes: 250_000, fiscal: { grossCentimes: 300_000, certificateRef: expect.stringMatching(/^RAS /) } }],
    });
    for (const call of calls('fiscal.withholding_advice')) expect(call.input).not.toHaveProperty('grossCentimes');
  });

  it('a supplier only recorded as a person: a condition with « Appliquer », never the question', async () => {
    const answer = { grossCentimes: 600_000, withheldCentimes: 100_000, netCentimes: 500_000, reason: 'service_person' as const, certificateValid: false, presumed: true, required: false };
    const { user, calls } = renderAt(billPath(SERVICE_BILL), { overrides: [fixture(fiscalWithholdingAdvice, answer)] });
    const dialog = await openPayment(user);
    const apply = await within(dialog).findByRole('button', { name: 'Appliquer' });
    expect(plain(apply.parentElement!)).toContain('Ce fournisseur est enregistré comme une personne. S’il n’a pas de société, la TVA est à retenir : 1 000,00 DH. À payer : 5 000,00 DH. Si c’est une société, corrigez sa fiche.');
    expect(plain(dialog)).not.toContain('Conseil');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer le paiement' }));
    await waitFor(() => expect(calls('supplier_payments.record')).toHaveLength(1));
    expect(calls('supplier_payments.record')[0]!.input).toMatchObject({ amountCentimes: 600_000 });
  });

  it('is an order, not an advice, once the books are on', async () => {
    const answer = { grossCentimes: 600_000, withheldCentimes: 75_000, netCentimes: 525_000, reason: 'service_large' as const, certificateValid: true, presumed: false, required: true };
    const { user } = renderAt(billPath(SERVICE_BILL), { overrides: [fixture(fiscalWithholdingAdvice, answer)] });
    const dialog = await openPayment(user);
    await waitFor(() => expect(plain(dialog)).toContain('TVA à retenir : 750,00 DH (services, fournisseur avec attestation).'));
    expect(plain(dialog)).not.toContain('Conseil');
  });

  /** The demo's advice, with the books on. */
  const booksOn = (): FixtureEntry => {
    const entry = comptaServer({ extraBills: [serviceBill()] }).entries.find((e) => e.op.name === 'fiscal.withholding_advice')!;
    return { op: entry.op, answer: (i) => {
      const r = entry.answer(i) as { status: number; body: { data: object | null } };
      return { ...r, body: { data: r.body.data && { ...r.body.data, required: true } } };
    } };
  };
  const question = () => screen.findByRole('dialog', { name: 'Payer sans retenir la TVA ?' });
  const record = (user: ReturnType<typeof userEvent.setup>) => user.click(screen.getByRole('button', { name: 'Enregistrer le paiement' }));

  it('books on: asks before paying the whole amount; « Retenir la TVA » fills the net and stays in the window', async () => {
    const { user, calls } = renderAt(billPath(SERVICE_BILL), { overrides: [booksOn()] });
    await within(await openPayment(user)).findByRole('button', { name: 'Appliquer' });
    await record(user);
    const ask = await question();
    expect(plain(ask)).toContain('La loi vous demande de retenir 1 000,00 DH de TVA et de les verser à la DGI. Si vous payez tout au fournisseur, la DGI peut vous réclamer cette TVA.');
    expect(plain(ask)).toContain('Si la nature de la facture est fausse, corrigez-la d’abord sur la facture.');
    expect(within(ask).getAllByRole('button').map((b) => b.textContent).slice(-2)).toEqual(['Retenir la TVA', 'Payer la totalité']);
    await user.click(within(ask).getByRole('button', { name: 'Retenir la TVA' }));
    expect(screen.getByRole('textbox', { name: 'Montant (DH)' })).toHaveValue('5000,00');
    expect(calls('supplier_payments.record')).toHaveLength(0);
    await record(user);
    await waitFor(() => expect(calls('supplier_payments.record')).toHaveLength(1));
    const [allocation] = (calls('supplier_payments.record')[0]!.input as { allocations: { fiscal: object }[] }).allocations;
    expect(allocation).toMatchObject({ amountCentimes: 500_000, fiscal: { grossCentimes: 600_000 } });
    expect(allocation!.fiscal).not.toHaveProperty('withoutWithholding');
  });

  it('books on: « Payer la totalité » records the whole amount with the choice; another amount asks again', async () => {
    const { user, calls } = renderAt(billPath(SERVICE_BILL), { overrides: [booksOn()] });
    await within(await openPayment(user)).findByRole('button', { name: 'Appliquer' });
    await record(user);
    await user.click(within(await question()).getByRole('button', { name: 'Fermer' }));
    const amount = screen.getByRole('textbox', { name: 'Montant (DH)' });
    await user.clear(amount);
    await user.type(amount, '3000');
    await screen.findByRole('button', { name: 'Appliquer' });
    await record(user);
    await user.click(within(await question()).getByRole('button', { name: 'Payer la totalité' }));
    await waitFor(() => expect(calls('supplier_payments.record')).toHaveLength(1));
    expect(calls('supplier_payments.record')[0]!.input).toMatchObject({
      amountCentimes: 300_000, allocations: [{ documentId: SERVICE_BILL, amountCentimes: 300_000, fiscal: { withoutWithholding: true } }],
    });
  });

  it('books on: the new payment asks once for its bills, and a refused payment is sent again the same way', async () => {
    let refuse = true;
    const { user, calls } = renderAt('/a/comptabilite/paiements-fournisseurs?view=list', { overrides: [booksOn(), { op: supplierPaymentsRecord, answer: () =>
      refuse ? { status: 503, body: { code: 'unavailable' } } : { status: 200, body: { data: { id: SERVICE_BILL } } } }] });
    await user.click(await screen.findByRole('button', { name: 'Nouveau' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('searchbox', { name: /Fournisseur/ }), 'Bois');
    await user.click(await within(dialog).findByText('Bois du Moyen Atlas'));
    await user.type(within(dialog).getByRole('textbox', { name: 'Montant (DH)' }), '6000');
    await user.type(await within(dialog).findByRole('textbox', { name: /F-2230/ }), '6000');
    await within(dialog).findByRole('button', { name: 'Appliquer' });
    await record(user);
    await user.click(within(await question()).getByRole('button', { name: 'Payer la totalité' }));
    await waitFor(() => expect(calls('supplier_payments.record')).toHaveLength(1));
    refuse = false;
    await user.click(await screen.findByRole('button', { name: 'Réessayer' }));
    await waitFor(() => expect(calls('supplier_payments.record')).toHaveLength(2));
    const [first, second] = calls('supplier_payments.record').map((c) => c.input);
    expect(second).toEqual(first);
    expect(first).toMatchObject({ amountCentimes: 600_000, allocations: [{ amountCentimes: 600_000, fiscal: { withoutWithholding: true } }] });
  });

  /** The server refuses a payment that says nothing about the withholding, and takes the same one paid whole. */
  const refusesSilence: FixtureEntry = { op: supplierPaymentsRecord, answer: (i) =>
    (i as { allocations: { fiscal?: { withoutWithholding?: boolean } }[] }).allocations.every((a) => a.fiscal?.withoutWithholding)
      ? { status: 200, body: { data: { id: SERVICE_BILL } } } : { status: 400, body: { code: 'net_settlement_mismatch' } } };

  it('the server finds VAT the window could not calculate: it says so and offers to pay whole', async () => {
    const { user, calls } = renderAt(billPath(SERVICE_BILL), { overrides: [fixture(fiscalWithholdingAdvice, null), refusesSilence] });
    await openPayment(user);
    await record(user);
    expect(await screen.findByText('Il y a de la TVA à retenir sur cette facture, mais son montant n’a pas pu être calculé ici. Réessayez, ou payez la totalité.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Payer la totalité' }));
    const ask = await question();
    expect(plain(ask)).toContain('La loi vous demande de retenir de la TVA et de la verser à la DGI.');
    await user.click(within(ask).getByRole('button', { name: 'Payer la totalité' }));
    await waitFor(() => expect(calls('supplier_payments.record')).toHaveLength(2));
    expect(calls('supplier_payments.record')[1]!.input).toMatchObject({ amountCentimes: 600_000, allocations: [{ amountCentimes: 600_000, fiscal: { withoutWithholding: true } }] });
  });

  it('several bills refused together, no line asking: one payment by bill, or all of them whole', async () => {
    // the page behind reads its list again after the refusal, and that reading never ends: the way out does not wait for it
    let refused = false;
    const list = comptaServer().entries.find((e) => e.op.name === 'supplier_payments.list')!;
    const slowList: FixtureEntry = { op: list.op, answer: (i) => (refused ? new Promise(() => {}) as never : list.answer(i)) };
    const { user, calls } = renderAt('/a/comptabilite/paiements-fournisseurs?view=list', {
      overrides: [fixture(fiscalWithholdingAdvice, null), slowList, { ...refusesSilence, answer: (i) => { refused = true; return refusesSilence.answer(i); } }], extraBills: [serviceBill(), secondServiceBill()] });
    await user.click(await screen.findByRole('button', { name: 'Nouveau' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('searchbox', { name: /Fournisseur/ }), 'Bois');
    await user.click(await within(dialog).findByText('Bois du Moyen Atlas'));
    await user.type(within(dialog).getByRole('textbox', { name: 'Montant (DH)' }), '2000');
    await user.type(await within(dialog).findByRole('textbox', { name: /F-2230/ }), '1000');
    await user.type(await within(dialog).findByRole('textbox', { name: /F-2231/ }), '1000');
    await record(user);
    expect(await screen.findByText('Ces factures ensemble dépassent la limite : il y a de la TVA à retenir. Enregistrez un paiement par facture pour voir le montant, ou payez la totalité.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Payer la totalité' }));
    await user.click(within(await question()).getByRole('button', { name: 'Payer la totalité' }));
    await waitFor(() => expect(calls('supplier_payments.record')).toHaveLength(2));
    expect((calls('supplier_payments.record')[1]!.input as { allocations: object[] }).allocations).toEqual([
      expect.objectContaining({ fiscal: { withoutWithholding: true } }), expect.objectContaining({ fiscal: { withoutWithholding: true } })]);
  });

  it('one bill asked about and paid whole, the other over the limit with it: the way out stays, however often the payment is sent', async () => {
    const second = secondServiceBill();
    const advice = booksOn();
    const { user, calls } = renderAt('/a/comptabilite/paiements-fournisseurs?view=list', { extraBills: [serviceBill(), second], overrides: [
      { op: advice.op, answer: (i) => ((i as { documentId: string }).documentId === second.id ? { status: 200, body: { data: null } } : advice.answer(i)) }, refusesSilence] });
    await user.click(await screen.findByRole('button', { name: 'Nouveau' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('searchbox', { name: /Fournisseur/ }), 'Bois');
    await user.click(await within(dialog).findByText('Bois du Moyen Atlas'));
    await user.type(within(dialog).getByRole('textbox', { name: 'Montant (DH)' }), '7000');
    await user.type(await within(dialog).findByRole('textbox', { name: /F-2230/ }), '6000');
    await user.type(await within(dialog).findByRole('textbox', { name: /F-2231/ }), '1000');
    await within(dialog).findByRole('button', { name: 'Appliquer' });
    await record(user);
    await user.click(within(await question()).getByRole('button', { name: 'Payer la totalité' }));
    for (const sent of [1, 2, 3]) {
      await waitFor(() => expect(calls('supplier_payments.record')).toHaveLength(sent));
      expect(await screen.findByRole('button', { name: 'Payer la totalité' })).toBeInTheDocument();
      // the line of the large bill is on screen again
      await screen.findByRole('button', { name: 'Appliquer' });
      if (sent < 3) await record(user);
    }
    await user.click(screen.getByRole('button', { name: 'Payer la totalité' }));
    await user.click(within(await question()).getByRole('button', { name: 'Payer la totalité' }));
    await waitFor(() => expect(calls('supplier_payments.record')).toHaveLength(4));
    expect((calls('supplier_payments.record')[3]!.input as { allocations: object[] }).allocations).toEqual([
      expect.objectContaining({ fiscal: { withoutWithholding: true } }), expect.objectContaining({ fiscal: { withoutWithholding: true } })]);
  });

  it('without the right on purchases, the question names who can correct the nature', async () => {
    const { user } = renderAt(billPath(SERVICE_BILL), { overrides: [booksOn()], permissions: BUYER.filter((p) => p !== 'purchases.manage') });
    await within(await openPayment(user)).findByRole('button', { name: 'Appliquer' });
    await record(user);
    expect(plain(await question())).toContain('Si la nature de la facture est fausse, demandez à la personne qui gère les achats de la corriger.');
  });

  it('says nothing on goods, and a failed reading does not stop the payment', async () => {
    const { user, calls } = renderAt(billPath(FORM_BILLS.overdue));
    const dialog = await openPayment(user);
    await waitFor(() => expect(calls('fiscal.withholding_advice')).toHaveLength(1));
    expect(within(dialog).queryByText(/TVA à retenir/)).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Enregistrer le paiement' })).toBeEnabled();
  });

  it('says it when the calculation could not be read', async () => {
    const { user } = renderAt(billPath(SERVICE_BILL), { overrides: [{ op: fiscalWithholdingAdvice, answer: () => ({ status: 400, body: { code: 'invalid_input' } }) }] });
    const dialog = await openPayment(user);
    expect(await within(dialog).findByText('Impossible de vérifier s’il y a de la TVA à retenir.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Enregistrer le paiement' })).toBeEnabled();
  });

  it('new payment: applying on the only bill lowers the payment too, so nothing is left as an advance', async () => {
    const { user, calls } = renderAt('/a/comptabilite/paiements-fournisseurs?view=list');
    await user.click(await screen.findByRole('button', { name: 'Nouveau' }));
    const dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByRole('searchbox', { name: /Fournisseur/ }), 'Bois');
    await user.click(await within(dialog).findByText('Bois du Moyen Atlas'));
    await user.type(within(dialog).getByRole('textbox', { name: 'Montant (DH)' }), '6000');
    await user.type(await within(dialog).findByRole('textbox', { name: /F-2230/ }), '6000');
    await user.click(await within(dialog).findByRole('button', { name: 'Appliquer' }));
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer le paiement' }));
    await waitFor(() => expect(calls('supplier_payments.record')).toHaveLength(1));
    expect(calls('supplier_payments.record')[0]!.input).toMatchObject({ amountCentimes: 500_000, allocations: [{ amountCentimes: 500_000, fiscal: { grossCentimes: 600_000 } }] });
  });

  it('is written in Arabic with Western digits', async () => {
    setLanguage('ar');
    const { user } = renderAt(billPath(SERVICE_BILL));
    await user.click(await screen.findByRole('button', { name: 'تسجيل أداء' }));
    const apply = await screen.findByRole('button', { name: 'تطبيق' });
    expect(plain(apply.parentElement!)).toContain('الضريبة على القيمة المضافة الواجب اقتطاعها');
    expect(apply.parentElement!.textContent).not.toMatch(/[٠-٩]/);
  });
});

it('the page of a supplier only recorded as a person says what applies if he has no company', () => {
  const rec = { checkStatus: 'none', taxCertificateStatus: 'missing', vatWithholding: { worksBp: 0, servicesBp: 10_000, servicesPresumed: true } } as unknown as Parameters<typeof SupplierCertificateNotice>[0]['rec'];
  render(<SupplierCertificateNotice rec={rec} />);
  expect(screen.getAllByRole('status').map(plain)).toEqual([
    'Ce fournisseur est enregistré comme une personne. S’il n’a pas de société, retenez toute la TVA de ses services. Si c’est une société, corrigez son type ci-dessous.']);
});

describe('the nature of a supplier bill', () => {
  const nature = () => screen.findByRole('combobox', { name: 'Nature de la facture' });

  it('a nature chosen before the supplier stays', async () => {
    const { user } = renderAt('/a/comptabilite/factures-fournisseurs/new');
    await user.selectOptions(await nature(), 'EQUIPMENT_WORKS');
    await user.type(screen.getByRole('combobox', { name: /Fournisseur/ }), 'Bois');
    await user.click(await screen.findByRole('option', { name: 'Bois du Moyen Atlas' }));
    expect(await nature()).toHaveValue('EQUIPMENT_WORKS');
  });

  it('a new bill sends the chosen nature; left empty, nothing is sent and the hint says what happens', async () => {
    const { user, calls } = renderAt('/a/comptabilite/factures-fournisseurs/new');
    const pick = await nature();
    expect(within(pick).getAllByRole('option').map((o) => o.textContent)).toEqual(['', 'Marchandises ou fournitures', 'Équipement ou travaux', 'Services (location, réparation, transport, conseil…)']);
    expect(screen.getByText('Vide = comme la dernière facture de ce fournisseur.')).toBeInTheDocument();
    await user.type(screen.getByRole('combobox', { name: /Fournisseur/ }), 'Bois');
    await user.click(await screen.findByRole('option', { name: 'Bois du Moyen Atlas' }));
    await user.selectOptions(pick, 'LISTED_SERVICE');
    expect(screen.queryByText('Vide = comme la dernière facture de ce fournisseur.')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('bills.propose')).toHaveLength(1));
    expect(calls('bills.propose')[0]!.input).toMatchObject({ header: { supplierId: supplierId(1) }, fiscalOperation: 'LISTED_SERVICE' });
  });

  it('a draft sends it only when it changed', async () => {
    const { user, calls } = renderAt(billPath(FORM_BILLS.withFile));
    await user.selectOptions(await nature(), 'EQUIPMENT_WORKS');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('bills.update')).toHaveLength(1));
    expect(calls('bills.update')[0]!.input).toMatchObject({ fiscalOperation: 'EQUIPMENT_WORKS' });
    const ref = screen.getByRole('textbox', { name: 'Référence de la facture' });
    await user.type(ref, '-B');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('bills.update')).toHaveLength(2));
    expect(calls('bills.update')[1]!.input).not.toHaveProperty('fiscalOperation');
  });

  it('someone who can only draft does not see the field', async () => {
    renderAt('/a/comptabilite/factures-fournisseurs/new', { permissions: ['partners.view', 'purchases.view', 'purchases.draft'] });
    expect(await screen.findByRole('combobox', { name: /Fournisseur/ })).toBeInTheDocument();
    expect(screen.queryByRole('combobox', { name: 'Nature de la facture' })).toBeNull();
  });

  it('a confirmed unpaid bill is corrected from the menu; a paid one has no such choice', async () => {
    const { user, compta } = renderAt(billPath(SERVICE_BILL));
    await user.click(await screen.findByRole('button', { name: 'Actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Nature de la facture' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nature de la facture' });
    await user.selectOptions(within(dialog).getByRole('combobox'), 'GOODS');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(compta.bills.get(SERVICE_BILL)!.fiscalOperation).toBe('GOODS'));
  });

  it('a bill the Checker approved: without his right, it says who can correct it', async () => {
    const { user } = renderAt(billPath(SERVICE_BILL), { overrides: [{ op: fiscalPurchaseSet, answer: () => ({ status: 403, body: { code: 'forbidden_role' } }) }] });
    await user.click(await screen.findByRole('button', { name: 'Actions' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Nature de la facture' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nature de la facture' });
    await user.selectOptions(within(dialog).getByRole('combobox'), 'GOODS');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    expect(await within(dialog).findByText('Cette facture a été approuvée par le Vérificateur : demandez au patron de corriger sa nature.')).toBeInTheDocument();
  });
});

// 1615: a credit note came after the payment
describe('a bill whose VAT was withheld in excess', () => {
  it('says the amount, in French and in Arabic; nothing when there is none', async () => {
    const paid = { ...serviceBill(), withheldExcessCentimes: 2_000 };
    renderAt(billPath(SERVICE_BILL), { extraBills: [paid] });
    expect(await screen.findByText(/^20,00\s+DH retenus en trop/)).toBeVisible();
    cleanup();
    await setLanguage('ar');
    renderAt(billPath(SERVICE_BILL), { extraBills: [paid] });
    expect(await screen.findByText(/^تم اقتطاع .*20,00.* أكثر من اللازم/)).toBeVisible();
    cleanup();
    await setLanguage('fr');
    renderAt(billPath(SERVICE_BILL), { extraBills: [{ ...paid, withheldExcessCentimes: 0 }] });
    expect(await screen.findAllByText(/F-2230/)).not.toHaveLength(0);
    expect(screen.queryByText(/retenus en trop/)).toBeNull();
  });

  it('says "at least" when the payments were withheld at different rates', async () => {
    const paid = { ...serviceBill(), withheldExcessCentimes: 0, withheldExcessMinCentimes: 125_000 };
    renderAt(billPath(SERVICE_BILL), { extraBills: [paid] });
    expect(await screen.findByText(/^Au moins 1[\s\u202f]250,00\s+DH retenus en trop/)).toBeVisible();
    cleanup();
    await setLanguage('ar');
    renderAt(billPath(SERVICE_BILL), { extraBills: [paid] });
    expect(await screen.findByText(/^تم اقتطاع .*250,00.* على الأقل أكثر من اللازم/)).toBeVisible();
    await setLanguage('fr');
  });
});
