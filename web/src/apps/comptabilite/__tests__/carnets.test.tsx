// Carnets screen: the list with its filters, « Nouveau carnet » (instrument_books.create), the stubs sheet,
// the rights (view = supplier_payments.view, create = cheques.issue) and the same text in Arabic with Western digits.
import {
  instrumentBookAccounts,
  instrumentBooksCreate,
  instrumentBooksGet,
  instrumentBooksList,
  mePermissions,
  type OpInput,
} from '@erp/contract';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { i18n } from '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { companyServer } from '../../fixtures';
import { bookHasNumber, bookProblem, filterBooks, leafNumbers, leavesLeft, NO_FILTERS } from '../carnets';

const VIEWS: ViewRenderers = { list: () => null, form: () => null, preview: () => null };

const ACCOUNT = '10000000-0000-4000-8000-0000000000a1';
const OTHER_ACCOUNT = '10000000-0000-4000-8000-0000000000a2';
const BOOK_1 = '10000000-0000-4000-8000-0000000000b1';
const BOOK_2 = '10000000-0000-4000-8000-0000000000b2';
const NEW_ID = '10000000-0000-4000-8000-0000000000b3';

const books = [
  { id: BOOK_1, kind: 'cheque' as const, bankAccountId: ACCOUNT, series: 'A', firstNumber: '0000001', lastNumber: '0000025', receivedOn: '2026-11-02', status: 'active' as const, note: null },
  { id: BOOK_2, kind: 'lcn' as const, bankAccountId: OTHER_ACCOUNT, series: '', firstNumber: '100', lastNumber: '149', receivedOn: '2026-10-01', status: 'closed' as const, note: null },
];
const leaf = (n: string, state: 'free' | 'used' | 'spoiled') => ({
  id: `20000000-0000-4000-8000-${n.padStart(12, '0')}`, number: n, state, issuedInstrumentId: null, spoiledReason: null, spoiledBy: null, spoiledAt: null, photoFileId: null,
});
const detail = (b: (typeof books)[number], leaves: ReturnType<typeof leaf>[]) => ({
  ...b, createdBy: '30000000-0000-4000-8000-000000000001', createdAt: '2026-11-02T08:00:00Z', leaves,
});
const accounts = [
  { id: ACCOUNT, label: 'Compte courant', bankName: 'Attijariwafa' },
  { id: OTHER_ACCOUNT, label: 'Compte LCN', bankName: 'CIH' },
];

