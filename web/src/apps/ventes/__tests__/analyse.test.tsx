// Plan Block 2 V7 — Ventes › Analyse (V-13 … V-16): "numbers equal the SQL totals in a fixture test". The
// expected figures are summed HERE, straight from the invented orders with the server's rule written out
// again (orders of the period, cancelled left out; 0058), never through the fixture's aggregate answer: the
// screen must show exactly those sums, and the requests must carry the facets (kept across the views).
import { mePermissions } from '@erp/contract';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { formatNumber2 } from '../../../i18n/format';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { aggregateQuery, periodOf } from '../../../views/analysis/query';
import { GraphView } from '../../../views/graph/GraphView';
import { PivotView } from '../../../views/pivot/PivotView';
import { toggleFilter, toggleGroupBy } from '../../../views/search/model';
import { EMPTY_VIEW_STATE } from '../../../views/url-state';
import { APPS, visibleMenu, VENTES } from '../../registry';
import { companyServer } from '../../fixtures';
import { ANALYSE_VENTES_PIVOT, analyseSearch } from '../analyse';
import { demoOrders, ordersServer } from '../commandes.fixtures';

const charts: { type: string; labels: string[]; values: number[] }[] = [];
vi.mock('chart.js', () => {
  class Chart {
    static register() {}
    constructor(_el: unknown, config: { type: string; data: { labels: string[]; datasets: { data: number[] }[] } }) {
      charts.push({ type: config.type, labels: config.data.labels, values: config.data.datasets[0]!.data });
    }
    destroy() {}
  }
  const none = {};
  return { Chart, ArcElement: none, BarController: none, BarElement: none, CategoryScale: none, Legend: none, LinearScale: none, LineController: none, LineElement: none, PieController: none, PointElement: none, Tooltip: none };
});

const VIEWS: ViewRenderers = { pivot: (p) => <PivotView {...p} />, graph: (p) => <GraphView {...p} /> };
const ORDERS = demoOrders();
const TODAY = new Date(2026, 10, 18, 9, 0);

