// Accueil (owner home, plan 4b Block 4 L3; Ali decision 19): which figures are asked by right, the tiles made from
// the server's answers (a null section = no tile, never a 0), the list each tile opens, the next tender dates with
// their J-n chip, the loading / empty / error states, the first tile of the grid and the "page d'accueil" choice.
import { accountingDashboard, dashboardsList, activitiesMySummary, attendanceList, driveDocumentsList, marchesRecoDigest, mePermissions, projectsList, purchaseOrdersKpis, siteRequestsList, stockReorder, tendersList } from '@erp/contract';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider } from '../../../shell/context';
import { companyServer } from '../../fixtures';
import { APPS, firstAction, visibleApps } from '../../registry';
import { checksWaitingAny } from '../../verification/logic';
import { ACCUEIL } from '../app';
import { accueilServer, type AccueilOptions, CHECKER_ONLY, dashboardFor, DIGEST, DIGEST_NO_PROFILE, KPIS, OWNER, TENDERS, tenderRow, VENTES_ONLY } from '../fixtures';
import { cutObject, dueActivities, SHEETS_CAP, isOfficeMember, recoTile, SHOP_SAFE_CODES, homeTiles, nextDeadlines, urgentStrip, readHomeStart, resetAccueilSeen, startOnAccueil, TARGETS, targetUrl, wanted, writeHomeStart, markAccueilSeen } from '../logic';

import { ordersAggregateFixture } from '../../ventes/commandes.fixtures';

const ALL_OPS = [accountingDashboard.name, checksWaitingAny.name, purchaseOrdersKpis.name, tendersList.name, marchesRecoDigest.name, stockReorder.name, projectsList.name];

