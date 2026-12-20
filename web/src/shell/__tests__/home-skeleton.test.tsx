// F9: Home shows a grid-shaped placeholder while the plan, the rights or the old-plan apps are loading.
import { mePermissions } from '@erp/contract';
import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import { createMemoryRouter, RouterProvider, type RouteObject } from 'react-router';
import { createClient } from '../../api/client';
import { ApiProvider, createQueryClient } from '../../api/query';
import { fixture, fixtureTransport, type Transport } from '../../api/transport';
import '../../i18n';
import { COMPTABILITE } from '../../apps/registry';
import { PlanContext } from '../../plan/context';
import { LegacyPermissions, PermissionsProvider, ShellConfigProvider } from '../context';
import { HomeGrid } from '../HomeGrid';
import { Shell } from '../Shell';

/** The named read never answers; every other one comes from the fixtures. */
function hanging(name: string): Transport {
  const inner = fixtureTransport([fixture(mePermissions, [])]);
  return { ...inner, post: (path, ...rest) => (path.endsWith(`/${name}`) ? new Promise(() => undefined) : inner.post(path, ...rest)) };
}

function show(transport: Transport, routes: RouteObject[], at: string) {
  render(
    <QueryClientProvider client={createQueryClient()}>
      <ApiProvider client={createClient(transport)}>
        <RouterProvider router={createMemoryRouter(routes, { initialEntries: [at] })} />
      </ApiProvider>
    </QueryClientProvider>,
  );
}

const skeleton = () => document.querySelector('.o-home-skeleton');

afterEach(cleanup);

describe('Home loading skeleton', () => {
  it.each(['/', '/apps'])('shows the tile grid on %s while the plan loads', async (at) => {
    show(hanging('plan.status'), [{ path: '*', element: <Shell /> }], at);
    await waitFor(() => expect(skeleton()).toBeTruthy());
    expect(skeleton()!.getAttribute('aria-busy')).toBe('true');
  });

  it('other addresses keep the plain loading lines', async () => {
    show(hanging('plan.status'), [{ path: '*', element: <Shell /> }], '/profil');
    await waitFor(() => expect(document.querySelector('.o-state--loading')).toBeTruthy());
    expect(skeleton()).toBeNull();
  });

  it('does not say "nothing to open" before the old-plan apps are read', async () => {
    const element = (
      <PlanContext.Provider value={{ state: 'active', access: 'full', daysLeft: null, trialEndsOn: null, isOwner: false, tier: 'atelier' }}>
        <PermissionsProvider>
          <LegacyPermissions>
            <ShellConfigProvider apps={[COMPTABILITE]}>
              <HomeGrid />
            </ShellConfigProvider>
          </LegacyPermissions>
        </PermissionsProvider>
      </PlanContext.Provider>
    );
    show(hanging('plan.legacy'), [{ path: '*', element }], '/apps');
    await waitFor(() => expect(skeleton()).toBeTruthy());
    expect(document.querySelector('.o-home-none')).toBeNull();
  });
});
