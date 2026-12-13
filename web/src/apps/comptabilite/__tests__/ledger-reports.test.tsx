import { ledgerBalanceSheet, ledgerCpc, ledgerEntries, ledgerEntryGet, ledgerJournals, ledgerPeriods, ledgerSettings, ledgerTrialBalance, ledgerVatDeclare, ledgerVatReview, mePermissions } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { setLanguage } from '../../../i18n';
import { formatBigIntMoney } from '../../../i18n/format';
import { appRoutes } from '../../../router';
import { ShellConfigProvider } from '../../../shell/context';
import { companyServer } from '../../fixtures';
import { COMPTABILITE, visibleMenu } from '../../registry';
import { day, reports, sourcePath, trialTotals } from '../ledger/model';
import { vatTotals } from '../ledger/vat';

const id = '11111111-1111-4111-8111-111111111111';
const start = '2026-10-01';
const settings = {
  live: true, paused: false, liveAt: start, booksStart: start, fiscalStartMonth: 1, stockPosting: 'monthly', vatRegime: 'encaissement',
  vatPeriod: 'monthly', instrumentVatDate: 'cleared', vatProrataBp: 10000, advanceVatRateBp: 2000, defaultExemptionKind: 'out_of_scope',
  cashDeductionMode: 'off', cashDeductionDayLimitCentimes: 0, cashDeductionMonthLimitCentimes: 0,
  penaltyVatDue: false, expenseVatNeedsSupplier: false, defaultItemNature: 'goods',
} as const;
const entry = {
  id, seq: 7, journal: 'VT', number: null, fiscalYearStart: null, entryDate: start, docDate: start, origin: 'auto',
  label: 'TEST facture', totalCentimes: '2366231245', sourceType: 'invoice', sourceId: id, sourceEvent: 'post',
  reversesId: null, crossedYear: false,
};
function mount(route: string, first: FixtureEntry[] = [], rights = ['ledger.view']) {
  const transport = fixtureTransport([
    ...first, fixture(mePermissions, rights), ...companyServer(), fixture(ledgerSettings, settings),
    fixture(ledgerJournals, []), fixture(ledgerEntryGet, { ...entry, createdAt: start, cashCountId: null, lines: [] }),
  ], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'TEST' } },
    'POST /v1/auth/step-up': { status: 200, body: { ok: true } },
    'POST /v1/web/step-up': { status: 200, body: { ok: true } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: ['/a/comptabilite/' + route] });
  const queryClient = createQueryClient();
  render(<SessionGate transport={transport} queryClient={queryClient}>
    <ShellConfigProvider><RouterProvider router={router} /></ShellConfigProvider>
  </SessionGate>);
  return { queryClient, user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}
afterEach(async () => { await setLanguage('fr'); });

it('VAT review forgets a checked preview after a same-month refresh and fetches new figures on 409', async () => {
  const snapshot = (revision: string, due: string) => fixture(ledgerVatReview, {
    revision: revision.repeat(64), deductions: [],
    figures: vatTotals.map(line => ({
      side: 'total', line, vatRateBp: 0, baseCentimes: '0', vatCentimes: line === 'due' ? due : '0', flag: null,
    })),
  });
  const { user, queryClient, calls } = mount('declaration-tva?asOf=2026-10-01', [
    fixture(ledgerPeriods, []), snapshot('a', '0'), snapshot('b', '5000'), snapshot('c', '20000'),
    failure(ledgerVatDeclare, 409, 'vat_review_changed'),
  ], ['ledger.view', 'periods.close']);
  const confirm = await screen.findByRole('checkbox', { name: /J’ai vérifié/ });
  const post = screen.getByRole('button', { name: 'Enregistrer la déclaration avec le code PIN' });
  await user.click(confirm);
  expect(post).toBeEnabled();
  await queryClient.invalidateQueries({ queryKey: [ledgerVatReview.name] });
  await waitFor(() => expect(confirm).not.toBeChecked());
  expect(post).toBeDisabled();
  await user.click(confirm);
  await user.click(post);
  const pin = await screen.findByRole('dialog', { name: 'Confirmez avec votre code PIN' });
  await user.type(within(pin).getByLabelText(/^Code PIN/), '483920');
  await user.click(within(pin).getByRole('button', { name: 'Valider' }));
  expect(await screen.findByText(/Les chiffres ou les déductions ont changé/)).toBeVisible();
  expect(calls(ledgerVatDeclare.name)).toHaveLength(1);
  expect(calls(ledgerVatDeclare.name)[0]!.input).toMatchObject({ year: 2026, period: 10, kind: 'monthly', revision: 'b'.repeat(64) });
  expect(calls(ledgerVatReview.name)).toHaveLength(3);
  expect(screen.getByText(/200,00\s+DH/)).toBeVisible();
  expect(confirm).not.toBeChecked();
  expect(post).toBeDisabled();
});

