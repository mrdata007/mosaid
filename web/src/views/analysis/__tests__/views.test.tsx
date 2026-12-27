import { activitiesMine, mePermissions, quotesAggregate, quotesCalendar } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { chatterServer, DEMO_ACTIVITY_TYPES } from '../../../apps/chatter-fixtures';
import { DEMO_USER_ID, planFixtures } from '../../../apps/fixtures';
import { aggregateFixture, answerAggregate, calendarFixture, demoQuotes, quotesFixture } from '../../../apps/ventes/fixtures';
import { SessionGate } from '../../../auth/SessionGate';
import { i18n } from '../../../i18n';
import arCommon from '../../../i18n/ar/common.json';
import arViews from '../../../i18n/ar/views.json';
import { appRoutes } from '../../../router';
import { ShellConfigProvider, type ViewRenderers } from '../../../shell/context';
import { ActivityView } from '../../activity/ActivityView';
import { CalendarView } from '../../calendar/CalendarView';
import { GraphView } from '../../graph/GraphView';
import { ListView } from '../../list/ListView';
import { PivotView } from '../../pivot/PivotView';

// Chart.js draws on a canvas jsdom does not have: the chart is replaced by a recorder of its config
const charts: { type: string; labels: string[]; values: number[]; label: string; fill: string | string[]; edge: string }[] = [];
vi.mock('chart.js', () => {
  class Chart {
    static register() {}
    constructor(_el: unknown, config: { type: string; data: { labels: string[]; datasets: { data: number[]; label: string; backgroundColor: string | string[]; borderColor: string }[] } }) {
      const set = config.data.datasets[0]!;
      charts.push({ type: config.type, labels: config.data.labels, values: set.data, label: set.label, fill: set.backgroundColor, edge: set.borderColor });
    }
    destroy() {}
  }
  const none = {};
  return { Chart, ArcElement: none, BarController: none, BarElement: none, CategoryScale: none, Legend: none, LinearScale: none, LineController: none, LineElement: none, PieController: none, PointElement: none, Tooltip: none };
});

const VIEWS: ViewRenderers = {
  list: (p) => <ListView {...p} />,
  pivot: (p) => <PivotView {...p} />,
  graph: (p) => <GraphView {...p} />,
  calendar: (p) => <CalendarView {...p} />,
  activity: (p) => <ActivityView {...p} />,
};

const QUOTES = demoQuotes();

