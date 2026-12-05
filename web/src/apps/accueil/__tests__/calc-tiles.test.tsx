// Accueil tiles of the Calculateur de devis (phase 2d): asked only with calc.use, counts for calc.use and amounts only
// when the server sends them (calc.price), the win rate from the server's answer, nothing while there is no calculation
// or the read fails (never a 0 invented here), FR and AR, the tile opens the calculator.
import { calcStats, mePermissions } from '@erp/contract';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { setLanguage } from '../../../i18n';
import { formatMoney } from '../../../i18n/format';
import { appRoutes } from '../../../router';
import { ShellConfigProvider } from '../../../shell/context';
import { companyServer } from '../../fixtures';
import { APPS } from '../../registry';
import { accueilServer } from '../fixtures';
import { percent } from '../CalcTiles';

type Stats = ReturnType<typeof calcStats.output.parse>;
const STATS: Stats = {
  total: 9, openCount: 3, waitingCount: 2, wonCount: 2, lostCount: 1, decidedCount: 3, windowMonths: 12, winRateBp: 6667,
  waitingCentimes: 412_500, wonCentimes: 5_500_000, decidedCentimes: 12_000_000, winRateAmountBp: 4583,
};
const COUNTS_ONLY: Stats = { ...STATS, waitingCentimes: null, wonCentimes: null, decidedCentimes: null, winRateAmountBp: null };

function renderHome(permissions: string[], entry: FixtureEntry | null) {
  const transport = fixtureTransport([fixture(mePermissions, permissions), ...companyServer({ isOwner: false }), ...accueilServer(permissions, {}), ...(entry ? [entry] : [])], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } },
  });
  const router = createMemoryRouter(appRoutes(), { initialEntries: ['/a/accueil/accueil'] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider apps={APPS} views={{}}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { calls: () => transport.calls.filter((c) => c.name === calcStats.name).length };
}
const tile = (id: string) => document.querySelector(`[data-calc-tiles] [data-tile="${id}"]`) as HTMLElement | null;
const waitTiles = () => waitFor(() => expect(document.querySelector('[data-calc-tiles]')).not.toBeNull(), { timeout: 15000 });

beforeEach(() => localStorage.clear());
afterEach(async () => {
  cleanup();
  await setLanguage('fr', document, '');
});

describe('Accueil: Calculateur tiles', () => {
  it('calc.use: open, waiting and win rate by count; no amount is drawn; the tile opens the calculator', async () => {
    const h = renderHome(['calc.use'], fixture(calcStats, COUNTS_ONLY));
    await waitTiles();
    expect(tile('calcOpen')!.textContent).toContain('3');
    expect(tile('calcOpen')!.textContent).toContain('Calculs en cours');
    expect(tile('calcWaiting')!.textContent).toContain('Devis en attente de réponse');
    expect(tile('calcWaiting')!.textContent).toContain('2');
    expect(tile('calcWinRate')!.textContent).toContain(percent(6667));
    expect(tile('calcWinRate')!.textContent).toContain('2 gagnés sur 3 décidés');
    expect(tile('calcWinRate')!.textContent).toContain('12 derniers mois');
    // counts only: not one amount, not the amount rate
    expect(document.querySelector('[data-calc-tiles]')!.textContent).not.toMatch(/DH|Montant/);
    expect(tile('calcOpen')!.querySelector('a')!.getAttribute('href')).toBe('/a/calculateur/calculs');
    expect(h.calls()).toBe(1);
  });

  it('calc.price: the waiting amount and the won amount with its rate come from the server', async () => {
    renderHome(['calc.use', 'calc.price'], fixture(calcStats, STATS));
    await waitTiles();
    expect(tile('calcWaiting')!.textContent).toContain(formatMoney(412_500));
    expect(tile('calcWinRate')!.textContent).toContain(formatMoney(5_500_000));
    expect(tile('calcWinRate')!.textContent).toContain(`Montant HT gagné (${percent(4583)})`);
    expect(percent(4583)).toMatch(/^46\s%$/);
  });

  it('nothing is asked without calc.use', async () => {
    const h = renderHome(['sales.view'], fixture(calcStats, STATS));
    await screen.findByRole('heading', { level: 1 }, { timeout: 15000 }).catch(() => null);
    await new Promise((r) => setTimeout(r, 300));
    expect(h.calls()).toBe(0);
    expect(document.querySelector('[data-calc-tiles]')).toBeNull();
  });

  it('no calculation yet: no tile (never a row of zeros); nothing decided: no win-rate tile', async () => {
    renderHome(['calc.use'], fixture(calcStats, { ...COUNTS_ONLY, total: 0, openCount: 0, waitingCount: 0, wonCount: 0, lostCount: 0, decidedCount: 0, winRateBp: null }));
    await screen.findByRole('heading', { level: 1 }, { timeout: 15000 }).catch(() => null);
    await new Promise((r) => setTimeout(r, 300));
    expect(document.querySelector('[data-calc-tiles]')).toBeNull();
    cleanup();
    renderHome(['calc.use'], fixture(calcStats, { ...COUNTS_ONLY, wonCount: 0, lostCount: 0, decidedCount: 0, winRateBp: null }));
    await waitTiles();
    expect(tile('calcWinRate')).toBeNull();
    expect(tile('calcOpen')).not.toBeNull();
  });

  it('a failed read leaves the tiles out and nothing else breaks', async () => {
    renderHome(['calc.use'], failure(calcStats, 500, 'internal'));
    await screen.findByRole('heading', { level: 1 }, { timeout: 15000 }).catch(() => null);
    await new Promise((r) => setTimeout(r, 300));
    expect(document.querySelector('[data-calc-tiles]')).toBeNull();
  });

  it('Arabic: the words are Arabic and the page is right to left', async () => {
    await setLanguage('ar', document, '');
    renderHome(['calc.use'], fixture(calcStats, COUNTS_ONLY));
    await waitTiles();
    expect(document.documentElement.dir).toBe('rtl');
    expect(tile('calcOpen')!.textContent).toContain('حسابات قيد الإنجاز');
    expect(tile('calcWaiting')!.textContent).toContain('عروض أثمان بانتظار الرد');
    expect(tile('calcWinRate')!.textContent).toContain('نسبة عروض الأثمان المقبولة');
    expect(tile('calcWinRate')!.textContent).not.toMatch(/gagnés|décidés|mois/);
  });
});