it('a read-only journal URL never loads a manual draft or the account rules', async () => {
  const { calls } = mount('journal-cgnc?new=OD', [fixture(ledgerEntries, [])]);
  await waitFor(() => expect(calls('ledger.entries')).toHaveLength(1));
  expect(calls('ledger.rules')).toHaveLength(0);
  expect(screen.queryByText('Nouvelle écriture')).toBeNull();
});

it('a paused ledger shows the route to activation and does not start a manual entry', async () => {
  const { calls } = mount('journal-cgnc?new=OD', [fixture(ledgerSettings, { ...settings, live: false, paused: true })],
    ['ledger.view', 'ledger.post_manual']);
  await waitFor(() => expect(document.querySelectorAll('a[href="/a/comptabilite/cloture-periode"]').length).toBeGreaterThan(1));
  expect(calls('ledger.rules')).toHaveLength(0);
  expect(calls('ledger.post_manual')).toHaveLength(0);
});

it('live menu and direct routes require ledger.view, no report calls without it', async () => {
  const menu = (rights: string[]) => JSON.stringify(visibleMenu(COMPTABILITE, new Set(rights), false));
  for (const name of reports) {
    expect(menu(['ledger.view'])).toContain(name);
    expect(menu(['vat.view'])).not.toContain(name);
  }
  const { calls } = mount('bilan-cgnc', [], ['vat.view']);
  await waitFor(() => expect(document.querySelector('[data-no-access]')).not.toBeNull());
  expect(calls('ledger.settings')).toHaveLength(0);
});

it('reports no books before activation instead of showing zero balances', async () => {
  const { calls } = mount('balance-cgnc', [fixture(ledgerSettings, { ...settings, live: false, liveAt: null, booksStart: null })]);
  expect(await screen.findByText(/pas encore activée/)).toBeInTheDocument();
  expect(calls(ledgerTrialBalance.name)).toHaveLength(0);
});

it.each([
  ['fr', 'Les factures fournisseurs et les dépenses datées dans un mois clôturé sont reportées au premier jour ouvert. Pour le stock, ce report s’applique si chaque mouvement est comptabilisé séparément. En mode mensuel, les mouvements de stock sont comptabilisés à la prochaine clôture mensuelle.'],
  ['ar', 'تُرحَّل فواتير الموردين والمصاريف المؤرخة في شهر مقفل إلى أول يوم مفتوح. وينطبق ذلك على حركات المخزون عند تسجيل كل حركة على حدة. أما في الوضع الشهري، فتُسجَّل حركات المخزون عند الإقفال الشهري المقبل.'],
] as const)('explains first-open-day posting and the monthly stock close on the read-only screen in %s', async (lang, text) => {
  await setLanguage(lang);
  const { calls } = mount('cloture-periode', [fixture(ledgerPeriods, [])]);
  expect(await screen.findByText(text)).toBeVisible();
  await waitFor(() => expect(calls('ledger.periods')).toHaveLength(1));
});

it('rejects a reversed period and invalid calendar days before requesting totals', async () => {
  expect(day('2026-02-29')).toBeNull();
  expect(day('2024-02-29')).toBe('2024-02-29');
  const { calls } = mount('cpc-cgnc?from=2026-10-31&to=2026-10-01');
  expect(await screen.findByText(/ordre chronologique/)).toBeInTheDocument();
  expect(calls(ledgerCpc.name)).toHaveLength(0);
});

