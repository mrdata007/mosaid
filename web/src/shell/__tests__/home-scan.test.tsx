// F1: Home uses the touch density and offers the stock scanner only to who may open the stock screen, on a
// device with a camera.
import { mePermissions } from '@erp/contract';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { createQueryClient } from '../../api/query';
import { fixture, fixtureTransport } from '../../api/transport';
import { SessionGate } from '../../auth/SessionGate';
import '../../i18n';
import type { PermissionCode } from '../../apps/permissions';
import { INVENTAIRE } from '../../apps/inventaire/app';
import { VENTES } from '../../apps/registry';
import { PermissionsProvider, ShellConfigProvider } from '../context';
import { HomeGrid } from '../HomeGrid';

const SESSION = { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } } };
const SCAN = 'Scanner un code-barres avec la caméra';

afterEach(() => {
  cleanup();
  Reflect.deleteProperty(navigator, 'mediaDevices');
});

function camera() {
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: async () => undefined, enumerateDevices: async () => [{ kind: 'videoinput' }] },
  });
}

async function renderHome(codes: PermissionCode[]) {
  const transport = fixtureTransport([fixture(mePermissions, codes)], SESSION);
  const element = (
    <PermissionsProvider>
      <ShellConfigProvider apps={[VENTES, INVENTAIRE]}>
        <HomeGrid />
      </ShellConfigProvider>
    </PermissionsProvider>
  );
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <RouterProvider router={createMemoryRouter([{ path: '*', element }], { initialEntries: ['/apps'] })} />
    </SessionGate>,
  );
  await waitFor(() => expect(document.querySelector('a.o-app')).not.toBeNull());
  await act(async () => {});
}

describe('Home camera shortcut (F1)', () => {
  it('offers the scanner to someone who may see stock, on a touch-density Home', async () => {
    camera();
    await renderHome(['sales.view', 'stock.view_movements']);
    expect(await screen.findByRole('button', { name: SCAN }, { timeout: 5000 })).toBeInTheDocument();
    expect(document.querySelector('.o-home')!.getAttribute('data-density')).toBe('touch');
  });

  it('shows none without the stock right', async () => {
    camera();
    await renderHome(['sales.view']);
    expect(screen.queryByRole('button', { name: SCAN })).toBeNull();
  });

  it('shows nothing on a device without a camera', async () => {
    await renderHome(['sales.view', 'stock.view_movements']);
    expect(document.querySelector('.o-home__scan')).toBeNull();
  });
});
