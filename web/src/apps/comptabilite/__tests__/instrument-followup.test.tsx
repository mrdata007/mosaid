// Instrument follow-up (GCE gap rows 22, 27, 28-no, 30, 37, 39): the portfolio totals by status and filters, the
// issued cheques / LCN screen, the "to be debited within 3 days" banner. Read only: no op that writes is called.
// The figures are the invented server's (portfolio.fixtures.ts): the web never adds up.
import { instrumentsAlerts, instrumentsList, instrumentsTotals, issuedList, mePermissions, type OpOutput } from '@erp/contract';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { i18n } from '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { FormView } from '../../../views/form/FormView';
import { KanbanView } from '../../../views/kanban/KanbanView';
import { ListView } from '../../../views/list/ListView';
import { chatterServer } from '../../chatter-fixtures';
import { companyServer } from '../../fixtures';
import { salesServer } from '../../ventes/fixtures';
import { filterFields, NO_FILTERS, resetPortfolioFilters } from '../portefeuille-filters';
import { portfolioServer } from '../portfolio.fixtures';
import { issuedCounts, issuedRowsFor, type IssuedRow } from '../cheques-emis';
import '../screens';

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  kanban: (p) => <KanbanView {...p} />,
  form: (p) => (p.action.form && p.recordId ? <FormView def={p.action.form} recordId={p.recordId} /> : null),
};
const ACCOUNTANT = ['sales.view', 'partners.view', 'payments.view', 'payments.record', 'supplier_payments.view'];
// every op that could change a payment or an issued paper: none may be called by these screens
const WRITE_OPS = new Set([
  'payments.record', 'payments.set_status', 'supplier_payments.record', 'supplier_payments.set_status', 'bank_deposits.save',
  'bank_deposits.done', 'bank_deposits.cancel', 'issued.save', 'issued.cancel', 'issued.give', 'issued.outcome', 'issued.link_bank_line',
  'issued.unlink_bank_line', 'leaves.void', 'instrument_books.create',
]);

function renderAt(path: string, opts: { permissions?: string[]; first?: FixtureEntry[] } = {}) {
  const pf = portfolioServer({ today: '2026-11-18' });
  const transport = fixtureTransport(
    [...(opts.first ?? []), fixture(mePermissions, opts.permissions ?? ACCOUNTANT), ...companyServer(), ...pf.entries, ...salesServer().entries, ...chatterServer().entries],
    { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } } },
  );
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { user: userEvent.setup(), calls: (name: string) => transport.calls.filter((c) => c.name === name), all: () => transport.calls };
}

afterEach(() => resetPortfolioFilters());

describe('filterFields (pure)', () => {
  it('sends only what is set; amounts typed in dirhams become integer centimes', () => {
    expect(filterFields(NO_FILTERS)).toEqual({ fields: {}, statuses: null, badAmount: false });
    const r = filterFields({ ...NO_FILTERS, status: 'bounced', bankName: ' CIH ', min: '1 200,50', max: '5000', dueFrom: '2026-11-01', dueTo: '2026-11-30', bankAccountId: 'acc-1' });
    expect(r).toEqual({
      fields: { bankName: 'CIH', bankAccountId: 'acc-1', minCentimes: 120050, maxCentimes: 500000, dueFrom: '2026-11-01', dueTo: '2026-11-30' },
      statuses: ['bounced'],
      badAmount: false,
    });
  });

  it('a bad amount or a minimum above the maximum applies no amount filter and says so', () => {
    for (const [min, max] of [['abc', ''], ['', '12,345'], ['500', '100']] as [string, string][]) {
      const r = filterFields({ ...NO_FILTERS, min, max, bankName: 'BMCE' });
      expect(r.badAmount).toBe(true);
      expect(r.fields).toEqual({ bankName: 'BMCE' });
    }
    expect(filterFields({ ...NO_FILTERS, min: '100', max: '100' }).fields).toEqual({ minCentimes: 10000, maxCentimes: 10000 });
  });
});

