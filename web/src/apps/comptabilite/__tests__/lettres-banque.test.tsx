// 1483 Comptabilité › Fournisseurs › Lettres à la banque: ordre de virement (pick supplier transfers, one debit account,
// a RIB typed on the spot, the PDF link, no PIN) and demande de chéquier / carnet d'effets (suggestion when few leaves
// remain), reprint with a reason; permissions; Arabic labels and messages.
import { mePermissions } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport, type Answer } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { i18n } from '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { companyServer } from '../../fixtures';

const VIEWS: ViewRenderers = { list: () => null, form: () => null };
const PERMS = ['supplier_payments.view', 'supplier_payments.record', 'cheques.issue'];
const id = (n: number) => `00000000-0000-4000-8000-0000000${String(n).padStart(5, '0')}`;
const [P1, P2, P3, S1, S2, ACC_A, ACC_B, BOOK, LETTER] = [id(1), id(2), id(3), id(11), id(12), id(21), id(22), id(31), id(41)];

const CANDIDATES = [
  { paymentId: P1, number: 'PF-2026-0001', paidOn: '2026-12-01', supplierId: S1, supplierName: 'Atlas Bois', amountCentimes: 1234567, bankAccountId: ACC_A, bankAccountLabel: 'Compte principal', ribOk: true, letterNumber: null, letterId: null },
  { paymentId: P2, number: 'PF-2026-0002', paidOn: '2026-12-02', supplierId: S2, supplierName: 'Quincaillerie Zaid', amountCentimes: 50000, bankAccountId: ACC_A, bankAccountLabel: 'Compte principal', ribOk: false, letterNumber: null, letterId: null },
  { paymentId: P3, number: 'PF-2026-0003', paidOn: '2026-12-02', supplierId: S1, supplierName: 'Atlas Bois', amountCentimes: 9900, bankAccountId: ACC_B, bankAccountLabel: 'Compte chantier', ribOk: true, letterNumber: null, letterId: null },
];
const DEBIT = { id: ACC_A, label: 'Compte principal', bankName: 'Banque A', ribLast4: '1111' };
const preview = (ribOk2: boolean) => ({
  debit: DEBIT,
  lines: [
    { paymentId: P1, supplierId: S1, beneficiary: 'Atlas Bois', bankName: 'Banque X', rib: '011780000012345678901234', ribLast4: '1234', ribOk: true, amountCentimes: 1234567, paymentNumber: 'PF-2026-0001', reference: 'FF-77' },
    { paymentId: P2, supplierId: S2, beneficiary: 'Quincaillerie Zaid', bankName: null, rib: ribOk2 ? '011780000098765432101233' : null, ribLast4: ribOk2 ? '1233' : null, ribOk: ribOk2, amountCentimes: 50000, paymentNumber: 'PF-2026-0002', reference: 'FF-78' },
  ],
  totalCentimes: 1284567,
  totalWordsFr: 'douze mille huit cent quarante-cinq euros',
  defaultCity: 'Casablanca',
});
const BOOKS = [
  { id: BOOK, kind: 'cheque', series: 'A', firstNumber: '1001', lastNumber: '1025', status: 'active', bankName: 'Banque A', accountLabel: 'Compte principal', freeLeaves: 3, suggest: true },
];
const LETTERS = [
  { id: LETTER, kind: 'transfer_order', displayNumber: 'OV-2026-0001', createdAtLocal: '03/12/2026 10:15', letterDate: '2026-12-03', bankName: 'Banque A', accountLabel: 'Compte principal', ribLast4: '1111', totalCentimes: 1284567, lineCount: 2, quantity: null, printCount: 1 },
];

const pdf = (): Answer => ({ status: 200, body: new Blob(['%PDF-1.4'], { type: 'application/pdf' }) });
const P = '/v1/bank-letters/';