it('uses exact centimes and checks the three pairs of trial totals independently', () => {
  const r = { accountCode: '3421', accountName: 'Clients', openingDebit: '0', openingCredit: '0',
    periodDebit: '9007199254740993', periodCredit: '0', closingDebit: '9007199254740993', closingCredit: '0' };
  const s = { ...r, periodDebit: '0', periodCredit: r.periodDebit, closingDebit: '0', closingCredit: r.closingDebit };
  expect(trialTotals([r, s]).balanced).toBe(true);
  for (const k of ['openingDebit', 'periodDebit', 'closingDebit']) expect(trialTotals([{ ...r, [k]: '1' }, s]).balanced).toBe(false);
  expect(formatBigIntMoney('9007199254740990').replace(/\s/g, ' ')).toBe('90 071 992 547 409,90 DH');
  expect(formatBigIntMoney('-9007199254740993').replace(/\s/g, ' ')).toBe('-90 071 992 547 409,93 DH');
});

it('links each trial balance account with its date range, even on a single-cent discrepancy', async () => {
  mount('balance-cgnc?from=2026-10-01&to=2026-10-31', [fixture(ledgerTrialBalance, [{
    accountCode: '3421', accountName: 'Clients', openingDebit: '0', openingCredit: '0',
    periodDebit: '1', periodCredit: '0', closingDebit: '1', closingCredit: '0',
  }])]);
  expect(await screen.findByText(/Les débits et les crédits/)).toBeInTheDocument();
  expect(screen.getByRole('link', { name: /3421/ })).toHaveAttribute('href', '/a/comptabilite/grand-livre-cgnc?from=2026-10-01&to=2026-10-31&account=3421');
});

it('pages journal entries after the last visible cursor and drills down without losing centimes', async () => {
  const { user } = mount('journal-cgnc', [fixture(ledgerEntries, ({ after }) => {
    if (after) expect(after).toBe('row50');
    return Array.from({ length: after ? 1 : 51 }, (_, i) => {
      const n = after ? 51 : i + 1;
      return { ...entry, number: n, id: id.slice(0, -2) + String(n).padStart(2, '0'), cursor: 'row' + n };
    });
  })], ['ledger.view', 'sales.view']);
  const table = await screen.findByRole('table', { name: 'Journal' });
  expect(table.textContent?.replace(/\s/g, ' ')).toContain('23 662 312,45 DH');
  expect(within(table).queryByText('VT 51')).toBeNull();
  await user.click(screen.getByRole('button', { name: 'Page suivante' }));
  await user.click(await screen.findByText('VT 51'));
  expect(await screen.findByText('Ouvrir la pièce d’origine')).toHaveAttribute('href', '/a/comptabilite/factures/' + id);
});

it('hides the source link for a reader without the source permission', async () => {
  mount('journal-cgnc?entry=' + id);
  expect(await screen.findByRole('table', { name: 'Détail de l’écriture' })).toBeInTheDocument();
  expect(screen.queryByText('Ouvrir la pièce d’origine')).toBeNull();
});

it('routes payment directions and payroll, never guesses the source of a manual entry', () => {
  const payment = { sourceType: 'payment', sourceId: id };
  expect(sourcePath({ ...payment, paymentDirection: 'in' })).toBe('/a/comptabilite/paiements/' + id);
  expect(sourcePath({ ...payment, paymentDirection: 'out' })).toBe('/a/comptabilite/paiements-fournisseurs/' + id);
  expect(sourcePath(payment)).toBeNull();
  expect(sourcePath({ sourceType: 'supplier_invoice', sourceId: id })).toBe('/a/comptabilite/factures-fournisseurs/' + id);
  expect(sourcePath({ sourceType: 'pay_run', sourceId: id })).toBe('/a/paie/mois?run=' + id);
  expect(sourcePath({ sourceType: 'ledger_manual', sourceId: id })).toBeNull();
});

it('uses the CGNC section and order for Arabic balance sheet lines with Western digits', async () => {
  await setLanguage('ar');
  mount('bilan-cgnc', [fixture(ledgerBalanceSheet, ['bilan_actif', 'bilan_passif'].map((section) =>
    ({ section, ord: 90, kind: 'total', label: 'TEST', amountCentimes: '12345' })))]);
  expect(await screen.findByText('مجموع الأصول')).toBeInTheDocument();
  expect(screen.getByText('مجموع الخصوم')).toBeInTheDocument();
  expect(screen.getAllByText(/123,45/)).toHaveLength(2);
});
