// FW2 (UX audit 2026-12-01, MOS-UX-010): the Accueil cash answer is the banks + the cash boxes ("Trésorerie"), with the
// detail visible: the bank's statement balance and its date, the cash boxes. Before, the tile showed the cash boxes alone
// (200 DH) while the bank held 150 000 DH. Only existing modules and the fixtures are imported (it fails on main).
import { accountingDashboard, mePermissions } from '@erp/contract';
import { cleanup, render, screen, within } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import { setLanguage } from '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider } from '../../../shell/context';
import { companyServer } from '../../fixtures';
import { APPS } from '../../registry';
import { invoicesAggregateFixture } from '../../ventes/factures.fixtures';
import { ordersAggregateFixture } from '../../ventes/commandes.fixtures';
import { accueilServer, OWNER } from '../fixtures';
import { resetAccueilSeen } from '../logic';
import { todayIso } from '../../pointage/logic';

function renderHome(cash: { cashCentimes: number; bankCentimes: number | null; bankAsOf: string | null }) {
  const dashboard = { sales: null, bills: null, cash };
  const transport = fixtureTransport(
    [fixture(accountingDashboard, dashboard), fixture(accountingDashboard, dashboard), ordersAggregateFixture([]), invoicesAggregateFixture(() => []), fixture(mePermissions, OWNER), ...companyServer({ isOwner: false }), ...accueilServer(OWNER, { today: todayIso() })],
    { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } } },
  );
  const router = createMemoryRouter(appRoutes(), { initialEntries: ['/a/accueil/accueil'] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider apps={APPS} views={{}}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
}

const tile = async () => {
  await screen.findByRole('list', { name: /Chiffres du jour|أرقام اليوم/ });
  return document.querySelector('[data-tile="cash"]') as HTMLElement;
};

beforeEach(() => {
  localStorage.clear();
  resetAccueilSeen();
});
afterEach(async () => {
  cleanup();
  await setLanguage('fr');
});

describe('FW2 MOS-UX-010: Trésorerie = banks + cash boxes', () => {
  it('the audit case: 150 000 DH in the bank, 200 DH in the cash box -> 150 200 DH, both shown', async () => {
    renderHome({ cashCentimes: 20_000, bankCentimes: 15_000_000, bankAsOf: '2026-11-26' });
    const t = await tile();
    expect(within(t).getByText('Trésorerie')).toBeInTheDocument();
    expect(t).toHaveTextContent(/150\s200,00/);
    expect(t.querySelector('[data-line="bankAsOf"]')).toHaveTextContent('Relevé du 26/11/2026');
    const bank = t.querySelector('[data-line="bank"]') as HTMLElement;
    expect(bank).toHaveTextContent('Banque');
    expect(bank).toHaveTextContent(/150\s000,00/);
    const box = t.querySelector('[data-line="cashRegisters"]') as HTMLElement;
    expect(box).toHaveTextContent('Caisse');
    expect(box).toHaveTextContent(/200,00/);
    expect(screen.queryByText('Solde des caisses')).toBeNull();
  });

  it('no bank balance entered yet: said, never a zero; the figure is the cash boxes', async () => {
    renderHome({ cashCentimes: 20_000, bankCentimes: null, bankAsOf: null });
    const t = await tile();
    expect(t.querySelector('[data-line="bankMissing"]')).toHaveTextContent('Solde bancaire à renseigner');
    expect(t.querySelector('[data-line="bank"]')).toBeNull();
    expect(t.querySelector('[data-line="cashRegisters"]')).toHaveTextContent(/200,00/);
  });

  it('in Arabic too', async () => {
    await setLanguage('ar');
    renderHome({ cashCentimes: 20_000, bankCentimes: 15_000_000, bankAsOf: '2026-11-26' });
    const t = await tile();
    expect(within(t).getByText('الخزينة')).toBeInTheDocument();
    expect(t.querySelector('[data-line="bankAsOf"]')).toHaveTextContent('كشف الحساب بتاريخ 26/11/2026');
    expect(t.querySelector('[data-line="bank"]')).toHaveTextContent('البنك');
  });
});
