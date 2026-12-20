// F11: each Home tile gives its full name on hover, and the existing "talk to Mosaid IA" mic is on Home only for
// who may use it (owner, server and company switch on).
import { mePermissions } from '@erp/contract';
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import { createQueryClient } from '../../api/query';
import { fixture, fixtureTransport } from '../../api/transport';
import { SessionGate } from '../../auth/SessionGate';
import '../../i18n';
import { VENTES } from '../../apps/registry';
import { VoiceChatProvider } from '../../voice-chat/context';
import { voiceChatStatus, type VoiceChatStatus } from '../../voice-chat/ops';
import { PermissionsProvider, ShellConfigProvider } from '../context';
import { HomeGrid } from '../HomeGrid';

const ON: VoiceChatStatus = { available: true, on: true, isOwner: true, monthSecondsLeft: 3600, daySecondsLeft: 1200, busy: false, budgetBlocked: false };
const SESSION = { 'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir Démo' } } };

afterEach(cleanup);

function renderHome(status: VoiceChatStatus) {
  const transport = fixtureTransport([fixture(mePermissions, ['sales.view']), fixture(voiceChatStatus, status)], SESSION);
  const element = (
    <VoiceChatProvider>
      <PermissionsProvider>
        <ShellConfigProvider apps={[VENTES]}>
          <HomeGrid />
        </ShellConfigProvider>
      </PermissionsProvider>
    </VoiceChatProvider>
  );
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <RouterProvider router={createMemoryRouter([{ path: '*', element }], { initialEntries: ['/apps'] })} />
    </SessionGate>,
  );
  return transport;
}

describe('Home help (F11)', () => {
  it('gives the tile name as a tooltip and offers the voice assistant to the owner', async () => {
    renderHome(ON);
    expect(await screen.findByRole('button', { name: 'Parler à Mosaid IA' })).toBeInTheDocument();
    const tile = document.querySelector('a.o-app')!;
    expect(tile.getAttribute('title')).toBeTruthy();
    expect(tile.getAttribute('title')).toBe(tile.querySelector('.o-app__caption')!.textContent);
  });

  it('shows no mic to someone who may not use it', async () => {
    const transport = renderHome({ ...ON, isOwner: false });
    await waitFor(() => expect(transport.calls.some((c) => c.name === voiceChatStatus.name)).toBe(true));
    await waitFor(() => expect(document.querySelector('a.o-app')).not.toBeNull());
    await act(async () => {});
    expect(document.querySelector('.o-home__talk')).toBeNull();
  });
});
