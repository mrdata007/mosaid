import { mePermissions } from '@erp/contract';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../api/query';
import { fixture, fixtureTransport } from '../../api/transport';
import { VENTES, type AppDef } from '../../apps/registry';
import { SessionGate } from '../../auth/SessionGate';
import { appRoutes } from '../../router';
import { ShellConfigProvider } from '../context';

function renderHome(app: AppDef) {
  const transport = fixtureTransport([fixture(mePermissions, ['sales.view'])], { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } } });
  const router = createMemoryRouter(appRoutes(), { initialEntries: ['/'] });
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <ShellConfigProvider apps={[app]}>
        <RouterProvider router={router} />
      </ShellConfigProvider>
    </SessionGate>,
  );
  return { user: userEvent.setup(), router };
}

describe('home tile prefetch (apps load on demand)', () => {
  it('pointer over or focus on a tile loads the app screens once; opening it reuses that load', async () => {
    const loadScreens = vi.fn(() => Promise.resolve({}));
    const { user, router } = renderHome({ ...VENTES, id: 'ventes-prefetch', loadScreens });
    const tile = await screen.findByRole('link', { name: 'Ventes' });
    expect(loadScreens).not.toHaveBeenCalled();
    await user.hover(tile);
    expect(loadScreens).toHaveBeenCalledTimes(1);
    tile.focus();
    await user.hover(tile);
    await user.click(tile);
    expect(router.state.location.pathname).toMatch(/^\/a\/ventes-prefetch\//);
    expect(loadScreens).toHaveBeenCalledTimes(1);
  });

  it('a failed prefetch is not kept: opening the app loads again', async () => {
    const loadScreens = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValue({});
    const { user } = renderHome({ ...VENTES, id: 'ventes-retry', loadScreens });
    const tile = await screen.findByRole('link', { name: 'Ventes' });
    await user.hover(tile);
    await Promise.resolve();
    await user.click(tile);
    expect(loadScreens).toHaveBeenCalledTimes(2);
  });
});
