// 2026-12-18 (owner): the cash forecast is sold in Pro and Marchés only. On Atelier (Basic) it is absent, not
// locked: no Accueil tile, no Comptabilité / Finance menu entry, no forecast panel in the weekly summary, no switch
// in Paramètres, no Mosaid IA forecast link, no upgrade notice; a direct URL gets the standard no-access page; the
// web never calls the refused ops. FR and AR. Pro, Marchés and an unknown tier (tests, older answers) keep it all.
import {
  accountingDashboard, cashForecastGet, mePermissions, moneyCashThirteenWeeks, moneyDirectorAccess, planStatus, type OpOutput,
} from '@erp/contract';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, MemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../../api/client';
import { ApiProvider, createQueryClient } from '../../api/query';
import { fixture, fixtureTransport, type FixtureEntry } from '../../api/transport';
import { SessionGate } from '../../auth/SessionGate';
import AgentPanel from '../../assistant/AgentPanel';
import { setLanguage } from '../../i18n';
import { PlanContext } from '../../plan/context';
import { appRoutes } from '../../router';
import { PermissionsProvider, ShellConfigProvider } from '../../shell/context';
import { accueilServer, dashboardFor, OWNER } from '../accueil/fixtures';
import { resetAccueilSeen } from '../accueil/logic';
import { FinanceCash } from '../finance/FinanceCash';
import { FINANCE } from '../finance/app';
import { weekForecast } from '../finance/fixtures';
import { companyServer, PLAN_ACTIVE } from '../fixtures';
import { PackSection } from '../parametres/general';
import { todayIso } from '../pointage/logic';
import { APPS, COMPTABILITE, grantsAction, planLockedToken, visibleMenu, type MenuNode } from '../registry';
import { CashForecastTile } from '../accueil/CashForecastTile';

type Tier = 'atelier' | 'pro' | 'marches';
// the forecast's own words (the plain 30-day receipts tile is not the forecast)
const FORECAST_FR = /prévision|Trésorerie à 30 jours|13 semaines|7 prochains jours/i;
const FORECAST_AR = /توقعات|الخزينة خلال 30 يوماً|13 أسبوع|الأيام السبعة المقبلة/;
const forecastText = (lang: 'fr' | 'ar') => (lang === 'fr' ? FORECAST_FR : FORECAST_AR);
const MONEY = ['payments.view', 'cash.view', 'supplier_payments.view'];
const FINANCE_ON = { enabled: true, owner: true, weekly: true, receivables: true, exposure: true, cash: true };
const SESSION = { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } } };
const plan = (tier: Tier): OpOutput<typeof planStatus> => ({ ...PLAN_ACTIVE, tier });
const forecastCalls = (calls: { name: string }[]) => calls.filter((c) => [cashForecastGet.name, moneyCashThirteenWeeks.name].includes(c.name) || c.name.startsWith('cash_recurring.'));

beforeEach(() => {
  localStorage.clear();
  resetAccueilSeen();
});
afterEach(async () => {
  cleanup();
  vi.unstubAllGlobals();
  await setLanguage('fr', document, '');
});

