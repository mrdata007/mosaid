// Accueil (owner home, plan 4b Block 4 L3; Ali decision 19): which figures are asked by right, the tiles made from
// the server's answers (a null section = no tile, never a 0), the list each tile opens, the next tender dates with
// their J-n chip, the loading / empty / error states, the first tile of the grid and the "page d'accueil" choice.
import { accountingDashboard, planStatus, moneyDirectorAccess, moneyFinanceWeekly, moneyWeekly, moneyWeeklyEmail, receivablesAging, activitiesMySummary, attendanceList, driveDocumentsList, marchesRecoDigest, meCompany, mePermissions, projectsList, purchaseOrdersKpis, siteRequestsList, stockReorder, tendersList } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { setLanguage } from '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider } from '../../../shell/context';
import { companyServer, PLAN_ACTIVE } from '../../fixtures';
import { APPS, firstAction, visibleApps } from '../../registry';
import { checksWaitingAny } from '../../verification/logic';
import { ACCUEIL } from '../app';
import { accueilServer, AGING_AT30, AGING_AT7, type AccueilOptions, CHECKER_ONLY, dashboardFor, DIGEST, DIGEST_NO_PROFILE, KPIS, OWNER, TENDERS, tenderRow, VENTES_ONLY } from '../fixtures';
import { cutObject, dueActivities, upcomingAsOf, upcomingReceipts, SHEETS_CAP, isOfficeMember, recoTile, SHOP_SAFE_CODES, homeTiles, nextDeadlines, urgentStrip, readHomeStart, resetAccueilSeen, startOnAccueil, TARGETS, targetUrl, wanted, writeHomeStart, markAccueilSeen } from '../logic';

import { addDays, todayIso } from '../../pointage/logic';
import { ordersAggregateFixture } from '../../ventes/commandes.fixtures';
import { invoicesAggregateFixture } from '../../ventes/factures.fixtures';

const ALL_OPS = [accountingDashboard.name, checksWaitingAny.name, purchaseOrdersKpis.name, tendersList.name, marchesRecoDigest.name, stockReorder.name, projectsList.name];

