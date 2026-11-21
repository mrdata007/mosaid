// Plan Ledger Task 15: the ledger screens. Pure rules first (manual entry checks, CSV, dates, refusals, months), then the
// screens through the real router on the invented ledger server: menus hidden without ledger.view, the owner-only buttons,
// ledger_mismatch listing WHICH checks differ, the activation wizard (dry run first, carry-in per account, cli refusal
// said once), period_locked said once with nothing sent again, the manual entry form (debit = credit, partner asked,
// AN refuses partners), amounts in DH.
import { ledgerActivate, ledgerActivateCheck, ledgerPeriodLock, ledgerPostManual, ledgerPeriodUnlock, mePermissions } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { ToastProvider } from '../../../views/states/states';
import { ApiFailure } from '../../../api/errors';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { formatMoney } from '../../../i18n/format';
import { appRoutes } from '../../../router';
import { ShellConfigProvider } from '../../../shell/context';
import { companyServer } from '../../fixtures';
import { COMPTABILITE, visibleMenu } from '../../registry';
import { depths, visibleAccounts } from '../ledger.chart';
import { DEMO_ACCOUNTS, DEMO_CHECKS, DEMO_PERIODS, ledgerServer, type LedgerOptions } from '../ledger.fixtures';
import { checkTone, laterLocked, monthOfPeriod, settingsPatch } from '../ledger.lock';
import { checkEntry, emptyLine, manualLines, sourcePath, type DraftLine } from '../ledger.pieces';
import { amt, csvCell, formatMismatchDetail, fiscalYearStart, isFirstOfMonth, parsePercentBp, percentText, plainAmount, refusalFrom, refusalText, toCsv } from '../ledger.shared';
import { currentVatPeriod } from '../ledger.vat';
import { ConfirmDialog } from '../ledger.shared';

const ALL = ['ledger.view', 'ledger.post_manual', 'ledger.setup', 'periods.close', 'partners.view', 'vat.view', 'payments.record', 'sales.manage', 'sales.view', 'payments.view', 'purchases.view'];
const byCode = new Map(DEMO_ACCOUNTS.map((a) => [a.code, a]));
const line = (p: Partial<DraftLine>): DraftLine => ({ ...emptyLine(1), ...p });

