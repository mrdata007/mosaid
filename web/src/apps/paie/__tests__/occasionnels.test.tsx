// W4-4 Paiements occasionnels over an invented server (invented people, invented figures). The helpers (refusals, the
// golden preview, CIN, year, file name); the year's list with the legal rate and its signature state; no legal row ->
// said in words; a new payee and a draft (bodies read by the contract); the payment: confirm (payroll.pay), discard,
// reverse (owner only, a reason); the voucher download; Arabic right to left. Only payroll.occasional_* ops are called.
import {
  mePermissions,
  payrollOccasionalConfirm,
  payrollOccasionalCreate,
  payrollOccasionalDiscard,
  payrollOccasionalGet,
  payrollOccasionalList,
  payrollOccasionalPayeeSave,
  payrollOccasionalPayeesList,
  payrollOccasionalRate,
  payrollOccasionalReverse,
  payrollOccasionalYear,
  payrollPaymentSources,
  type OpOutput,
} from '@erp/contract';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiFailure } from '../../../api/errors';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { setLanguage } from '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider } from '../../../shell/context';
import { companyServer } from '../../fixtures';
import { cinOf, fileNameOf, occRefusalOf, previewOf, rateDayOf, ratePercent, yearOf } from '../occasional-logic';

type Payment = OpOutput<typeof payrollOccasionalGet>;
type Row = OpOutput<typeof payrollOccasionalList>[number];

const P1 = '00000000-0000-4000-8000-00000000d001';
const P2 = '00000000-0000-4000-8000-00000000d002';
const NEW = '00000000-0000-4000-8000-00000000d009';
const PAYEE = '00000000-0000-4000-8000-00000000e001';
const NEW_PAYEE = '00000000-0000-4000-8000-00000000e009';
const BANK_1 = '00000000-0000-4000-8000-00000000b001';
const BANK_2 = '00000000-0000-4000-8000-00000000b002';
const VIEW = ['employees.view', 'wages.view', 'payroll.view'];
const RH = [...VIEW, 'employees.edit', 'wages.edit', 'payroll.prepare', 'payroll.pay'];
const T = { timeout: 10_000 };
const drift: string[] = [];

const row = (o: Partial<Row> = {}): Row => ({
  id: P1, payeeId: PAYEE, payeeName: 'Youssef Démo', paidOn: '2026-10-15', description: 'Peinture fictive', method: 'virement',
  grossCentimes: 250_000, rateBp: 3000, withholdingCentimes: 75_000, netCentimes: 175_000, status: 'valide', number: 'OCC-2026-0001',
  confirmedAt: '2026-10-15T10:00:00.000Z', cancelledAt: null, ...o,
});
const payment = (o: Partial<Payment> = {}): Payment => ({
  ...row(),
  payee: { fullName: 'Youssef Démo', cin: 'ZX123456', address: '12 rue fictive, Fès', ribLast4: '1296' },
  company: { name: 'Atelier Démo', ice: null, taxId: null, rc: null, address: null, city: null },
  rate: { code: 'payroll.occasional_withholding', validFrom: '2026-01-01', sourceUrl: 'https://x.test', sourceDate: '2026-01-05' },
  netWordsFr: 'mille sept cent cinquante dirhams', createdAt: '2026-10-15T09:00:00.000Z', cancelReason: null, ...o,
});
const RATE = { code: 'payroll.occasional_withholding', rateBp: 3000, validFrom: '2026-01-01', validTo: '2026-12-31', sourceUrl: 'https://x.test', sourceDate: '2026-01-05', verified: false };

/** Every op of the fake server reads the body with the contract's input schema first. */
function strict(e: FixtureEntry): FixtureEntry {
  return {
    op: e.op,
    answer: (input) => {
      const parsed = e.op.input.safeParse(input);
      if (!parsed.success) {
        drift.push(`${e.op.name}: ${parsed.error.message}`);
        return { status: 400, body: { code: 'invalid_input' } };
      }
      return e.answer(input);
    },
  };
}