/** The whole app at `path`, as the owner of a company on `tier` with the forecast switched on. */
function renderApp(tier: Tier, path: string, extra: FixtureEntry[] = []) {
  const today = todayIso();
  const perms = [...new Set([...OWNER, ...MONEY, 'bank.view', 'ledger.view'])];
  const transport = fixtureTransport(
    [
      fixture(planStatus, plan(tier)),
      fixture(mePermissions, perms),
      fixture(moneyDirectorAccess, FINANCE_ON),
      fixture(cashForecastGet, weekForecast(today)),
      ...extra,
      ...companyServer({ isOwner: true, cashForecast: true }),
      ...accueilServer(perms, { today }),
    ],
    SESSION,
  );
  const router = createMemoryRouter(appRoutes(), { initialEntries: [path] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider apps={APPS} views={{}}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return transport;
}

/** One component inside the permissions of a company on `tier` (the shell's plan tokens). */
function renderIn(tier: Tier | null, node: React.ReactNode, entries: FixtureEntry[], codes: string[] = MONEY) {
  const transport = fixtureTransport([fixture(mePermissions, codes), ...entries], SESSION);
  render(
    <QueryClientProvider client={createQueryClient()}>
      <ApiProvider client={createClient(transport)}>
        <PlanContext.Provider value={tier === null ? null : plan(tier)}>
          <MemoryRouter>
            <PermissionsProvider>{node}</PermissionsProvider>
          </MemoryRouter>
        </PlanContext.Provider>
      </ApiProvider>
    </QueryClientProvider>,
  );
  return transport;
}

const actionsOf = (nodes: MenuNode[]): string[] => nodes.flatMap((n) => [...(n.action ? [n.action] : []), ...actionsOf(n.children ?? [])]);

describe('menus and direct URLs', () => {
  const granted = (tier: Tier | undefined) => new Set([
    ...MONEY, 'bank.view', 'ledger.view', 'vat.view', 'sites.view_all', 'finance:enabled', 'finance:cash', 'finance:taxSocial',
    ...(tier === 'atelier' ? [planLockedToken('pro'), planLockedToken('marches')] : tier === 'pro' ? [planLockedToken('marches')] : []),
  ]);

  it('Atelier: no forecast entry in Comptabilité nor Finance; the rest of Finance stays', () => {
    const g = granted('atelier');
    expect(actionsOf(visibleMenu(COMPTABILITE, g))).not.toContain('tresorerie-previsionnelle');
    const finance = actionsOf(visibleMenu(FINANCE, g));
    expect(finance).not.toContain('tresorerie');
    expect(finance).toEqual(expect.arrayContaining(['rapprochement', 'fiscalite']));
    expect(grantsAction(g, COMPTABILITE.actions['tresorerie-previsionnelle']!)).toBe(false);
    expect(grantsAction(g, FINANCE.actions.tresorerie!)).toBe(false);
  });

  it.each(['pro', 'marches', undefined] as const)('%s: both forecast entries shown', (tier) => {
    const g = granted(tier);
    expect(actionsOf(visibleMenu(COMPTABILITE, g))).toContain('tresorerie-previsionnelle');
    expect(actionsOf(visibleMenu(FINANCE, g))).toContain('tresorerie');
  });

  it.each(['/a/comptabilite/tresorerie-previsionnelle', '/a/finance/tresorerie'])('Atelier: %s gives the standard no-access page, no forecast call', async (path) => {
    const transport = renderApp('atelier', path);
    await waitFor(() => expect(document.querySelector('[data-no-access]')).not.toBeNull(), { timeout: 10_000 });
    expect(forecastCalls(transport.calls)).toEqual([]);
  });
});

describe('Accueil', () => {
  it.each(['fr', 'ar'] as const)('Atelier (%s): no forecast tile, no forecast text, no forecast call', async (lang) => {
    await setLanguage(lang, document, '');
    const transport = renderApp('atelier', '/a/accueil/accueil');
    await screen.findByRole('list', { name: /Chiffres du jour|أرقام اليوم/ }, { timeout: 10_000 });
    // the plain treasury stays
    expect(document.querySelector('[data-tile="cash"]')).not.toBeNull();
    const hit = document.body.textContent!.match(new RegExp('.{0,60}(' + forecastText(lang).source + ').{0,60}', 'i'));
    expect(hit?.[0] ?? null).toBeNull();
    expect(forecastCalls(transport.calls)).toEqual([]);
  });

  it('Pro: the 30-day tile shows (the same set-up)', async () => {
    renderApp('pro', '/a/accueil/accueil');
    expect(await screen.findByText('Trésorerie à 30 jours', {}, { timeout: 10_000 })).toBeInTheDocument();
  });
});

describe('Mosaid Finance weekly summary: the cash panel', () => {
  const entries = () => [
    fixture(cashForecastGet, weekForecast('2026-12-15')),
    fixture(accountingDashboard, { ...dashboardFor(OWNER), cash: { cashCentimes: 98765, bankCentimes: 1234500, bankAsOf: '2026-12-10' } }),
    ...companyServer({ cashForecast: true }),
  ];

  it.each(['fr', 'ar'] as const)('Atelier (%s): plain cash and bank figures, no forecast text, no forecast call', async (lang) => {
    await setLanguage(lang, document, '');
    const transport = renderIn('atelier', <FinanceCash today="2026-12-15" />, entries());
    const panel = await screen.findByRole('region');
    expect(panel).toHaveTextContent(/987,65|987.65/);
    expect(panel.textContent).not.toMatch(forecastText(lang));
    expect(panel.querySelector('a[href*="tresorerie-previsionnelle"]')).toBeNull();
    expect(forecastCalls(transport.calls)).toEqual([]);
  });

  it('Pro: the 7-day outlook shows', async () => {
    const transport = renderIn('pro', <FinanceCash today="2026-12-15" />, entries());
    expect(await screen.findByRole('region')).toHaveTextContent('Les 7 prochains jours');
    expect(transport.calls.filter((c) => c.name === cashForecastGet.name)).toHaveLength(1);
  });
});

describe('Paramètres: the forecast switch', () => {
  it.each(['fr', 'ar'] as const)('Atelier (%s): no switch, no forecast text', async (lang) => {
    await setLanguage(lang, document, '');
    renderIn('atelier', <PackSection />, companyServer({ isOwner: true, cashForecast: true }), ['users.manage']);
    await waitFor(() => expect(document.querySelector('.o-settings__box')).not.toBeNull());
    expect(document.getElementById('cash-forecast-enabled')).toBeNull();
    expect(document.body.textContent).not.toMatch(forecastText(lang));
  });

  it.each(['pro', 'marches'] as const)('%s: the switch shows', async (tier) => {
    renderIn(tier, <PackSection />, companyServer({ isOwner: true, cashForecast: true }), ['users.manage']);
    await waitFor(() => expect(document.getElementById('cash-forecast-enabled')).not.toBeNull());
  });
});

describe('Mosaid IA panel', () => {
  async function ask(tier: Tier, lang: 'fr' | 'ar', code: string) {
    await setLanguage(lang, document, '');
    const event = { threadId: crypto.randomUUID(), state: 'blocked', code };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('event: result\ndata: ' + JSON.stringify(event) + '\n\n',
      { headers: { 'Content-Type': 'text/event-stream' } })));
    renderIn(tier, <AgentPanel threads={[]} onBack={vi.fn()} onLink={vi.fn()} />, [], [...MONEY, 'finance:cash']);
    fireEvent.change(await screen.findByTestId('agent-message'), { target: { value: lang === 'fr' ? 'montre les prévisions de trésorerie' : 'عرض توقعات الخزينة' } });
    fireEvent.click(screen.getByTestId('agent-send'));
    await waitFor(() => expect(screen.getByRole('status').textContent).not.toBe(''));
  }

  for (const lang of ['fr', 'ar'] as const) {
    it.each(['forecast_handoff', 'treasury_handoff'])(`Atelier (${lang}): %s reads as the neutral answer, no link`, async (code) => {
      await ask('atelier', lang, code);
      expect(screen.getByRole('status').textContent).not.toMatch(forecastText(lang));
      expect(screen.queryByRole('link')).toBeNull();
    });
  }

  it('Pro: the forecast handoff keeps its link', async () => {
    await ask('pro', 'fr', 'forecast_handoff');
    expect(screen.getByRole('status')).toHaveTextContent(/prévisionnelle/);
    expect(await screen.findByRole('link')).toHaveAttribute('href', '/a/comptabilite/tresorerie-previsionnelle');
  });
});