function renderView(path: string, ops: FixtureEntry[] = []) {
  const base = [quotesFixture(QUOTES), aggregateFixture(QUOTES), calendarFixture(QUOTES)].filter((b) => !ops.some((o) => o.op === b.op));
  const transport = fixtureTransport([fixture(mePermissions, ['sales.view', 'sales.manage']), ...planFixtures(), ...base, ...ops], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  const user = userEvent.setup();
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider views={VIEWS}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  const calls = (name: string) => transport.calls.filter((c) => c.name === name).map((c) => c.input as Record<string, unknown>);
  return { router, user, calls };
}

beforeEach(() => {
  localStorage.clear();
  charts.length = 0;
});
afterEach(() => vi.useRealTimers());

const cellText = (n: number) => new Intl.NumberFormat('fr-MA', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).formatToParts(n / 100).map((p) => (p.type === 'group' ? ' ' : p.type === 'decimal' ? ',' : p.value)).join('');

const moneyText = (n: number) => `${cellText(n)} DH`;

describe('pivot (W14)', () => {
  it('rows = months, column Total, measure Total TTC, amounts in DH: every number is the server answer (all visible quotes)', async () => {
    const { calls } = renderView('/a/ventes/devis?view=pivot');
    const table = await screen.findByRole('table');
    const sums = answerAggregate(QUOTES, { rows: 'month', filters: [] });
    expect(within(table).getByText('octobre 2026')).toBeInTheDocument();
    expect(within(table).getByRole('columnheader', { name: 'Total TTC' })).toBeInTheDocument();
    expect(within(table).getAllByText(moneyText(sums.totals.ttcCentimes)).length).toBeGreaterThan(0);
    expect(calls('quotes.aggregate')[0]).toMatchObject({ rows: 'month', cols: null, filters: [] });
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('opening the column header by Statut: cross cells, column totals and row totals each come from their own call', async () => {
    const { user, calls } = renderView('/a/ventes/devis?view=pivot&f=');
    await screen.findByText('octobre 2026');
    await user.click(within(screen.getByRole('table')).getAllByRole('button', { name: /Déplier Total/ })[0]!);
    await user.click(screen.getByRole('menuitem', { name: 'Statut' }));
    await screen.findByText('Commande client');
    const seen = calls('quotes.aggregate').map((c) => `${c.rows}/${c.cols}`);
    expect(seen).toEqual(expect.arrayContaining(['month/null', 'status/null', 'month/status']));
    // the accepted column of October = the server's cross cell
    const cross = answerAggregate(QUOTES, { rows: 'month', cols: 'status', filters: [] }).cells.find((c) => c.colKey === 'accepted')!;
    expect(screen.getAllByText(moneyText(cross.ttcCentimes)).length).toBeGreaterThan(0);
  });

  it('Mesures: Nombre added as a second measure; Inverser les axes swaps rows and columns', async () => {
    const { user, calls } = renderView('/a/ventes/devis?view=pivot');
    await screen.findByText('octobre 2026');
    await user.click(screen.getByRole('button', { name: 'Mesures' }));
    await user.click(screen.getByRole('menuitemcheckbox', { name: 'Nombre' }));
    expect(await screen.findByRole('columnheader', { name: 'Nombre' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Inverser les axes' }));
    await waitFor(() => expect(screen.queryByText('octobre 2026', { selector: 'th[scope="row"] *' })).toBeNull());
    expect(calls('quotes.aggregate').length).toBeGreaterThan(0);
  });

  it('the text search and the filters go to every call (0057): cells and totals follow them, no "not applied" notice', async () => {
    const { calls } = renderView('/a/ventes/devis?view=pivot&f=mine,draft&q=customer:Atlas');
    const table = await screen.findByRole('table');
    const search = { field: 'customer' as const, text: 'Atlas' };
    await waitFor(() => expect(calls('quotes.aggregate').length).toBeGreaterThan(0));
    for (const c of calls('quotes.aggregate')) expect(c).toMatchObject({ filters: ['mine', 'draft'], search });
    const sums = answerAggregate(QUOTES, { rows: 'month', filters: ['mine', 'draft'], search });
    const atlasDrafts = QUOTES.filter((q) => q.status === 'draft' && q.customerName === 'Atelier Atlas');
    expect(sums.totals.count).toBe(atlasDrafts.length);
    expect(atlasDrafts.length).toBeGreaterThan(0);
    expect(sums.totals.count).toBeLessThan(QUOTES.filter((q) => q.status !== 'cancelled').length);
    expect(within(table).getAllByText(moneyText(sums.totals.ttcCentimes)).length).toBeGreaterThan(0);
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('errors show a retry with the request id', async () => {
    renderView('/a/ventes/devis?view=pivot&q=customer:Atlas', [failure(quotesAggregate, 403, 'forbidden_role', 'req-p')]);
    expect(await screen.findByText(/req-p/)).toBeInTheDocument();
  });
});

describe('graph (W14)', () => {
  it('bars by Client, measure Total, values from the server, largest first; line mode keeps the order', async () => {
    const { user } = renderView('/a/ventes/devis?view=graph&f=');
    const figure = await screen.findByRole('figure');
    const sums = answerAggregate(QUOTES, { rows: 'customer', filters: [] });
    const cells = [...sums.cells].sort((a, b) => b.ttcCentimes - a.ttcCentimes);
    expect(figure.querySelector('figcaption')).toHaveTextContent('Total');
    const bars = within(figure).getAllByRole('listitem');
    expect(bars.map(bar => bar.querySelector('bdi')?.textContent)).toEqual(cells.map(c => c.rowLabel));
    cells.forEach((c, i) => expect(bars[i]).toHaveTextContent(cellText(c.ttcCentimes)));
    expect(screen.getByRole('button', { name: 'Décroissant' })).toHaveAttribute('aria-pressed', 'true');
    await user.click(screen.getByRole('button', { name: 'Graphique linéaire' }));
    await waitFor(() => expect(charts.at(-1)?.type).toBe('line'));
    await waitFor(() => expect(charts.at(-1)!.values).toEqual(cells.map((c) => c.ttcCentimes)));
    // pressing the chosen order again gives the server's own order back
    await user.click(screen.getByRole('button', { name: 'Décroissant' }));
    await waitFor(() => expect(charts.at(-1)!.values).toEqual(sums.cells.map((c) => c.ttcCentimes)));
  });

  it('on a phone the chart options are one worded menu, not icon buttons', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({ matches: query === '(width < 48em)', media: query, addEventListener: () => {}, removeEventListener: () => {} }));
    const { user } = renderView('/a/ventes/devis?view=graph&f=');
    await screen.findByRole('figure');
    expect(screen.queryByRole('button', { name: 'Graphique linéaire' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Affichage' }));
    await user.click(screen.getByRole('menuitemradio', { name: 'Graphique linéaire' }));
    await waitFor(() => expect(charts.at(-1)?.type).toBe('line'));
    vi.unstubAllGlobals();
  });

  it('a number search is sent with the filters; the bars are the server answer for it', async () => {
    const { calls } = renderView('/a/ventes/devis?view=graph&f=&q=number:DV-2026-0101');
    const search = { field: 'number' as const, text: 'DV-2026-0101' };
    const figure = await screen.findByRole('figure');
    expect(calls('quotes.aggregate').at(-1)).toMatchObject({ rows: 'customer', filters: [], search });
    const sums = answerAggregate(QUOTES, { rows: 'customer', filters: [], search });
    expect(sums.cells).toHaveLength(1);
    const bar = within(figure).getByRole('listitem');
    expect(bar).toHaveTextContent(sums.cells[0]!.rowLabel!);
    expect(bar).toHaveTextContent(cellText(sums.cells[0]!.ttcCentimes));
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('a Regrouper par Statut facet sets the x axis (status labels as on the badges)', async () => {
    renderView('/a/ventes/devis?view=graph&g=status&f=');
    await waitFor(() => expect(charts.at(-1)?.labels).toContain('Commande client'));
  });

  it('F14: a pie has a colour per slice (they were all one colour, and so was the legend), drawn again in the other theme; bars and lines keep theirs', async () => {
    const hues = (theme: string, values: string[]) => `${theme} canvas { ${['indigo', 'blue', 'teal', 'pink', 'violet', 'slate'].map((h, i) => `--mo-app-${h}: ${values[i]};`).join(' ')} --o-color-chart: ${values[0]}; }`;
    const sheet = document.createElement('style');
    sheet.textContent = `canvas { --o-color-surface: #ffffff; --o-color-text: #0e0e14; }
      ${hues('html', ['#3b2bf5', '#1d4ed8', '#0e7490', '#be185d', '#7c3aed', '#475569'])}
      ${hues("html[data-theme='dark']", ['#b6adff', '#86bcff', '#77d5da', '#f7adc9', '#d1a8ff', '#c4c7d5'])}`;
    document.head.append(sheet);
    try {
      const { user } = renderView('/a/ventes/devis?view=graph&g=status&f=');
      await waitFor(() => expect(charts.at(-1)).toMatchObject({ type: 'bar', fill: '#3b2bf5', edge: '#3b2bf5' }));
      await user.click(screen.getByRole('button', { name: 'Graphique linéaire' }));
      await waitFor(() => expect(charts.at(-1)).toMatchObject({ type: 'line', fill: '#3b2bf5', edge: '#3b2bf5' }));
      await user.click(screen.getByRole('button', { name: 'Graphique circulaire' }));
      await waitFor(() => expect(charts.at(-1)?.type).toBe('pie'));
      const light = charts.at(-1)!;
      expect(light.values.length).toBeGreaterThan(3);
      expect(light.fill).toHaveLength(light.values.length);
      expect(new Set(light.fill).size).toBe(light.values.length);
      expect(light).toMatchObject({ edge: '#ffffff' });

      document.documentElement.dataset.theme = 'dark';
      await waitFor(() => expect(charts.at(-1)!.fill[0]).toBe('#b6adff'));
      expect(charts.at(-1)).toMatchObject({ type: 'pie', labels: light.labels, values: light.values });
      expect(new Set(charts.at(-1)!.fill).size).toBe(light.values.length);
    } finally {
      sheet.remove();
      delete document.documentElement.dataset.theme;
    }
  });
});

describe('calendar (W14)', () => {
  it('month of today, Monday first, week numbers; ‹ goes to October with the quotes of the period; the filters go to the op (0057), no notice', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-17T10:00:00Z'));
    const { user, calls, router } = renderView('/a/ventes/devis?view=calendar&f=mine,accepted');
    expect(await screen.findByRole('heading', { name: 'novembre 2026' })).toBeInTheDocument();
    expect((await screen.findAllByRole('columnheader')).map((h) => h.textContent)).toEqual(['LUN.', 'MAR.', 'MER.', 'JEU.', 'VEN.', 'SAM.', 'DIM.']);
    expect(screen.getByText('47')).toHaveClass('o-cal__week-no');
    expect(calls('quotes.calendar')[0]).toEqual({ dateFrom: '2026-10-26', dateTo: '2026-12-06', filters: ['mine', 'accepted'], search: null });
    expect(screen.queryByRole('note')).toBeNull();
    await user.click(screen.getAllByRole('button', { name: 'Précédent' })[0]!);
    expect(await screen.findByRole('heading', { name: 'octobre 2026' })).toBeInTheDocument();
    const events = await screen.findAllByRole('button', { name: /\(DV-2026-/ });
    const shown = QUOTES.filter((q) => q.status === 'accepted' && (q.quoteDate ?? '').startsWith('2026-10'));
    // two chips a day at most in the month view: every chip shown is an accepted quote
    expect(events.length).toBeGreaterThan(0);
    for (const e of events) expect(shown.some((q) => e.textContent!.includes(q.displayNumber!))).toBe(true);
    await user.click(events[0]!);
    expect(router.state.location.pathname).toMatch(/^\/a\/ventes\/devis\/0{8}-/);
  });

  it('phone: a count and status marks per day, a key, and the tapped day listed with its status in words', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-17T10:00:00Z'));
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q === '(width < 48em)', media: q, addEventListener() {}, removeEventListener() {} }));
    try {
      const { user, router } = renderView('/a/ventes/devis?view=calendar&f=accepted');
      const key = await screen.findByRole('list', { name: 'Légende' });
      expect(key).toHaveTextContent('Commande client');
      expect(document.querySelector('button.o-cal__event')).toBeNull();
      const days = screen.getAllByRole('button', { name: /2026 : \d+ \(/ });
      await user.click(days[0]!);
      expect(days[0]).toHaveAttribute('aria-pressed', 'true');
      const rows = screen.getAllByRole('button', { name: /\(DV-2026-/ });
      expect(rows[0]).toHaveTextContent('Commande client');
      await user.click(rows[0]!);
      expect(router.state.location.pathname).toMatch(/^\/a\/ventes\/devis\/0{8}-/);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('a text search goes to the op: only the quotes of that customer are drawn; a group-by (not drawable) is said not applied', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-17T10:00:00Z'));
    const { calls } = renderView('/a/ventes/devis?view=calendar&f=&q=customer:Safi&g=status');
    expect(await screen.findByRole('heading', { name: 'octobre 2026' })).toBeInTheDocument();
    expect(calls('quotes.calendar')[0]).toEqual({ dateFrom: '2026-09-28', dateTo: '2026-11-08', filters: [], search: { field: 'customer', text: 'Safi' } });
    const events = await screen.findAllByRole('button', { name: /Céramique Safi/ });
    expect(events.length).toBeGreaterThan(0);
    expect(screen.queryAllByRole('button', { name: /Atelier Atlas/ })).toHaveLength(0);
    expect(screen.getByRole('note')).toHaveTextContent('Non appliqué à cette vue : Statut.');
  });

  it('Année: four quarter calls (the op takes at most 92 days)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-11-17T10:00:00Z'));
    const { user, calls } = renderView('/a/ventes/devis?view=calendar');
    await screen.findByRole('heading', { name: 'novembre 2026' });
    await user.click(await screen.findByRole('button', { name: 'Échelle' }));
    await user.click(screen.getByRole('menuitemradio', { name: 'Année' }));
    expect(await screen.findByRole('heading', { name: '2026' })).toBeInTheDocument();
    await waitFor(() => expect(calls('quotes.calendar').map((c) => c.dateFrom)).toEqual(expect.arrayContaining(['2026-01-01', '2026-04-01', '2026-07-01', '2026-10-01'])));
  });

  it('error state', async () => {
    renderView('/a/ventes/devis?view=calendar', [failure(quotesCalendar, 500, 'internal', 'req-c')]);
    expect(await screen.findByText(/req-c/)).toBeInTheDocument();
  });
});

describe('activity view (W14)', () => {
  it('no activity: the empty state (the replica build keeps the empty table of the reference)', async () => {
    const { user, router } = renderView('/a/ventes/devis?view=activity', chatterServer().entries);
    expect(await screen.findByText("Vous n'avez aucune activité planifiée")).toBeInTheDocument();
    expect(document.querySelector('.o-activity')).toBeNull();
    expect(screen.queryByText('Vos activités planifiées sur ces enregistrements.')).toBeNull();
    expect(screen.queryByText(/seules les 80 premières/)).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Voir la liste' }));
    await waitFor(() => expect(router.state.location.search).toContain('view=list'));
  });

  it('B4: more than 80 activities: every page is read, so a quote activity past the first page still shows', async () => {
    const q = QUOTES.find((x) => x.displayNumber)!;
    const s = chatterServer({ recordLabel: (id) => (id === q.id ? q.displayNumber : null) });
    const call = DEMO_ACTIVITY_TYPES.find((t) => t.key === 'call')!;
    const act = (n: number, recordType: 'quote' | 'sales_order', recordId: string, label: string | null) => ({
      id: `00000000-0000-4000-8000-${String(900000 + n).padStart(12, '0')}`, recordType, recordId, recordLabel: label, activityTypeId: call.id, typeKey: 'call', typeName: call.name, typeIcon: null,
      summary: 'Relancer', dueDate: '2026-11-10', dueState: 'overdue' as const,
    });
    // the first page: 80 activities on orders; the quote's activity comes on the second page
    const others = Array.from({ length: 80 }, (_, i) => act(i, 'sales_order', `00000000-0000-4000-8000-${String(800000 + i).padStart(12, '0')}`, `BC ${i}`));
    const page = (i: { offset: number }) => ({ rows: i.offset === 0 ? others : i.offset === 80 ? [act(99, 'quote', q.id, q.displayNumber)] : [], total: 81, groups: [], totals: null });
    const entries = s.entries.filter((e) => e.op !== activitiesMine);
    const { calls } = renderView('/a/ventes/devis?view=activity', [...entries, fixture(activitiesMine, page as never)]);
    expect(await screen.findByRole('row', { name: new RegExp(q.displayNumber!) })).toBeInTheDocument();
    expect(calls('activities.mine').map((c) => c.offset)).toEqual([0, 80]);
    expect(screen.queryByText(/seules les/)).toBeNull();
  });

  it('B4: past the cap (2000) the screen says the list is cut', async () => {
    const q = QUOTES.find((x) => x.displayNumber)!;
    const s = chatterServer({ recordLabel: (id) => (id === q.id ? q.displayNumber : null) });
    const call = DEMO_ACTIVITY_TYPES.find((t) => t.key === 'call')!;
    const page = (i: { offset: number }) => ({
      rows: [{ id: `00000000-0000-4000-8000-${String(700000 + i.offset).padStart(12, '0')}`, recordType: 'quote' as const, recordId: q.id, recordLabel: q.displayNumber, activityTypeId: call.id, typeKey: 'call', typeName: call.name, typeIcon: null, summary: 'Relancer', dueDate: '2026-11-10', dueState: 'overdue' as const }],
      total: 5000, groups: [], totals: null,
    });
    const entries = s.entries.filter((e) => e.op !== activitiesMine);
    const { calls } = renderView('/a/ventes/devis?view=activity', [...entries, fixture(activitiesMine, page as never)]);
    expect(await screen.findByText('Plus de 2000 activités : seules les 2000 premières sont affichées.')).toBeInTheDocument();
    expect(calls('activities.mine')).toHaveLength(25);
  });

  it('my planned activity on a quote: one row (its number) with the due state in the type column; the row opens the quote', async () => {
    const q = QUOTES.find((x) => x.displayNumber)!;
    const s = chatterServer({ recordLabel: (id) => (id === q.id ? q.displayNumber : null) });
    const call = DEMO_ACTIVITY_TYPES.find((t) => t.key === 'call')!;
    s.activities.push({
      id: '00000000-0000-4000-8000-000000009001', recordId: q.id, state: 'planned', activityTypeId: call.id, typeKey: 'call', typeName: call.name, typeIcon: null,
      summary: 'Relancer', note: '', dueDate: '2026-11-10', dueState: 'overdue', assignedUserId: DEMO_USER_ID, assignedName: 'Samir Démo', createdBy: DEMO_USER_ID, createdAt: '2026-11-01T10:00:00Z',
    });
    const { user, router } = renderView('/a/ventes/devis?view=activity', s.entries);
    const row = await screen.findByRole('row', { name: new RegExp(q.displayNumber!) });
    const cells = within(row).getAllByRole('cell');
    const col = DEMO_ACTIVITY_TYPES.indexOf(call);
    expect(cells[col]).toHaveTextContent('En retard10/11/2026');
    await user.click(row);
    expect(router.state.location.pathname).toBe(`/a/ventes/devis/${q.id}`);
  });

  it('H9: the record name is a real button; Enter on it opens the quote without the mouse', async () => {
    const q = QUOTES.find((x) => x.displayNumber)!;
    const s = chatterServer({ recordLabel: (id) => (id === q.id ? q.displayNumber : null) });
    const call = DEMO_ACTIVITY_TYPES.find((t) => t.key === 'call')!;
    s.activities.push({
      id: '00000000-0000-4000-8000-000000009002', recordId: q.id, state: 'planned', activityTypeId: call.id, typeKey: 'call', typeName: call.name, typeIcon: null,
      summary: 'Relancer', note: '', dueDate: '2026-11-10', dueState: 'overdue', assignedUserId: DEMO_USER_ID, assignedName: 'Samir Démo', createdBy: DEMO_USER_ID, createdAt: '2026-11-01T10:00:00Z',
    });
    const { user, router } = renderView('/a/ventes/devis?view=activity', s.entries);
    const open = await screen.findByRole('button', { name: q.displayNumber! });
    open.focus();
    expect(open).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(router.state.location.pathname).toBe(`/a/ventes/devis/${q.id}`);
  });

  // 2026-12-22, seen on a phone. The layout itself is measured in a real browser: e2e/activity-view-fit.spec.ts
  it.each(['fr', 'ar'])('what the phone layout needs, %s: names in their own direction, the type on each line, a cell without an activity empty', async (lang) => {
    const [a, b] = QUOTES;
    const type = (key: string) => DEMO_ACTIVITY_TYPES.find((t) => t.key === key)!;
    const act = (n: number, recordId: string, recordLabel: string | null, key: string) => ({
      id: `00000000-0000-4000-8000-${String(910000 + n).padStart(12, '0')}`, recordType: 'quote' as const, recordId, recordLabel, activityTypeId: type(key).id, typeKey: key, typeName: type(key).name, typeIcon: null,
      summary: 'Relancer', dueDate: '2026-11-10', dueState: 'planned' as const,
    });
    const rows = [act(1, a!.id, 'مقاولة الأطلس', 'call'), act(2, b!.id, null, 'call')];
    const entries = chatterServer().entries.filter((e) => e.op !== activitiesMine);
    i18n.addResourceBundle('ar', 'common', arCommon, true, true);
    i18n.addResourceBundle('ar', 'views', arViews, true, true);
    try {
      await i18n.changeLanguage(lang);
      renderView('/a/ventes/devis?view=activity', [...entries, fixture(activitiesMine, { rows, total: 2, groups: [], totals: null } as never)]);
      expect((await screen.findByText('مقاولة الأطلس')).tagName).toBe('BDI');
      // no name from the server (a record this person may not open): its type, not a dash
      expect(screen.getByRole('button', { name: lang === 'ar' ? 'عرض أثمان' : 'Devis' })).toBeInTheDocument();
      // the box that scrolls has a short name of its own, not the sentence written under it (a screen reader said it twice)
      expect(screen.getByRole('region', { name: lang === 'ar' ? 'الأنشطة' : 'Activités' })).toContainElement(screen.getByRole('table'));
      const table = screen.getByRole('table');
      const heads = within(table).getAllByRole('columnheader').slice(1).map((h) => h.textContent);
      expect(heads).toHaveLength(DEMO_ACTIVITY_TYPES.length);
      for (const row of within(table).getAllByRole('row').slice(1)) {
        const cells = within(row).getAllByRole('cell');
        expect(cells.map((c) => c.dataset.caption)).toEqual(heads);
        // the phone layout hides an empty cell (td:empty): nothing at all inside, not even a space
        expect(cells.filter((c) => c.childNodes.length > 0).map((c) => c.dataset.caption)).toEqual([lang === 'ar' ? 'اتصال هاتفي' : type('call').name]);
      }
      // no column that is not a type (the footer of the reference build made one)
      expect(table.querySelector('tfoot')).toBeNull();
    } finally {
      await i18n.changeLanguage('fr');
    }
  });
});