function renderAt(path: string, permissions: string[], first: FixtureEntry[] = [], o: AccueilOptions = {}, company = companyServer({ isOwner: false })) {
  const transport = fixtureTransport([...first, ordersAggregateFixture([]), invoicesAggregateFixture(() => []), fixture(mePermissions, permissions), ...company, ...accueilServer(permissions, { today: todayIso(), ...o })], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  const queryClient = createQueryClient();
  render(
    <SessionGate transport={transport} queryClient={queryClient}>
      <ShellConfigProvider apps={APPS} views={{}}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  const asked = () => [...new Set(transport.calls.map((c) => c.name).filter((n) => ALL_OPS.includes(n)))].sort();
  const input = (name: string) => transport.calls.find((c) => c.name === name)?.input as Record<string, unknown> | undefined;
  const inputs = (name: string) => transport.calls.filter((c) => c.name === name).map((c) => c.input as Record<string, unknown>);
  return { router, queryClient, user: userEvent.setup(), asked, input, inputs };
}

// Option A (2026-12-17): the money row, the waiting cards of Aujourd'hui, then Autres chiffres, in page order
async function tileIds(): Promise<string[]> {
  await waitFor(() => expect(document.querySelector('.o-home__today')).not.toBeNull());
  return [...document.querySelectorAll('.o-homepage [data-tile]')].map((e) => e.getAttribute('data-tile') ?? '').filter((id) => !id.startsWith('calc'));
}
const tile = (id: string) => document.querySelector(`[data-tile="${id}"]`) as HTMLElement;

beforeEach(() => {
  localStorage.clear();
  resetAccueilSeen();
});
afterEach(() => vi.useRealTimers());

describe('Mosaid Finance access', () => {
  const access = (owner: boolean) => fixture(moneyDirectorAccess, {
    owner, enabled: true, weekly: true, receivables: true, exposure: true, cash: true,
  });
  const quiet = fixture(moneyFinanceWeekly, { state: 'quiet', monday: '2026-12-14', today: '2026-12-16', facts: [] });
  it('offers a single link from Accueil without reading financial detail', async () => {
    const { inputs } = renderAt('/a/accueil/accueil', OWNER, [access(true)], {}, companyServer({ isOwner: true }));
    await tileIds();
    await waitFor(() => expect(document.querySelector('.o-accueil a[href="/a/finance/resume"]')).toHaveAccessibleName('Mosaid Finance, Beta'));
    expect(document.querySelector('[data-next-receipts]')).toBeInTheDocument();
    expect(inputs(moneyWeekly.name)).toEqual([]);
    expect(inputs(moneyFinanceWeekly.name)).toEqual([]);
    expect(inputs(moneyWeeklyEmail.name)).toEqual([]);
  });

  it('uses the same shortcut as the launcher for a cash-only finance user', async () => {
    const cash = fixture(moneyDirectorAccess, {
      owner: false, enabled: true, weekly: false, receivables: false, exposure: false, cash: true,
    });
    // 2026-12-18: the 13-week page (the cash forecast) needs a known plan that includes it
    const { inputs } = renderAt('/a/accueil/accueil', ['cash.view', 'payments.view', 'supplier_payments.view'], [cash, fixture(planStatus, { ...PLAN_ACTIVE, tier: 'marches' })]);
    await waitFor(() => expect(document.querySelector('.o-accueil a[href="/a/finance/tresorerie"]')).toHaveTextContent('Mosaid Finance'));
    expect(document.querySelector('a[href="/a/finance/resume"]')).toBeNull();
    expect(inputs(moneyFinanceWeekly.name)).toEqual([]);
    expect(inputs(moneyWeeklyEmail.name)).toEqual([]);
  });

  it('hides the link and the brief when the company has not enabled Finance', async () => {
    const { inputs, queryClient } = renderAt('/a/accueil/accueil', OWNER);
    await tileIds();
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(document.querySelector('a[href="/a/finance/resume"]')).toBeNull();
    expect(inputs(moneyFinanceWeekly.name)).toEqual([]);
  });

  it('resolves a bookmarked Finance page and never requests owner preferences for a finance user', async () => {
    const { inputs } = renderAt('/a/finance/resume', OWNER, [access(false), quiet]);
    expect(await screen.findByRole('region', { name: 'Synthèse hebdomadaire' })).toBeVisible();
    expect(inputs(moneyFinanceWeekly.name)).toEqual([{ includeProgress: true }]);
    expect(inputs(moneyWeekly.name)).toEqual([]);
    expect(inputs(moneyWeeklyEmail.name)).toEqual([]);
  });

  it('offers the portfolio as the only next action when invoice history is unavailable', async () => {
    const grants = OWNER.filter(code => code !== 'sales.view');
    renderAt('/a/finance/resume', grants, [
      fixture(moneyDirectorAccess, { owner: false, enabled: true, weekly: true, receivables: false, exposure: false, cash: false }),
      fixture(moneyFinanceWeekly, { state: 'learning', monday: '2026-12-14', today: '2026-12-16', facts: [],
        progress: { invoices: null, instruments: 1 } }),
    ]);
    const card = await screen.findByRole('region', { name: 'Synthèse hebdomadaire' });
    expect(card).toHaveTextContent('1 sur 2');
    expect(card).not.toHaveTextContent('factures');
    expect(within(card).getByRole('link')).toHaveAttribute('href', '/a/comptabilite/portefeuille');
  });

  it('checks the company switch before requesting any figures from a direct link', async () => {
    const { inputs, queryClient } = renderAt('/a/finance/resume', OWNER);
    await waitFor(() => expect(inputs(moneyDirectorAccess.name)).toHaveLength(1));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    expect(inputs(moneyFinanceWeekly.name)).toEqual([]);
    expect(document.querySelector('.o-weekly')).toBeNull();
  });
});

describe('Accueil app', () => {
  it('first tile of the grid, open to every member, one action', () => {
    expect(APPS[0]).toBe(ACCUEIL);
    expect(visibleApps(APPS, new Set(['text.check']))[0]?.id).toBe('accueil');
    expect(firstAction(ACCUEIL, new Set())).toBe('accueil');
  });
});

describe.each([
  {
    language: 'fr', dir: 'ltr', tiles: 'Chiffres du jour',
    notice: 'La numérotation est suspendue après la restauration. Attendez la vérification du registre avant d’émettre de nouveaux documents.',
  },
  {
    language: 'ar', dir: 'rtl', tiles: 'أرقام اليوم',
    notice: 'الترقيم موقوف مؤقتًا بعد الاستعادة. انتظر التحقق من السجل قبل إصدار وثائق جديدة.',
  },
] as const)('Accueil recovery notice ($language)', ({ language, dir, tiles, notice }) => {
  beforeEach(async () => { await setLanguage(language, document, ''); });
  afterEach(async () => { await setLanguage('fr', document, ''); });

  it('announces the hold on the owner dashboard before any issuance attempt', async () => {
    const company = companyServer({ isOwner: true, recoveryNumberingHold: true });
    renderAt('/a/accueil/accueil', OWNER, [], {}, company);
    expect(await screen.findByText(notice)).toHaveAttribute('role', 'status');
    expect(document.documentElement.dir).toBe(dir);
  });

  it('keeps the notice hidden for a non-owner even if the hold flag was returned', async () => {
    const company = companyServer({ isOwner: false, recoveryNumberingHold: true });
    const { queryClient } = renderAt('/a/accueil/accueil', OWNER, [], {}, company);
    await screen.findByRole('list', { name: tiles });
    await waitFor(() => expect(queryClient.getQueriesData({ queryKey: [meCompany.name] }).map(([, data]) => data))
      .toContainEqual(expect.objectContaining({ isOwner: false, recoveryNumberingHold: true })));
    expect(screen.queryByText(notice)).not.toBeInTheDocument();
  });
});

describe('logic', () => {
  it('asks only the ops this person may call', () => {
    const none = { attendance: false, requests: false, papers: false };
    expect(wanted(new Set(OWNER))).toEqual({ dashboard: true, checks: true, kpis: true, tenders: true, stock: true, expiry: true, sites: true, photos: false, activities: true, ...none, requests: true });
    expect(wanted(new Set(VENTES_ONLY))).toEqual({ dashboard: true, checks: false, kpis: false, tenders: false, stock: false, expiry: false, sites: true, photos: false, activities: true, ...none });
    expect(wanted(new Set(CHECKER_ONLY))).toEqual({ dashboard: false, checks: true, kpis: false, tenders: false, stock: false, expiry: false, sites: true, photos: false, activities: true, ...none });
    // S7: sheets to validate need both the list's code and the validating screen's; papers need drive.view
    expect(wanted(new Set(['attendance.approve']))).toMatchObject({ attendance: false });
    expect(wanted(new Set(['attendance.approve', 'attendance.draft']))).toMatchObject({ attendance: true });
    expect(wanted(new Set(['drive.view']))).toMatchObject({ papers: true, activities: true });
    // 0198: the photos to take, for who may add them
    expect(wanted(new Set(['employees.view', 'employees.edit']))).toMatchObject({ photos: true });
    expect(wanted(new Set(['employees.view']))).toMatchObject({ photos: false });
  });

  it('shop phone / site device (only shop-safe codes): projects.list and stock.reorder never asked', () => {
    const src = readFileSync(join(process.cwd(), '../db/src/permissions.ts'), 'utf8');
    const db = [...src.matchAll(/code: '([a-z_]+\.[a-z_]+)'[^}]*shopSafe: true/g)].map((m) => m[1]);
    expect([...SHOP_SAFE_CODES].sort()).toEqual(db.sort());
    const shop = new Set(['stock.view_movements', 'production.draft', 'attendance.draft']);
    expect(isOfficeMember(shop)).toBe(false);
    expect(isOfficeMember(new Set())).toBe(false);
    expect(wanted(shop)).toEqual({ dashboard: false, checks: false, kpis: false, tenders: false, stock: false, expiry: false, sites: false, photos: false, activities: false, attendance: false, requests: false, papers: false });
    expect(wanted(new Set(['stock.view_movements', 'sales.view']))).toMatchObject({ stock: true, sites: true });
  });

  it('a null section or a figure not asked has no tile (never a 0)', () => {
    const none = () => null;
    expect(homeTiles({ dashboard: { sales: null, bills: null, cash: null } }, none)).toEqual([]);
    // bills seen but unpaid null (no supplier_payments.view): no "Dettes fournisseurs"
    const d = dashboardFor(['purchases.view']);
    expect(d.bills?.unpaid).toBeNull();
    expect(homeTiles({ dashboard: d }, none)).toEqual([]);
    const owner = homeTiles({ dashboard: dashboardFor(OWNER), checks: 0, kpis: KPIS, tenders: TENDERS, sites: 4 }, (id) => (id === 'cash' ? '/a/comptabilite/tableau-de-bord' : null));
    expect(owner.map((t) => t.id)).toEqual(['owed', 'owe', 'cash', 'check', 'tenders', 'purchases', 'sites']);
    // the server's own figures, untouched
    expect(owner[0]).toMatchObject({ big: { kind: 'money', centimes: 4_517_550 }, lines: [{ key: 'invoices', count: 7 }, { key: 'late', count: 2, centimes: 960_000, danger: true }] });
    // FW2 (MOS-UX-010): the statement's date is its own line (the tile's corner note), the bank line carries the amount
    expect(owner[2]!.lines).toContainEqual({ key: 'bank', centimes: 18_640_000 });
    expect(owner[2]!.lines).toContainEqual({ key: 'bankAsOf', date: '2026-11-17' });
    // a real 0 from the server stays a 0
    expect(owner[3]).toMatchObject({ big: { kind: 'count', n: 0 } });
    expect(owner[5]).toMatchObject({ big: { kind: 'count', n: 5 }, danger: true });
    // low stock: the reorder list's length, red when something is below its minimum
    expect(homeTiles({ lowStock: 2 }, none)).toEqual([{ id: 'stock', big: { kind: 'count', n: 2 }, danger: true, lines: [{ key: 'lowStock', count: 2 }], to: null }]);
    expect(homeTiles({ lowStock: 0 }, none)[0]).toMatchObject({ big: { kind: 'count', n: 0 }, danger: false });
    // EPI-005: near-expiry lots only while there are some; red once a lot is already expired in a sellable place
    expect(homeTiles({ lotsExpiring: 0, lotsExpired: 0 }, none)).toEqual([]);
    expect(homeTiles({ lotsExpiring: 3 }, none)).toEqual([]);
    expect(homeTiles({ lotsExpiring: 3, lotsExpired: 0 }, none)).toEqual([{ id: 'expiry', big: { kind: 'count', n: 3 }, danger: false, lines: [{ key: 'lotsExpiring', count: 3 }], to: null }]);
    expect(homeTiles({ lotsExpiring: 2, lotsExpired: 1 }, none)[0]).toMatchObject({ big: { kind: 'count', n: 3 }, danger: true, lines: [{ key: 'lotsExpiring', count: 2 }, { key: 'lotsExpired', count: 1, danger: true }] });
    // 0198 photos to take: a reminder, only while there is one
    expect(homeTiles({ photos: 2 }, none)).toEqual([{ id: 'photos', big: { kind: 'count', n: 2 }, lines: [{ key: 'photos', count: 2 }], to: null }]);
    expect(homeTiles({ photos: 0 }, none)).toEqual([]);
  });

  it('S7 reminders: activities due (static tile), sheets, requests, papers; only while there is one, only when the list opens', () => {
    expect(dueActivities([])).toEqual({ overdue: 0, today: 0 });
    expect(dueActivities([{ overdue: 1, today: 2 }, { overdue: 2, today: 0 }])).toEqual({ overdue: 3, today: 2 });
    const all = (id: string) => `/x/${id}`;
    const tiles = homeTiles({ activities: { overdue: 3, today: 2 }, sheets: 4, requests: 2, papers: 1 }, all);
    expect(tiles.map((x) => x.id)).toEqual(['activities', 'attendance', 'requests', 'papers']);
    expect(tiles[0]).toEqual({ id: 'activities', big: { kind: 'count', n: 5 }, danger: true, lines: [{ key: 'activitiesOverdue', count: 3, danger: true }, { key: 'activitiesToday', count: 2 }], to: '/x/activities' });
    expect(tiles[1]).toEqual({ id: 'attendance', big: { kind: 'count', n: 4 }, danger: false, lines: [{ key: 'sheets', count: 4 }], to: '/x/attendance' });
    // papers: neutral while they only expire soon, red once one is expired
    expect(tiles[3]).toMatchObject({ id: 'papers', danger: false, lines: [{ key: 'papersExpiring', count: 1 }] });
    expect(homeTiles({ papers: 3, papersExpired: 1 }, all)[0]).toMatchObject({ id: 'papers', danger: true });
    expect(homeTiles({ papers: 3, papersExpired: 0 }, all)[0]).toMatchObject({ id: 'papers', danger: false });
    // sheets: at the list's cap the figure is "at least"
    expect(homeTiles({ sheets: SHEETS_CAP }, all)[0]!.big).toEqual({ kind: 'count', n: 200, atLeast: true });
    expect(homeTiles({ sheets: 199 }, all)[0]!.big).toEqual({ kind: 'count', n: 199 });
    // nothing to do: no tile (never a 0)
    expect(homeTiles({ activities: { overdue: 0, today: 0 }, sheets: 0, requests: 0, papers: 0 }, all)).toEqual([]);
    // a list this person may not open: no dead tile (the activities tile has no list: static)
    const closed = homeTiles({ activities: { overdue: 0, today: 1 }, sheets: 4, requests: 2, papers: 1 }, () => null);
    expect(closed.map((x) => [x.id, x.to])).toEqual([['activities', null]]);
    // the targets: the lists that show the same rows as the figure
    expect(TARGETS.activities).toBeNull();
    expect(targetUrl(APPS, new Set(['attendance.approve']), TARGETS.attendance)).toBe('/a/pointage/a-valider');
    expect(targetUrl(APPS, new Set(['attendance.draft']), TARGETS.attendance)).toBeNull();
    expect(targetUrl(APPS, new Set(['sites.view']), TARGETS.requests)).toBe('/a/chantiers/demandes?f=demande');
    expect(targetUrl(APPS, new Set(['sales.view']), TARGETS.requests)).toBeNull();
    expect(targetUrl(APPS, new Set(['drive.view']), TARGETS.papers)).toBe('/a/documents/pieces?f=expiring,expired');
    expect(targetUrl(APPS, new Set(['sales.view']), TARGETS.papers)).toBeNull();
  });

  it('cash without a recorded bank balance explains the missing amount', () => {
    const [t] = homeTiles({ dashboard: { sales: null, bills: null, cash: { cashCentimes: 0, bankCentimes: null, bankAsOf: null } } }, () => '/a/comptabilite/tableau-de-bord');
    // FW2 (MOS-UX-010): the cash boxes' line now carries its amount (the headline adds the bank when there is one)
    expect(t!.lines).toEqual([{ key: 'bankMissing' }, { key: 'cashRegisters', centimes: 0 }]);
  });

  it('B5: the cash tile only shows when its target opens for this person; the dashboard is asked by the codes that open it', () => {
    const cash = { sales: null, bills: null, cash: { cashCentimes: 5, bankCentimes: null, bankAsOf: null } };
    expect(homeTiles({ dashboard: cash }, () => null)).toEqual([]);
    const granted = new Set(['cash.view']);
    const tiles = homeTiles({ dashboard: cash }, (id) => targetUrl(APPS, granted, TARGETS[id]));
    expect(tiles.map((x) => [x.id, x.to])).toEqual([['cash', '/a/comptabilite/tableau-de-bord']]);
    // supplier payments alone: no section of the dashboard is filled, the dashboard (and its tile) is not asked
    expect(wanted(new Set(['supplier_payments.view'])).dashboard).toBe(false);
    expect(targetUrl(APPS, new Set(['supplier_payments.view']), TARGETS.cash)).toBeNull();
  });

  it('next tender dates: to come only, soonest first, three at most', () => {
    expect(nextDeadlines(TENDERS).map((d) => [d.reference, d.daysLeft, d.chip])).toEqual([
      ['AO 31/2026', 0, 'red'],
      ['AO 07/2026/DRE', 3, 'orange'],
      ['AO 44/2026', 12, 'green'],
    ]);
    expect(nextDeadlines([tenderRow(9, { reference: 'X', buyer: 'Y', daysLeft: null, chip: null })])).toEqual([]);
  });

  it('a tile opens its list only when that screen exists and is granted', () => {
    const owner = new Set(OWNER);
    expect(targetUrl(APPS, owner, TARGETS.owed)).toBe('/a/comptabilite/factures?f=unpaid');
    expect(targetUrl(APPS, owner, TARGETS.purchases)).toBe('/a/achats/bons?f=to_receive');
    expect(targetUrl(APPS, owner, TARGETS.check)).toBe('/a/verification/attente');
    expect(targetUrl(APPS, new Set(['sales.view']), TARGETS.check)).toBeNull();
    expect(targetUrl(APPS, owner, TARGETS.tenders)).toBe('/a/marches/echeances');
    expect(targetUrl(APPS, new Set(['sales.view']), TARGETS.tenders)).toBeNull();
  });

  it('the start page preference (browser screen setting) and the once-per-load redirect', () => {
    expect(readHomeStart()).toBe('apps');
    expect(startOnAccueil()).toBe(false);
    writeHomeStart('accueil');
    expect(readHomeStart()).toBe('accueil');
    expect(startOnAccueil()).toBe(true);
    markAccueilSeen();
    expect(startOnAccueil()).toBe(false);
    localStorage.setItem('mosaid.v1.home.start', '"nope"');
    expect(readHomeStart()).toBe('apps');
  });
});

describe('urgent strip', () => {
  it('shows the overdue invoices (count and money) only when there are some', () => {
    expect(urgentStrip({ overdue: { count: 2, centimes: 960_000 } })).toEqual({ count: 2, centimes: 960_000 });
    expect(urgentStrip({ overdue: { count: 0, centimes: 0 } })).toBeNull();
  });
  it('shows nothing when the role has no sales figures (the dashboard sent null)', () => {
    expect(urgentStrip(null)).toBeNull();
    expect(urgentStrip(undefined)).toBeNull();
  });
});

describe('Accueil page', () => {
  it('red strip without the Relances right falls back to the overdue invoice list', async () => {
    renderAt('/a/accueil/accueil', OWNER);
    await waitFor(() => expect(document.querySelector('.design-strip[data-urgent] a')).not.toBeNull());
    expect(document.querySelector('.design-strip[data-urgent] a')?.getAttribute('href')).toBe('/a/comptabilite/factures?f=overdue');
    expect(document.querySelector('.design-strip[data-urgent] a')?.textContent).toBe('Voir les retards');
  });

  it('owner: the nine tiles, figures from the server, each a link to its list', async () => {
    const { asked } = renderAt('/a/accueil/accueil', [...OWNER, 'collection.view']);
    await waitFor(async () => expect(await tileIds()).toEqual(['cash', 'owed', 'owe', 'next', 'check', 'purchases', 'stock', 'tenders', 'sites', 'reco']));
    const owed = tile('owed');
    expect(within(owed).getByText('Créances clients')).toBeInTheDocument();
    expect(within(tile('owe')).getByText('Dettes fournisseurs')).toBeInTheDocument();
    expect(owed.textContent).toContain('7 factures impayées');
    // G5 (lead decision 2026-11-30): the late invoices are said once, by the red strip, not again in this tile
    expect(owed.querySelector('[data-line="late"]')).toBeNull();
    expect(owed.querySelector('a')?.getAttribute('href')).toBe('/a/comptabilite/factures?f=unpaid');
    expect(tile('check').querySelector('.o-accueil__big')?.textContent).toBe('3');
    // owner daily check: the red strip opens Relances (the collections queue), not the plain invoice list
    expect(document.querySelector('.design-strip[data-urgent] a')?.getAttribute('href')).toBe('/a/comptabilite/relances');
    expect(document.querySelector('.design-strip[data-urgent] a')?.textContent).toBe('Ouvrir les relances');
    expect(document.querySelector('.design-strip')?.textContent).toContain('2 factures en retard');
    // tender dates: J-n chips, the past one left out; opens Marchés › Échéances
    const chips = [...tile('tenders').querySelectorAll('.o-accueil__chip')].map((c) => [c.textContent, c.getAttribute('data-chip')]);
    expect(chips).toEqual([
      ["Aujourd'hui", 'red'],
      ['J-3', 'orange'],
      ['J-12', 'green'],
    ]);
    expect(tile('tenders').querySelector('a')?.getAttribute('href')).toBe('/a/marches/echeances');
    expect(tile('sites').querySelector('a')?.getAttribute('href')).toBe('/a/projet/projets?f=accepted');
    expect(tile('stock').querySelector('a')?.getAttribute('href')).toBe('/a/inventaire/reassort');
    expect(within(tile('stock')).getByText('Stock bas')).toBeInTheDocument();
    expect(tile('purchases').querySelector('[data-line="orders"]')?.textContent).toContain('à recevoir');
    // Marchés recommandés: the week's picks (big figure), the top 3 with J-n and score, papers, busy weeks, cautions
    const reco = tile('reco');
    expect(within(reco).getByText('Marchés recommandés')).toBeInTheDocument();
    expect(reco.querySelector('.o-accueil__big')?.textContent).toBe('4');
    expect([...reco.querySelectorAll('.o-accueil__ref')].map((e) => e.textContent)).toEqual(['92 / 100', '70 / 100', '64 / 100']);
    expect([...reco.querySelectorAll('.o-accueil__chip')].map((c) => [c.textContent, c.getAttribute('data-chip')])).toEqual([
      ['J-13', 'neutral'],
      ['J-16', 'green'],
      ['J-4', 'orange'],
    ]);
    expect(reco.textContent).toContain('Réfection de la voirie et des trottoirs du…');
    expect(reco.textContent).not.toContain('<b>');
    expect(reco.textContent).toContain('2 pièces à renouveler');
    expect(reco.textContent).toContain('2 nouveaux avis dans vos alertes');
    expect(reco.textContent).toContain('1 semaine chargée');
    expect((reco.querySelector('[data-line="cautions"]')?.textContent ?? '').replace(/\s/g, ' ')).toContain('120 000,00 DH / 200 000,00 DH');
    expect(reco.querySelector('a')?.getAttribute('href')).toBe('/a/marches/recommandes');
    expect(asked()).toHaveLength(7);
  });

  it('EPI-005 owner: "Lots à surveiller" counts the near-expiry and expired lots (stock_lots.list totals), opens Lots on Expirent sous 30 jours', async () => {
    const { inputs } = renderAt('/a/accueil/accueil', OWNER, [], { lotsExpiring: 2, lotsExpired: 1 });
    await waitFor(() => expect(tile('expiry')).toBeInTheDocument());
    const t = tile('expiry');
    expect(within(t).getByText('Lots à surveiller')).toBeInTheDocument();
    expect(t.querySelector('.o-accueil__big')?.textContent).toBe('3');
    // option A: the state lines stay on the card, under the noun; only the expired lots are red
    expect(t.textContent).toContain('2 lots expirent sous 30 jours');
    expect(t.textContent).toContain('1 lot périmé encore en stock');
    expect(t.querySelector('[data-line="lotsExpired"][data-danger]')).not.toBeNull();
    expect(t.querySelector('[data-line="lotsExpiring"][data-danger]')).toBeNull();
    expect(t.querySelector('a')?.getAttribute('href')).toBe('/a/inventaire/lots?f=expiring');
    expect(inputs('stock_lots.list').map((i) => i.filters).sort()).toEqual([['expired'], ['expiring']]);
  });

  it('reco tile without a profile: one line "Configurez votre profil de recherche", no figure', async () => {
    const transport = renderAt('/a/accueil/accueil', OWNER, [fixture(marchesRecoDigest, DIGEST_NO_PROFILE)]);
    await waitFor(() => expect(tile('reco')).toBeInTheDocument());
    const reco = tile('reco');
    expect(reco.textContent).toContain('Configurez votre profil de recherche');
    expect(reco.querySelector('.o-accueil__big')).toBeNull();
    expect(transport.asked()).toContain(marchesRecoDigest.name);
  });

  it('strips portal HTML tags from Marchés recommandés pick objects before 48-char truncation (BUG-043)', async () => {
    renderAt('/a/accueil/accueil', OWNER, [
      fixture(marchesRecoDigest, {
        ...DIGEST,
        picks: [{ ...DIGEST.picks[0]!, object: 'Travaux de voirie et assainissement <span class="x">du quartier nord</span> lot 1' }],
      }),
    ]);
    await waitFor(() => expect(tile('reco')).toBeInTheDocument());
    const reco = tile('reco')!;
    expect(reco.textContent).toContain('Travaux de voirie et assainissement du quartier…');
    expect(reco.textContent).not.toMatch(/<span|<b/);
  });

  it('the digest refused (403 pack_off): only the reco tile is left out, no Réessayer line', async () => {
    renderAt('/a/accueil/accueil', OWNER, [failure(marchesRecoDigest, 403, 'pack_off')]);
    await waitFor(() => expect(tile('tenders')).toBeInTheDocument());
    const ids = await tileIds();
    expect(ids).not.toContain('reco');
    expect(ids).toContain('tenders');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Réessayer' })).toBeNull();
  });

  it('no tenders.view: no reco tile and marches_reco.digest never asked', async () => {
    const { asked } = renderAt('/a/accueil/accueil', OWNER.filter((c) => c !== 'tenders.view'));
    expect(await tileIds()).not.toContain('reco');
    expect(asked()).not.toContain(marchesRecoDigest.name);
  });

  it('ventes: only what sales and payments show; ops of other rights never called', async () => {
    const { asked } = renderAt('/a/accueil/accueil', VENTES_ONLY);
    await waitFor(async () => expect(await tileIds()).toEqual(['owed', 'next', 'sites']));
    expect(asked()).toEqual([accountingDashboard.name, projectsList.name].sort());
    // one primary action on the page: Nouveau devis at the top; the late-invoices button is secondary
    expect(document.querySelector('.design-strip[data-urgent] a')).toHaveClass('o-btn--secondary');
    expect(document.querySelector('.o-home__head a')).toHaveClass('o-btn--primary');
    expect(document.querySelector('.o-home__head a')?.getAttribute('href')).toBe('/a/ventes/devis/new');
    expect(document.querySelectorAll('.o-homepage .o-btn--primary')).toHaveLength(1);
    // no "Dettes fournisseurs" / "Trésorerie" text drawn at all, and no 0 amount in their place
    expect(screen.queryByText('Dettes fournisseurs')).toBeNull();
    expect(screen.queryByText('Trésorerie')).toBeNull();
  });

  it('checker: À vérifier and the jobs; the dashboard is not even asked', async () => {
    const { asked } = renderAt('/a/accueil/accueil', CHECKER_ONLY);
    await waitFor(async () => expect(await tileIds()).toEqual(['check', 'sites']));
    expect(asked()).toEqual([checksWaitingAny.name, projectsList.name].sort());
    expect(tile('check').querySelector('a')?.getAttribute('href')).toBe('/a/verification/attente');
  });

  it('employees.edit: the photos to take, opening Employés › Photo manquante', async () => {
    renderAt('/a/accueil/accueil', ['employees.view', 'employees.edit']);
    await waitFor(async () => expect(await tileIds()).toEqual(['photos', 'sites']));
    expect(tile('photos').querySelector('.o-accueil__big')?.textContent).toBe('3');
    expect(within(tile('photos')).getByText('Photos à prendre')).toBeInTheDocument();
    expect(tile('photos').querySelector('a')?.getAttribute('href')).toBe('/a/employes/photo-manquante');
  });

  it('S7: activities due, sheets to validate, requests waiting and papers to renew, each from its op', async () => {
    const granted = ['sites.view', 'attendance.approve', 'attendance.draft', 'drive.view'];
    const { input } = renderAt('/a/accueil/accueil', granted, [], { activities: [{ recordType: 'quote', overdue: 1, today: 1, planned: 5 }], sheets: 3, requests: 2, papers: 4 });
    await waitFor(async () => expect(await tileIds()).toEqual(['activities', 'attendance', 'requests', 'papers', 'sites']));
    const act = tile('activities');
    expect(within(act).getByText('Mes activités')).toBeInTheDocument();
    expect(act.querySelector('.o-accueil__big')?.textContent).toBe('2');
    expect(act.textContent).toContain('1 en retard');
    expect(act.textContent).toContain("1 pour aujourd'hui");
    expect(act.querySelector('[data-line="activitiesOverdue"][data-danger]')).not.toBeNull();
    expect(act.querySelector('[data-line="activitiesToday"][data-danger]')).toBeNull();
    expect(act.querySelector('a')).toBeNull();
    expect(tile('attendance').querySelector('a')?.getAttribute('href')).toBe('/a/pointage/a-valider');
    expect(within(tile('attendance')).getByText('Pointage à valider')).toBeInTheDocument();
    expect(tile('requests').querySelector('a')?.getAttribute('href')).toBe('/a/chantiers/demandes?f=demande');
    expect(tile('requests').querySelector('.o-accueil__big')?.textContent).toBe('2');
    expect(tile('papers').querySelector('a')?.getAttribute('href')).toBe('/a/documents/pieces?f=expiring,expired');
    expect(within(tile('papers')).getByText('Pièces à renouveler')).toBeInTheDocument();
    expect(tile('papers').querySelector('[data-line="papers"]')?.textContent).toBe('Expirent bientôt');
    expect(tile('papers').querySelector('[data-line="papers"][data-danger]')).toBeNull();
    expect(tile('papers').querySelector('.o-accueil__big[data-danger]')).toBeNull();
    // the counting calls ask exactly what the opened lists show
    expect(input(attendanceList.name)).toMatchObject({ statuses: ['signe'], limit: 200 });
    expect(input(siteRequestsList.name)).toMatchObject({ filters: ['demande'], limit: 1 });
    expect(input(driveDocumentsList.name)).toMatchObject({ filters: ['expiring', 'expired'], limit: 1 });
    expect(input(activitiesMySummary.name)).toEqual({});
  });

  it('S7 & GA-15: 200 sheets (the cap) read "200+"; an expired paper turns the tile red with a single drive_documents.list call', async () => {
    const { inputs } = renderAt('/a/accueil/accueil', ['attendance.approve', 'attendance.draft', 'drive.view'], [], { sheets: 200, papers: 5, papersExpired: 2 });
    await tileIds();
    expect(tile('attendance').querySelector('.o-accueil__big')?.textContent).toBe('200+');
    expect(tile('papers').querySelector('.o-accueil__big')?.textContent).toBe('5');
    expect(tile('papers').querySelector('.o-accueil__big[data-danger]')).not.toBeNull();
    expect(tile('papers').querySelector('[data-line="papers"][data-danger]')?.textContent).toBe('Pièces expirées');
    expect(inputs(driveDocumentsList.name).map((i) => i.filters)).toEqual([['expiring', 'expired']]);
  });

  it('S7: a failed reminder count leaves its tile out with the Réessayer line', async () => {
    renderAt('/a/accueil/accueil', ['sites.view', 'drive.view'], [failure(driveDocumentsList, 403, 'forbidden'), failure(driveDocumentsList, 403, 'forbidden')], { requests: 2, papers: 3 });
    const ids = await tileIds();
    expect(ids).toContain('requests');
    expect(ids).not.toContain('papers');
    expect(await screen.findByRole('alert')).toHaveTextContent("Certains chiffres n'ont pas pu être chargés.");
  });

  it('shop-only account: no op asked, the empty state, never a Réessayer', async () => {
    const { asked, router, user } = renderAt('/a/accueil/accueil', ['stock.view_movements', 'production.draft']);
    expect(await screen.findByText('Rien à afficher ici pour vous.')).toBeInTheDocument();
    expect(asked()).toEqual([]);
    expect(screen.queryByRole('button', { name: 'Réessayer' })).toBeNull();
    expect(document.querySelector('[data-tile]')).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Applications' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/apps'));
  });

  it('one figure fails: its tile is left out, one line offers Réessayer', async () => {
    renderAt('/a/accueil/accueil', OWNER, [failure(purchaseOrdersKpis, 403, 'forbidden')]);
    expect(await tileIds()).not.toContain('purchases');
    expect(await screen.findByRole('alert')).toHaveTextContent("Certains chiffres n'ont pas pu être chargés.");
  });

  it('everything fails: the error state with Réessayer', async () => {
    renderAt('/a/accueil/accueil', CHECKER_ONLY, [failure(checksWaitingAny, 403, 'forbidden'), failure(projectsList, 403, 'forbidden')]);
    const alert = await screen.findByRole('alert');
    expect(within(alert).getByRole('button', { name: 'Réessayer' })).toBeInTheDocument();
  });

  it('loading: one skeleton until the figures are in', async () => {
    renderAt('/a/accueil/accueil', CHECKER_ONLY);
    await waitFor(() => expect(document.querySelector('.o-accueil .o-state--loading')).not.toBeNull());
    await tileIds();
    await waitFor(() => expect(document.querySelector('.o-accueil .o-state--loading')).toBeNull());
  });

  it('"Ouvrir cette page à la connexion": / sends to Accueil once, then the grid', async () => {
    writeHomeStart('accueil');
    const { router, user } = renderAt('/', CHECKER_ONLY);
    await waitFor(() => expect(router.state.location.pathname).toBe('/a/accueil/accueil'));
    const box = await screen.findByRole('checkbox', { name: 'Ouvrir cette page à la connexion' });
    expect(box).toBeChecked();
    await tileIds();
    await router.navigate('/');
    const grid = await screen.findByRole('region', { name: 'Applications' });
    expect(within(grid).getByRole('link', { name: 'Accueil' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/');
    await router.navigate('/a/accueil/accueil');
    await tileIds();
    const preference = await screen.findByRole('checkbox', { name: 'Ouvrir cette page à la connexion' });
    expect(preference).toBeChecked();
    await user.click(preference);
    await waitFor(() => expect(readHomeStart()).toBe('apps'));
  });

  it('without the choice, / is the app grid with Accueil first', async () => {
    const { router } = renderAt('/', CHECKER_ONLY);
    const links = await screen.findAllByRole('link', { name: /.+/ });
    expect(router.state.location.pathname).toBe('/');
    const grid = document.querySelector('.o-apps') as HTMLElement;
    await waitFor(() => expect(grid.querySelector('li')?.textContent).toBe('Accueil'));
    expect(links.length).toBeGreaterThan(0);
  });
});

describe('Marchés recommandés tile (pure)', () => {
  it('big = the picks of the week, top 3 cut, lines from the digest only; no profile = one line', () => {
    const t = recoTile(DIGEST, '/a/marches/recommandes');
    expect(t.big).toEqual({ kind: 'count', n: 4 });
    expect(t.picks?.map((p) => p.score)).toEqual([92, 70, 64]);
    expect(t.lines).toEqual([
      { key: 'alertsNew', count: 2 },
      { key: 'papersToRenew', count: 2, danger: true },
      { key: 'busyWeeks', count: 1 },
      { key: 'cautions', centimes: 12_000_000, ceilingCentimes: 20_000_000, danger: false },
    ]);
    expect(recoTile({ ...DIGEST, cautions: { ...DIGEST.cautions, ceilingCentimes: null, headroomCentimes: null }, paperAlerts: 0, busyWeeks: 0 }, null).lines).toEqual([{ key: 'alertsNew', count: 2 }, { key: 'cautionsBlocked', centimes: 12_000_000 }]);
    expect(recoTile(DIGEST_NO_PROFILE, null)).toEqual({ id: 'reco', big: null, lines: [{ key: 'setProfile' }], to: null });
    expect(cutObject('Réfection de la voirie et des trottoirs du quartier Hay Riad')).toBe('Réfection de la voirie et des trottoirs du…');
    expect(homeTiles({ tenders: [], reco: DIGEST }, () => null).map((x) => x.id)).toEqual(['tenders', 'reco']);
    expect(targetUrl(APPS, new Set(['tenders.view']), TARGETS.reco)).toBe('/a/marches/recommandes');
  });
});

// ---- G5 (UI review 2026-11-30, Ali's live test at ~894 px and on the phone) ----------------------------------
describe('G5 home: amounts never cut, the late figure once, next receipts', () => {
  const money = (s: string | null | undefined) => (s ?? '').replace(/\s/g, ' ');

  it('logic: next receipts from two receivables.aging reads (today + 7, today + 30), the late ones left out', () => {
    expect(addDays('2026-11-30', 7)).toBe('2026-12-07');
    expect(addDays('2026-12-28', 30)).toBe('2027-01-27');
    expect(upcomingAsOf('2026-11-18')).toEqual({ week: '2026-11-25', month: '2026-12-18' });
    // "today" is the Casablanca day, never the machine's (UTC on CI). Morocco moved to permanent UTC+0 on
    // 2026-09-20 (tzdata after 2025): before that it was UTC+1 in every tzdata version, so 23:30 UTC on a summer
    // night is already the next day there; a UTC/machine date would say the 15th. A November date would depend on
    // the machine's tzdata version (old: +01, new: +00), so the boundary is checked on a date both agree on.
    expect(todayIso(new Date('2026-07-15T23:30:00Z'))).toBe('2026-07-16');
    expect(todayIso(new Date('2026-07-15T22:30:00Z'))).toBe('2026-07-15');
    expect(upcomingAsOf(todayIso(new Date('2026-07-15T23:30:00Z')))).toEqual({ week: '2026-07-23', month: '2026-08-15' });
    expect(upcomingReceipts(AGING_AT7, AGING_AT30)).toEqual({ week: 450_000, month: 1_550_000, later: 2_007_550 });
    expect(upcomingReceipts([], [])).toEqual({ week: 0, month: 0, later: 0 });
    // a payment between the two reads never makes the week negative nor larger than the month
    expect(upcomingReceipts(AGING_AT30.map((r) => ({ ...r, notDueCentimes: r.notDueCentimes + 9_000_000 })), AGING_AT30).week).toBe(0);
    expect(upcomingReceipts([], AGING_AT30).week).toBe(1_550_000);
  });

  it('logic: with the strip drawn, "Créances clients" keeps its total and count but not the late line', () => {
    const none = () => null;
    const owed = homeTiles({ dashboard: dashboardFor(OWNER) }, none, { lateInStrip: true })[0]!;
    expect(owed).toMatchObject({ id: 'owed', big: { kind: 'money', centimes: 4_517_550 }, lines: [{ key: 'invoices', count: 7 }] });
    expect(owed.lines).toHaveLength(1);
    // the supplier side is not said elsewhere: "Dettes fournisseurs" keeps its late line
    const owe = homeTiles({ dashboard: dashboardFor(OWNER) }, none, { lateInStrip: true })[1]!;
    expect(owe).toMatchObject({ id: 'owe', lines: [{ key: 'bills', count: 5 }, { key: 'late', count: 1, centimes: 250_000, danger: true }] });
  });

  it('the overdue amount is on the page once (the red strip), not in the tile nor the side card', async () => {
    renderAt('/a/accueil/accueil', OWNER);
    await screen.findByText('Encaissements', {}, { timeout: 10_000 });
    await waitFor(() => expect(document.querySelector('[data-next="month"]')).not.toBeNull());
    const late = '9 600,00 DH';
    const text = money(document.querySelector('.o-accueil')?.textContent);
    expect(text.split(late).length - 1).toBe(1);
    expect(money(document.querySelector('.design-strip[data-urgent]')?.textContent)).toContain(late);
    expect(screen.queryByText('Factures clients à encaisser')).toBeNull();
  });

  it('"Prochains encaissements": next 30 days big, next 7 days and later, opens the unpaid invoices; asked at today + 7 and + 30', async () => {
    const { inputs } = renderAt('/a/accueil/accueil', OWNER);
    const card = (await screen.findByText('Encaissements', {}, { timeout: 10_000 })).closest('li') as HTMLElement;
    await waitFor(() => expect(card.querySelector('[data-next="month"]')).not.toBeNull());
    expect(money(card.querySelector('[data-next="month"]')?.textContent)).toBe('15 500,00 DH');
    expect(card.textContent).toContain('À encaisser dans les 30 prochains jours');
    expect(money(card.querySelector('[data-next="week"]')?.textContent)).toContain('Dans les 7 prochains jours4 500,00 DH');
    expect(money(card.querySelector('[data-next="later"]')?.textContent)).toContain('Après 30 jours20 075,50 DH');
    expect(card.textContent).toContain('Sous 30 jours');
    expect(within(card).getByRole('link', { name: 'Encaissements' }).getAttribute('href')).toBe('/a/comptabilite/factures?f=unpaid');
    expect(inputs(receivablesAging.name).map((i) => i.asOf).sort()).toEqual(Object.values(upcomingAsOf(todayIso())).sort());
  });

  it('"Prochains encaissements": nothing due, no card (no 0,00 DH in the money row)', async () => {
    const { inputs, queryClient } = renderAt('/a/accueil/accueil', OWNER, [], { aging: { at7: [], at30: [] } });
    await tileIds();
    await waitFor(() => expect(inputs(receivablesAging.name)).toHaveLength(2));
    await waitFor(() => expect(queryClient.isFetching()).toBe(0));
    await waitFor(() => expect(document.querySelector('[data-next-receipts]')).toBeNull());
    expect(screen.queryByText('Encaissements')).toBeNull();
  });

  it('"Prochains encaissements": a failed read is the error state with Réessayer inside the card', async () => {
    renderAt('/a/accueil/accueil', OWNER, [failure(receivablesAging, 403, 'forbidden')]);
    const card = (await screen.findByText('Encaissements', {}, { timeout: 10_000 })).closest('li') as HTMLElement;
    expect(await within(card).findByRole('button', { name: /Réessayer/ }, { timeout: 10_000 })).toBeInTheDocument();
  });

  it('"Prochains encaissements": without payments.view there is no card and receivables.aging is never asked', async () => {
    const { inputs } = renderAt('/a/accueil/accueil', CHECKER_ONLY);
    await tileIds();
    expect(screen.queryByText('Encaissements')).toBeNull();
    expect(inputs(receivablesAging.name)).toEqual([]);
  });

  it('big figures: the full value in the text and the title, with the fit hint; never an ellipsis', async () => {
    renderAt('/a/accueil/accueil', OWNER, [fixture(accountingDashboard, { ...dashboardFor(OWNER), sales: { draft: { count: 0, centimes: 0 }, unpaid: { count: 812, centimes: 2_366_351_240 }, overdue: { count: 3, centimes: 960_000 } } })]);
    await waitFor(() => expect(tile('owed')).toBeInTheDocument());
    const fit = tile('owed').querySelector('.o-accueil__big .o-fit') as HTMLElement;
    expect(money(fit.textContent)).toBe('23 663 512,40 DH');
    expect(money(fit.getAttribute('title'))).toBe('23 663 512,40 DH');
    expect(fit.style.getPropertyValue('--o-fit-chars')).toBe('16');
    // a break may only come after a thousands group, never inside one
    expect(fit.querySelectorAll('wbr')).toHaveLength(2);
    expect(tile('check').querySelector('.o-accueil__big .o-fit')?.textContent).toBe('3');
  });

  it('Arabic (RTL): the same full amount in Latin digits, isolated left-to-right with the fit hint; the side card in Arabic', async () => {
    await setLanguage('ar', document, '');
    try {
      expect(document.documentElement.dir).toBe('rtl');
      renderAt('/a/accueil/accueil', OWNER, [fixture(accountingDashboard, { ...dashboardFor(OWNER), sales: { draft: { count: 0, centimes: 0 }, unpaid: { count: 812, centimes: 2_366_351_240 }, overdue: { count: 3, centimes: 960_000 } } })]);
      await waitFor(() => expect(tile('owed')).toBeInTheDocument());
      expect(within(tile('owed')).getByText('ذمم العملاء المدينة')).toBeInTheDocument();
      expect(within(tile('owe')).getByText('مستحقات المورّدين')).toBeInTheDocument();
      const fit = tile('owed').querySelector('.o-accueil__big .o-fit') as HTMLElement;
      // the app writes money with Latin digits in both languages (format.ts LOCALE fr-MA): the hint counts those
      expect(money(fit.textContent)).toBe('23 663 512,40 DH');
      expect(fit.textContent).toMatch(/^[0-9  ,DH]+$/);
      expect(fit.getAttribute('dir')).toBe('ltr');
      expect(money(fit.getAttribute('title'))).toBe('23 663 512,40 DH');
      expect(fit.style.getPropertyValue('--o-fit-chars')).toBe('16');
      expect(fit.querySelectorAll('wbr')).toHaveLength(2);
      const card = (await screen.findByText('التحصيلات', {}, { timeout: 10_000 })).closest('li') as HTMLElement;
      await waitFor(() => expect(card.querySelector('[data-next="month"] .o-fit')).not.toBeNull());
      expect(card.querySelector('[data-next="month"] .o-fit')?.getAttribute('dir')).toBe('ltr');
      expect(money(card.querySelector('[data-next="month"]')?.textContent)).toBe('15 500,00 DH');
      expect(card.textContent).toContain('خلال 7 أيام القادمة');
    } finally {
      await setLanguage('fr', document, '');
    }
  });

  it('big figures CSS: a size container, 14 px minimum, no clipping; the side card amount too', () => {
    // a Windows checkout has CRLF: compare on LF
    const css = readFileSync(join(process.cwd(), 'src/apps/accueil/accueil.css'), 'utf8').replace(/\r\n/g, '\n');
    const box = css.slice(css.indexOf('.o-accueil__big,\n.o-accueil__fitbox {'));
    expect(box).toMatch(/^\.o-accueil__big,\n\.o-accueil__fitbox \{[^}]*container-type: inline-size;[^}]*text-overflow: clip;/);
    expect(css).toMatch(/\.o-fit \{[^}]*font-size: max\(var\(--o-fit-min, 14px\), min\(1em, 100cqi \/ \(var\(--o-fit-chars, 1\) \* 0\.56\)\)\);/);
    expect(css).toMatch(/\.o-fit \.mo-money__num \{\s*white-space: normal;/);
  });
});