function renderAt(path: string, o: { permissions?: string[]; isOwner?: boolean; rows?: Row[]; get?: Payment; first?: FixtureEntry[]; bankAccounts?: OpOutput<typeof payrollPaymentSources>['bankAccounts']; defaultBankAccountId?: string | null } = {}) {
  const banks = o.bankAccounts ?? [{ id: BANK_1, label: 'Attijari Principal', bankName: 'Attijariwafa', ribLast4: '1111', isDefault: true }];
  const transport = fixtureTransport([
    ...(o.first ?? []).map(strict),
    fixture(mePermissions, o.permissions ?? RH),
    ...[
      fixture(payrollPaymentSources, { bankAccounts: banks, cashRegisters: [], defaultBankAccountId: o.defaultBankAccountId ?? banks[0]?.id ?? null, today: '2026-11-20' }),
      fixture(payrollOccasionalList, (i) => (i.year === 2026 ? (o.rows ?? [row(), row({ id: P2, payeeName: 'Khadija Démo', status: 'brouillon', number: null, confirmedAt: null })]) : [])),
      // No legal row for 2025: the server answers parameter_missing (409).
      { op: payrollOccasionalRate, answer: (i: unknown) => ((i as { on: string }).on.startsWith('2025')
        ? { status: 409, body: { code: 'parameter_missing' } } : { status: 200, body: { data: RATE } }) } as FixtureEntry,
      fixture(payrollOccasionalYear, (i) => ({ company: payment().company, rows: i.year === 2026 ? [{ payeeId: PAYEE, fullName: 'Youssef Démo', cin: 'ZX123456', address: '12 rue fictive, Fès', payments: 1, grossCentimes: 250_000, withholdingCentimes: 75_000, netCentimes: 175_000 }] : [] })),
      fixture(payrollOccasionalPayeesList, [{ id: PAYEE, fullName: 'Youssef Démo', cin: 'ZX123456', address: '12 rue fictive, Fès', ribLast4: null, ribChangedAt: null, createdAt: '2026-10-01T09:00:00.000Z' }]),
      fixture(payrollOccasionalPayeeSave, { id: NEW_PAYEE }),
      fixture(payrollOccasionalCreate, { id: NEW }),
      fixture(payrollOccasionalGet, () => o.get ?? payment()),
      fixture(payrollOccasionalConfirm, { id: P1 }),
      fixture(payrollOccasionalDiscard, { id: P1 }),
      fixture(payrollOccasionalReverse, { id: P1 }),
    ].map(strict),
    ...companyServer({ isOwner: o.isOwner ?? false, payrollEnabled: true }),
  ], { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } } });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  const calls = (name: string) => transport.calls.filter((c) => c.name === name);
  const opNames = () => transport.calls.map((c) => c.name).filter((n) => n.startsWith('payroll.'));
  return { router, user: userEvent.setup(), calls, opNames };
}

afterEach(async () => {
  cleanup();
  vi.unstubAllGlobals();
  await setLanguage('fr');
  expect(drift.splice(0), 'the screen sent a body the contract refuses').toEqual([]);
});

describe('helpers', () => {
  it('the preview is the golden rule (half away from zero to the centime)', () => {
    expect(previewOf(100_000, 3000)).toEqual({ withholdingCentimes: 30_000, netCentimes: 70_000 });
    expect(previewOf(5, 3000)).toEqual({ withholdingCentimes: 2, netCentimes: 3 });
    expect(previewOf(1, 3000)).toEqual({ withholdingCentimes: 0, netCentimes: 1 });
    expect(previewOf(333_335, 3000)).toEqual({ withholdingCentimes: 100_001, netCentimes: 233_334 });
    expect(previewOf(null, 3000)).toBeNull();
    expect(previewOf(100_000_001, 3000)).toBeNull();
    expect(previewOf(1000, null)).toBeNull();
    expect(ratePercent(3000)).toBe('30 %');
    expect(ratePercent(2550)).toBe('25,5 %');
  });

  it('CIN, year, rate day, file name and refusals', () => {
    expect(cinOf(' ab 123.456 ')).toBe('AB123456');
    expect(cinOf('123456')).toBeNull();
    expect(yearOf('2025')).toBe(2025);
    expect(yearOf('abc', new Date('2026-06-01T10:00:00Z'))).toBe(2026);
    expect(yearOf('1999', new Date('2026-06-01T10:00:00Z'))).toBe(2026);
    expect(rateDayOf(2025, new Date('2026-06-01T10:00:00Z'))).toBe('2025-12-31');
    expect(fileNameOf('attachment; filename="mosaid-OCC-2026-0001-fr.pdf"')).toBe('mosaid-OCC-2026-0001-fr.pdf');
    expect(fileNameOf('attachment; filename="../evil.pdf"')).toBeNull();
    expect(occRefusalOf(new ApiFailure(409, 'parameter_missing'))).toBe('parameter_missing');
    expect(occRefusalOf(new ApiFailure(409, 'occasional_cheque_unsupported'))).toBe('occasional_cheque_unsupported');
    expect(occRefusalOf(new ApiFailure(409, 'phone_taken'))).toBe('other');
    expect(occRefusalOf(new ApiFailure(502, 'internal'))).toBe('network');
  });
});