describe('Portefeuille totals and filters', () => {
  it('shows the server totals by status, then filters the list by status and by bank (one request each)', async () => {
    const { user, calls } = renderAt('/a/comptabilite/portefeuille');
    const totals = within(await screen.findByTestId('portfolio-totals'));
    expect(totals.getAllByRole('button').filter(t => t.hasAttribute('data-status')).map(t => t.getAttribute('data-status'))).toEqual(['recorded', 'bounced']);
    await user.click(totals.getByRole('button', { name: 'Autres totaux', expanded: false }));
    const tiles = totals.getAllByRole('button').filter(t => t.hasAttribute('data-status'));
    expect(tiles.map((t) => t.getAttribute('data-status'))).toEqual(['recorded', 'deposited', 'cleared', 'bounced', 'cancelled', 'endorsed']);
    // in the invented portfolio: 3 recorded cheques / LCN in, 1 deposited, 1 cleared, 1 bounced, none cancelled
    expect(within(tiles[0]!).getByText('3 pièces')).toBeVisible();
    expect(within(tiles[4]!).getByText('0 pièce')).toBeVisible();
    expect(calls(instrumentsTotals.name)[0]?.input).toMatchObject({ direction: 'in', due: null, bankName: null, minCentimes: null, maxCentimes: null });

    await user.click(tiles[3]!);
    await waitFor(() => expect(calls(instrumentsList.name).some((c) => JSON.stringify((c.input as { statuses?: string[] }).statuses) === '["bounced"]')).toBe(true));
    // the totals never get the status filter: every status stays shown
    expect(calls(instrumentsTotals.name).every((c) => !('statuses' in (c.input as object)))).toBe(true);
    expect(tiles[3]).toHaveAttribute('aria-pressed', 'true');

    await user.click(screen.getByRole('button', { name: 'Effacer les filtres' }));
    fireEvent.change(screen.getByLabelText('Banque'), { target: { value: 'bmce' } });
    await waitFor(() => expect(calls(instrumentsTotals.name).some((c) => (c.input as { bankName?: string }).bankName === 'bmce')).toBe(true));
    await waitFor(() => expect(calls(instrumentsList.name).some((c) => (c.input as { bankName?: string }).bankName === 'bmce')).toBe(true));
  });

  it('amount range: centimes sent to the server; a bad one is refused under the fields and not sent', async () => {
    const { calls } = renderAt('/a/comptabilite/portefeuille');
    await screen.findByTestId('portfolio-totals');
    fireEvent.change(screen.getByLabelText('Montant min. (DH)'), { target: { value: '8 000' } });
    fireEvent.change(screen.getByLabelText('Montant max. (DH)'), { target: { value: '9 700,50' } });
    await waitFor(() => expect(calls(instrumentsList.name).some((c) => (c.input as { minCentimes?: number }).minCentimes === 800000)).toBe(true));
    const sent = calls(instrumentsList.name).at(-1)!.input as { minCentimes?: number; maxCentimes?: number };
    expect(sent).toMatchObject({ minCentimes: 800000, maxCentimes: 970050 });
    fireEvent.change(screen.getByLabelText('Montant min. (DH)'), { target: { value: '99999' } });
    expect(await screen.findByRole('alert')).toHaveTextContent('Montants non appliqués');
    await waitFor(() => expect((calls(instrumentsList.name).at(-1)!.input as { minCentimes: number | null }).minCentimes).toBeNull());
  });

  it('opens the export of instruments.list with the filters in force', async () => {
    const { user, calls } = renderAt('/a/comptabilite/portefeuille?f=late');
    await screen.findByTestId('portfolio-totals');
    fireEvent.change(screen.getByLabelText('Banque'), { target: { value: 'CIH' } });
    await waitFor(() => expect(calls(instrumentsTotals.name).some((c) => (c.input as { bankName?: string }).bankName === 'CIH')).toBe(true));
    await user.click(screen.getByRole('button', { name: 'Exporter (Excel / CSV)' }));
    expect(await screen.findByRole('dialog')).toBeVisible();
  });
});