describe('while the plan is not known (plan.status pending or failed): fail closed for the forecast only', () => {
  it('menus: the forecast entries are absent, the other Pro screens keep their rule (shown)', () => {
    const g = new Set([...MONEY, 'bank.view', 'ledger.view', 'vat.view', 'sites.view_all', 'finance:enabled', 'finance:cash', 'finance:taxSocial', planLockedToken('unknown')]);
    const compta = actionsOf(visibleMenu(COMPTABILITE, g));
    expect(compta).not.toContain('tresorerie-previsionnelle');
    expect(compta).toEqual(expect.arrayContaining(['portefeuille', 'remises']));
    expect(actionsOf(visibleMenu(FINANCE, g))).not.toContain('tresorerie');
  });

  it.each(['fr', 'ar'] as const)('(%s) tile, weekly cash panel and Paramètres: no forecast text, no forecast call', async (lang) => {
    await setLanguage(lang, document, '');
    const transport = renderIn(null, (
      <>
        <CashForecastTile />
        <FinanceCash today="2026-12-15" />
        <PackSection />
      </>
    ), [
      fixture(cashForecastGet, weekForecast('2026-12-15')),
      fixture(accountingDashboard, { ...dashboardFor(OWNER), cash: { cashCentimes: 98765, bankCentimes: 1234500, bankAsOf: '2026-12-10' } }),
      ...companyServer({ isOwner: true, cashForecast: true }),
    ], [...MONEY, 'users.manage']);
    await screen.findByRole('region');
    await waitFor(() => expect(document.querySelector('.o-settings__box')).not.toBeNull());
    expect(document.getElementById('cash-forecast-enabled')).toBeNull();
    expect(document.body.textContent).not.toMatch(forecastText(lang));
    expect(forecastCalls(transport.calls)).toEqual([]);
  });
});