describe('Paiements occasionnels', { timeout: 60_000 }, () => {
  it('the year: cards with status and the three amounts, the legal rate not yet signed, the yearly list', async () => {
    const { opNames } = renderAt('/a/paie/occasionnels?y=2026');
    const list = await screen.findByRole('list', { name: 'Paiements de l’année' }, T);
    const cards = within(list).getAllByRole('link');
    expect(cards).toHaveLength(2);
    expect(within(cards[0]!).getByText('Youssef Démo')).toBeInTheDocument();
    expect(within(cards[0]!).getByText('Confirmé')).toBeInTheDocument();
    expect(within(cards[0]!).getByText('Net payé')).toBeInTheDocument();
    expect(within(cards[0]!).getByText(/15\/10\/2026/)).toBeInTheDocument();
    expect(within(cards[1]!).getByText('Net à payer')).toBeInTheDocument();
    expect(within(cards[0]!).getByText(/1\s?750,00/)).toBeInTheDocument();
    expect(within(cards[1]!).getByText('Brouillon')).toBeInTheDocument();
    expect(await screen.findByText('Retenue IR 2026 : 30 % du brut (CGI, art. 73-II-G-1°).', {}, T)).toBeInTheDocument();
    expect(screen.getByText('Taux pas encore validé par le comptable')).toBeInTheDocument();
    const year = await screen.findByRole('list', { name: 'État annuel par bénéficiaire' }, T);
    expect(within(year).getByText('Youssef Démo · ZX123456')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Télécharger en CSV' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Nouveau paiement' })).toBeInTheDocument();
    expect(opNames().every((n) => n.startsWith('payroll.occasional_'))).toBe(true);
  });

  it('2027 cites the article under loi de finances 2027', async () => {
    renderAt('/a/paie/occasionnels?y=2027');
    expect(await screen.findByText(/art\. 73-II-G-1° et 247-XXXXVIII/, {}, T)).toBeInTheDocument();
  });

  it('keeps numbered reversals in history and removes only discarded unconfirmed drafts from the list', async () => {
    const cancelledAt = '2026-11-20T16:00:00.000Z';
    const dropped = row({ status: 'annule', cancelledAt, confirmedAt: null, number: null, id: P2, payeeName: 'Copie' });
    renderAt('/a/paie/occasionnels?y=2026', { rows: [dropped, row({ status: 'annule', cancelledAt })] });
    const list = within(await screen.findByRole('list', { name: 'Paiements de l’année' }, T));
    expect(list.getAllByRole('link')).toHaveLength(1);
    expect(list.queryByText('Copie')).toBeNull();
    expect(list.getByText(/OCC-2026-0001/)).toBeInTheDocument();
    expect(list.getByText('Net annulé')).toBeInTheDocument();
    expect(list.queryByText('Net à payer')).toBeNull();
    cleanup();
    renderAt('/a/paie/occasionnels?y=2026', { rows: [dropped] });
    expect(await screen.findByText('Aucun paiement occasionnel cette année.', {}, T)).toBeInTheDocument();
  });

  it('old links show historical amounts, without collection or payroll actions after cancellation', async () => {
    for (const draft of [true, false]) {
      const get = payment({ status: 'annule', cancelledAt: '2026-11-20T16:00:00.000Z',
        ...(draft ? { number: null, confirmedAt: null } : { cancelReason: 'Erreur TEST' }) });
      renderAt(`/a/paie/occasionnels?y=2026&p=${P1}`, { get, isOwner: true });
      expect(await screen.findByText('15/10/2026', {}, T)).toBeInTheDocument();
      expect(screen.getAllByText(draft ? 'Net du brouillon supprimé' : 'Net annulé')).toHaveLength(2);
      expect(screen.queryByText('Net à payer')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Confirmer le paiement' })).toBeNull();
      expect(screen.queryByRole('button', { name: 'Annuler ce paiement' })).toBeNull();
      if (draft) expect(screen.queryByRole('button', { name: 'Reçu (PDF)' })).toBeNull();
      else expect(screen.getByText('Erreur TEST')).toBeInTheDocument();
      cleanup();
    }
  });

  it('a year with no legal row says so; view only: no "Nouveau paiement"', async () => {
    const { user } = renderAt('/a/paie/occasionnels?y=2026', { permissions: VIEW });
    await screen.findByRole('list', { name: 'Paiements de l’année' }, T);
    expect(screen.queryByRole('button', { name: 'Nouveau paiement' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Année précédente' }));
    expect(await screen.findByText('Aucun taux légal pour 2025 dans Mosaid : rien ne peut être enregistré pour cette année.', {}, T)).toBeInTheDocument();
    expect(await screen.findByText('Aucun paiement occasionnel cette année.', {}, T)).toBeInTheDocument();
  });

  it('a new payee and a draft: the preview, then payee_save and create with the contract bodies; opens the payment', async () => {
    const { user, calls, router } = renderAt('/a/paie/occasionnels?y=2026', { get: payment({ id: NEW, status: 'brouillon', number: null, confirmedAt: null }) });
    await user.click(await screen.findByRole('button', { name: 'Nouveau paiement' }, T));
    const dialog = await screen.findByRole('dialog', {}, T);
    await user.selectOptions(within(dialog).getByLabelText('Bénéficiaire'), 'new');
    await user.type(within(dialog).getByLabelText('Nom et prénom'), 'Hassan Démo');
    await user.type(within(dialog).getByLabelText('CIN'), 'bk 654321');
    await user.type(within(dialog).getByLabelText('Adresse'), '3 rue fictive, Rabat');
    const date = within(dialog).getByLabelText('Date du paiement');
    await user.clear(date);
    await user.type(date, '20/11/2026');
    await user.tab();
    await user.type(within(dialog).getByLabelText('Travail fait'), 'Plomberie fictive');
    await user.type(within(dialog).getByLabelText('Montant brut (DH)'), '1 000');
    expect(await within(dialog).findByText(/300,00/, {}, T)).toBeInTheDocument();
    expect(within(dialog).getByText(/700,00/)).toBeInTheDocument();
    // Virement only for now: no way to pick a cheque, and the form says so.
    expect(within(dialog).queryByRole('radio')).toBeNull();
    expect(within(dialog).getByText('Chèque et espèces : bientôt. Pour l’instant, payez par virement.')).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Préparer' }));
    await waitFor(() => expect(calls('payroll.occasional_create')).toHaveLength(1), T);
    expect(calls('payroll.occasional_payee_save')[0]!.input).toMatchObject({ payeeId: null, fullName: 'Hassan Démo', cin: 'BK654321', address: '3 rue fictive, Rabat' });
    expect(calls('payroll.occasional_create')[0]!.input).toMatchObject({ payeeId: NEW_PAYEE, paidOn: '2026-11-20', grossCentimes: 100_000, description: 'Plomberie fictive', method: 'virement' });
    await waitFor(() => expect(router.state.location.search).toContain(`p=${NEW}`), T);
  });

  it('a draft: confirm (payroll.pay) and discard; no reverse', async () => {
    const { user, calls, router } = renderAt(`/a/paie/occasionnels?y=2026&p=${P1}`, { get: payment({ status: 'brouillon', number: null, confirmedAt: null }) });
    expect(await screen.findByText('Brouillon : pas encore dans la comptabilité, pas de numéro.', {}, T)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Annuler ce paiement' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Confirmer le paiement' }));
    const dialog = await screen.findByRole('dialog', {}, T);
    await user.click(within(dialog).getByRole('button', { name: 'Confirmer le paiement' }));
    await waitFor(() => expect(calls('payroll.occasional_confirm')).toHaveLength(1), T);
    expect(calls('payroll.occasional_confirm')[0]!.input).toMatchObject({ paymentId: P1 });
    await user.click(screen.getByRole('button', { name: 'Supprimer le brouillon' }));
    await user.click(within(await screen.findByRole('dialog', {}, T)).getByRole('button', { name: 'Supprimer le brouillon' }));
    await waitFor(() => expect(calls('payroll.occasional_discard')).toHaveLength(1), T);
    await waitFor(() => expect(router.state.location.search).toBe('?y=2026'), T);
  });

  it('a refusal is said in words (rate not signed by the accountant)', async () => {
    const { user } = renderAt(`/a/paie/occasionnels?y=2026&p=${P1}`, {
      get: payment({ status: 'brouillon', number: null, confirmedAt: null }),
      first: [failure(payrollOccasionalConfirm, 409, 'rate_unverified')],
    });
    await user.click(await screen.findByRole('button', { name: 'Confirmer le paiement' }, T));
    const dialog = await screen.findByRole('dialog', {}, T);
    await user.click(within(dialog).getByRole('button', { name: 'Confirmer le paiement' }));
    expect(await within(dialog).findByRole('alert', {}, T)).toHaveTextContent('Le taux n’est pas encore validé par le comptable');
  });

  it('a confirmed payment: reverse is the owner\'s, with a reason; rh does not see it', async () => {
    renderAt(`/a/paie/occasionnels?y=2026&p=${P1}`);
    expect((await screen.findAllByText('OCC-2026-0001', {}, T)).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Annuler ce paiement' })).toBeNull();
    cleanup();
    const { user, calls } = renderAt(`/a/paie/occasionnels?y=2026&p=${P1}`, { isOwner: true });
    await user.click(await screen.findByRole('button', { name: 'Annuler ce paiement' }, T));
    const dialog = await screen.findByRole('dialog', {}, T);
    expect(within(dialog).getByRole('button', { name: 'Annuler ce paiement' })).toBeDisabled();
    await user.type(within(dialog).getByLabelText('Motif de l’annulation'), 'Erreur de saisie fictive');
    await user.click(within(dialog).getByRole('button', { name: 'Annuler ce paiement' }));
    await waitFor(() => expect(calls('payroll.occasional_reverse')).toHaveLength(1), T);
    expect(calls('payroll.occasional_reverse')[0]!.input).toMatchObject({ paymentId: P1, reason: 'Erreur de saisie fictive' });
  });

  it('the voucher is downloaded from the server in the screen language (nothing computed in the browser)', async () => {
    const fetchMock = vi.fn(async () => new Response(new Blob(['%PDF-']), {
      status: 200, headers: { 'Content-Disposition': 'attachment; filename="mosaid-OCC-2026-0001-fr.pdf"' },
    }));
    vi.stubGlobal('fetch', fetchMock);
    const created = vi.fn(() => 'blob:x');
    vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: created, revokeObjectURL: vi.fn() }));
    const { user } = renderAt(`/a/paie/occasionnels?y=2026&p=${P1}`);
    await user.click(await screen.findByRole('button', { name: 'Reçu (PDF)' }, T));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled(), T);
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toMatch(/\/v1\/payroll\/occasional\/voucher$/);
    expect(JSON.parse(String(init.body))).toEqual({ paymentId: P1, lang: 'fr' });
    expect(created).toHaveBeenCalled();
  });

  it('Arabic: right to left, Arabic words, the same figures', async () => {
    await setLanguage('ar');
    renderAt('/a/paie/occasionnels?y=2026');
    expect(await screen.findByRole('list', { name: 'أداءات السنة' }, T)).toBeInTheDocument();
    expect(document.documentElement.dir).toBe('rtl');
    expect(screen.getAllByText('مؤكد').length).toBeGreaterThan(0);
    expect(screen.getByRole('button', { name: 'أداء جديد' })).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/\bocc\.[a-z]/);
  });

  it('multi-bank company shows bank picker and sends chosen bankAccountId on payroll.occasional_create (FR + AR labels)', async () => {
    const { user, calls } = renderAt('/a/paie/occasionnels?y=2026', {
      bankAccounts: [
        { id: BANK_1, label: 'Attijari Principal', bankName: 'Attijariwafa', ribLast4: '1111', isDefault: true },
        { id: BANK_2, label: 'BMCE Secondaire', bankName: 'BMCE Bank', ribLast4: '2222', isDefault: false },
      ],
      defaultBankAccountId: BANK_1,
      get: payment({ id: NEW, status: 'brouillon', number: null, confirmedAt: null }),
    });
    await user.click(await screen.findByRole('button', { name: 'Nouveau paiement' }, T));
    const dialog = await screen.findByRole('dialog', {}, T);
    await user.selectOptions(within(dialog).getByLabelText('Bénéficiaire'), PAYEE);
    const bankSelect = await within(dialog).findByLabelText('Compte bancaire', {}, T);
    expect(bankSelect).toHaveValue(BANK_1);
    await user.selectOptions(bankSelect, BANK_2);
    await user.type(within(dialog).getByLabelText('Travail fait'), 'Maçonnerie B2');
    await user.type(within(dialog).getByLabelText('Montant brut (DH)'), '500');
    await user.click(within(dialog).getByRole('button', { name: 'Préparer' }));
    await waitFor(() => expect(calls('payroll.occasional_create')).toHaveLength(1), T);
    expect(calls('payroll.occasional_create')[0]!.input).toMatchObject({ payeeId: PAYEE, bankAccountId: BANK_2, grossCentimes: 50_000 });

    await setLanguage('ar');
    const { i18n } = await import('../../../i18n');
    expect(i18n.t('occ.bankAccount', { ns: 'paie' })).toBe('الحساب البنكي');
  });
});
