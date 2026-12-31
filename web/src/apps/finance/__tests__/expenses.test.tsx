// Mosaid Finance › Dépenses (1595): the page an approved receipt was missing. A proposal is confirmed (cash box or bank,
// category, its account when the books are on, PIN when the server asks), rejected, or cancelled once confirmed. Run in the
// real shell, so the menu and the rights are the app's own. Test values only.
import {
  cashRegisters, expensesCancel, expensesCategories, expensesConfirm, expensesCreateCategory, expensesGet, expensesHabit, expensesList, expensesReject,
  ledgerAccounts, ledgerRuleSave, mePermissions, moneyDirectorAccess, type OpOutput,
} from '@erp/contract';
import { onlineManager } from '@tanstack/react-query';
import { act, cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent, { type UserEvent } from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest';
import { oldMoroccoZoneData } from '../../../../../contract/test/old-zone-data';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type Answer, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { setLanguage } from '../../../i18n';
import { appRoutes } from '../../../router';
import { companyServer } from '../../fixtures';
import { expenseAccounts, vatRateOf } from '../ExpenseConfirm';
import { receiptUrl, type Expense } from '../Expenses';

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const PHOTO = id(900);
const TILL = id(500);
const PEAGE = id(601);
const REPAS = id(602);
const ACCOUNT = id(701);
const base: Expense = {
  id: id(1), status: 'proposed', checkReason: null, number: null, year: null, expenseDate: '2026-10-05', totalCentimes: 24000, vatCentimes: 4000, vatRateBp: 2000,
  paidFrom: null, cashRegisterId: null, categoryId: null, categoryName: null, supplierId: null, supplierName: null, projectId: null,
  photoPath: `file:${PHOTO}`, cancelReason: null,
};
const CONFIRMED: Expense = { ...base, id: id(2), status: 'confirmed', number: 7, year: 2026, totalCentimes: 15000, vatCentimes: 0, paidFrom: 'cash', cashRegisterId: TILL, categoryId: PEAGE, categoryName: 'Péage' };

type Categories = OpOutput<typeof expensesCategories>;
const OFF: Categories = { accounting: false, categories: [{ id: PEAGE, name: 'Péage', hasAccount: false }] };
const ON: Categories = { accounting: true, categories: [{ id: PEAGE, name: 'Péage', hasAccount: true }, { id: REPAS, name: 'Repas', hasAccount: false }] };
const account = (n: number, code: string, name: string, o: Partial<OpOutput<typeof ledgerAccounts>[number]> = {}): OpOutput<typeof ledgerAccounts>[number] => ({
  id: id(n), code, name, parentId: null, isGroup: false, fromTemplate: true, technical: false, active: true, partnerKind: null, isNonDeductible: false, ...o,
});
const CHART = [account(701, '61431', 'Voyages et déplacements'), account(702, '6143', 'Déplacements', { isGroup: true }), account(703, '5161', 'Caisse'), account(704, '6147', 'Services bancaires', { active: false }), account(705, '2355', 'Matériel informatique')];

const FINANCE = ['cash.view', 'payments.view', 'supplier_payments.view'];
const OWNER = [...FINANCE, 'expenses.view', 'expenses.confirm', 'ledger.view', 'ledger.setup'];
const RECOVERABLE = 'TVA récupérable pour cette catégorie ?';

/**
 * The server's side in memory: rows change state as the real ops do. `first` answers go out before the usual ones. `switchedOff`:
 * a category the list does not show, that its name brings back (app.create_expense_category).
 */
function mount(o: { rows?: Expense[]; categories?: Categories; switchedOff?: Categories['categories'][number]; permissions?: string[]; tills?: number; path?: string; habit?: OpOutput<typeof expensesHabit>; first?: FixtureEntry[] } = {}) {
  const rows = (o.rows ?? [base]).map((r) => ({ ...r }));
  const categories: Categories = structuredClone(o.categories ?? OFF);
  const row = (i: string) => rows.find((r) => r.id === i)!;
  const transport = fixtureTransport([
    ...(o.first ?? []),
    fixture(mePermissions, o.permissions ?? OWNER),
    fixture(moneyDirectorAccess, { enabled: true, owner: false, weekly: true, receivables: false, exposure: false, cash: true }),
    fixture(expensesList, (i) => rows.filter((r) => !i.status || r.status === i.status).slice(i.offset ?? 0, (i.offset ?? 0) + (i.limit ?? 100))),
    fixture(expensesGet, (i) => row(i.id)),
    fixture(expensesCategories, () => structuredClone(categories)),
    fixture(expensesHabit, o.habit ?? null),
    fixture(cashRegisters, Array.from({ length: o.tills ?? 1 }, (_, n) => ({ id: id(500 + n), name: `Caisse ${n + 1}`, photoPath: null, active: true, isDefault: false, balanceCentimes: 100_000 }))),
    fixture(ledgerAccounts, CHART),
    fixture(expensesCreateCategory, (i) => {
      const made = o.switchedOff ?? { id: id(650), name: i.name, hasAccount: false };
      categories.categories.push(made);
      return { id: made.id };
    }),
    fixture(ledgerRuleSave, (i) => {
      categories.categories.find((c) => c.id === i.scopeId)!.hasAccount = true;
      return { id: id(800) };
    }),
    fixture(expensesConfirm, (i) => {
      Object.assign(row(i.expenseId), { status: 'confirmed', number: 8, year: 2026 });
      return { id: i.expenseId };
    }),
    fixture(expensesReject, (i) => {
      row(i.expenseId).status = 'rejected';
      return { ok: true as const };
    }),
    fixture(expensesCancel, (i) => {
      Object.assign(row(i.expenseId), { status: 'cancelled', cancelReason: i.reason });
      return { id: i.expenseId };
    }),
    ...companyServer(),
  ], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Salma' } },
    'POST /v1/auth/step-up': { status: 200, body: { ok: true } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [o.path ?? '/a/finance/depenses'] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <RouterProvider router={router} />
    </SessionGate>,
  );
  const calls = (name: string) => transport.calls.filter((c) => c.name === name).map((c) => c.input as Record<string, unknown>);
  return { user: userEvent.setup(), router, calls, writes: () => transport.calls.filter((c) => /^(expenses\.(confirm|reject|cancel|create_category)|ledger\.rule_save)$/.test(c.name)).map((c) => c.name) };
}

const LONG = { timeout: 15_000 };
const card = (n: number) => screen.findByTestId(`expense-${id(n)}`, {}, LONG);
async function openConfirm(user: UserEvent, n = 1) {
  await user.click(within(await card(n)).getByRole('button', { name: 'Confirmer' }));
  const dialog = await screen.findByRole('dialog', { name: 'Confirmer la dépense' });
  await within(dialog).findByLabelText('Catégorie');
  const send = () => user.click(within(dialog).getByRole('button', { name: /^(Confirmer la dépense|Réessayer)$/ }));
  return { dialog, send, ui: within(dialog) };
}

afterEach(async () => {
  onlineManager.setOnline(true);
  await setLanguage('fr');
});

describe('Dépenses: confirm', () => {
  it('books off: the receipt is shown as read; paid by the cash box, confirmed once, then out of the list', async () => {
    const { user, calls, writes } = mount();
    const first = await card(1);
    expect(first).toHaveTextContent('240,00 DH');
    expect(first).toHaveTextContent('À confirmer');
    expect(first).toHaveTextContent('05/10/2026');
    expect(within(first).getByRole('link', { name: 'Voir le reçu' })).toHaveAttribute('href', `/v1/files/${PHOTO}`);
    expect(screen.getByText(/Une dépense à confirmer ne compte pas encore/)).toBeInTheDocument();

    const { ui, send } = await openConfirm(user);
    expect(ui.getByLabelText('Total payé, TVA comprise (DH)')).toHaveValue('240,00');
    expect(ui.getByLabelText('Dont TVA (DH)')).toHaveValue('40,00');
    expect(ui.getByLabelText('Date du reçu')).toHaveValue('05/10/2026');
    // the receipt does not say who paid: asked, never guessed
    await send();
    expect(ui.getByRole('alert')).toHaveTextContent('Choisissez la caisse ou la banque.');
    expect(ui.getByLabelText('Payée avec')).toHaveFocus();
    expect(writes()).toEqual([]);
    await user.selectOptions(ui.getByLabelText('Payée avec'), 'La caisse');
    expect(ui.queryByRole('alert')).toBeNull();
    expect(ui.getByLabelText('Caisse')).toHaveDisplayValue(/Caisse 1 · 1\s000,00\sDH/);
    await send();

    expect(await screen.findByText('Dépense confirmée.')).toBeInTheDocument();
    expect(calls('expenses.confirm')).toEqual([{
      clientEventId: expect.any(String),
      expenseId: id(1),
      fields: { totalCentimes: 24000, vatCentimes: 4000, expenseDate: '2026-10-05', categoryId: null, paidFrom: 'cash', cashRegisterId: TILL, bankAccountId: null },
    }]);
    expect(writes()).toEqual(['expenses.confirm']);
    expect(calls('ledger.accounts')).toEqual([]);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(await screen.findByText('Aucune dépense à confirmer. Les reçus approuvés dans Capture arrivent ici.')).toBeInTheDocument();
  }, 60_000);

  it('says what is missing, one thing at a time, and sends nothing until it is right; corrections are what is sent', async () => {
    const { user, calls, writes } = mount({ rows: [{ ...base, status: 'needs_check', totalCentimes: null, vatCentimes: null, expenseDate: null, photoPath: 'expenses/x.jpg' }], tills: 0 });
    const first = await card(1);
    expect(first).toHaveTextContent('À compléter');
    expect(first).toHaveTextContent('Montant à compléter');
    expect(first).toHaveTextContent('Date à compléter');
    expect(within(first).queryByRole('link')).toBeNull();
    const { ui, send } = await openConfirm(user);
    // no cash box: the bank, said in words
    expect(ui.getByText('Aucune caisse active : la dépense est payée par la banque.')).toBeInTheDocument();
    // the message is drawn before its field is brought into view: otherwise the one of the last field ends below the edge
    const drawn: boolean[] = [];
    Element.prototype.scrollIntoView = () => void drawn.push(ui.queryByRole('alert') !== null);
    onTestFinished(() => void Reflect.deleteProperty(Element.prototype, 'scrollIntoView'));
    const says = async (text: string) => {
      await send();
      expect(ui.getByRole('alert')).toHaveTextContent(text);
    };
    await says('Indiquez le total payé.');
    await user.type(ui.getByLabelText('Total payé, TVA comprise (DH)'), '99,90');
    await says('Indiquez la TVA. Écrivez 0 s’il n’y en a pas.');
    await user.type(ui.getByLabelText('Dont TVA (DH)'), '100');
    await says('La TVA ne peut pas dépasser le total payé.');
    await user.clear(ui.getByLabelText('Dont TVA (DH)'));
    await user.type(ui.getByLabelText('Dont TVA (DH)'), '0');
    await says('Indiquez la date du reçu.');
    await user.type(ui.getByLabelText('Date du reçu'), '01/01/2099{Tab}');
    await says('La date ne peut pas être dans le futur.');
    expect(drawn).toEqual([true, true, true, true, true]);
    expect(writes()).toEqual([]);
    await user.clear(ui.getByLabelText('Date du reçu'));
    await user.type(ui.getByLabelText('Date du reçu'), '06/10/2026{Tab}');
    await send();
    await waitFor(() => expect(calls('expenses.confirm')).toHaveLength(1));
    expect(calls('expenses.confirm')[0]!.fields).toEqual({ totalCentimes: 9990, vatCentimes: 0, vatRateBp: null, expenseDate: '2026-10-06', categoryId: null, paidFrom: 'bank', cashRegisterId: null, bankAccountId: null });
  }, 60_000);

  // Live test 2026-12-22 (payments, supplier bills): a mistyped date was saved as the one from before, without a word.
  it('a receipt date that does not exist: nothing is sent, the cursor is in the box; put right, that date is sent', async () => {
    const { user, calls, writes } = mount({ rows: [{ ...base, paidFrom: 'bank' }] });
    const { ui, send } = await openConfirm(user);
    const day = ui.getByLabelText('Date du reçu');
    await user.clear(day);
    await user.type(day, '31/11/2026');
    await send();
    expect(calls('expenses.confirm').map((c) => c.fields)).toEqual([]);
    expect(day).toHaveFocus();
    expect(day).toHaveValue('31/11/2026');
    expect(ui.getByRole('alert')).toHaveTextContent('Date invalide (jj/mm/aaaa)');
    await user.clear(day);
    await user.type(day, '30/11/2026');
    await send();
    expect(await screen.findByText('Dépense confirmée.')).toBeInTheDocument();
    expect(writes()).toEqual(['expenses.confirm']);
    expect(calls('expenses.confirm')[0]!.fields).toMatchObject({ expenseDate: '2026-11-30' });
  }, 60_000);

  it('23:30 on a device whose zone data is older than September 2026: a receipt of tomorrow is still in the future', async () => {
    const restore = oldMoroccoZoneData();
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-11-30T23:30:00Z') });
    onTestFinished(() => {
      vi.useRealTimers();
      restore();
    });
    const { user, calls } = mount({ rows: [{ ...base, paidFrom: 'bank', expenseDate: '2026-12-01' }] });
    const { ui, send } = await openConfirm(user);
    await send();
    expect(calls('expenses.confirm').map((c) => c.fields)).toEqual([]);
    expect(ui.getByRole('alert')).toHaveTextContent('La date ne peut pas être dans le futur.');
  }, 60_000);

  it.each([
    ['the VAT, read at 10 %: the rate the amounts now give', '240', '40', { totalCentimes: 24000, vatCentimes: 4000, vatRateBp: 2000 }],
    ['the total: two rates on the receipt, so none', '290', '30', { totalCentimes: 29000, vatCentimes: 3000, vatRateBp: null }],
    ['nothing, the same amounts typed again: the rate that was read stays', '240', '30', { totalCentimes: 24000, vatCentimes: 3000 }],
  ])('corrected: %s', async (_what, total, vat, sent) => {
    const { user, calls } = mount({ rows: [{ ...base, vatCentimes: 3000, vatRateBp: 1000, paidFrom: 'bank' }] });
    const { ui, send } = await openConfirm(user);
    for (const [label, text] of [['Total payé, TVA comprise (DH)', total], ['Dont TVA (DH)', vat]] as const) {
      await user.clear(ui.getByLabelText(label));
      await user.type(ui.getByLabelText(label), text);
    }
    await send();
    await waitFor(() => expect(calls('expenses.confirm')).toHaveLength(1));
    expect(calls('expenses.confirm')[0]!.fields).toEqual({ ...sent, expenseDate: '2026-10-05', categoryId: null, paidFrom: 'bank', cashRegisterId: null, bankAccountId: null });
  }, 60_000);

  it('books on: a category with an account goes straight through; one without asks its account and whether its VAT is recoverable, once, then confirms', async () => {
    const { user, calls, writes } = mount({ categories: ON, rows: [base, { ...base, id: id(3) }] });
    const one = await openConfirm(user);
    await user.selectOptions(one.ui.getByLabelText('Payée avec'), 'La banque');
    await one.send();
    expect(one.ui.getByRole('alert')).toHaveTextContent('Choisissez une catégorie.');
    await user.selectOptions(one.ui.getByLabelText('Catégorie'), 'Péage');
    expect(one.ui.queryByLabelText('Compte comptable')).toBeNull();
    await one.send();
    await waitFor(() => expect(writes()).toEqual(['expenses.confirm']));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());

    const two = await openConfirm(user, 3);
    await user.selectOptions(two.ui.getByLabelText('Payée avec'), 'La caisse');
    await user.selectOptions(two.ui.getByLabelText('Catégorie'), 'Repas (compte à choisir)');
    const field = await two.ui.findByLabelText('Compte comptable');
    await user.type(field, '5161');
    await two.send();
    expect(two.ui.getByRole('alert')).toHaveTextContent('Choisissez un compte proposé dans la liste.');
    await user.clear(field);
    await user.type(field, '61431 Voyages et déplacements');
    // the VAT: nothing is chosen in advance, the hint says when it is generally « Non », and it must be answered
    const recoverable = two.ui.getByLabelText(RECOVERABLE);
    expect(recoverable).toHaveDisplayValue('Choisissez');
    expect(recoverable).toHaveAccessibleDescription(/^En général non pour les repas, les réceptions et les voitures de tourisme\./);
    await two.send();
    expect(two.ui.getByRole('alert')).toHaveTextContent('Choisissez Oui ou Non.');
    expect(recoverable).toHaveFocus();
    // another category in between: both questions are asked again, nothing is carried over
    await user.selectOptions(recoverable, 'Oui');
    await user.selectOptions(two.ui.getByLabelText('Catégorie'), 'Péage');
    expect(two.ui.queryByLabelText(RECOVERABLE)).toBeNull();
    await user.selectOptions(two.ui.getByLabelText('Catégorie'), 'Repas (compte à choisir)');
    expect(await two.ui.findByLabelText(RECOVERABLE)).toHaveDisplayValue('Choisissez');
    await user.type(two.ui.getByLabelText('Compte comptable'), '61431');
    await user.selectOptions(two.ui.getByLabelText(RECOVERABLE), 'Non');
    expect(writes()).toEqual(['expenses.confirm']);
    await two.send();
    await waitFor(() => expect(writes()).toEqual(['expenses.confirm', 'ledger.rule_save', 'expenses.confirm']));
    expect(calls('ledger.rule_save')).toEqual([{ key: 'expense_default', scopeType: 'expense_category', scopeId: REPAS, vatRateBp: null, accountId: ACCOUNT, vatDeductible: false }]);
    expect(calls('expenses.confirm')[1]!.fields).toMatchObject({ categoryId: REPAS, paidFrom: 'cash', cashRegisterId: TILL });
  }, 60_000);

  it('books on, no category yet: the owner makes one with its account in the same dialog', async () => {
    const { user, calls, writes } = mount({ categories: { accounting: true, categories: [] }, rows: [{ ...base, paidFrom: 'bank' }] });
    const { ui, send } = await openConfirm(user);
    await user.selectOptions(ui.getByLabelText('Catégorie'), 'Nouvelle catégorie…');
    await send();
    expect(ui.getByRole('alert')).toHaveTextContent('Donnez un nom à la catégorie.');
    await user.type(ui.getByLabelText('Nom de la catégorie'), 'Parking');
    await user.type(await ui.findByLabelText('Compte comptable'), '61431');
    await user.selectOptions(ui.getByLabelText(RECOVERABLE), 'Oui');
    await send();
    expect(await screen.findByText('Dépense confirmée.')).toBeInTheDocument();
    expect(writes()).toEqual(['expenses.create_category', 'ledger.rule_save', 'expenses.confirm']);
    expect(calls('expenses.create_category')).toEqual([{ name: 'Parking' }]);
    expect(calls('ledger.rule_save')[0]).toMatchObject({ scopeId: id(650), accountId: ACCOUNT, vatDeductible: true });
    expect(calls('expenses.confirm')[0]!.fields).toMatchObject({ categoryId: id(650) });
  }, 60_000);

  it('« Nouvelle catégorie » with a name of the list: it is that category, said so, and its account and VAT answer are not asked nor replaced', async () => {
    const { user, calls, writes } = mount({ categories: ON, rows: [{ ...base, paidFrom: 'bank' }] });
    const { ui, send } = await openConfirm(user);
    await user.selectOptions(ui.getByLabelText('Catégorie'), 'Nouvelle catégorie…');
    // filled for a new one, before the name gives an existing one
    await user.type(await ui.findByLabelText('Compte comptable'), '2355');
    await user.selectOptions(ui.getByLabelText(RECOVERABLE), 'Oui');
    await user.type(ui.getByLabelText('Nom de la catégorie'), '  péage ');
    expect(ui.getByText('Cette catégorie existe déjà. Son compte et son choix de TVA restent les mêmes.')).toBeInTheDocument();
    expect(ui.queryByLabelText('Compte comptable')).toBeNull();
    expect(ui.queryByLabelText(RECOVERABLE)).toBeNull();
    await send();
    expect(await screen.findByText('Dépense confirmée.')).toBeInTheDocument();
    expect(writes()).toEqual(['expenses.confirm']);
    expect(calls('expenses.confirm')[0]!.fields).toMatchObject({ categoryId: PEAGE });
  }, 60_000);

  it('the name of a category that was switched off, with its account: it comes back as it was, nothing is replaced', async () => {
    const { user, calls, writes } = mount({ categories: ON, switchedOff: { id: id(651), name: 'Parking', hasAccount: true }, rows: [{ ...base, paidFrom: 'bank' }] });
    const { ui, send } = await openConfirm(user);
    await user.selectOptions(ui.getByLabelText('Catégorie'), 'Nouvelle catégorie…');
    await user.type(ui.getByLabelText('Nom de la catégorie'), 'parking');
    await user.type(await ui.findByLabelText('Compte comptable'), '2355');
    await user.selectOptions(ui.getByLabelText(RECOVERABLE), 'Oui');
    await send();
    expect(await screen.findByText('Dépense confirmée.')).toBeInTheDocument();
    expect(writes()).toEqual(['expenses.create_category', 'expenses.confirm']);
    expect(calls('expenses.confirm')[0]!.fields).toMatchObject({ categoryId: id(651) });
  }, 60_000);

  it('someone else gave the category its account while the dialog was open: theirs stays', async () => {
    const linked: Categories = { accounting: true, categories: ON.categories.map((c) => ({ ...c, hasAccount: true })) };
    const { user, writes } = mount({ categories: linked, rows: [{ ...base, paidFrom: 'bank' }], first: [fixture(expensesCategories, ON)] });
    const { ui, send } = await openConfirm(user);
    await user.selectOptions(ui.getByLabelText('Catégorie'), 'Repas (compte à choisir)');
    await user.type(await ui.findByLabelText('Compte comptable'), '61431');
    await user.selectOptions(ui.getByLabelText(RECOVERABLE), 'Oui');
    await send();
    expect(await screen.findByText('Dépense confirmée.')).toBeInTheDocument();
    expect(writes()).toEqual(['expenses.confirm']);
  }, 60_000);

  it('books on, without the accounting rights: the dialog says who can, offers no new category and sends nothing', async () => {
    const { user, calls, writes } = mount({ categories: ON, rows: [{ ...base, paidFrom: 'bank', categoryId: REPAS }], permissions: [...FINANCE, 'expenses.view', 'expenses.confirm'] });
    const { ui, send } = await openConfirm(user);
    expect(ui.getByText(/demandez au propriétaire de la société ou au responsable des finances de confirmer cette dépense/)).toBeInTheDocument();
    expect(ui.queryByRole('option', { name: 'Nouvelle catégorie…' })).toBeNull();
    await send();
    expect([writes(), calls('ledger.accounts')]).toEqual([[], []]);
    await user.selectOptions(ui.getByLabelText('Catégorie'), 'Péage');
    await send();
    await waitFor(() => expect(writes()).toEqual(['expenses.confirm']));
  }, 60_000);

  it('the accounts are slow to come: Confirmer waits for them, the form stays', async () => {
    let come = () => {};
    const slow = new Promise<Answer>((ok) => { come = () => ok({ status: 200, body: { data: CHART } }); });
    const { user, writes } = mount({ categories: ON, rows: [{ ...base, paidFrom: 'bank' }], first: [{ op: ledgerAccounts, answer: () => slow as never }] });
    const { ui, send } = await openConfirm(user);
    expect(ui.getByRole('button', { name: 'Confirmer la dépense' })).toBeEnabled();
    await user.selectOptions(ui.getByLabelText('Catégorie'), 'Repas (compte à choisir)');
    expect(ui.getByRole('button', { name: 'Confirmer la dépense' })).toBeDisabled();
    expect(ui.getByLabelText('Total payé, TVA comprise (DH)')).toHaveValue('240,00');
    come();
    await user.type(await ui.findByLabelText('Compte comptable'), '61431');
    await user.selectOptions(ui.getByLabelText(RECOVERABLE), 'Non');
    await send();
    expect(await screen.findByText('Dépense confirmée.')).toBeInTheDocument();
    expect(writes()).toEqual(['ledger.rule_save', 'expenses.confirm']);
  }, 60_000);

  it('offline when the accounts are needed: said, never loading for ever; back online, the form is as it was left', async () => {
    const { user } = mount({ categories: ON, rows: [{ ...base, paidFrom: 'bank' }] });
    const { ui } = await openConfirm(user);
    await user.clear(ui.getByLabelText('Total payé, TVA comprise (DH)'));
    await user.type(ui.getByLabelText('Total payé, TVA comprise (DH)'), '250');
    act(() => onlineManager.setOnline(false));
    await user.selectOptions(ui.getByLabelText('Catégorie'), 'Repas (compte à choisir)');
    expect(await ui.findByRole('alert')).toHaveTextContent('Pas de connexion au serveur.');
    expect(ui.getByRole('button', { name: 'Confirmer la dépense' })).toBeDisabled();
    act(() => onlineManager.setOnline(true));
    expect(await ui.findByLabelText('Compte comptable')).toBeInTheDocument();
    expect(ui.getByLabelText('Total payé, TVA comprise (DH)')).toHaveValue('250');
    expect(ui.getByRole('button', { name: 'Confirmer la dépense' })).toBeEnabled();
  }, 60_000);

  it('the server asks the PIN: the PIN dialog, then the same request with the same event id', async () => {
    const { user, calls } = mount({ rows: [{ ...base, paidFrom: 'bank', totalCentimes: 250_000 }], first: [failure(expensesConfirm, 401, 'pin_required')] });
    const { send } = await openConfirm(user);
    await send();
    expect(await screen.findByText('Confirmez avec votre code PIN')).toBeInTheDocument();
    await user.type(screen.getByLabelText(/^Code PIN/), '482913');
    await user.click(screen.getByRole('button', { name: 'Valider' }));
    expect(await screen.findByText('Dépense confirmée.')).toBeInTheDocument();
    const sent = calls('expenses.confirm');
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
  }, 60_000);

  it('a refusal is said in words, keeps what was typed and can be tried again; the account just chosen is not asked twice', async () => {
    const { user, calls, writes } = mount({ categories: ON, rows: [{ ...base, paidFrom: 'cash' }], first: [failure(expensesConfirm, 409, 'insufficient_cash'), failure(expensesConfirm, 409, 'period_locked')] });
    const { ui, send } = await openConfirm(user);
    await user.selectOptions(ui.getByLabelText('Catégorie'), 'Repas (compte à choisir)');
    await user.type(await ui.findByLabelText('Compte comptable'), '61431');
    await user.selectOptions(ui.getByLabelText(RECOVERABLE), 'Non');
    await send();
    expect(await ui.findByRole('alert')).toHaveTextContent("La caisse ne contient pas assez d'espèces. Approvisionnez la caisse, puis recommencez.");
    // the account chosen a moment ago is kept: not asked again
    await waitFor(() => expect(ui.queryByLabelText('Compte comptable')).toBeNull());
    await user.selectOptions(ui.getByLabelText('Payée avec'), 'La banque');
    await send();
    await waitFor(() => expect(ui.getByRole('alert')).toHaveTextContent('Ce mois est verrouillé'));
    await send();
    expect(await screen.findByText('Dépense confirmée.')).toBeInTheDocument();
    expect(writes()).toEqual(['ledger.rule_save', 'expenses.confirm', 'expenses.confirm', 'expenses.confirm']);
    // nothing was written by a refusal: each try is a new event
    expect(new Set(calls('expenses.confirm').map((c) => c.clientEventId)).size).toBe(3);
  }, 60_000);

  it('already confirmed by someone else: the message stays although the row has left the list', async () => {
    const { user } = mount({ rows: [{ ...base, paidFrom: 'bank' }], first: [
      { op: expensesConfirm, answer: () => ({ status: 409, body: { code: 'already_decided' } }) },
      fixture(expensesList, [{ ...base, paidFrom: 'bank' }]), fixture(expensesList, []), fixture(expensesList, []),
    ] });
    const { ui, send } = await openConfirm(user);
    await send();
    expect(await ui.findByRole('alert')).toHaveTextContent('Déjà fait');
    expect(await screen.findByText(/Aucune dépense à confirmer/)).toBeInTheDocument();
    expect(ui.getByRole('alert')).toBeInTheDocument();
  }, 60_000);
});

describe('Dépenses: reject and cancel', () => {
  it('Rejeter says it counts nowhere, then sends only the expense', async () => {
    const { user, calls } = mount();
    await user.click(within(await card(1)).getByRole('button', { name: 'Rejeter' }));
    const dialog = await screen.findByRole('dialog', { name: 'Rejeter cette dépense ?' });
    expect(dialog).toHaveTextContent('Elle ne comptera nulle part. Rien n’est pris dans la caisse ni à la banque.');
    await user.click(within(dialog).getByRole('button', { name: 'Rejeter la dépense' }));
    expect(await screen.findByText('Dépense rejetée.')).toBeInTheDocument();
    expect(calls('expenses.reject')).toEqual([{ expenseId: id(1) }]);
  }, 60_000);

  it('Annuler a confirmed one: says the cash comes back, wants a reason, sends it', async () => {
    const { user, calls } = mount({ rows: [CONFIRMED] });
    expect(await screen.findByText(/Aucune dépense à confirmer/, {}, LONG)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Confirmées' }));
    const row = await card(2);
    for (const text of ['Confirmée', '150,00 DH', 'Péage', 'Payée par la caisse', 'N° 7/2026']) expect(row).toHaveTextContent(text);
    await user.click(within(row).getByRole('button', { name: 'Annuler la dépense' }));
    const dialog = await screen.findByRole('dialog', { name: 'Annuler cette dépense ?' });
    expect(dialog).toHaveTextContent('l’argent revient dans la caisse');
    await user.click(within(dialog).getByRole('button', { name: 'Annuler la dépense' }));
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Indiquez le motif.');
    expect(calls('expenses.cancel')).toEqual([]);
    await user.type(within(dialog).getByLabelText('Motif de l’annulation'), 'Payée deux fois');
    await user.click(within(dialog).getByRole('button', { name: 'Annuler la dépense' }));
    expect(await screen.findByText('Dépense annulée.')).toBeInTheDocument();
    expect(calls('expenses.cancel')).toEqual([{ clientEventId: expect.any(String), expenseId: id(2), reason: 'Payée deux fois' }]);
    await user.click(screen.getByRole('button', { name: 'Toutes' }));
    expect(await card(2)).toHaveTextContent('Payée deux fois');
    expect(within(await card(2)).queryByRole('button')).toBeNull();
  }, 60_000);

  it('matched to a bank statement line: said in words, in French and Arabic, and the expense stays', async () => {
    const { user } = mount({ rows: [{ ...CONFIRMED, paidFrom: 'bank' }], first: [failure(expensesCancel, 409, 'bank_matched')] });
    expect(await screen.findByText(/Aucune dépense à confirmer/, {}, LONG)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Confirmées' }));
    await user.click(within(await card(2)).getByRole('button', { name: 'Annuler la dépense' }));
    const dialog = await screen.findByRole('dialog', { name: 'Annuler cette dépense ?' });
    await user.type(within(dialog).getByLabelText('Motif de l’annulation'), 'Doublon');
    await user.click(within(dialog).getByRole('button', { name: 'Annuler la dépense' }));
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('Cette opération est rapprochée d’une ligne de relevé bancaire : ouvrez d’abord « Rapprocher » et annulez ce lien. Rien n’a été modifié.');
    await act(() => setLanguage('ar'));
    expect(await screen.findByText('هذه العملية مطابَقة مع سطر في كشف البنك: افتح أولاً «المطابقة البنكية» وألغِ هذا الربط. لم يتغير أي شيء.')).toBeInTheDocument();
  }, 60_000);
});

describe('Dépenses: who sees what, and the states of the page', () => {
  it('Dépenses is in the Finance menu for who holds expenses.view; without it the page is not offered', async () => {
    mount();
    expect(await screen.findByRole('link', { name: 'Dépenses' }, LONG)).toHaveAttribute('href', '/a/finance/depenses');
  }, 60_000);

  it('without expenses.view: no menu entry, nothing asked', async () => {
    const { calls } = mount({ permissions: FINANCE, path: '/a/finance/tresorerie' });
    await waitFor(() => expect(calls('money.director_access')).toHaveLength(1), LONG);
    expect(screen.queryByRole('link', { name: 'Dépenses' })).toBeNull();
    expect(calls('expenses.list')).toEqual([]);
  }, 60_000);

  it('expenses.view alone reads the list: no button, and the page says someone else decides', async () => {
    mount({ rows: [base, CONFIRMED], permissions: [...FINANCE, 'expenses.view'] });
    expect(within(await card(1)).queryByRole('button')).toBeNull();
    expect(screen.getByText(/Une personne autorisée la confirme ou la rejette\./)).toBeInTheDocument();
  }, 60_000);

  it('?id= (from Capture) shows that expense alone, whatever its state, with the way back to the list', async () => {
    const { user, router, calls } = mount({ rows: [base, CONFIRMED], path: `/a/finance/depenses?id=${id(2)}` });
    expect(await card(2)).toHaveTextContent('Confirmée');
    expect(screen.queryByTestId(`expense-${id(1)}`)).toBeNull();
    expect(calls('expenses.list')).toEqual([]);
    await user.click(screen.getByRole('link', { name: 'Toutes les dépenses' }));
    expect(await card(1)).toBeInTheDocument();
    expect(router.state.location.search).toBe('');
  }, 60_000);

  it('?id= of a proposal: confirmed on the spot, the card then says so', async () => {
    const { user } = mount({ rows: [{ ...base, paidFrom: 'bank' }], path: `/a/finance/depenses?id=${id(1)}` });
    const { send } = await openConfirm(user);
    await send();
    await waitFor(async () => expect(await card(1)).toHaveTextContent('Confirmée'));
    expect(await card(1)).toHaveTextContent('N° 8/2026');
  }, 60_000);

  it('a failed read is said and can be retried', async () => {
    const { user } = mount({ first: [failure(expensesList, 403, 'forbidden_role')] });
    await user.click(await screen.findByRole('button', { name: 'Réessayer' }, LONG));
    expect(await card(1)).toBeInTheDocument();
  }, 60_000);

  it('À confirmer: when the server answers as many as it can, the page says the list may go on', async () => {
    const waiting = (n: number) => Array.from({ length: n }, (_, i) => ({ ...base, id: id(2000 + i) }));
    const { user } = mount({ rows: [...waiting(200), { ...base, status: 'needs_check' }] });
    expect(await card(1)).toHaveTextContent('À compléter');
    expect(await card(2199)).toBeInTheDocument();
    expect(screen.getByText('La liste est peut-être incomplète. Traitez ces dépenses pour voir les suivantes.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Confirmées' }));
    expect(await screen.findByText('Aucune dépense confirmée pour le moment.')).toBeInTheDocument();
    expect(screen.queryByText(/peut-être incomplète/)).toBeNull();
  }, 60_000);

  it('Toutes goes by pages of 100', async () => {
    const rows = Array.from({ length: 101 }, (_, n) => ({ ...CONFIRMED, id: id(1000 + n), number: n + 1 }));
    const { user, calls } = mount({ rows });
    await user.click(await screen.findByRole('button', { name: 'Toutes' }, LONG));
    expect(await card(1099)).toBeInTheDocument();
    expect(screen.queryByTestId(`expense-${id(1100)}`)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Page suivante' }));
    expect(await card(1100)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Page suivante' })).toBeNull();
    expect(calls('expenses.list').at(-1)).toEqual({ status: null, offset: 100, limit: 101 });
  }, 60_000);

  it('reads in Arabic, with Western digits and the amounts left to right', async () => {
    await setLanguage('ar');
    const { user } = mount({ rows: [{ ...base, paidFrom: 'cash' }] });
    const row = await card(1);
    expect(row).toHaveTextContent('في انتظار التأكيد');
    expect(within(row).getByText(/240,00/)).toHaveAttribute('dir', 'ltr');
    await user.click(within(row).getByRole('button', { name: 'تأكيد' }));
    const dialog = await screen.findByRole('dialog', { name: 'تأكيد المصروف' });
    expect(await within(dialog).findByLabelText('المبلغ المؤدى مع الضريبة (DH)')).toHaveValue('240,00');
    expect(document.body.textContent).not.toMatch(/[\u0660-\u0669\u06F0-\u06F9]/);
    expect(document.body.textContent).not.toMatch(/expenses\.|money\./);
    await user.click(within(dialog).getByRole('button', { name: 'تأكيد المصروف' }));
    expect(await screen.findByText('تم تأكيد المصروف.')).toBeInTheDocument();
  }, 60_000);
});

describe('Dépenses: as the last times', () => {
  const USUAL = { shop: 'Station Test', category: { id: PEAGE, times: 3 }, paid: { from: 'cash' as const, cashRegisterId: TILL, bankAccountId: null, times: 2 } };

  it('the category and the cash box of the last times come chosen and say so; nothing is sent before Confirmer', async () => {
    const { user, calls, writes } = mount({ habit: USUAL });
    const { ui, send } = await openConfirm(user);
    expect(ui.getByLabelText('Catégorie')).toHaveValue(PEAGE);
    expect(ui.getByLabelText('Catégorie')).toHaveAccessibleDescription(/^Comme les 3 dernières fois chez .?Station Test.?\.$/);
    expect(ui.getByLabelText('Payée avec')).toHaveValue('cash');
    expect(ui.getByLabelText('Payée avec')).toHaveAccessibleDescription(/^Comme les 2 dernières fois chez .?Station Test.?\.$/);
    expect(calls('expenses.habit')).toEqual([{ expenseId: id(1) }]);
    expect(writes()).toEqual([]);
    await send();
    await waitFor(() => expect(calls('expenses.confirm')).toHaveLength(1));
    expect(calls('expenses.confirm')[0]!.fields).toMatchObject({ categoryId: PEAGE, paidFrom: 'cash', cashRegisterId: TILL });
  }, 60_000);

  it('the person’s own choice wins, also « Sans catégorie », and the sentence goes', async () => {
    const { user, calls } = mount({ habit: USUAL });
    const { ui, send } = await openConfirm(user);
    await user.selectOptions(ui.getByLabelText('Catégorie'), 'Sans catégorie');
    await user.selectOptions(ui.getByLabelText('Payée avec'), 'La banque');
    expect(ui.queryByText(/dernières fois/)).toBeNull();
    await send();
    await waitFor(() => expect(calls('expenses.confirm')).toHaveLength(1));
    expect(calls('expenses.confirm')[0]!.fields).toMatchObject({ categoryId: null, paidFrom: 'bank', cashRegisterId: null });
  }, 60_000);

  it('what the receipt says wins over the habit', async () => {
    const { user } = mount({ rows: [{ ...base, paidFrom: 'bank' }], habit: USUAL });
    const { ui } = await openConfirm(user);
    expect(ui.getByLabelText('Payée avec')).toHaveValue('bank');
    expect(ui.queryByText(/2 dernières fois/)).toBeNull();
    expect(ui.getByText(/3 dernières fois/)).toBeInTheDocument();
  }, 60_000);

  it('a category, cash box or bank account this person is not shown is not used; a failure is silent: the form asks as before', async () => {
    const gone = { shop: null, category: { id: id(999), times: 4 }, paid: { from: 'cash' as const, cashRegisterId: id(998), bankAccountId: null, times: 4 } };
    for (const o of [{ habit: gone }, { habit: { ...gone, paid: { ...gone.paid, from: 'bank' as const, cashRegisterId: null, bankAccountId: id(997) } } }, { first: [failure(expensesHabit, 500, 'internal')] }]) {
      const { user, writes } = mount(o);
      const { ui, send } = await openConfirm(user);
      expect(ui.getByLabelText('Catégorie')).toHaveValue('');
      expect(ui.queryByText(/dernières fois/)).toBeNull();
      await send();
      expect(ui.getByRole('alert')).toHaveTextContent('Choisissez la caisse ou la banque.');
      expect(writes()).toEqual([]);
      cleanup();
    }
  }, 60_000);
});

describe('Dépenses: pure parts', () => {
  it('only our own files have a photo link', () => {
    expect(receiptUrl(`file:${PHOTO}`)).toBe(`/v1/files/${PHOTO}`);
    for (const path of ['expenses/a.jpg', 'file:../x', 'https://example.com/a.jpg', '']) expect(receiptUrl(path)).toBeNull();
  });

  it('the rate the amounts give: 10 % or 20 % to the centime, else unknown', () => {
    for (const [total, vat, rate] of [
      [24000, 4000, 2000], [11000, 1000, 1000], [500, 83, 2000], [12345, 1122, 1000],
      [29000, 3000, null], [10700, 700, null], [11400, 1400, null], [24000, 0, null], [10, 1, null], [100, 100, null],
    ] as const) expect(vatRateOf(total, vat), `${total} / ${vat}`).toBe(rate);
    // a VAT worked out from the total, rounded to the centime, always gives its own rate back
    for (let total = 100; total < 5_000; total += 1) {
      for (const bp of [1000, 2000]) expect(vatRateOf(total, Math.round((total * bp) / (10_000 + bp))), `${total} at ${bp}`).toBe(bp);
    }
  });

  it('an expense goes to an active charge (6) or asset (2) account, never a group', () => {
    expect(expenseAccounts(CHART).map((a) => a.code)).toEqual(['61431', '2355']);
  });
});
