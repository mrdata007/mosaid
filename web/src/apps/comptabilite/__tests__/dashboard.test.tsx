// C-01 Tableau de bord: one card per section the server sent (null = no card, never a 0), the figures as the
// server gave them, each count a link to the list with the same filter; nothing to show -> the empty state.
import { accountingDashboard, accountingInvoiceGaps, mePermissions } from '@erp/contract';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider } from '../../../shell/context';
import { companyServer } from '../../fixtures';
import { dashboardCards } from '../dashboard';
import { dashboardFixture, demoDashboard } from '../fixtures';

function renderAt(path: string, entries: FixtureEntry[], permissions: string[]) {
  const transport = fixtureTransport([fixture(mePermissions, permissions), ...companyServer(), ...entries], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { router, calls: (name: string) => transport.calls.filter((c) => c.name === name) };
}

const plain = (s: string | null) => (s ?? '').replace(/\s/g, ' ');

describe('dashboardCards', () => {
  it('offers each shortcut only with the permissions needed by the destination', () => {
    const sales = ['sales.manage', 'sales.view', 'partners.view'];
    const bills = ['purchases.view', 'purchases.draft', 'inbox.process', 'inbox.view', 'inbox.submit'];
    const bank = ['bank.view', 'bank.import'];
    const card = (id: string, rights: string[]) => dashboardCards(demoDashboard(), new Set(rights)).find(c => c.id === id)!;
    for (const remove of sales) expect(card('sales', sales.filter(s => s !== remove)).primary).toBeNull();
    for (const remove of bills) expect(card('bills', bills.filter(s => s !== remove)).primary).toBeNull();
    for (const remove of bank) expect(card('bank', bank.filter(s => s !== remove)).links.some(l => l.to?.includes('?entry='))).toBe(false);
  });

  it('offers the OD links only with read and write permission', () => {
    const card = (...rights: string[]) => dashboardCards(demoDashboard(), new Set(rights)).find(c => c.id === 'misc' && !c.stub);
    expect(card('ledger.view')).toBeUndefined();
    expect(card('ledger.post_manual')).toBeUndefined();
    expect(card('ledger.view', 'ledger.post_manual')).toMatchObject({
      to: '/a/comptabilite/journal-cgnc?journal=OD',
      primary: { to: '/a/comptabilite/journal-cgnc?new=OD' },
    });
    const readOnly = dashboardCards(demoDashboard(), new Set(['ledger.view', 'ledger.post_manual']), false);
    expect(readOnly.find(c => c.id === 'misc')).toMatchObject({ to: '/a/comptabilite/journal-cgnc?journal=OD', primary: null });
  });

  it('draws only the sections the server sent, in the reference order', () => {
    const all = dashboardCards(demoDashboard(), new Set(['purchases.draft']));
    expect(all.filter((c) => !c.stub).map((c) => c.id)).toEqual(['sales', 'bills', 'bank', 'cash']);
    const salesOnly = dashboardCards(demoDashboard(['sales']), new Set());
    expect(salesOnly.filter((c) => !c.stub).map((c) => c.id)).toEqual(['sales']);
  });

  it('never makes a 0 for a section or a figure the person may not see', () => {
    const bills = dashboardCards(demoDashboard(['bills']), new Set()).find((c) => c.id === 'bills')!;
    // unpaid / overdue null without supplier_payments.view: no line at all
    expect(bills.stats.map((s) => s.id)).toEqual(['toValidate']);
    expect(bills.links).toEqual([]);
    const noBank = dashboardCards({ ...demoDashboard(['cash']), cash: { cashCentimes: 0, bankCentimes: null, bankAsOf: null } }, new Set());
    expect(noBank.find((c) => c.id === 'bank')!.stats).toEqual([]);
    expect(noBank.find((c) => c.id === 'cash')!.stats[0]!.centimes).toBe(0);
  });

  it('links each count to the list with the same filter', () => {
    const sales = dashboardCards(demoDashboard(), new Set()).find((c) => c.id === 'sales')!;
    expect(sales.stats.filter((s) => !s.stub).map((s) => [s.text, s.to])).toEqual([
      ['3 factures à valider', '/a/comptabilite/factures?f=draft'],
      ['7 factures non payées', '/a/comptabilite/factures?f=unpaid'],
      ['2 factures en retard', '/a/comptabilite/factures?f=overdue'],
    ]);
  });
});

describe('Tableau de bord screen', () => {
  it('BUG-029 gives the person who can enter a missing bank balance the next action', async () => {
    const d = demoDashboard(['cash']);
    d.cash = { cashCentimes: 0, bankCentimes: null, bankAsOf: null };
    renderAt('/a/comptabilite/tableau-de-bord', [dashboardFixture(d)], ['cash.view', 'cash.manage']);
    const bank = within(await screen.findByRole('article', { name: 'Banque' }));
    expect(bank.getByText('Saisissez le solde et la date de votre dernier relevé bancaire.')).toBeVisible();
    expect(bank.getByRole('button', { name: 'Saisir le solde bancaire' })).toBeEnabled();
    expect(bank.queryByText(/responsable de trésorerie/)).toBeNull();
  });

  it('BUG-029 keeps the treasurer guidance for view-only staff when an account lacks a closing', async () => {
    const d = demoDashboard(['cash']);
    d.cash = {
      cashCentimes: 0, bankCentimes: null, bankAsOf: null,
      bankAccounts: [{ id: '70000000-0000-4000-8000-000000000001', name: 'TEST Banque', closingCentimes: null, asOf: null }],
    };
    renderAt('/a/comptabilite/tableau-de-bord', [dashboardFixture(d)], ['cash.view']);
    const bank = within(await screen.findByRole('article', { name: 'Banque' }));
    expect(bank.getByText(/responsable de trésorerie/)).toBeVisible();
    expect(bank.queryByRole('button', { name: 'Saisir le solde bancaire' })).toBeNull();
  });

  it('treats a reported zero bank balance as known', async () => {
    const d = demoDashboard(['cash']);
    d.cash = { cashCentimes: 0, bankCentimes: 0, bankAsOf: '2026-12-16' };
    renderAt('/a/comptabilite/tableau-de-bord', [dashboardFixture(d)], ['cash.view', 'cash.manage']);
    const bank = within(await screen.findByRole('article', { name: 'Banque' }));
    expect(bank.getByText('Solde au 16/12/2026')).toBeVisible();
    expect(bank.queryByText(/Saisissez le solde|responsable de trésorerie/)).toBeNull();
  });

  it('opens the journal shortcuts with the keyboard, honors destination rights and restores focus', async () => {
    const user = userEvent.setup();
    renderAt('/a/comptabilite/tableau-de-bord', [dashboardFixture()], ['sales.view', 'payments.view', 'purchases.view']);
    const trigger = await screen.findByRole('button', { name: 'Actions du journal · Factures clients' });
    trigger.focus();
    await user.keyboard('{ArrowDown}');
    const menu = within(screen.getByRole('menu', { name: 'Actions du journal · Factures clients' }));
    expect(menu.getByRole('menuitem', { name: 'Balance âgée des clients' })).toHaveFocus();
    expect(menu.getByRole('menuitem', { name: 'Paiements clients' })).toHaveAttribute('href', '/a/comptabilite/paiements');
    await user.keyboard('{Escape}');
    expect(trigger).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Actions du journal · Factures fournisseurs' }));
    const bills = within(screen.getByRole('menu', { name: 'Actions du journal · Factures fournisseurs' }));
    expect(bills.getByRole('menuitem', { name: 'Avoirs fournisseurs' })).toHaveAttribute('href', '/a/comptabilite/remboursements');
    expect(bills.queryByRole('menuitem', { name: 'Paiements fournisseurs' })).toBeNull();
    expect(bills.queryByRole('menuitem', { name: 'Balance âgée des fournisseurs' })).toBeNull();
  });

  it('reviews numbering only on request, with both source documents and a bounded next page', async () => {
    const user = userEvent.setup();
    const id = (n: number) => `70000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const gap = (n: number) => ({
      kind: 'invoice' as const, year: 2026, first: n + 1, last: n + 2,
      beforeId: id(n), beforeRef: `FA-${n}`, afterId: id(n + 3), afterRef: `FA-${n + 3}`,
    });
    const result = fixture(accountingInvoiceGaps, ({ offset }) => offset
      ? [{ ...gap(1), kind: 'credit_note' as const, last: 2, afterId: id(3), beforeRef: 'AV-1', afterRef: 'AV-3' }]
      : Array.from({ length: 31 }, (_, i) => gap(i * 4 + 1)));
    const { calls } = renderAt('/a/comptabilite/tableau-de-bord', [dashboardFixture(), result],
      ['sales.view', 'payments.view', 'numbering.view']);
    const open = await screen.findByRole('button', { name: 'Trous dans la numérotation' });
    expect(calls('accounting.invoice_gaps')).toHaveLength(0);
    await user.click(open);
    const modal = within(await screen.findByRole('dialog'));
    expect(await modal.findByText('2–3')).toBeVisible();
    expect(modal.getByText('FA-1').closest('a')).toHaveAttribute('href', `/a/comptabilite/factures/${id(1)}`);
    expect(modal.getByText('FA-4').closest('a')).toHaveAttribute('href', `/a/comptabilite/factures/${id(4)}`);
    expect(modal.queryByText('FA-121')).toBeNull();
    await user.click(modal.getByRole('button', { name: 'Suivant' }));
    expect(await modal.findByText('2')).toBeVisible();
    expect(modal.getByText('AV-3').closest('a')).toHaveAttribute('href', `/a/comptabilite/avoirs/${id(3)}`);
    expect(modal.getByRole('button', { name: 'Suivant' })).toBeDisabled();
    await user.click(modal.getByRole('button', { name: 'Précédent' }));
    expect(await modal.findByText('2–3')).toBeVisible();
  });

  it('opens the translated draft invoice and links to the upload and bank entry screens', async () => {
    const user = userEvent.setup();
    renderAt('/a/comptabilite/tableau-de-bord', [dashboardFixture()], [
      'sales.view', 'payments.view', 'sales.manage', 'partners.view', 'purchases.view', 'purchases.draft',
      'inbox.process', 'inbox.view', 'inbox.submit', 'bank.view', 'bank.import', 'cash.view',
    ]);
    expect(await screen.findByRole('link', { name: 'Importer' })).toHaveAttribute('href', '/a/inbox/boite?upload=bill');
    expect(screen.getByRole('link', { name: 'Nouvelle transaction' })).toHaveAttribute('href', '/a/comptabilite/rapprocher?entry=manual');
    expect(screen.getByRole('link', { name: 'Importer un fichier' })).toHaveAttribute('href', '/a/comptabilite/rapprocher?entry=file');
    await user.click(screen.getByRole('button', { name: 'Nouvelle facture' }));
    const draft = await screen.findByRole('dialog', { name: 'Nouvelle facture' });
    expect(within(draft).getByRole('searchbox', { name: 'Client' })).toBeVisible();
  });

  it('keeps missing bank observations as gaps and shows the source dates and signed amounts for each week', async () => {
    const d = demoDashboard(['cash']);
    d.charts = { sales: null, bills: null, positions: [
      { asOf: '2026-11-26', bankAsOf: null, bankCentimes: null, cashCentimes: '0' },
      { asOf: '2026-12-03', bankAsOf: '2026-12-01', bankCentimes: '-50', cashCentimes: '0' },
      { asOf: '2026-12-10', bankAsOf: '2026-12-08', bankCentimes: '2366231245', cashCentimes: '0' },
      { asOf: '2026-12-17', bankAsOf: '2026-12-08', bankCentimes: '2366231245', cashCentimes: '0' },
    ] };
    const user = userEvent.setup();
    renderAt('/a/comptabilite/tableau-de-bord', [dashboardFixture(d)], ['cash.view']);
    const bank = within(await screen.findByRole('article', { name: 'Banque' }));
    expect(bank.getByText('Évolution du solde par semaine')).toBeVisible();
    await user.click(bank.getByText('Dates et soldes'));
    expect(bank.queryByText('26/11/2026')).toBeNull();
    expect(bank.getByText('03/12/2026')).toBeVisible();
    expect(bank.getByText('Solde au 01/12/2026')).toBeVisible();
    expect(bank.getByText('-0,50 DH')).toBeVisible();
    expect(bank.getAllByText('23 662 312,45 DH')).toHaveLength(2);
    const cash = within(screen.getByRole('article', { name: 'Espèces' }));
    await user.click(cash.getByText('Dates et soldes'));
    expect(cash.getByText('26/11/2026')).toBeVisible();
    expect(cash.getAllByText('0,00 DH')).toHaveLength(4);
  });

  it('does not turn a single bank observation carried forward into a trend', async () => {
    const d = demoDashboard(['cash']);
    d.charts = { sales: null, bills: null, positions: [
      { asOf: '2026-12-10', bankAsOf: '2026-12-08', bankCentimes: '17050', cashCentimes: null },
      { asOf: '2026-12-17', bankAsOf: '2026-12-08', bankCentimes: '17050', cashCentimes: '3200' },
    ] };
    renderAt('/a/comptabilite/tableau-de-bord', [dashboardFixture(d)], ['cash.view']);
    expect(await screen.findByRole('article', { name: 'Banque' })).toBeVisible();
    expect(screen.queryByText('Dates et soldes')).toBeNull();
  });

  it('shows the cards with the server figures, and Créer manuellement only with purchases.draft', async () => {
    renderAt('/a/comptabilite/tableau-de-bord', [dashboardFixture()], ['sales.view', 'payments.view', 'purchases.view', 'purchases.draft', 'cash.view']);
    const sales = await screen.findByRole('article', { name: 'Factures clients' });
    expect(plain(within(sales).getByText('7 factures non payées').closest('li')!.textContent)).toBe('7 factures non payées45 175,50 DH');
    const bills = screen.getByRole('article', { name: 'Factures fournisseurs' });
    expect(within(bills).getByRole('link', { name: 'Créer manuellement' })).toHaveAttribute('href', '/a/comptabilite/factures-fournisseurs/new');
    expect(screen.getByRole('article', { name: 'Espèces' })).toHaveTextContent(/12 500,75/);
    // No numbering.view or sales.manage in this session.
    expect(screen.queryByText('Trous dans la numérotation')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Nouvelle facture' })).toBeNull();
  });

  it('labels non-empty due periods with exact centimes and keeps customer and supplier balances separate', async () => {
    const d = demoDashboard();
    const empty = { earlier: '0', lastWeek: '0', thisWeek: '0', nextWeek: '0', week2: '0', later: '0', undated: '0' };
    d.charts = {
      sales: { ...empty, thisWeek: '2366231245', undated: '50' },
      bills: { ...empty, nextWeek: '17050' },
    };
    const { calls } = renderAt('/a/comptabilite/tableau-de-bord', [dashboardFixture(d)],
      ['sales.view', 'payments.view', 'purchases.view', 'supplier_payments.view']);
    const sales = within(await screen.findByRole('article', { name: 'Factures clients' }));
    expect(calls('accounting.dashboard')).toHaveLength(1);
    expect(sales.getByText('Montant dû par échéance')).toBeVisible();
    expect(plain(sales.getByText('Cette semaine').nextElementSibling!.textContent)).toBe('23 662 312,45 DH');
    expect(plain(sales.getByText('Sans échéance').nextElementSibling!.textContent)).toBe('0,50 DH');
    expect(sales.queryByText('Semaine prochaine')).toBeNull();
    const bills = within(screen.getByRole('article', { name: 'Factures fournisseurs' }));
    expect(plain(bills.getByText('Semaine prochaine').nextElementSibling!.textContent)).toBe('170,50 DH');
    expect(bills.queryByText('Sans échéance')).toBeNull();
  });

  it('omits charts with no unpaid amounts or no supplier payment access', async () => {
    const d = demoDashboard();
    d.charts = {
      sales: { earlier: '0', lastWeek: '0', thisWeek: '0', nextWeek: '0', week2: '0', later: '0', undated: '0' },
      bills: null,
    };
    renderAt('/a/comptabilite/tableau-de-bord', [dashboardFixture(d)], ['sales.view', 'payments.view', 'purchases.view']);
    expect(await screen.findByRole('article', { name: 'Factures clients' })).toBeVisible();
    expect(screen.queryByText('Montant dû par échéance')).toBeNull();
  });

  it('8-digit totals keep their thousands separators (23 663 512,45 DH, never 23663512,45)', async () => {
    const d = demoDashboard();
    d.sales = { draft: { count: 3, centimes: 1_284_000 }, unpaid: { count: 189, centimes: 2_366_351_245 }, overdue: { count: 188, centimes: 2_366_231_245 } };
    renderAt('/a/comptabilite/tableau-de-bord', [dashboardFixture(d)], ['sales.view', 'payments.view', 'purchases.view', 'purchases.draft', 'cash.view']);
    const sales = await screen.findByRole('article', { name: 'Factures clients' });
    expect(plain(within(sales).getByText('189 factures non payées').closest('li')!.textContent)).toBe('189 factures non payées23 663 512,45 DH');
    expect(plain(within(sales).getByText('188 factures en retard').closest('li')!.textContent)).toBe('188 factures en retard23 662 312,45 DH');
    const overdue = within(sales).getByText('188 factures en retard').closest('a')!;
    expect(overdue).toHaveAttribute('href', '/a/comptabilite/factures?f=overdue');
    expect(plain(overdue.textContent)).toBe('188 factures en retard23 662 312,45 DH');
    expect(sales.textContent).not.toMatch(/\d{4,},\d{2}/);
  });

  it('a person with sales rights only: no sales card without payments.view (server null), empty state', async () => {
    renderAt('/a/comptabilite/tableau-de-bord', [dashboardFixture({ sales: null, bills: null, cash: null })], ['sales.view', 'cash.view']);
    expect(await screen.findByText('Rien à afficher ici avec vos droits.')).toBeInTheDocument();
    expect(screen.queryByRole('article')).toBeNull();
  });

  it('an error answer shows the error state with Réessayer', async () => {
    renderAt('/a/comptabilite/tableau-de-bord', [failure(accountingDashboard, 500, 'internal')], ['payments.view']);
    expect(await screen.findByRole('button', { name: /Réessayer/ })).toBeInTheDocument();
  });

  it('the app tile opens the dashboard; without any of its rights, the first list instead', async () => {
    const { router } = renderAt('/', [dashboardFixture()], ['sales.view']);
    const tile = await screen.findByRole('link', { name: 'Comptabilité' });
    expect(tile).toHaveAttribute('href', '/a/comptabilite/factures');
    expect(router.state.location.pathname).toBe('/');
  });

  it('with payments.view the tile opens the dashboard', async () => {
    renderAt('/', [dashboardFixture()], ['sales.view', 'payments.view']);
    expect(await screen.findByRole('link', { name: 'Comptabilité' })).toHaveAttribute('href', '/a/comptabilite/tableau-de-bord');
  });
});