function renderApp(permissions: string[], extra: FixtureEntry[] = [], bankAccounts = accounts) {
  const entries: FixtureEntry[] = [
    fixture(mePermissions, permissions),
    ...companyServer(),
    fixture(instrumentBooksList, books),
    fixture(instrumentBookAccounts, bankAccounts),
    fixture(instrumentBooksGet, (raw) => {
      const { id } = raw as { id: string };
      return id === BOOK_1
        ? detail(books[0]!, [leaf('0000001', 'used'), leaf('0000002', 'spoiled'), leaf('0000003', 'free'), leaf('0000004', 'free')])
        : detail(books[1]!, [leaf('100', 'free')]);
    }),
    ...extra,
  ];
  const transport = fixtureTransport(entries, { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Nadia' } } });
  const router = createMemoryRouter(appRoutes(), { initialEntries: ['/a/comptabilite/carnets'] });
  const user = userEvent.setup();
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { user, calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

describe('Carnets rules (pure)', () => {
  it('counts the free leaves only', () => {
    expect(leavesLeft(detail(books[0]!, [leaf('1', 'used'), leaf('2', 'free'), leaf('3', 'spoiled'), leaf('4', 'free')]))).toBe(2);
  });
  it('finds a number in a book (part of an end, or between the two ends)', () => {
    expect(bookHasNumber(books[0]!, '')).toBe(true);
    expect(bookHasNumber(books[0]!, '0000010')).toBe(true);
    expect(bookHasNumber(books[0]!, '0000026')).toBe(false);
    expect(bookHasNumber(books[1]!, '120')).toBe(true);
    expect(bookHasNumber(books[1]!, 'abc')).toBe(false);
  });
  it('filters on type, account, status and number together', () => {
    expect(filterBooks(books, NO_FILTERS)).toHaveLength(2);
    expect(filterBooks(books, { ...NO_FILTERS, kind: 'lcn' }).map((b) => b.id)).toEqual([BOOK_2]);
    expect(filterBooks(books, { ...NO_FILTERS, accountId: ACCOUNT }).map((b) => b.id)).toEqual([BOOK_1]);
    expect(filterBooks(books, { ...NO_FILTERS, status: 'closed' }).map((b) => b.id)).toEqual([BOOK_2]);
    expect(filterBooks(books, { ...NO_FILTERS, number: '000000' }).map((b) => b.id)).toEqual([BOOK_1]);
  });
  it('checks the numbers like the server', () => {
    expect(bookProblem('cheque', '0000001', '0000050')).toBeNull();
    expect(bookProblem('cheque', '001', '050')).toBe('invalidLength');
    expect(bookProblem('lcn', '001', '050')).toBeNull();
    expect(bookProblem('lcn', '001', '05')).toBe('invalidLength');
    expect(bookProblem('lcn', '050', '001')).toBe('invalidRange');
    expect(bookProblem('lcn', '0001', '0600')).toBe('tooMany');
    expect(bookProblem('lcn', '00a', '010')).toBe('invalidNumbers');
  });
  it('lists the leaf numbers in order', () => {
    expect(leafNumbers({ leaves: [leaf('0000010', 'free'), leaf('0000002', 'free')] })).toEqual(['0000002', '0000010']);
  });
});

describe('Carnets screen', { timeout: 30_000 }, () => {
  it('lists the books with leaves left and filters them', async () => {
    const { user } = renderApp(['supplier_payments.view', 'cheques.issue']);
    const table = await screen.findByRole('table', {}, { timeout: 8000 });
    const first = (await within(table).findByText('0000001')).closest('tr')!;
    expect(within(first).getByText('Attijariwafa — Compte courant')).toBeVisible();
    expect(within(first).getByText('En cours')).toBeVisible();
    await waitFor(() => expect(within(first).getByText('2')).toBeVisible());
    expect(within(table).getByText('Clos')).toBeVisible();

    await user.selectOptions(screen.getByLabelText('Type'), 'lcn');
    expect(within(screen.getByRole('table')).queryByText('0000001')).toBeNull();
    expect(within(screen.getByRole('table')).getByText('100')).toBeVisible();
    await user.selectOptions(screen.getByLabelText('Type'), '');
    await user.selectOptions(screen.getByLabelText('Statut'), 'active');
    expect(within(screen.getByRole('table')).queryByText('100')).toBeNull();
    await user.selectOptions(screen.getByLabelText('Statut'), '');
    await user.type(screen.getByLabelText('Rechercher un numéro'), '120');
    expect(within(screen.getByRole('table')).queryByText('0000001')).toBeNull();
    expect(within(screen.getByRole('table')).getByText('100')).toBeVisible();
  });

  it('without cheques.issue: sees bank account names & filter, no « Nouveau carnet » (#509)', async () => {
    const { user, calls } = renderApp(['supplier_payments.view']);
    const table = await screen.findByRole('table', {}, { timeout: 8000 });
    expect(table.closest('.o-pf-scroll')).not.toBeNull();
    expect(table).toHaveClass('o-list', 'o-pf-table', 'o-carnets-table');
    const first = (await within(table).findByText('0000001')).closest('tr')!;
    expect(within(first).getByText('Attijariwafa — Compte courant')).toBeVisible();
    expect(within(table).getByText('CIH — Compte LCN')).toBeVisible();
    expect(calls(instrumentBookAccounts.name).length).toBeGreaterThanOrEqual(1);
    expect(screen.queryByRole('button', { name: 'Nouveau carnet' })).toBeNull();

    // Filter by bank account works for read-only users too
    const accountFilter = screen.getByLabelText('Compte bancaire');
    await user.selectOptions(accountFilter, OTHER_ACCOUNT);
    expect(within(screen.getByRole('table')).queryByText('0000001')).toBeNull();
    expect(within(screen.getByRole('table')).getByText('100')).toBeVisible();
    await user.selectOptions(accountFilter, '');

    // Actions cell & stubs button carry the non-clipping responsive hooks; LTR values stay in <bdi dir="ltr"> so <td> inherits RTL
    const actionsCell = first.querySelector('td.o-carnets-actions');
    expect(actionsCell).not.toBeNull();
    expect(actionsCell?.querySelector('button.o-carnets-stubs-btn')).toHaveTextContent('Imprimer les talons');
    const cells = [...first.querySelectorAll('td')];
    for (const td of cells) {
      expect(td.getAttribute('data-label')).toBeTruthy();
      expect(td.getAttribute('dir')).toBeNull();
    }
    for (const idx of [2, 3, 4, 5]) {
      const bdi = cells[idx]!.querySelector('bdi[dir="ltr"]');
      expect(bdi).not.toBeNull();
      expect(bdi?.textContent).toBeTruthy();
    }
  });

  it('creates a cheque book with the existing op and refuses a bad length before sending', async () => {
    const { user, calls } = renderApp(['supplier_payments.view', 'cheques.issue'], [
      fixture(instrumentBooksCreate, () => ({ id: NEW_ID })),
    ]);
    await user.click(await screen.findByRole('button', { name: 'Nouveau carnet' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouveau carnet' });
    const form = within(dialog);
    await waitFor(() => expect(form.getByRole('option', { name: 'Attijariwafa — Compte courant' })).toBeInTheDocument());
    await user.selectOptions(form.getByLabelText('Compte bancaire'), ACCOUNT);
    await user.type(form.getByLabelText('Série'), 'B');
    await user.type(form.getByLabelText('Premier feuillet'), '123');
    await user.type(form.getByLabelText('Dernier feuillet'), '150');
    await user.click(form.getByRole('button', { name: 'Créer le carnet' }));
    expect(await form.findByRole('alert')).toHaveTextContent('7 pour un chèque');
    expect(calls(instrumentBooksCreate.name)).toHaveLength(0);

    fireEvent.change(form.getByLabelText('Premier feuillet'), { target: { value: '0000123' } });
    fireEvent.change(form.getByLabelText('Dernier feuillet'), { target: { value: '0000150' } });
    await user.click(form.getByRole('button', { name: 'Créer le carnet' }));
    await waitFor(() => expect(calls(instrumentBooksCreate.name)).toHaveLength(1));
    const sent = calls(instrumentBooksCreate.name)[0]!.input as OpInput<typeof instrumentBooksCreate>;
    expect(sent).toMatchObject({ kind: 'cheque', bankAccountId: ACCOUNT, series: 'B', firstNumber: '0000123', lastNumber: '0000150' });
    expect(sent.clientEventId).toMatch(/^[0-9a-f-]{36}$/);
    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'Nouveau carnet' })).toBeNull());
  });

  it('without any bank account says so plainly and links to Comptes bancaires; cannot be saved (owner test 2026-12-10)', async () => {
    const { user } = renderApp(['supplier_payments.view', 'cheques.issue', 'cash.manage'], [], []);
    await user.click(await screen.findByRole('button', { name: 'Nouveau carnet' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouveau carnet' });
    const msg = await within(dialog).findByTestId('carnets-no-bank');
    expect(msg).toHaveTextContent('Aucun compte bancaire. Ajoutez d’abord votre compte.');
    expect(within(msg).getByRole('link', { name: 'Ouvrir Comptes bancaires' })).toHaveAttribute('href', '/a/comptabilite/comptes-bancaires');
    expect(within(dialog).getByRole('button', { name: 'Créer le carnet' })).toBeDisabled();
  });

  it('opens the stubs sheet: one label per leaf number', async () => {
    const { user } = renderApp(['supplier_payments.view']);
    const row = (await screen.findByText('0000001')).closest('tr')!;
    await user.click(within(row).getByRole('button', { name: 'Imprimer les talons' }));
    const dialog = await screen.findByRole('dialog', { name: 'Talons du carnet' });
    await waitFor(() => expect(dialog.querySelectorAll('.o-carnets-stub')).toHaveLength(4));
    expect(within(dialog).getByText('A 0000004')).toBeVisible();
    expect(within(dialog).getAllByText('Attijariwafa — Compte courant')).toHaveLength(4);
  });

  it('says the same in Arabic with Western digits only', async () => {
    renderApp(['supplier_payments.view', 'cheques.issue']);
    expect(await screen.findByText('0000001', {}, { timeout: 8000 })).toBeVisible();
    i18n.addResourceBundle('ar', 'compta', (await import('../../../i18n/ar/compta.json')).default, true, true);
    try {
      await i18n.changeLanguage('ar');
      expect(await screen.findByRole('button', { name: 'دفتر جديد' })).toBeVisible();
      const table = screen.getByRole('table');
      expect(within(table).getByText('الأوراق المتبقية')).toBeVisible();
      expect(within(table).getByText('جارٍ')).toBeVisible();
      expect(within(table).getByText('مغلق')).toBeVisible();
      expect(table.textContent ?? '').not.toMatch(/[٠-٩۰-۹]/);
    } finally {
      await i18n.changeLanguage('fr');
    }
  });
});
