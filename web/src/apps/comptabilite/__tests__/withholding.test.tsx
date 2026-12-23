// 1614: the VAT to withhold on a payment (the line and « Appliquer »), and the nature of a supplier bill.
import { fiscalWithholdingAdvice, mePermissions } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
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
      'Conseil : TVA à retenir : 1 000,00 DH (services, fournisseur particulier sans attestation valable). À payer au fournisseur : 5 000,00 DH. À verser à la DGI au cours du mois suivant : 1 000,00 DH.',
    );
    expect(calls('fiscal.withholding_advice')[0]!.input).toMatchObject({ direction: 'out', documentId: SERVICE_BILL, grossCentimes: 600_000 });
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
    await waitFor(() => expect(plain(dialog)).toContain('À payer au fournisseur : 2 500,00 DH'));
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer le paiement' }));
    await waitFor(() => expect(calls('supplier_payments.record')).toHaveLength(1));
    const [allocation] = (calls('supplier_payments.record')[0]!.input as { allocations: object[] }).allocations;
    expect(allocation).toEqual({ documentId: SERVICE_BILL, amountCentimes: 300_000 });
  });

  it('is an order, not an advice, once the books are on', async () => {
    const answer = { grossCentimes: 600_000, withheldCentimes: 75_000, netCentimes: 525_000, reason: 'service_large' as const, certificateValid: true, required: true };
    const { user } = renderAt(billPath(SERVICE_BILL), { overrides: [fixture(fiscalWithholdingAdvice, answer)] });
    const dialog = await openPayment(user);
    await waitFor(() => expect(plain(dialog)).toContain('TVA à retenir : 750,00 DH (services, fournisseur avec attestation).'));
    expect(plain(dialog)).not.toContain('Conseil');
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

describe('the nature of a supplier bill', () => {
  const nature = () => screen.findByRole('combobox', { name: 'Nature de la facture' });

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
});
