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
      ['7 factures impayées', '/a/comptabilite/factures?f=unpaid'],
      ['2 factures en retard', '/a/comptabilite/factures?f=overdue'],
    ]);
  });
});

describe('Tableau de bord screen', () => {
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

  it('shows the cards with the server figures, and Créer manuellement only with purchases.draft', async () => {
    renderAt('/a/comptabilite/tableau-de-bord', [dashboardFixture()], ['sales.view', 'payments.view', 'purchases.view', 'purchases.draft', 'cash.view']);
    const sales = await screen.findByRole('article', { name: 'Factures clients' });
    expect(plain(within(sales).getByText('7 factures impayées').closest('li')!.textContent)).toBe('7 factures impayées45 175,50 DH');
    const bills = screen.getByRole('article', { name: 'Factures fournisseurs' });
    expect(within(bills).getByRole('link', { name: 'Créer manuellement' })).toHaveAttribute('href', '/a/comptabilite/factures-fournisseurs/new');
    expect(screen.getByRole('article', { name: 'Espèces' })).toHaveTextContent(/12 500,75/);
    // No numbering.view or sales.manage in this session.
    expect(screen.queryByText('Trous dans la numérotation')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Nouvelle facture' })).toBeNull();
  });

  it('8-digit totals keep their thousands separators (23 663 512,45 DH, never 23663512,45)', async () => {
    const d = demoDashboard();
    d.sales = { draft: { count: 3, centimes: 1_284_000 }, unpaid: { count: 189, centimes: 2_366_351_245 }, overdue: { count: 188, centimes: 2_366_231_245 } };
    renderAt('/a/comptabilite/tableau-de-bord', [dashboardFixture(d)], ['sales.view', 'payments.view', 'purchases.view', 'purchases.draft', 'cash.view']);
    const sales = await screen.findByRole('article', { name: 'Factures clients' });
    expect(plain(within(sales).getByText('189 factures impayées').closest('li')!.textContent)).toBe('189 factures impayées23 663 512,45 DH');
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