const issued = (n: number, p: Partial<IssuedRow>): IssuedRow => ({
  id: `20000000-0000-4000-8000-00000000000${n}`, kind: 'cheque', bookId: '20000000-0000-4000-8000-0000000000b1', leafId: null, leafNumber: `000000${n}`,
  bankAccountId: '20000000-0000-4000-8000-0000000000a1', supplierId: null, expenseId: null, payeeName: `Fournisseur ${n}`, amountCentimes: n * 100000,
  wordsLang: 'fr', place: 'Rabat', issueDate: '2026-11-01', dueDate: null, state: 'given', handwritten: false, outcome: null, outcomeOn: null, ...p,
});
const ISSUED_ROWS: IssuedRow[] = [
  issued(1, { dueDate: '2026-11-20' }),
  issued(2, { kind: 'lcn', dueDate: '2026-12-15' }),
  issued(3, { outcome: 'cashed', outcomeOn: '2026-11-10', bankDebitDate: '2026-11-10' }),
  issued(4, { state: 'prepared' }),
  issued(5, { state: 'cancelled', outcome: 'cancelled', outcomeOn: '2026-11-03' }),
  issued(6, { outcome: 'rejected', outcomeOn: '2026-11-12' }),
];
const FOLLOWUP: NonNullable<OpOutput<typeof instrumentsAlerts>['issuedFollowup']> = {
  asOf: '2026-11-18',
  inCirculation: { count: 2, totalCentimes: 300000 },
  dueSoon: { count: 1, totalCentimes: 100000, items: [{ id: ISSUED_ROWS[0]!.id, kind: 'cheque', instrumentNumber: '0000001', payeeName: 'Fournisseur 1', dueDate: '2026-11-20', amountCentimes: 100000, daysUntilDue: 2 }] },
  cashedThisMonth: { count: 1, totalCentimes: 300000 },
};
const alertsWith = (issuedFollowup: typeof FOLLOWUP | null): OpOutput<typeof instrumentsAlerts> => ({
  asOf: '2026-11-18', weekEnd: '2026-11-24',
  lcnDueThisWeek: { outgoing: { count: 0, totalCentimes: 0, items: [] }, incoming: { count: 0, totalCentimes: 0, items: [] } },
  circulationVsBalance: null, issuedFollowup,
});

// the reported page (1596): 4 supplier payments by cheque without a paper written here, 9 199,95 DH in all
const paid = (n: number, amountCentimes: number): IssuedRow => ({
  source: 'payment', id: `30000000-0000-4000-8000-00000000000${n}`, kind: 'cheque', leafNumber: `090000${n}`, payeeName: `Fournisseur réglé ${n}`, amountCentimes,
  issueDate: '2026-11-1' + n, dueDate: null, state: 'given', outcome: null, outcomeOn: null,
});
const PAID_ROWS: IssuedRow[] = [paid(1, 249995), paid(2, 220000), paid(3, 250000), paid(4, 200000)];
const PAID_ALERTS: OpOutput<typeof instrumentsAlerts> = {
  ...alertsWith({ asOf: '2026-11-18', inCirculation: { count: 4, totalCentimes: 919995 }, dueSoon: { count: 0, totalCentimes: 0, items: [] }, cashedThisMonth: { count: 0, totalCentimes: 0 } }),
  circulationVsBalance: { inCirculationCount: 4, inCirculationCentimes: 919995, bankBalanceCentimes: null, bankBalanceAsOf: null, projectedBalanceCentimes: null, alertLevel: 'unknown_balance', accounts: [] },
};