function renderAt(path: string, permissions = ['sales.view']) {
  const transport = fixtureTransport([fixture(mePermissions, permissions), ...companyServer({}), ...ordersServer(ORDERS)], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { router, user: userEvent.setup(), calls: () => transport.calls.filter((c) => c.name === 'orders.aggregate').map((c) => c.input as Record<string, unknown>) };
}

/** The server's rule, written out again: order date in the period (both ends), cancelled left out unless asked. */
function sqlSum(o: { from: string; to: string; toInvoiceOnly?: boolean }) {
  const rows = ORDERS.filter((r) => r.status !== 'cancelled' && r.orderDate >= o.from && r.orderDate <= o.to && (!o.toInvoiceOnly || r.invoiceStatus === 'to_invoice'));
  return {
    count: rows.length,
    ht: rows.reduce((n, r) => n + r.htCentimes, 0),
    ttc: rows.reduce((n, r) => n + r.ttcCentimes, 0),
    toInvoiceHt: rows.reduce((n, r) => n + r.toInvoiceHtCentimes, 0),
    byCustomer: [...new Set(rows.map((r) => r.customerName))].map((name) => ({ name, ht: rows.filter((r) => r.customerName === name).reduce((n, r) => n + r.htCentimes, 0) })),
  };
}
// as the views tests: the matcher's spaces are plain (the DOM's no-break spaces are normalised)
const cell = (centimes: number) => formatNumber2(centimes / 100).replace(/\s/g, ' ');
const moneyCell = (centimes: number) => `${cell(centimes)} DH`;

beforeEach(() => {
  localStorage.clear();
  charts.length = 0;
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(TODAY);
});
afterEach(() => vi.useRealTimers());

describe('period of the date filter', () => {
  it('365 derniers jours, a month, a quarter, a year (both ends kept)', () => {
    expect(periodOf('365d', TODAY)).toEqual({ dateFrom: '2025-11-18', dateTo: '2026-11-18' });
    expect(periodOf('2026-02', TODAY)).toEqual({ dateFrom: '2026-02-01', dateTo: '2026-02-28' });
    expect(periodOf('2024-02', TODAY)).toEqual({ dateFrom: '2024-02-01', dateTo: '2024-02-29' });
    expect(periodOf('2026-q4', TODAY)).toEqual({ dateFrom: '2026-10-01', dateTo: '2026-12-31' });
    expect(periodOf('2025', TODAY)).toEqual({ dateFrom: '2025-01-01', dateTo: '2025-12-31' });
    expect(periodOf('2026-13', TODAY)).toBeNull();
    expect(periodOf('soon', TODAY)).toBeNull();
  });

  it('the op input: Bons de commandes = open + closed, the period, À facturer; stubs never active; one date option at a time', () => {
    const s = analyseSearch(TODAY, { orders: true });
    // the view with this file's "today": its month choices are made when the file loads, on the real date
    const def = { ...ANALYSE_VENTES_PIVOT, search: s };
    expect(aggregateQuery(def, EMPTY_VIEW_STATE, TODAY)).toEqual({ filters: ['open', 'closed'], search: null, dateFrom: '2025-11-18', dateTo: '2026-11-18', unapplied: [] });
    // a stub filter or group-by cannot be switched on, even from a hand-made URL
    expect(aggregateQuery(def, { ...EMPTY_VIEW_STATE, filters: ['quotes', 'fully_invoiced', 'to_invoice'] }, TODAY).filters).toEqual(['to_invoice']);
    expect(toggleGroupBy(s, EMPTY_VIEW_STATE, 'team').groupBy).toEqual([]);
    // GW3: Vendeur is live (0166 orders.aggregate dimension salesperson)
    expect(toggleGroupBy(s, EMPTY_VIEW_STATE, 'salesperson').groupBy).toEqual(['salesperson']);
    // choosing a month replaces "365 derniers jours" (the op takes one period)
    const month = toggleFilter(s, { ...EMPTY_VIEW_STATE, filters: ['orders', 'date:365d'] }, 'date:2026-10');
    expect(month.filters).toEqual(['orders', 'date:2026-10']);
    expect(aggregateQuery(def, month, TODAY)).toMatchObject({ dateFrom: '2026-10-01', dateTo: '2026-10-31' });
    // no date facet = no period
    expect(aggregateQuery(def, { ...EMPTY_VIEW_STATE, filters: ['orders'] }, TODAY)).toMatchObject({ dateFrom: null, dateTo: null });
  });
});

describe('Analyse des ventes (V-13)', () => {
  it('pivot: the grand total and the month row are the SQL sums of the period (Total hors taxes by default)', async () => {
    const { calls } = renderAt('/a/ventes/analyse-ventes?view=pivot');
    const table = await screen.findByRole('table');
    const want = sqlSum({ from: '2025-11-18', to: '2026-11-18' });
    expect(want.count).toBeGreaterThan(80);
    // grand total (Total row) and the one month of the invented orders: the same sum
    expect(within(table).getAllByText(moneyCell(want.ht))).toHaveLength(2);
    expect(within(table).getByText('octobre 2026')).toBeInTheDocument();
    expect(calls()[0]).toMatchObject({ rows: 'month', filters: ['open', 'closed'], dateFrom: '2025-11-18', dateTo: '2026-11-18', search: null });
    // the facets are the reference's
    expect(screen.getByText('Commandes clients')).toBeInTheDocument();
    expect(screen.getByText('Date de la commande : 365 derniers jours')).toBeInTheDocument();
  });

  it('pivot measures: Total and Montant hors taxes à facturer are the SQL sums; À facturer narrows them', async () => {
    const { user, calls } = renderAt('/a/ventes/analyse-ventes?view=pivot');
    await screen.findByRole('table');
    await user.click(screen.getByRole('button', { name: 'Mesures' }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Total' }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Total HT à facturer' }));
    const all = sqlSum({ from: '2025-11-18', to: '2026-11-18' });
    const table = screen.getByRole('table');
    expect(within(table).getAllByText(moneyCell(all.ttc)).length).toBeGreaterThan(0);
    expect(within(table).getAllByText(moneyCell(all.toInvoiceHt)).length).toBeGreaterThan(0);
    await user.click(screen.getByRole('button', { name: 'Afficher les options de recherche' }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'À facturer' }));
    const inv = sqlSum({ from: '2025-11-18', to: '2026-11-18', toInvoiceOnly: true });
    await waitFor(() => expect(within(screen.getByRole('table')).getAllByText(moneyCell(inv.ht)).length).toBeGreaterThan(0));
    expect(calls().at(-1)).toMatchObject({ filters: ['open', 'closed', 'to_invoice'] });
  });

  it('a period with no order: empty state, no invented zero', async () => {
    renderAt('/a/ventes/analyse-ventes?view=pivot&f=orders,date:2025');
    expect(await screen.findByText(/Aucun/)).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('graph: a single month shows its SQL total directly; the facets stay when the view changes', async () => {
    const { user, calls, router } = renderAt('/a/ventes/analyse-ventes');
    const summary = (await screen.findByText(/octobre 2026/)).closest('.o-graph-summary')!;
    // no chart, so no chart buttons
    expect(screen.queryByRole('button', { name: 'Graphique à barres' })).toBeNull();
    expect(summary).toHaveTextContent(cell(sqlSum({ from: '2025-11-18', to: '2026-11-18' }).ht));
    expect(charts).toHaveLength(0);
    expect(calls()[0]).toMatchObject({ rows: 'month', filters: ['open', 'closed'], dateFrom: '2025-11-18' });
    // the stub "Liste" button: drawn only in the replica build
    expect(screen.queryByRole('button', { name: 'Liste' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Afficher les options de recherche' }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'À facturer' }));
    await user.click(screen.getByRole('button', { name: 'Tableau croisé dynamique' }));
    await screen.findByRole('table');
    expect(router.state.location.search).toContain('to_invoice');
    expect(calls().at(-1)).toMatchObject({ filters: ['open', 'closed', 'to_invoice'], dateFrom: '2025-11-18', dateTo: '2026-11-18' });
  });
});

describe('Analyse des ventes par clients (V-16)', () => {
  it('opens with the Client group-by facet and the date facet; bars sorted descending = the SQL sums per customer', async () => {
    const { router } = renderAt('/a/ventes/analyse-clients');
    const bars = await screen.findByRole('figure');
    expect(router.state.location.search).toBe('?g=customer');
    expect(await screen.findByText('Client', { selector: '.o-facet *' })).toBeInTheDocument();
    expect(screen.getByText('Date de la commande : 365 derniers jours')).toBeInTheDocument();
    const want = sqlSum({ from: '2025-11-18', to: '2026-11-18' }).byCustomer.sort((a, b) => b.ht - a.ht);
    const rows = within(bars).getAllByRole('listitem');
    expect(rows.map(row => row.querySelector('bdi')?.textContent)).toEqual(want.map(c => c.name));
    want.forEach((c, i) => expect(rows[i]).toHaveTextContent(cell(c.ht)));
  });

  it('removing the Client facet keeps it removed (the opening facet is applied once)', async () => {
    const { user, router } = renderAt('/a/ventes/analyse-clients');
    await screen.findByRole('figure');
    await user.click(await screen.findByRole('button', { name: 'Supprimer Client' }));
    await waitFor(() => expect(router.state.location.search).not.toContain('g=customer'));
    expect(screen.queryByText('Client', { selector: '.o-facet *' })).toBeNull();
  });
});

describe('V-14 (live since 0166) / V-15 (no op yet)', () => {
  it('pilot build: Vendeurs in the menu, asked by salesperson; Produits not in the menu, "not built" by URL', async () => {
    const menu = JSON.stringify(visibleMenu(VENTES, new Set(['sales.view'])));
    expect(menu).toContain('analyse-ventes');
    expect(menu).toContain('analyse-clients');
    expect(menu).toContain('analyse-vendeurs');
    expect(menu).not.toContain('analyse-produits');
    const v = renderAt('/a/ventes/analyse-vendeurs');
    await waitFor(() => expect(v.calls()[0]).toMatchObject({ rows: 'salesperson' }));
    cleanup();
    const { calls } = renderAt('/a/ventes/analyse-produits');
    expect(await screen.findByText('Cet écran arrive bientôt.')).toBeInTheDocument();
    expect(calls()).toHaveLength(0);
    expect(APPS).toContain(VENTES);
  });

  it('replica build: the chrome is drawn, no number and no request', async () => {
    vi.stubEnv('VITE_REPLICA', '1');
    try {
      const { calls } = renderAt('/a/ventes/analyse-produits');
      expect(await screen.findByRole('button', { name: 'Mesures' })).toBeInTheDocument();
      expect(document.querySelector('.o-graph[data-stub]')).not.toBeNull();
      // a pie: no stacked, no sort buttons (V-15)
      expect(screen.queryByRole('button', { name: 'Décroissant' })).toBeNull();
      expect(calls()).toHaveLength(0);
      expect(charts).toHaveLength(0);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});
