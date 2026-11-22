// Pricing plans in the shell (0420 / 0424):
//   - Comptabilité Portefeuille and Remises (instruments.*, bank_deposits.*: Pro ops) are hidden on Atelier,
//     shown on Pro and Marchés, and shown while the tier is unknown
//   - "Données de votre ancienne formule": Home lists the apps of the locked modules with records
//     (plan.legacy); inside such an app the codes are added back so its screens open; not asked on Marchés
import { mePermissions, planLegacy, type OpOutput, type planStatus } from '@erp/contract';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { createClient } from '../../api/client';
import { ApiProvider, createQueryClient } from '../../api/query';
import { fixture, fixtureTransport } from '../../api/transport';
import { COMPTABILITE, visibleMenu, type MenuNode } from '../../apps/registry';
import '../../i18n';
import { PlanContext } from '../../plan/context';
import { LegacyPermissions, PermissionsProvider, usePermissions } from '../context';
import { HomeGrid } from '../HomeGrid';

type Plan = OpOutput<typeof planStatus>;
const plan = (tier?: Plan['tier']): Plan => ({ state: 'active', access: 'full', daysLeft: null, trialEndsOn: null, isOwner: true, ...(tier ? { tier } : {}) });

const actionsOf = (nodes: MenuNode[]): string[] => nodes.flatMap((n) => [...(n.action ? [n.action] : []), ...actionsOf(n.children ?? [])]);

function Probe() {
  const granted = usePermissions();
  const menu = actionsOf(visibleMenu(COMPTABILITE, granted));
  return (
    <div>
      <p data-testid="menu">{menu.join(' ')}</p>
      <p data-testid="codes">{[...granted].sort().join(' ')}</p>
    </div>
  );
}

function setup(tier: Plan['tier'] | undefined, codes: string[], legacy: OpOutput<typeof planLegacy>, at = '/') {
  const transport = fixtureTransport([fixture(mePermissions, codes), fixture(planLegacy, legacy)]);
  const router = createMemoryRouter(
    [
      {
        path: '*',
        element: (
          <PermissionsProvider>
            <LegacyPermissions>
              <HomeGrid />
              <Probe />
            </LegacyPermissions>
          </PermissionsProvider>
        ),
      },
    ],
    { initialEntries: [at] },
  );
  render(
    <QueryClientProvider client={createQueryClient()}>
      <ApiProvider client={createClient(transport)}>
        <PlanContext.Provider value={plan(tier)}>
          <RouterProvider router={router} />
        </PlanContext.Provider>
      </ApiProvider>
    </QueryClientProvider>,
  );
  return { calls: (n: string) => transport.calls.filter((c) => c.name === n) };
}

afterEach(cleanup);

describe('Portefeuille and Remises follow the plan', () => {
  it('hidden on atelier; Paiements stays', async () => {
    setup('atelier', ['payments.view'], []);
    const menu = await screen.findByTestId('menu');
    expect(menu.textContent!.split(' ')).toContain('paiements');
    expect(menu.textContent!.split(' ')).not.toContain('portefeuille');
    expect(menu.textContent!.split(' ')).not.toContain('remises');
  });

  it.each(['pro', 'marches', undefined] as const)('shown on %s', async (tier) => {
    setup(tier, ['payments.view'], []);
    const menu = (await screen.findByTestId('menu')).textContent!.split(' ');
    expect(menu).toEqual(expect.arrayContaining(['paiements', 'portefeuille', 'remises']));
  });
});

describe('Données de votre ancienne formule', () => {
  const LEGACY = [{ module: 'marches' as const, codes: ['tenders.view', 'tenders.manage'] }];

  it('atelier with old tenders: Home shows the Marchés tile under the heading; the codes stay out of the menus elsewhere', async () => {
    setup('atelier', ['sales.view'], LEGACY);
    expect(await screen.findByRole('heading', { name: 'Données de votre ancienne formule' })).toBeTruthy();
    const link = screen.getByRole('link', { name: 'Marchés publics' });
    expect(link.getAttribute('href')).toMatch(/^\/a\/marches\//);
    expect(screen.getByTestId('codes').textContent).not.toContain('tenders.view');
  });

  it("inside the Marchés app's route the codes are added back", async () => {
    setup('atelier', ['sales.view'], LEGACY, '/a/marches/appels');
    await waitFor(() => expect(screen.getByTestId('codes').textContent).toContain('tenders.view'));
  });

  it('marches: plan.legacy is not asked and no heading is drawn', async () => {
    const { calls } = setup('marches', ['sales.view', 'tenders.view'], LEGACY);
    await screen.findByTestId('menu');
    expect(calls('plan.legacy')).toHaveLength(0);
    expect(screen.queryByRole('heading', { name: 'Données de votre ancienne formule' })).toBeNull();
  });
});