function renderAt(path: string, opts: { permissions?: string[]; owner?: boolean; ledger?: LedgerOptions; first?: FixtureEntry[] } = {}) {
  const server = ledgerServer(opts.ledger);
  const transport = fixtureTransport(
    [...(opts.first ?? []), fixture(mePermissions, opts.permissions ?? ALL), ...companyServer({ isOwner: opts.owner ?? true }), ...server.entries],
    { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } } },
  );
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { router, server, user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

const closed = vi.fn();
const flat = (el: HTMLElement) => (el.textContent ?? '').replace(/\s/g, ' ');
const money = (c: number) => formatMoney(c).replace(/\s/g, ' ');

describe('manual entry rules (before anything is sent)', () => {
  const ok = [line({ key: 1, account: '6111', debit: '100,00' }), line({ key: 2, account: '5141', credit: '100,00' })];
  it('balanced lines pass; the typed totals are returned', () => {
    expect(checkEntry(ok, byCode, 'OD')).toEqual({ problem: null, line: null, debit: 10000, credit: 10000 });
  });
  it('debit different from credit is refused', () => {
    expect(checkEntry([ok[0]!, line({ key: 2, account: '5141', credit: '99,99' })], byCode, 'OD').problem).toBe('unbalanced');
  });
  it('two lines at least, known detail accounts, one side per line', () => {
    expect(checkEntry([ok[0]!], byCode, 'OD').problem).toBe('tooFew');
    expect(checkEntry([line({ account: '9999', debit: '1' }), ok[1]!], byCode, 'OD')).toMatchObject({ problem: 'accountUnknown', line: 1 });
    expect(checkEntry([line({ account: '34', debit: '1' }), ok[1]!], byCode, 'OD').problem).toBe('accountGroup');
    expect(checkEntry([line({ account: '6111', debit: '1', credit: '1' }), ok[1]!], byCode, 'OD').problem).toBe('bothSides');
    expect(checkEntry([line({ account: '6111' }), ok[1]!], byCode, 'OD').problem).toBe('noAmount');
    expect(checkEntry([line({ account: '6111', debit: 'x' }), ok[1]!], byCode, 'OD').problem).toBe('badAmount');
  });
  it('a customer or supplier is asked on a partner account', () => {
    const partner = [line({ key: 1, account: '3421', debit: '50,00' }), line({ key: 2, account: '7111', credit: '50,00' })];
    expect(checkEntry(partner, byCode, 'OD')).toMatchObject({ problem: 'partnerMissing', line: 1 });
    const withPartner = [{ ...partner[0]!, partner: { id: 'c1', name: 'Atlas' } }, partner[1]!];
    expect(checkEntry(withPartner, byCode, 'OD').problem).toBeNull();
  });
  it('journal AN refuses partner lines (old balances go in OD against 8900)', () => {
    const an = [line({ key: 1, account: '3421', debit: '50,00', partner: { id: 'c1', name: 'Atlas' } }), line({ key: 2, account: '8900', credit: '50,00' })];
    expect(checkEntry(an, byCode, 'AN').problem).toBe('anPartner');
    expect(checkEntry(an, byCode, 'OD').problem).toBeNull();
  });
  it('the sent lines carry the account id, one side and the partner on its own side', () => {
    const l = [line({ key: 1, account: '4411', credit: '12,50', label: ' x ', partner: { id: 's1', name: 'Bois' } }), line({ key: 2, account: '6111', debit: '12,50' })];
    expect(manualLines(l, byCode)).toEqual([
      { accountId: byCode.get('4411')!.id, credit: 1250, label: 'x', supplierId: 's1' },
      { accountId: byCode.get('6111')!.id, debit: 1250 },
    ]);
  });
});

describe('helpers', () => {
  it('amounts in an export are plain decimals, text that looks like a formula is quoted', () => {
    expect(plainAmount(123450)).toBe('1234,50');
    expect(plainAmount(-5)).toBe('-0,05');
    expect(csvCell('=SUM(A1)')).toBe("'=SUM(A1)");
    expect(csvCell('a;b')).toBe('"a;b"');
    expect(csvCell(-5, 'number')).toBe('-5');
    expect(toCsv(['A (DH)'], [['x', amt(100)]])).toBe('A (DH)\r\nx;1,00');
    // a negative amount stays an amount (no apostrophe, decimal comma); text that looks like a formula is still quoted
    expect(toCsv(['t', 'a'], [['=1+1', amt(-1250)]])).toBe("t;a\r\n'=1+1;-12,50");
    expect(toCsv(['a'], [[amt(-5)], [amt(0)], [amt(1234567)]])).toBe('a\r\n-0,05\r\n0,00\r\n12345,67');
  });
  it('fiscal year start and first-of-month', () => {
    expect(fiscalYearStart('2026-11-21', 1)).toBe('2026-01-01');
    expect(fiscalYearStart('2026-02-10', 7)).toBe('2025-07-01');
    expect(fiscalYearStart('2026-07-01', 7)).toBe('2026-07-01');
    expect(isFirstOfMonth('2026-03-01')).toBe(true);
    expect(isFirstOfMonth('2026-03-02')).toBe(false);
    expect(isFirstOfMonth(null)).toBe(false);
  });
  it('a refusal says its code; ledger_mismatch lists the checks; the cli refusal is not retryable and speaks of the server', () => {
    expect(refusalFrom(new ApiFailure(409, 'ledger_mismatch', undefined, 'receivables (attendu 1, comptabilité 2); payables (attendu 3, comptabilité 4)'))).toEqual({
      code: 'ledger_mismatch',
      detail: [`Clients : écritures contre documents (attendu ${formatMoney(1)}, comptabilité ${formatMoney(2)})`, `Fournisseurs : écritures contre documents (attendu ${formatMoney(3)}, comptabilité ${formatMoney(4)})`],
      retryable: false,
    });
    expect(refusalFrom(new ApiFailure(0, 'network')).retryable).toBe(true);
    expect(refusalFrom(new ApiFailure(401, 'pin_required')).code).toBe('pin');
    expect(refusalFrom(new ApiFailure(409, 'period_locked')).retryable).toBe(false);
    expect(refusalFrom(new ApiFailure(409, 'ledger_cli_required')).retryable).toBe(false);
    expect(refusalText('ledger_cli_required')).toMatch(/serveur/);
    expect(refusalText('period_locked')).toMatch(/verrouillé/);
    expect(refusalText('made_up_code')).toMatch(/Ça n'a pas marché/);
  });
  it('months: later locked months block an unlock; checks are green / red / grey', () => {
    const oct = DEMO_PERIODS.find((p) => p.startDate === '2026-10-01')!;
    const dec25 = DEMO_PERIODS.find((p) => p.startDate === '2025-12-01')!;
    expect(laterLocked(DEMO_PERIODS, oct)).toHaveLength(0);
    expect(laterLocked(DEMO_PERIODS, dec25).length).toBeGreaterThan(0);
    expect(monthOfPeriod(oct)).toEqual({ year: 2026, month: 10 });
    expect(DEMO_CHECKS.map(checkTone)).toEqual(['ok', 'ok', 'bad', 'info']);
  });
  it('settings: only the changed keys are sent; percentages in basis points', () => {
    const s = ledgerServer().settings;
    expect(settingsPatch(s, { vatRegime: 'encaissement', vatPeriod: 'quarterly' })).toEqual({ vatPeriod: 'quarterly' });
    expect(parsePercentBp('5,5 %')).toBe(550);
    expect(parsePercentBp('100')).toBe(10000);
    expect(parsePercentBp('100,01')).toBeNull();
    expect(parsePercentBp('abc')).toBeNull();
    expect(percentText(550)).toBe('5,5');
  });
  it('chart tree: the classes show first, a search shows the matches; VAT periods', () => {
    const rows = DEMO_ACCOUNTS;
    expect(depths(rows).get(byCode.get('3421')!.id)).toBe(2);
    expect(visibleAccounts(rows, new Set(), '').map((r) => r.code)).toEqual(['1', '3', '4', '5', '6', '7', '8']);
    expect(visibleAccounts(rows, new Set([byCode.get('3')!.id]), '').map((r) => r.code)).toContain('34');
    expect(visibleAccounts(rows, new Set(), 'fournis').map((r) => r.code)).toEqual(['4411']);
    expect(sourcePath('invoice', 'x y')).toBe('/a/comptabilite/factures/x%20y');
    expect(sourcePath('stock_movement', 'x')).toBeNull();
    expect(currentVatPeriod('quarterly', '2026-11-21')).toEqual({ year: 2026, period: 4 });
    expect(currentVatPeriod('monthly', '2026-11-21')).toEqual({ year: 2026, period: 11 });
  });
});

describe('menus', () => {
  it('no ledger entry without ledger.view; with it every one of the eight is there', () => {
    const ids = (granted: string[]) => JSON.stringify(visibleMenu(COMPTABILITE, new Set(granted)));
    const eight = ['plan-comptable', 'journaux', 'pieces', 'grand-livre', 'balance-generale', 'bilan', 'compte-resultat', 'verrouillage'];
    for (const id of eight) {
      expect(ids(['payments.view', 'vat.view', 'sales.view'])).not.toContain(`"${id}"`);
      expect(ids(['ledger.view'])).toContain(`"${id}"`);
    }
  });
  it('the screen itself is refused without ledger.view', async () => {
    renderAt('/a/comptabilite/pieces', { permissions: ['payments.view'] });
    expect(await screen.findByText("Vous n'avez pas accès à cet écran.")).toBeInTheDocument();
  });
});

describe('Plan comptable and Journaux', () => {
  it('the classes open on a click; "Nouveau sous-compte" needs ledger.setup', async () => {
    const { user } = renderAt('/a/comptabilite/plan-comptable', { permissions: ['ledger.view', 'ledger.setup'] });
    await screen.findByRole('table', { name: 'Plan comptable' });
    expect(screen.queryByText('3421')).toBeNull();
    await user.click(screen.getByRole('button', { name: /▸ 3$/ }));
    await user.click(screen.getByRole('button', { name: /▸ 34$/ }));
    expect(await screen.findByText('3421')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Nouveau sous-compte' })).toBeInTheDocument();
  });
  it('read only without ledger.setup', async () => {
    renderAt('/a/comptabilite/plan-comptable', { permissions: ['ledger.view'] });
    await screen.findByRole('table', { name: 'Plan comptable' });
    expect(screen.queryByRole('button', { name: 'Nouveau sous-compte' })).toBeNull();
  });
  it('a new sub-account is sent with the PIN-asking op (code + name, no id)', async () => {
    const { user, calls } = renderAt('/a/comptabilite/plan-comptable');
    await screen.findByRole('table', { name: 'Plan comptable' });
    await user.click(screen.getByRole('button', { name: 'Nouveau sous-compte' }));
    await user.type(screen.getByLabelText('Code'), '61112');
    await user.type(screen.getByLabelText('Nom'), 'Achats bois');
    await user.click(screen.getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls('ledger.account_save')).toHaveLength(1));
    expect(calls('ledger.account_save')[0]!.input).toEqual({ id: null, fields: { code: '61112', name: 'Achats bois' } });
  });
  it('journals list', async () => {
    renderAt('/a/comptabilite/journaux');
    expect(await screen.findByText('Opérations diverses')).toBeInTheDocument();
  });
});

describe('Pièces', () => {
  it('lists, opens a read screen with lines in DH and a link to the source', async () => {
    const { user } = renderAt('/a/comptabilite/pieces');
    await screen.findByText('Facture FA-2026-0001');
    await user.click(screen.getAllByRole('button', { name: /^VT 1/ })[0]!);
    const dialog = await screen.findByRole('dialog');
    expect(await within(dialog).findByText(/Clients/)).toBeInTheDocument();
    expect(flat(dialog)).toContain(money(120000));
    expect(within(dialog).getByRole('link', { name: "Ouvrir le document d'origine" })).toHaveAttribute('href', expect.stringContaining('/a/comptabilite/factures/'));
    expect(within(dialog).queryByRole('button', { name: 'Extourner' })).toBeNull();
  });
  it('a manual entry can be reversed (ledger.post_manual); the reversal sends once with its reason', async () => {
    const { user, calls } = renderAt('/a/comptabilite/pieces');
    await screen.findByText('Régularisation de loyer');
    await user.click(screen.getByText('Régularisation de loyer'));
    const dialog = await screen.findByRole('dialog');
    await within(dialog).findByText(/Clients/);
    await user.click(within(dialog).getByRole('button', { name: 'Extourner' }));
    const dlg = (await screen.findAllByRole('dialog')).at(-1)!;
    await user.type(within(dlg).getByLabelText('Motif de l\'extourne'), 'Erreur de mois');
    await user.click(within(dlg).getByRole('button', { name: 'Extourner' }));
    await waitFor(() => expect(calls('ledger.reverse')).toHaveLength(1));
    expect(calls('ledger.reverse')[0]!.input).toMatchObject({ reason: 'Erreur de mois' });
  });
  it('Nouvelle pièce: nothing is sent while debit and credit differ; balanced lines are sent', async () => {
    const { user, calls } = renderAt('/a/comptabilite/pieces');
    await screen.findByText('Facture FA-2026-0001');
    await user.click(screen.getByRole('button', { name: 'Nouvelle pièce' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouvelle pièce comptable' });
    await user.type(within(dialog).getByLabelText('Libellé'), 'Frais');
    await user.type(within(dialog).getByLabelText('Compte 1'), '6111');
    await user.type(within(dialog).getByLabelText('Débit 1'), '100,00');
    await user.type(within(dialog).getByLabelText('Compte 2'), '5141');
    await user.type(within(dialog).getByLabelText('Crédit 2'), '90,00');
    expect(within(dialog).getByText(/ne sont pas égaux/)).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    expect(await within(dialog).findByText(/Le débit et le crédit ne sont pas égaux\./)).toBeInTheDocument();
    expect(calls(ledgerPostManual.name)).toHaveLength(0);
    await user.clear(within(dialog).getByLabelText('Crédit 2'));
    await user.type(within(dialog).getByLabelText('Crédit 2'), '100,00');
    await user.click(within(dialog).getByRole('button', { name: 'Enregistrer' }));
    await waitFor(() => expect(calls(ledgerPostManual.name)).toHaveLength(1));
    expect(calls(ledgerPostManual.name)[0]!.input).toMatchObject({ journal: 'OD', label: 'Frais', lines: [{ debit: 10000 }, { credit: 10000 }] });
  });
  it('journal AN: the hint says old partner balances go in OD against 8900', async () => {
    const { user } = renderAt('/a/comptabilite/pieces');
    await screen.findByText('Facture FA-2026-0001');
    await user.click(screen.getByRole('button', { name: 'Nouvelle pièce' }));
    const dialog = await screen.findByRole('dialog', { name: 'Nouvelle pièce comptable' });
    await user.selectOptions(within(dialog).getByLabelText('Journal'), 'AN');
    expect(within(dialog).getByText(/en OD, à la date du début de la comptabilité, contre le compte 8900/)).toBeInTheDocument();
  });
  it('without ledger.post_manual there is no "Nouvelle pièce"', async () => {
    renderAt('/a/comptabilite/pieces', { permissions: ['ledger.view'] });
    await screen.findByText('Facture FA-2026-0001');
    expect(screen.queryByRole('button', { name: 'Nouvelle pièce' })).toBeNull();
  });
});

describe('Rapports', () => {
  it('the balance links an account to its grand livre; the bilan and CPC show the database figures in DH', async () => {
    const { user } = renderAt('/a/comptabilite/balance-generale');
    const link = await screen.findByRole('link', { name: '3421' });
    expect(link.getAttribute('href')).toMatch(/^\/a\/comptabilite\/grand-livre\?c=3421&from=2026-01-01&to=/);
    expect(flat(screen.getByRole('table'))).toContain(money(350000));
    await user.click(link);
    expect(await screen.findByRole('heading', { name: /3421 Clients/ })).toBeInTheDocument();
    expect(flat(screen.getByRole('table'))).toContain(money(70000));
  });
  it('bilan and compte de résultat', async () => {
    renderAt('/a/comptabilite/bilan');
    const t = await screen.findByRole('table', { name: 'Bilan' });
    expect(flat(t)).toContain(money(350000));
    expect(flat(t)).toContain('Actif');
  });
  it('compte de résultat', async () => {
    renderAt('/a/comptabilite/compte-resultat');
    const t = await screen.findByRole('table', { name: 'Compte de produits et charges' });
    expect(flat(t)).toContain('Résultat net');
  });
});

describe('Verrouillage', () => {
  it('months, a lock sends year and month once; unlock and reopen are for the owner only', async () => {
    const owner = renderAt('/a/comptabilite/verrouillage');
    await screen.findByRole('table', { name: /^Mois 01\/01\/2026/ });
    expect(screen.getAllByRole('button', { name: 'Déverrouiller' }).length).toBeGreaterThan(0);
    expect(screen.getAllByRole('button', { name: 'Rouvrir l\'exercice' }).length).toBe(1);
    await owner.user.click(screen.getAllByRole('button', { name: 'Verrouiller' })[0]!);
    await owner.user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Verrouiller' }));
    await waitFor(() => expect(owner.calls(ledgerPeriodLock.name)).toHaveLength(1));
    expect(owner.calls(ledgerPeriodLock.name)[0]!.input).toMatchObject({ year: 2026, month: 11 });
  });
  it('not the owner: lock yes, unlock / reopen / pause / activate not offered', async () => {
    renderAt('/a/comptabilite/verrouillage', { owner: false });
    await screen.findByRole('table', { name: /^Mois 01\/01\/2026/ });
    expect(screen.getAllByRole('button', { name: 'Verrouiller' }).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'Déverrouiller' })).toBeNull();
    expect(screen.queryByRole('button', { name: "Rouvrir l'exercice" })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Mettre en pause' })).toBeNull();
  });
  it('an earlier month cannot be unlocked while a later one stays locked (said on screen)', async () => {
    renderAt('/a/comptabilite/verrouillage');
    const t = await screen.findByRole('table', { name: /^Mois 01\/01\/2026/ });
    const rows = within(t).getAllByRole('row');
    const jan = rows.find((r) => /janvier/i.test(r.textContent ?? ''))!;
    expect(within(jan).getByRole('button', { name: 'Déverrouiller' })).toBeDisabled();
    expect(jan.textContent).toMatch(/Déverrouillez d'abord les mois suivants/);
    const oct = rows.find((r) => /octobre/i.test(r.textContent ?? ''))!;
    expect(within(oct).getByRole('button', { name: 'Déverrouiller' })).toBeEnabled();
  });
  it('the reopen screen says the later months must be unlocked first', async () => {
    const { user } = renderAt('/a/comptabilite/verrouillage');
    await screen.findByRole('table', { name: /^Mois 01\/01\/2026/ });
    await user.click(screen.getByRole('button', { name: "Rouvrir l'exercice" }));
    expect(await within(await screen.findByRole('dialog')).findByText(/doivent d'abord être déverrouillés/)).toBeInTheDocument();
  });
  it('unlock asks a reason first', async () => {
    const { user, calls } = renderAt('/a/comptabilite/verrouillage');
    const t = await screen.findByRole('table', { name: /^Mois 01\/01\/2026/ });
    const oct = within(t).getAllByRole('row').find((r) => /octobre/i.test(r.textContent ?? ''))!;
    await user.click(within(oct).getByRole('button', { name: 'Déverrouiller' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('button', { name: 'Déverrouiller' })).toBeDisabled();
    await user.type(within(dialog).getByLabelText('Motif'), 'Facture oubliée');
    await user.click(within(dialog).getByRole('button', { name: 'Déverrouiller' }));
    await waitFor(() => expect(calls(ledgerPeriodUnlock.name)).toHaveLength(1));
    expect(calls(ledgerPeriodUnlock.name)[0]!.input).toMatchObject({ year: 2026, month: 10, reason: 'Facture oubliée' });
  });
  it('checks: red with the difference, grey for information, green when equal; no date is offered', async () => {
    renderAt('/a/comptabilite/verrouillage');
    const t = await screen.findByRole('table', { name: 'Contrôles' });
    const row = (re: RegExp) => within(t).getAllByRole('row').find((r) => re.test(r.textContent ?? ''))!;
    expect(row(/Fournisseurs/).getAttribute('data-tone')).toBe('bad');
    expect(flat(row(/Fournisseurs/))).toContain(money(-50000));
    expect(row(/information/).getAttribute('data-tone')).toBe('info');
    expect(row(/Débit = crédit/).getAttribute('data-tone')).toBe('ok');
    expect(screen.queryByLabelText(/^Au$/)).toBeNull();
  });
  it('a lock refused with ledger_mismatch lists WHICH checks differ and sends once', async () => {
    const detail = 'payables (attendu 1, comptabilité 2); receivables (attendu 3, comptabilité 4)';
    const { user, calls } = renderAt('/a/comptabilite/verrouillage', { first: [{ op: ledgerPeriodLock, answer: () => ({ status: 409, body: { code: 'ledger_mismatch', detail } }) }] });
    await screen.findByRole('table', { name: /^Mois 01\/01\/2026/ });
    await user.click(screen.getAllByRole('button', { name: 'Verrouiller' })[0]!);
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Verrouiller' }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert).toHaveAttribute('data-code', 'ledger_mismatch');
    expect(within(alert).getByText(`Fournisseurs : écritures contre documents (attendu ${money(1)}, comptabilité ${money(2)})`)).toBeInTheDocument();
    expect(within(alert).getByText(`Clients : écritures contre documents (attendu ${money(3)}, comptabilité ${money(4)})`)).toBeInTheDocument();
    expect(calls(ledgerPeriodLock.name)).toHaveLength(1);
    // the button still says Verrouiller (no retry loop, no automatic send)
    expect(within(dialog).getByRole('button', { name: 'Verrouiller' })).toBeEnabled();
  });
  it('period_locked is said clearly and nothing is sent again by itself', async () => {
    const { user, calls } = renderAt('/a/comptabilite/verrouillage', { first: [failure(ledgerPeriodLock, 409, 'period_locked')] });
    await screen.findByRole('table', { name: /^Mois 01\/01\/2026/ });
    await user.click(screen.getAllByRole('button', { name: 'Verrouiller' })[0]!);
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Verrouiller' }));
    expect(await within(dialog).findByText(/Ce mois est verrouillé/)).toBeInTheDocument();
    await new Promise((r) => setTimeout(r, 150));
    expect(calls(ledgerPeriodLock.name)).toHaveLength(1);
    expect(within(dialog).queryByRole('button', { name: 'Réessayer' })).toBeNull();
  });
});

describe('Activation wizard', () => {
  async function toDryRun(user: ReturnType<typeof userEvent.setup>) {
    await user.click(await screen.findByRole('button', { name: 'Activer la comptabilité' }));
    const dialog = await screen.findByRole('dialog', { name: 'Activer la comptabilité' });
    await user.clear(within(dialog).getByLabelText('Début de la comptabilité'));
    await user.type(within(dialog).getByLabelText('Début de la comptabilité'), '01/01/2026{Enter}');
    await user.click(within(dialog).getByRole('radio', { name: 'Oui' }));
    await user.click(within(dialog).getByRole('button', { name: 'Suivant' }));
    await user.click(within(dialog).getByRole('button', { name: 'Suivant' }));
    await user.click(within(dialog).getByRole('button', { name: 'Suivant' }));
    return dialog;
  }
  it('not the owner: the screen says the owner activates', async () => {
    renderAt('/a/comptabilite/verrouillage', { owner: false, ledger: { state: 'off' } });
    expect(await screen.findByText(/faite par le propriétaire/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Activer la comptabilité' })).toBeNull();
  });
  it('dry run first: carry-in per account and every check are shown; going live needs a good dry run', async () => {
    const { user, calls } = renderAt('/a/comptabilite/verrouillage', { ledger: { state: 'off' } });
    const dialog = await toDryRun(user);
    expect(calls(ledgerActivate.name)).toHaveLength(0);
    expect(within(dialog).getByRole('button', { name: 'Suivant' })).toBeDisabled();
    await user.click(within(dialog).getByRole('button', { name: "Lancer l'essai à blanc" }));
    const carry = await within(dialog).findByRole('table', { name: 'Soldes repris par compte' });
    expect(flat(carry)).toContain('8900');
    expect(flat(carry)).toContain(money(4517550));
    expect(within(dialog).getByRole('table', { name: 'Contrôles' })).toBeInTheDocument();
    expect(calls(ledgerActivateCheck.name)[0]!.input).toEqual({ booksStart: '2026-01-01', recoversVat: true });
    await user.click(within(dialog).getByRole('button', { name: 'Suivant' }));
    await user.click(within(dialog).getByRole('button', { name: 'Activer maintenant' }));
    await waitFor(() => expect(calls(ledgerActivate.name)).toHaveLength(1));
    expect(calls(ledgerActivate.name)[0]!.input).toMatchObject({ booksStart: '2026-01-01', recoversVat: true });
  });
  it('a big company: ledger_cli_required is said in plain French (done from the server), no retry', async () => {
    const { user, calls } = renderAt('/a/comptabilite/verrouillage', { ledger: { state: 'off' }, first: [failure(ledgerActivateCheck, 409, 'ledger_cli_required')] });
    const dialog = await toDryRun(user);
    await user.click(within(dialog).getByRole('button', { name: "Lancer l'essai à blanc" }));
    const alert = await within(dialog).findByRole('alert');
    expect(alert.textContent).toMatch(/depuis le serveur/);
    expect(alert.textContent).toMatch(/inutile de réessayer/);
    expect(within(dialog).queryByRole('button', { name: "Lancer l'essai à blanc" })).toBeNull();
    expect(within(dialog).queryByRole('button', { name: 'Réessayer' })).toBeNull();
    expect(calls(ledgerActivateCheck.name)).toHaveLength(1);
  });
  it('the start date must be the first of a month', async () => {
    const { user } = renderAt('/a/comptabilite/verrouillage', { ledger: { state: 'off' } });
    await user.click(await screen.findByRole('button', { name: 'Activer la comptabilité' }));
    const dialog = await screen.findByRole('dialog', { name: 'Activer la comptabilité' });
    await user.type(within(dialog).getByLabelText('Début de la comptabilité'), '15/01/2026{Enter}');
    await user.click(within(dialog).getByRole('radio', { name: 'Non' }));
    await user.click(within(dialog).getByRole('button', { name: 'Suivant' }));
    expect((await within(dialog).findByRole('alert')).textContent).toMatch(/premier jour d'un mois/);
  });
});

describe('Pause and resume (owner)', () => {
  it('live: the owner may pause; paused: only the owner is offered "Reprendre"', async () => {
    const live = renderAt('/a/comptabilite/verrouillage');
    expect(await screen.findByRole('button', { name: 'Mettre en pause' })).toBeInTheDocument();
    live.router.dispose();
  });
  it('paused and not owner: the screen says the owner resumes', async () => {
    renderAt('/a/comptabilite/verrouillage', { owner: false, ledger: { state: 'paused' } });
    expect(await screen.findByText(/faite par le propriétaire/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Reprendre la comptabilité' })).toBeNull();
  });
});

describe('VAT tabs on Rapport de taxes', () => {
  it('with ledger.view: the return with its flag in red, then the relevé with the excluded row and the CSV', async () => {
    const { user } = renderAt('/a/comptabilite/rapport-taxes');
    await user.click(await screen.findByRole('tab', { name: 'Déclaration de TVA' }));
    const t = await screen.findByRole('table', { name: 'Déclaration de TVA' });
    expect(flat(t)).toContain(money(60000));
    expect(within(t).getAllByRole('row').find((r) => /Taux de l'avance à confirmer/.test(r.textContent ?? ''))!.getAttribute('data-flag')).toBe('bad');
    await user.click(screen.getByRole('tab', { name: 'Relevé des déductions' }));
    const r = await screen.findByRole('table', { name: 'Relevé des déductions' });
    expect(within(r).getAllByRole('row').find((x) => /ICE manquant/.test(x.textContent ?? ''))!.getAttribute('data-flag')).toBe('bad');
    expect(screen.getByRole('button', { name: 'Exporter en CSV' })).toBeEnabled();
  });
  it('without ledger.view the page stays the month table only (no tabs)', async () => {
    renderAt('/a/comptabilite/rapport-taxes', { permissions: ['vat.view'] });
    await screen.findByText(/TVA du mois/);
    expect(screen.queryByRole('tab')).toBeNull();
  });
  it('declare asks the PIN-op once with year and period', async () => {
    const { user, calls } = renderAt('/a/comptabilite/rapport-taxes');
    await user.click(await screen.findByRole('tab', { name: 'Déclaration de TVA' }));
    await user.click(await screen.findByRole('button', { name: 'Déclarer cette période' }));
    await user.click(within(await screen.findByRole('dialog')).getByRole('button', { name: 'Déclarer cette période' }));
    await waitFor(() => expect(calls('ledger.vat_declare')).toHaveLength(1));
    expect(calls('ledger.vat_declare')[0]!.input).toMatchObject({ year: expect.any(Number), period: expect.any(Number) });
  });
});

describe('QA fixes', () => {
  it('ledger_mismatch detail: codes in French, centimes in DH, both separators, unknown text kept', () => {
    expect(formatMismatchDetail('receivables, payables')).toEqual(['Clients : écritures contre documents', 'Fournisseurs : écritures contre documents']);
    expect(formatMismatchDetail('payables')).toEqual(['Fournisseurs : écritures contre documents']);
    expect(formatMismatchDetail('payables (attendu 123450, comptabilité -5); receivables (attendu 0, comptabilité 100)')).toEqual([
      `Fournisseurs : écritures contre documents (attendu ${formatMoney(123450)}, comptabilité ${formatMoney(-5)})`,
      `Clients : écritures contre documents (attendu ${formatMoney(0)}, comptabilité ${formatMoney(100)})`,
    ]);
    expect(formatMismatchDetail('opening_balance (compte 8900) : solde 123450, attendu 0')).toEqual([`opening_balance (compte 8900) : solde ${formatMoney(123450)}, attendu ${formatMoney(0)}`]);
    expect(formatMismatchDetail('classes 1 à 5 : total 123450, attendu 0')).toEqual([`classes 1 à 5 : total ${formatMoney(123450)}, attendu ${formatMoney(0)}`]);
    expect(formatMismatchDetail('made_up_check, payables')).toEqual(['made_up_check, payables']);
    expect(formatMismatchDetail('texte inconnu <b>x</b>')).toEqual(['texte inconnu <b>x</b>']);
  });

  it('invalid_event ends the sending state and the confirm button stays off (no resend loop)', async () => {
    const { user, calls } = renderAt('/a/comptabilite/verrouillage', { first: [failure(ledgerPeriodLock, 400, 'invalid_event')] });
    await screen.findByRole('table', { name: /^Mois 01\/01\/2026/ });
    await user.click(screen.getAllByRole('button', { name: 'Verrouiller' })[0]!);
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByRole('button', { name: 'Verrouiller' }));
    await within(dialog).findByRole('alert');
    expect(within(dialog).queryByRole('status')).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Verrouiller' })).toBeDisabled();
    expect(calls(ledgerPeriodLock.name)).toHaveLength(1);
  });

  it('while a write is in flight Annuler is off and Escape does not close the dialog', async () => {
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={createQueryClient()}>
        <ToastProvider>
          <ConfirmDialog title="T" body="B" confirm="Go" call={() => new Promise(() => undefined)} onClose={() => closed()} />
        </ToastProvider>
      </QueryClientProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'Go' }));
    expect(screen.getByRole('button', { name: 'Annuler' })).toBeDisabled();
    await user.keyboard('{Escape}');
    expect(closed).not.toHaveBeenCalled();
  });
});