function renderRoute(overrides: Record<string, Answer | ((body: unknown) => Answer)> = {}, permissions = PERMS) {
  let ribSaved = false;
  const routes = {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Salma' } },
    [`POST ${P}transfer-candidates`]: { status: 200, body: CANDIDATES },
    [`POST ${P}transfer-order/preview`]: () => ({ status: 200, body: preview(ribSaved) }),
    [`POST ${P}supplier-rib`]: () => { ribSaved = true; return { status: 200, body: { ok: true } }; },
    [`POST ${P}transfer-order`]: pdf,
    [`POST ${P}books`]: { status: 200, body: BOOKS },
    [`POST ${P}book-request/preview`]: { status: 200, body: { debit: DEBIT, book: { id: BOOK, kind: 'cheque', series: 'A', firstNumber: '1001', lastNumber: '1025', status: 'active' }, freeLeaves: 3, defaultCity: 'Casablanca' } },
    [`POST ${P}book-request`]: pdf,
    [`POST ${P}list`]: (body: unknown) => ({ status: 200, body: (body as { kind: string }).kind === 'transfer_order' ? LETTERS : [] }),
    [`POST ${P}${LETTER}/reprint`]: pdf,
    ...overrides,
  };
  const transport = fixtureTransport([fixture(mePermissions, permissions), ...companyServer()], routes);
  const router = createMemoryRouter(appRoutes(), { initialEntries: ['/a/comptabilite/lettres-banque'] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

beforeAll(() => {
  URL.createObjectURL = vi.fn(() => 'blob:pdf-1');
  URL.revokeObjectURL = vi.fn();
});
afterEach(async () => {
  await i18n.changeLanguage('fr');
});

describe('Lettres à la banque', () => {
  it('two different debit accounts: the clear message, the button stays off', async () => {
    renderRoute();
    const c1 = await screen.findByLabelText('Choisir PF-2026-0001', undefined, { timeout: 15_000 });
    await userEvent.click(c1);
    await userEvent.click(screen.getByLabelText('Choisir PF-2026-0003'));
    expect((await screen.findByRole('alert')).textContent).toContain('pas du même compte bancaire');
    const makeBtn = screen.getByRole('button', { name: 'Faire l’ordre de virement' }) as HTMLButtonElement;
    expect(makeBtn.disabled).toBe(true);
    expect(makeBtn).toHaveClass('o-btn', 'o-btn--primary');
    expect(document.querySelectorAll('.o-button')).toHaveLength(0);
  }, 20_000);

  it('missing RIB blocks the letter; typing it on the spot unblocks; the PDF link appears; no PIN header', async () => {
    const { calls } = renderRoute();
    await userEvent.click(await screen.findByLabelText('Choisir PF-2026-0001', undefined, { timeout: 15_000 }));
    await userEvent.click(screen.getByLabelText('Choisir PF-2026-0002'));
    await userEvent.click(screen.getByRole('button', { name: 'Faire l’ordre de virement' }));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByText('Quincaillerie Zaid');
    expect(within(dialog).getByText(/Compte principal/)).toBeTruthy();
    expect(within(dialog).getByText('douze mille huit cent quarante-cinq euros')).toBeTruthy();
    const make = within(dialog).getByRole('button', { name: 'Faire la lettre' }) as HTMLButtonElement;
    expect(make.disabled).toBe(true);
    await userEvent.type(within(dialog).getByLabelText('RIB du fournisseur'), '011 780 0000 9876543210 1233');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Enregistrer le RIB' }));
    await waitFor(() => expect(calls(`POST ${P}supplier-rib`)).toHaveLength(1));
    await waitFor(() => expect((within(dialog).getByRole('button', { name: 'Faire la lettre' }) as HTMLButtonElement).disabled).toBe(false));
    await userEvent.type(within(dialog).getByLabelText('Agence'), 'Maarif');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Faire la lettre' }));
    await waitFor(() => expect(calls(`POST ${P}transfer-order`)).toHaveLength(1));
    const sent = calls(`POST ${P}transfer-order`)[0]!;
    expect(sent.input).toMatchObject({ paymentIds: [P1, P2], city: 'Casablanca', agency: 'Maarif' });
    expect((sent.input as { clientEventId: string }).clientEventId).toMatch(/^[0-9a-f-]{36}$/);
    const link = await screen.findByRole('link', { name: 'Ouvrir le PDF' });
    expect(link.getAttribute('href')).toBe('blob:pdf-1');
  }, 30_000);

  it('the list shows the number; Réimprimer asks a reason (3+ characters) and sends it', async () => {
    const { calls } = renderRoute();
    const row = await screen.findByTestId(`letter-${LETTER}`, undefined, { timeout: 15_000 });
    expect(within(row).getByText('OV-2026-0001')).toBeTruthy();
    await userEvent.click(within(row).getByRole('button', { name: 'Réimprimer' }));
    const dialog = await screen.findByRole('dialog');
    const go = within(dialog).getByRole('button', { name: 'Réimprimer' }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    await userEvent.type(within(dialog).getByLabelText('Motif'), 'ab');
    expect(go.disabled).toBe(true);
    await userEvent.type(within(dialog).getByLabelText('Motif'), 'c copie banque');
    expect(go.disabled).toBe(false);
    await userEvent.click(go);
    await waitFor(() => expect(calls(`POST ${P}${LETTER}/reprint`)).toHaveLength(1));
    expect(calls(`POST ${P}${LETTER}/reprint`)[0]!.input).toEqual({ reason: 'abc copie banque' });
  }, 30_000);

  it('few leaves left: the suggestion shows; the request sends the book and the quantity', async () => {
    const { calls } = renderRoute();
    const banner = await screen.findByTestId('book-suggestion', undefined, { timeout: 15_000 });
    expect(banner.textContent).toContain('5 feuilles ou moins');
    const row = await screen.findByTestId(`book-${BOOK}`);
    await userEvent.click(within(row).getByRole('button', { name: 'Demander un nouveau carnet' }));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByDisplayValue('Casablanca');
    const qty = within(dialog).getByLabelText('Nombre de feuilles demandées');
    await userEvent.clear(qty);
    await userEvent.type(qty, '50');
    await userEvent.click(within(dialog).getByRole('button', { name: 'Faire la lettre' }));
    await waitFor(() => expect(calls(`POST ${P}book-request`)).toHaveLength(1));
    expect(calls(`POST ${P}book-request`)[0]!.input).toMatchObject({ bookId: BOOK, quantity: 50, city: 'Casablanca' });
    await screen.findByRole('link', { name: 'Ouvrir le PDF' });
  }, 30_000);

  it('a reader (view only, no record / cheques.issue): no checkboxes, no buttons, no books section', async () => {
    renderRoute({}, ['supplier_payments.view']);
    await screen.findByText('PF-2026-0001', undefined, { timeout: 15_000 });
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Faire l’ordre de virement' })).toBeNull();
    expect(screen.queryByText('Demande de chéquier / carnet d’effets')).toBeNull();
  }, 20_000);

  it('Arabic: labels, and a refusal (already in an order) says the number in Arabic', async () => {
    i18n.addResourceBundle('ar', 'compta', (await import('../../../i18n/ar/compta.json')).default, true, true);
    await i18n.changeLanguage('ar');
    const refuse: Answer = { status: 409, body: { code: 'already_in_letter', detail: 'OV-2026-0001' } };
    renderRoute({ [`POST ${P}transfer-order/preview`]: refuse });
    await userEvent.click(await screen.findByLabelText('اختيار PF-2026-0001', undefined, { timeout: 15_000 }));
    expect(screen.getByRole('heading', { name: 'أوامر التحويل' })).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'إعداد أمر التحويل' }));
    const dialog = await screen.findByRole('dialog');
    expect((await within(dialog).findByRole('alert')).textContent).toContain('OV-2026-0001');
    expect(within(dialog).getByRole('alert').textContent).toContain('موجود أصلا في الأمر');
  }, 30_000);
});
