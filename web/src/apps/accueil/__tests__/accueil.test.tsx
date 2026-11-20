// Accueil (owner home, plan 4b Block 4 L3; Ali decision 19): which figures are asked by right, the tiles made from
// the server's answers (a null section = no tile, never a 0), the list each tile opens, the next tender dates with
// their J-n chip, the loading / empty / error states, the first tile of the grid and the "page d'accueil" choice.
import { accountingDashboard, mePermissions, projectsList, purchaseOrdersKpis, stockReorder, tendersList } from '@erp/contract';
import { render, screen, waitFor, within } from '@testing-library/react';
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
import { accueilServer, CHECKER_ONLY, dashboardFor, KPIS, OWNER, TENDERS, tenderRow, VENTES_ONLY } from '../fixtures';
import { isOfficeMember, SHOP_SAFE_CODES, homeTiles, nextDeadlines, readHomeStart, resetAccueilSeen, startOnAccueil, TARGETS, targetUrl, wanted, writeHomeStart, markAccueilSeen } from '../logic';

const ALL_OPS = [accountingDashboard.name, checksWaitingAny.name, purchaseOrdersKpis.name, tendersList.name, stockReorder.name, projectsList.name];

function renderAt(path: string, permissions: string[], first: FixtureEntry[] = []) {
  const transport = fixtureTransport([...first, fixture(mePermissions, permissions), ...companyServer({ isOwner: false }), ...accueilServer(permissions)], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider apps={APPS} views={{}}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  const asked = () => [...new Set(transport.calls.map((c) => c.name).filter((n) => ALL_OPS.includes(n)))].sort();
  return { router, user: userEvent.setup(), asked };
}

async function tileIds(): Promise<string[]> {
  const grid = await screen.findByRole('list', { name: 'Chiffres du jour' });
  return [...grid.querySelectorAll('[data-tile]')].map((e) => e.getAttribute('data-tile') ?? '');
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
    expect(wanted(new Set(OWNER))).toEqual({ dashboard: true, checks: true, kpis: true, tenders: true, stock: true, sites: true, photos: false });
    expect(wanted(new Set(VENTES_ONLY))).toEqual({ dashboard: true, checks: false, kpis: false, tenders: false, stock: false, sites: true, photos: false });
    expect(wanted(new Set(CHECKER_ONLY))).toEqual({ dashboard: false, checks: true, kpis: false, tenders: false, stock: false, sites: true, photos: false });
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
    expect(wanted(shop)).toEqual({ dashboard: false, checks: false, kpis: false, tenders: false, stock: false, sites: false, photos: false });
    expect(wanted(new Set(['stock.view_movements', 'sales.view']))).toMatchObject({ stock: true, sites: true });
  });

  it('a null section or a figure not asked has no tile (never a 0)', () => {
    const none = () => null;
    expect(homeTiles({ dashboard: { sales: null, bills: null, cash: null } }, none)).toEqual([]);
    // bills seen but unpaid null (no supplier_payments.view): no "Vous devez"
    const d = dashboardFor(['purchases.view']);
    expect(d.bills?.unpaid).toBeNull();
    expect(homeTiles({ dashboard: d }, none)).toEqual([]);
    const owner = homeTiles({ dashboard: dashboardFor(OWNER), checks: 0, kpis: KPIS, tenders: TENDERS, sites: 4 }, none);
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

  it('cash without a typed bank balance: no bank line', () => {
    const [t] = homeTiles({ dashboard: { sales: null, bills: null, cash: { cashCentimes: 0, bankCentimes: null, bankAsOf: null } } }, () => null);
    expect(t!.lines).toEqual([{ key: 'cashRegisters' }]);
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

describe('Accueil page', () => {
  it('owner: the eight tiles, figures from the server, each a link to its list', async () => {
    const { asked } = renderAt('/a/accueil/accueil', OWNER);
    expect(await tileIds()).toEqual(['owed', 'owe', 'cash', 'check', 'tenders', 'purchases', 'stock', 'sites']);
    const owed = tile('owed');
    expect(within(owed).getByText('On vous doit')).toBeInTheDocument();
    expect(owed.textContent).toContain('7 factures');
    expect(owed.textContent).toContain('2 en retard');
    expect(owed.querySelector('[data-line="late"][data-danger]')).not.toBeNull();
    expect(owed.querySelector('a')?.getAttribute('href')).toBe('/a/comptabilite/factures?f=unpaid');
    expect(tile('check').querySelector('.o-accueil__big')?.textContent).toBe('3');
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
    expect(asked()).toHaveLength(6);
  });

  it('ventes: only what sales and payments show; ops of other rights never called', async () => {
    const { asked } = renderAt('/a/accueil/accueil', VENTES_ONLY);
    expect(await tileIds()).toEqual(['owed', 'sites']);
    expect(asked()).toEqual([accountingDashboard.name, projectsList.name].sort());
    // no "Vous devez" / "Trésorerie" text drawn at all, and no 0 amount in their place
    expect(screen.queryByText('Vous devez')).toBeNull();
    expect(screen.queryByText('Trésorerie')).toBeNull();
  });

  it('checker: À vérifier and the jobs; the dashboard is not even asked', async () => {
    const { asked } = renderAt('/a/accueil/accueil', CHECKER_ONLY);
    expect(await tileIds()).toEqual(['check', 'sites']);
    expect(asked()).toEqual([checksWaitingAny.name, projectsList.name].sort());
    expect(tile('check').querySelector('a')?.getAttribute('href')).toBe('/a/verification/attente');
  });

  it('employees.edit: the photos to take, opening Employés › Photo manquante', async () => {
    renderAt('/a/accueil/accueil', ['employees.view', 'employees.edit']);
    expect(await tileIds()).toEqual(['sites', 'photos']);
    expect(tile('photos').querySelector('.o-accueil__big')?.textContent).toBe('3');
    expect(tile('photos').textContent).toContain('employés sans photo');
    expect(tile('photos').querySelector('a')?.getAttribute('href')).toBe('/a/employes/photo-manquante');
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
    expect(screen.getByRole('alert')).toHaveTextContent("Certains chiffres n'ont pas pu être chargés.");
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
    expect(document.querySelector('.o-accueil .o-state--loading')).toBeNull();
  });

  it('"Ouvrir cette page à la connexion": / sends to Accueil once, then the grid', async () => {
    writeHomeStart('accueil');
    const { router, user } = renderAt('/', CHECKER_ONLY);
    await waitFor(() => expect(router.state.location.pathname).toBe('/a/accueil/accueil'));
    const box = await screen.findByRole('checkbox', { name: 'Ouvrir cette page à la connexion' });
    expect(box).toBeChecked();
    await tileIds();
    await router.navigate('/');
    expect(await screen.findByRole('link', { name: 'Accueil' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/');
    await router.navigate('/a/accueil/accueil');
    await user.click(await screen.findByRole('checkbox', { name: 'Ouvrir cette page à la connexion' }));
    expect(readHomeStart()).toBe('apps');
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