function renderAt(path: string, permissions: string[], first: FixtureEntry[] = [], o: AccueilOptions = {}) {
  const transport = fixtureTransport([...first, ordersAggregateFixture([]), fixture(mePermissions, permissions), ...companyServer({ isOwner: false }), ...accueilServer(permissions, o)], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  const cache = createQueryClient();
  render(
    <SessionGate transport={transport} queryClient={cache}>
      <ShellConfigProvider apps={APPS} views={{}}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  const asked = () => [...new Set(transport.calls.map((c) => c.name).filter((n) => ALL_OPS.includes(n)))].sort();
  const input = (name: string) => transport.calls.find((c) => c.name === name)?.input as Record<string, unknown> | undefined;
  const inputs = (name: string) => transport.calls.filter((c) => c.name === name).map((c) => c.input as Record<string, unknown>);
  return { cache, router, user: userEvent.setup(), asked, input, inputs };
}

async function tileIds(): Promise<string[]> {
  await screen.findByRole('list', { name: 'Chiffres du jour' });
  return [...document.querySelectorAll('.o-accueil__grid [data-tile]')].map((e) => e.getAttribute('data-tile') ?? '');
}
const tile = (id: string) => document.querySelector(`[data-tile="${id}"]`) as HTMLElement;

beforeEach(() => {
  localStorage.clear();
  resetAccueilSeen();
});
afterEach(() => vi.useRealTimers());

describe('Accueil app', () => {
  it('first tile of the grid, open to every member, one action', () => {
    expect(APPS[0]).toBe(ACCUEIL);
    expect(visibleApps(APPS, new Set(['text.check']))[0]?.id).toBe('accueil');
    expect(firstAction(ACCUEIL, new Set())).toBe('accueil');
  });
});

describe('logic', () => {
  it('asks only the ops this person may call', () => {
    const none = { attendance: false, requests: false, papers: false };
    expect(wanted(new Set(OWNER))).toEqual({ dashboard: true, checks: true, kpis: true, tenders: true, stock: true, sites: true, photos: false, activities: true, ...none, requests: true });
    expect(wanted(new Set(VENTES_ONLY))).toEqual({ dashboard: true, checks: false, kpis: false, tenders: false, stock: false, sites: true, photos: false, activities: true, ...none });
    expect(wanted(new Set(CHECKER_ONLY))).toEqual({ dashboard: false, checks: true, kpis: false, tenders: false, stock: false, sites: true, photos: false, activities: true, ...none });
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
    expect(wanted(shop)).toEqual({ dashboard: false, checks: false, kpis: false, tenders: false, stock: false, sites: false, photos: false, activities: false, attendance: false, requests: false, papers: false });
    expect(wanted(new Set(['stock.view_movements', 'sales.view']))).toMatchObject({ stock: true, sites: true });
  });

  it('a null section or a figure not asked has no tile (never a 0)', () => {
    const none = () => null;
    expect(homeTiles({ dashboard: { sales: null, bills: null, cash: null } }, none)).toEqual([]);
    // bills seen but unpaid null (no supplier_payments.view): no "Vous devez"
    const d = dashboardFor(['purchases.view']);
    expect(d.bills?.unpaid).toBeNull();
    expect(homeTiles({ dashboard: d }, none)).toEqual([]);
    const owner = homeTiles({ dashboard: dashboardFor(OWNER), checks: 0, kpis: KPIS, tenders: TENDERS, sites: 4 }, (id) => (id === 'cash' ? '/a/comptabilite/tableau-de-bord' : null));
    expect(owner.map((t) => t.id)).toEqual(['owed', 'owe', 'cash', 'check', 'tenders', 'purchases', 'sites']);
    // the server's own figures, untouched
    expect(owner[0]).toMatchObject({ big: { kind: 'money', centimes: 4_517_550 }, lines: [{ key: 'invoices', count: 7 }, { key: 'late', count: 2, centimes: 960_000, danger: true }] });
    expect(owner[2]!.lines).toContainEqual({ key: 'bank', centimes: 18_640_000, date: '2026-11-17' });
    // a real 0 from the server stays a 0
    expect(owner[3]).toMatchObject({ big: { kind: 'count', n: 0 } });
    expect(owner[5]).toMatchObject({ big: { kind: 'count', n: 5 }, danger: true });
    // low stock: the reorder list's length, red when something is below its minimum
    expect(homeTiles({ lowStock: 2 }, none)).toEqual([{ id: 'stock', big: { kind: 'count', n: 2 }, danger: true, lines: [{ key: 'lowStock', count: 2 }], to: null }]);
    expect(homeTiles({ lowStock: 0 }, none)[0]).toMatchObject({ big: { kind: 'count', n: 0 }, danger: false });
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
    expect(t!.lines).toEqual([{ key: 'cashRegisters' }, { key: 'bankMissing' }]);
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
  it('withdraws cached financial and pack figures until each operation succeeds again', async () => {
    const { cache } = renderAt('/a/accueil/accueil', OWNER, [
      fixture(accountingDashboard, dashboardFor(OWNER)), failure(accountingDashboard, 403, 'forbidden'),
      fixture(marchesRecoDigest, DIGEST), failure(marchesRecoDigest, 500, 'internal'),
      failure(marchesRecoDigest, 403, 'pack_off'), failure(marchesRecoDigest, 500, 'internal'),
    ]);
    cache.setDefaultOptions({queries:{retry:false}});
    const refresh = (name: string) => act(async () => { await cache.refetchQueries({queryKey:[name]}); });
    await waitFor(() => expect(tile('reco')).toBeVisible());
    await refresh(marchesRecoDigest.name);
    expect(tile('reco')).toBeInTheDocument();
    await refresh(marchesRecoDigest.name);
    await waitFor(() => expect(tile('reco')).toBeNull());
    expect(tile('tenders')).toBeVisible();
    await refresh(accountingDashboard.name);
    await waitFor(() => expect(tile('owed')).toBeNull());
    expect(document.querySelector('.design-summary, .design-strip')).toBeNull();
    await refresh(marchesRecoDigest.name);
    expect(tile('reco')).toBeNull();
    await refresh(marchesRecoDigest.name);
    await waitFor(() => expect(tile('reco')).toBeVisible());
    expect(tile('owed')).toBeNull();
    await refresh(accountingDashboard.name);
    await waitFor(() => expect(tile('owed')).toBeVisible());
  });

  it('updates the open picker after pack refusal, role loss and restored access', async () => {
    const id = '00000000-0000-4000-8000-000000000121';
    const { cache, user } = renderAt('/a/accueil/accueil', OWNER, [
      fixture(dashboardsList,{activeId:id,dashboards:[{id,name:'Accueil',icon:null,position:0,version:1,layout:[],defaultPresentation:false}]}),
      fixture(marchesRecoDigest,DIGEST), failure(marchesRecoDigest,403,'pack_off'),
      fixture(mePermissions,OWNER), fixture(mePermissions,VENTES_ONLY), fixture(mePermissions,OWNER),
    ]);
    await user.click(await screen.findByRole('button',{name:'Modifier'}));
    await user.click(await screen.findByRole('button',{name:'Ajouter une tuile'}));
    const picker = within(document.querySelector('.board-picker') as HTMLElement);
    const reco = () => picker.queryByRole('button',{name:'Marchés recommandés'});
    const stock = () => picker.queryByRole('button',{name:/stock bas/i});
    expect(reco()).toBeVisible();
    const refresh = (name: string) => act(async () => { await cache.refetchQueries({queryKey:[name]}); });
    await refresh(marchesRecoDigest.name);
    await waitFor(() => expect(reco()).toBeNull());
    expect(stock()).toBeVisible();
    await refresh(mePermissions.name);
    await waitFor(() => expect(stock()).toBeNull());
    await refresh(mePermissions.name);
    await waitFor(() => expect(stock()).toBeVisible());
    await refresh(marchesRecoDigest.name);
    await waitFor(() => expect(reco()).toBeVisible());
  });

  it('owner: the nine tiles, figures from the server, each a link to its list', async () => {
    const { asked } = renderAt('/a/accueil/accueil', OWNER);
    await waitFor(async () => expect(await tileIds()).toEqual(['owed', 'owe', 'cash', 'check', 'tenders', 'reco', 'purchases', 'stock', 'sites']));
    const owed = tile('owed');
    expect(within(owed).getByText('On vous doit')).toBeInTheDocument();
    expect(owed.textContent).toContain('7 factures');
    expect(owed.textContent).toContain('2 en retard');
    expect(owed.querySelector('[data-line="late"][data-danger]')).not.toBeNull();
    expect(owed.querySelector('a')?.getAttribute('href')).toBe('/a/comptabilite/factures?f=unpaid');
    expect(tile('check').querySelector('.o-accueil__big')?.textContent).toBe('3');
    expect(document.querySelector('.design-strip[data-urgent] a')?.getAttribute('href')).toBe('/a/comptabilite/factures?f=overdue');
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
    expect(tile('stock').textContent).toContain('articles sous le minimum');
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
    expect(reco.textContent).toContain('2 papiers à renouveler');
    expect(reco.textContent).toContain('2 nouveaux avis dans vos alertes');
    expect(reco.textContent).toContain('1 semaine chargée');
    expect((reco.querySelector('[data-line="cautions"]')?.textContent ?? '').replace(/\s/g, ' ')).toContain('120 000,00 DH / 200 000,00 DH');
    expect(reco.querySelector('a')?.getAttribute('href')).toBe('/a/marches/recommandes');
    expect(asked()).toHaveLength(7);
  });

  it('reco tile without a profile: one line "Réglez votre profil de recherche", no figure', async () => {
    const transport = renderAt('/a/accueil/accueil', OWNER, [fixture(marchesRecoDigest, DIGEST_NO_PROFILE)]);
    await waitFor(() => expect(tile('reco')).toBeInTheDocument());
    const reco = tile('reco');
    expect(reco.textContent).toContain('Réglez votre profil de recherche');
    expect(reco.querySelector('.o-accueil__big')).toBeNull();
    expect(transport.asked()).toContain(marchesRecoDigest.name);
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
    await waitFor(async () => expect(await tileIds()).toEqual(['owed', 'sites']));
    expect(asked()).toEqual([accountingDashboard.name, projectsList.name].sort());
    // no "Vous devez" / "Trésorerie" text drawn at all, and no 0 amount in their place
    expect(screen.queryByText('Vous devez')).toBeNull();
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
    await waitFor(async () => expect(await tileIds()).toEqual(['sites', 'photos']));
    expect(tile('photos').querySelector('.o-accueil__big')?.textContent).toBe('3');
    expect(tile('photos').textContent).toContain('employés sans photo');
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
    expect(act.querySelector('a')).toBeNull();
    expect(tile('attendance').querySelector('a')?.getAttribute('href')).toBe('/a/pointage/a-valider');
    expect(tile('attendance').textContent).toContain('feuilles signées en attente');
    expect(tile('requests').querySelector('a')?.getAttribute('href')).toBe('/a/chantiers/demandes?f=demande');
    expect(tile('requests').querySelector('.o-accueil__big')?.textContent).toBe('2');
    expect(tile('papers').querySelector('a')?.getAttribute('href')).toBe('/a/documents/pieces?f=expiring,expired');
    expect(tile('papers').textContent).toContain('pièces expirées ou bientôt');
    expect(tile('papers').querySelector('.o-accueil__big[data-danger]')).toBeNull();
    // the counting calls ask exactly what the opened lists show
    expect(input(attendanceList.name)).toMatchObject({ statuses: ['signe'], limit: 200 });
    expect(input(siteRequestsList.name)).toMatchObject({ filters: ['demande'], limit: 1 });
    expect(input(driveDocumentsList.name)).toMatchObject({ filters: ['expiring', 'expired'], limit: 1 });
    expect(input(activitiesMySummary.name)).toEqual({});
  });

  it('S7: 200 sheets (the cap) read "200+"; an expired paper turns the tile red', async () => {
    const { inputs } = renderAt('/a/accueil/accueil', ['attendance.approve', 'attendance.draft', 'drive.view'], [], { sheets: 200, papers: 5, papersExpired: 2 });
    await tileIds();
    expect(tile('attendance').querySelector('.o-accueil__big')?.textContent).toBe('200+');
    expect(tile('papers').querySelector('.o-accueil__big')?.textContent).toBe('5');
    expect(tile('papers').querySelector('.o-accueil__big[data-danger]')).not.toBeNull();
    expect(inputs(driveDocumentsList.name).map((i) => i.filters)).toEqual(expect.arrayContaining([['expiring', 'expired'], ['expired']]));
  });

  it('S7: a failed reminder count leaves its tile out with the Réessayer line', async () => {
    renderAt('/a/accueil/accueil', ['sites.view', 'drive.view'], [failure(driveDocumentsList, 403, 'forbidden'), failure(driveDocumentsList, 403, 'forbidden')], { requests: 2, papers: 3 });
    const ids = await tileIds();
    expect(ids).toContain('requests');
    expect(ids).not.toContain('papers');
    expect(await screen.findByRole('alert')).toHaveTextContent("Certains chiffres n'ont pas pu être chargés.");
  });

  it('shop-only account: no op asked, the empty state, never a Réessayer', async () => {
    const { asked } = renderAt('/a/accueil/accueil', ['stock.view_movements', 'production.draft']);
    expect(await screen.findByText('Rien à afficher ici pour vous.')).toBeInTheDocument();
    expect(asked()).toEqual([]);
    expect(screen.queryByRole('button', { name: 'Réessayer' })).toBeNull();
    expect(document.querySelector('[data-tile]')).toBeNull();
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