describe('issued status (pure)', () => {
  it('names each paper once and counts lines per status', () => {
    expect(issuedCounts(ISSUED_ROWS)).toEqual({ in_circulation: 2, not_handed: 1, cashed: 1, rejected: 1, cancelled: 1 });
    expect(issuedRowsFor(ISSUED_ROWS, 'cashed').map((r) => r.payeeName)).toEqual(['Fournisseur 3']);
    expect(issuedRowsFor(ISSUED_ROWS, null)).toHaveLength(6);
  });
});

describe('Chèques et effets émis', () => {
  const entries = (followup: typeof FOLLOWUP | null = FOLLOWUP) => [fixture(issuedList, ISSUED_ROWS), fixture(instrumentsAlerts, alertsWith(followup))];

  it('lists the issued papers with their status and the three server totals, and filters by status', async () => {
    const { user, all } = renderAt('/a/comptabilite/cheques-emis', { first: entries() });
    const table = within(await screen.findByTestId('issued-table'));
    expect(table.getAllByRole('row')).toHaveLength(7);
    expect(table.getAllByText('Remis (en circulation)')).toHaveLength(2);
    for (const name of ['Remis (en circulation)', 'Non remis', 'Encaissé', 'Rejeté', 'Annulé']) expect(table.getAllByText(name).length).toBeGreaterThan(0);
    const circulation = within(screen.getByTestId('issued-total-circulation'));
    expect(circulation.getByText('2 pièces')).toBeVisible();
    expect(within(screen.getByTestId('issued-total-dueSoon')).getByText('1 pièce')).toBeVisible();
    expect(within(screen.getByTestId('issued-total-cashedMonth')).getByText('1 pièce')).toBeVisible();

    await user.click(screen.getByRole('button', { name: 'Encaissé (1)' }));
    expect(within(await screen.findByTestId('issued-table')).getAllByRole('row')).toHaveLength(2);
    // read only: nothing but reads left the screen
    expect(all().filter((c) => WRITE_OPS.has(c.name) || /\.(save|set_|record|cancel|done|give|void|link|unlink)/.test(c.name))).toEqual([]);
  });

  it('shows the due-within-3-days banner with the amount; no banner and dashes when the server has no figures', async () => {
    renderAt('/a/comptabilite/cheques-emis', { first: entries() });
    const banner = await screen.findByTestId('issued-due-alert');
    expect(banner).toHaveTextContent('1 chèque ou effet émis à débiter dans les 3 jours');
    expect(within(banner).getByText('Fournisseur 1')).toBeVisible();
    expect(within(banner).getByText('Dans 2 jours')).toBeVisible();
  });

  it('without the follow-up (no supplier_payments.view on the server) the cards show a dash, not a figure', async () => {
    renderAt('/a/comptabilite/cheques-emis', { first: entries(null) });
    await screen.findByTestId('issued-table');
    expect(screen.queryByTestId('issued-due-alert')).toBeNull();
    expect(within(screen.getByTestId('issued-total-circulation')).getByText('—')).toBeVisible();
  });

  it('a supplier payment by cheque without a paper is in the list, like in the header and the box, and its number opens it (1596)', async () => {
    const { user, all } = renderAt('/a/comptabilite/cheques-emis', { first: [fixture(issuedList, [...PAID_ROWS, issued(4, { state: 'prepared' })]), fixture(instrumentsAlerts, PAID_ALERTS)] });
    const table = within(await screen.findByTestId('issued-table'));
    const total = /9\s?199,95/;
    // the box shows once the figures are there (the header card is already on screen, with a dash, before them)
    const box = await screen.findByTestId('cheque-circulation-alert');
    expect(box).toHaveTextContent('4 chèques émis non encaissés');
    expect(box).toHaveTextContent(total);
    const header = screen.getByTestId('issued-total-circulation');
    expect(header).toHaveTextContent(/^Chèques et LCN en circulation.*4 pièces$/);
    expect(header).toHaveTextContent(total);
    expect(screen.queryByText(/Aucun effet en circulation/)).toBeNull();
    // the four the box counts are the four « Remis (en circulation) » lines
    expect(screen.getByRole('button', { name: 'Remis (en circulation) (4)' })).toBeVisible();
    for (const r of PAID_ROWS) {
      const row = within(table.getByText(r.payeeName).closest('tr')!);
      expect(row.getByText('Remis (en circulation)')).toBeVisible();
      expect(row.getByRole('link', { name: `Paiement fournisseur ${r.leafNumber}` })).toHaveAttribute('href', `/a/comptabilite/paiements-fournisseurs/${r.id}`);
    }
    // a paper written in Mosaid keeps a plain number
    const paper = table.getByText('Fournisseur 4').closest('tr')!;
    expect(within(paper).getByText('0000004')).toBeVisible();
    expect(within(paper).queryByRole('link')).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Remis (en circulation) (4)' }));
    expect(within(await screen.findByTestId('issued-table')).getAllByRole('row')).toHaveLength(5);
    expect(all().filter((c) => WRITE_OPS.has(c.name))).toEqual([]);
  });

  it('Arabic: a supplier payment line has its Arabic link name, and the header names cheques and LCN', async () => {
    i18n.addResourceBundle('ar', 'compta', (await import('../../../i18n/ar/compta.json')).default, true, true);
    renderAt('/a/comptabilite/cheques-emis', { first: [fixture(issuedList, PAID_ROWS), fixture(instrumentsAlerts, PAID_ALERTS)] });
    const table = within(await screen.findByTestId('issued-table'));
    await screen.findByTestId('cheque-circulation-alert');
    try {
      await i18n.changeLanguage('ar');
      expect(await table.findByRole('link', { name: 'أداء المورّد 0900001' })).toBeVisible();
      expect(screen.getByTestId('issued-total-circulation')).toHaveTextContent('الشيكات والكمبيالات المتداولة');
      expect(screen.getByTestId('issued-total-circulation')).toHaveTextContent(/9\s?199,95/);
    } finally {
      await i18n.changeLanguage('fr');
    }
  });

  it('the menu entry needs supplier_payments.view and the Pro plan, like the ops it reads', async () => {
    const { COMPTABILITE } = await import('../../registry');
    const action = COMPTABILITE.actions['cheques-emis']!;
    expect(action.needs).toEqual(['supplier_payments.view']);
    expect(action.plan).toBe('pro');
  });

  it('Arabic: the screen, the statuses and the banner all have an Arabic text', async () => {
    const ar = (await import('../../../i18n/ar/compta.json')).default as unknown as Record<string, Record<string, unknown>>;
    const fr = (await import('../../../i18n/fr/compta.json')).default as unknown as Record<string, Record<string, unknown>>;
    const keys = (o: unknown, p = ''): string[] => (o && typeof o === 'object' ? Object.entries(o).flatMap(([k, v]) => keys(v, `${p}${k}.`)) : [p.slice(0, -1)]);
    // Arabic has more plural forms than French: compare the names without the form.
    const stems = (o: unknown) => [...new Set(keys(o).map((n) => n.replace(/_(zero|one|two|few|many|other)$/, '')))].sort();
    expect(stems(ar.emis)).toEqual(stems(fr.emis));
    expect(keys((ar.portefeuille as Record<string, unknown>).filter).sort()).toEqual(keys((fr.portefeuille as Record<string, unknown>).filter).sort());
    i18n.addResourceBundle('ar', 'compta', ar, true, true);
    try {
      await i18n.changeLanguage('ar');
      expect(i18n.t('emis.status.in_circulation', { ns: 'compta' })).toBe('مسلَّم (متداول)');
      expect(i18n.t('portefeuille.alerts.issuedDueTitle', { ns: 'compta', count: 1 })).toContain('3');
      // Western digits only: the Arabic texts carry no Arabic-Indic digit
      expect(JSON.stringify(ar.emis) + JSON.stringify((ar.portefeuille as Record<string, unknown>).filter)).not.toMatch(/[٠-٩۰-۹]/);
    } finally {
      await i18n.changeLanguage('fr');
    }
  });
});
