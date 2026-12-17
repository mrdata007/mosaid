import { mePermissions } from '@erp/contract';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, expect, it, vi } from 'vitest';
import { createQueryClient } from '../../api/query';
import { fixture, fixtureTransport } from '../../api/transport';
import AgentPanel from '../../assistant/AgentPanel';
import { SessionGate } from '../../auth/SessionGate';
import { PermissionsProvider } from '../../shell/context';

afterEach(() => { vi.unstubAllGlobals(); });

it.each([
  [402, 'AI_CREDITS_EXHAUSTED', 1],
  [403, 'AI_CREDITS_EXHAUSTED', 0],
  [402, 'voice_budget_reached', 0],
  [403, 'ai_budget_exceeded', 0],
] as const)('streamed responses only open credit recovery for the exact refusal (%i, %s)', async (status, code, opens) => {
  const transport = fixtureTransport([fixture(mePermissions, ['sales.view'])], {
    'GET /v1/web/session': { status: 200, body: { state: 'signed_in', displayName: 'TEST' } },
  });
  const send = vi.fn().mockResolvedValue(new Response(JSON.stringify({ code }), { status }));
  vi.stubGlobal('fetch', send);
  const open = vi.fn();
  const refresh = vi.fn();
  render(
    <SessionGate transport={transport} queryClient={createQueryClient()}>
      <MemoryRouter initialEntries={['/a/ventes/devis']}>
        <PermissionsProvider>
          <AgentPanel threads={[]} onBack={vi.fn()} onLink={vi.fn()} onCreditsExhausted={open} onRefreshCredits={refresh} />
        </PermissionsProvider>
      </MemoryRouter>
    </SessionGate>,
  );
  fireEvent.change(await screen.findByTestId('agent-message'), { target: { value: 'Afficher mes devis' } });
  fireEvent.click(screen.getByTestId('agent-send'));
  await waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
  expect(send).toHaveBeenCalledTimes(1);
  expect(open).toHaveBeenCalledTimes(opens);
  expect(screen.queryByText(code)).toBeNull();
});
