import { mePermissions } from '@erp/contract';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../api/query';
import { fixture, fixtureTransport } from '../../api/transport';
import { SessionGate } from '../../auth/SessionGate';
import { PermissionsProvider } from '../../shell/context';
import AgentPanel from '../AgentPanel';

const item = '00000000-0000-4000-8000-000000000001';
afterEach(() => { vi.unstubAllGlobals(); });

it.each([
  ['?item=' + item + '&q=PRIVATE', item],
  ['?item=PRIVATE', undefined],
  ['?item=' + item + '&item=' + item, undefined],
  ['/' + item, undefined],
])('sends only a single selected document ID (%#)', async (suffix, expected) => {
  const transport = fixtureTransport([fixture(mePermissions, ['inbox.view'])], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
  });
  const send = vi.fn().mockResolvedValue(new Response('', { status: 400 }));
  vi.stubGlobal('fetch', send);
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <MemoryRouter initialEntries={['/a/inbox/boite' + suffix]}>
        <PermissionsProvider><AgentPanel threads={[]} onBack={vi.fn()} onLink={vi.fn()} /></PermissionsProvider>
      </MemoryRouter>
    </SessionGate>,
  );
  fireEvent.change(await screen.findByTestId('agent-message'), { target: { value: 'Prépare un brouillon de facture fournisseur depuis ce document' } });
  fireEvent.click(screen.getByTestId('agent-send'));
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  const body = send.mock.calls[0]![1].body;
  expect(body).not.toContain('PRIVATE');
  expect(JSON.parse(body).page).toEqual({ app: 'inbox', action: 'boite', recordId: expected });
});
