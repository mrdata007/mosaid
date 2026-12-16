import { mePermissions } from '@erp/contract';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../api/query';
import { fixture, fixtureTransport } from '../../api/transport';
import { SessionGate } from '../../auth/SessionGate';
import { PermissionsProvider } from '../../shell/context';
import AgentPanel from '../AgentPanel';

afterEach(() => { vi.unstubAllGlobals(); });

it.each([true, false])('links to reconciliation only with bank access (%s)', async allowed => {
  const transport = fixtureTransport([fixture(mePermissions, allowed ? ['bank.view'] : [])], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'Samir' } },
  });
  const event = { threadId: crypto.randomUUID(), state: 'blocked', code: 'bank_handoff' };
  const response = new Response('event: result\ndata: ' + JSON.stringify(event) + '\n\n',
    { headers: { 'Content-Type': 'text/event-stream' } });
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response));
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <MemoryRouter>
        <PermissionsProvider><AgentPanel threads={[]} onBack={vi.fn()} onLink={vi.fn()} /></PermissionsProvider>
      </MemoryRouter>
    </SessionGate>,
  );
  fireEvent.change(await screen.findByTestId('agent-message'), { target: { value: 'Rapproche la ligne bancaire 2' } });
  fireEvent.click(screen.getByTestId('agent-send'));
  await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Aucun rapprochement effectué'));
  if (allowed) expect(await screen.findByRole('link')).toHaveAttribute('href', '/a/comptabilite/rapprocher');
  else expect(screen.queryByRole('link')).toBeNull();
});
