// W2-E PACK-01: with the Construction Pack off, Accueil draws no "Chantiers en cours" tile and never asks its count
// (chantiers.list); with the pack on the tile is there as before.
import { mePermissions, chantiersList } from '@erp/contract';
import { render, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';
import { createQueryClient } from '../../../api/query';
import { fixture, fixtureTransport } from '../../../api/transport';
import { SessionGate } from '../../../auth/SessionGate';
import '../../../i18n';
import { appRoutes } from '../../../router';
import { ShellConfigProvider } from '../../../shell/context';
import { ordersAggregateFixture } from '../../ventes/commandes.fixtures';
import { companyServer } from '../../fixtures';
import { APPS } from '../../registry';
import { accueilServer, OWNER } from '../fixtures';
import { resetAccueilSeen } from '../logic';

function renderHome(pack: boolean) {
  const transport = fixtureTransport([ordersAggregateFixture([]), fixture(mePermissions, OWNER), ...companyServer({ isOwner: false, constructionPack: pack }), ...accueilServer(OWNER)], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } },
  });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider apps={APPS} views={{}}>
        <RouterProvider router={createMemoryRouter(appRoutes(), { initialEntries: ['/a/accueil/accueil'] })} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { asked: (name: string) => transport.calls.some((c) => c.name === name) };
}

async function tileIds(): Promise<string[]> {
  await waitFor(() => expect(document.querySelector('.o-home__today')).not.toBeNull());
  return [...document.querySelectorAll('.o-homepage [data-tile]')].map((e) => e.getAttribute('data-tile') ?? '');
}

beforeEach(() => {
  localStorage.clear();
  resetAccueilSeen();
});

describe('Accueil and the Construction Pack (PACK-01)', () => {
  it('pack on: the Chantiers en cours tile is drawn', async () => {
    renderHome(true);
    await waitFor(async () => expect(await tileIds()).toContain('sites'), { timeout: 5000 });
  });

  it('pack off: no Chantiers en cours tile, its count is never asked', async () => {
    const { asked } = renderHome(false);
    await waitFor(async () => expect(await tileIds()).toContain('stock'), { timeout: 5000 });
    expect(await tileIds()).not.toContain('sites');
    expect(asked(chantiersList.name)).toBe(false);
  });
});
