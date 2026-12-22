import { devicesRevoke, mePermissions } from '@erp/contract';
import { QueryClientProvider } from '@tanstack/react-query';
import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createClient } from '../client';
import { ApiFailure } from '../errors';
import { ApiProvider, createQueryClient, opKey, pageClient, shouldRetry, useOp, useOpMutation } from '../query';
import { failure, fixture, fixtureTransport, type FixtureEntry } from '../transport';
import { DEMO_PERMISSIONS, demoFixtures } from '../../apps/fixtures';

const DEVICE = '00000000-0000-4000-8000-000000000003';

function setup(entries: FixtureEntry[], hooks = {}) {
  const transport = fixtureTransport(entries);
  const client = createClient(transport, hooks);
  const queryClient = createQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <ApiProvider client={client}>{children}</ApiProvider>
    </QueryClientProvider>
  );
  return { transport, queryClient, wrapper };
}

describe('useOp', () => {
  it('loads with key [op.name, input]', async () => {
    const { wrapper, queryClient } = setup(demoFixtures());
    const { result } = renderHook(() => useOp(mePermissions, {}), { wrapper });
    expect(result.current.isPending).toBe(true);
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual(DEMO_PERMISSIONS);
    expect(queryClient.getQueryData(['me.permissions', {}])).toEqual(DEMO_PERMISSIONS);
    expect(opKey(mePermissions, {})).toEqual(['me.permissions', {}]);
  });

  it('a 4xx is shown at once, not retried', async () => {
    const { wrapper, transport } = setup([failure(mePermissions, 403, 'forbidden_role')]);
    const { result } = renderHook(() => useOp(mePermissions, {}), { wrapper });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error).toBeInstanceOf(ApiFailure);
    expect(result.current.error?.code).toBe('forbidden_role');
    expect(transport.calls).toHaveLength(1);
  });

  it('no_session reaches the session hook', async () => {
    const onSignedOut = vi.fn();
    const { wrapper } = setup([failure(mePermissions, 401, 'no_session')], { onSignedOut });
    const { result } = renderHook(() => useOp(mePermissions, {}), { wrapper });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(onSignedOut).toHaveBeenCalledTimes(1);
  });

  it('enabled: false sends nothing', async () => {
    const { wrapper, transport } = setup(demoFixtures());
    renderHook(() => useOp(mePermissions, {}, { enabled: false }), { wrapper });
    await new Promise((r) => setTimeout(r, 20));
    expect(transport.calls).toHaveLength(0);
  });
});

describe('useOpMutation', () => {
  it('runs the op with the step-up retry', async () => {
    const requestStepUp = vi.fn(async () => true);
    const { wrapper, transport } = setup([failure(devicesRevoke, 401, 'pin_required'), fixture(devicesRevoke, { ok: true })], { requestStepUp });
    const { result } = renderHook(() => useOpMutation(devicesRevoke), { wrapper });
    await act(async () => {
      await expect(result.current.mutateAsync({ deviceId: DEVICE })).resolves.toEqual({ ok: true });
    });
    expect(requestStepUp).toHaveBeenCalledTimes(1);
    expect(transport.calls.map((c) => c.name)).toEqual(['devices.revoke', 'devices.revoke']);
  });
});

// 2026-12-22: a screen that saves without the shared record form or window sent the date that stood in the box before the
// mistyped one. Every screen under /a/:app/:action gets this client (shell/ActionPage.tsx).
describe('pageClient: a mistyped date on the page', () => {
  afterEach(() => {
    document.body.innerHTML = '';
  });
  const onPage = (mark: string | null) => {
    document.body.innerHTML = `<input id="day"${mark ? ` data-bad-date="${mark}"` : ''}>`;
    const transport = fixtureTransport([fixture(devicesRevoke, { ok: true }), ...demoFixtures()]);
    return { transport, client: pageClient(createClient(transport)) };
  };

  it('nothing is written: refused before it is sent, as something to correct, and the cursor goes to the box', async () => {
    const { client, transport } = onPage('page');
    await expect(client.callOp(devicesRevoke, { deviceId: DEVICE })).rejects.toMatchObject({ code: 'invalid_input' });
    expect(transport.calls).toHaveLength(0);
    expect(document.getElementById('day')).toHaveFocus();
  });

  it('reading goes on', async () => {
    const { client } = onPage('page');
    await expect(client.callOp(mePermissions, {})).resolves.toEqual(DEMO_PERMISSIONS);
  });

  it.each([null, 'form'])('writing goes on when the box is fine or belongs to a form that looks itself (%s)', async (mark) => {
    const { client, transport } = onPage(mark);
    await expect(client.callOp(devicesRevoke, { deviceId: DEVICE })).resolves.toEqual({ ok: true });
    expect(transport.calls).toHaveLength(1);
  });
});

describe('shouldRetry', () => {
  it('never for 4xx or contract breaks; twice for offline and 5xx', () => {
    expect(shouldRetry(0, new ApiFailure(409, 'not_live'))).toBe(false);
    expect(shouldRetry(0, new ApiFailure(429, 'rate_limited'))).toBe(false);
    expect(shouldRetry(0, new ApiFailure(200, 'bad_answer'))).toBe(false);
    expect(shouldRetry(0, new ApiFailure(0, 'network'))).toBe(true);
    expect(shouldRetry(1, new ApiFailure(500, 'internal'))).toBe(true);
    expect(shouldRetry(2, new ApiFailure(0, 'network'))).toBe(false);
  });
});

// R2 catalogue.spec (CI 2026-12-15): callOp's quiet retry stacked under the query's two retries made a read with a
// dropped connection try 6 times with pauses, and its « Réessayer » card came after more than 5 s.
describe('a dropped read: two tries in all, then the error', () => {
  it('shouldRetry stops on a failure callOp already retried', () => {
    expect(shouldRetry(0, new ApiFailure(0, 'network', undefined, 'retried'))).toBe(false);
  });

  it('useOp: the read is sent twice (callOp quiet retry), then the error shows; the query does not ask again', async () => {
    let sent = 0;
    const dropping = {
      post: () => { sent += 1; return Promise.reject(new TypeError('net::ERR_CONNECTION_RESET')); },
      get: () => Promise.reject(new TypeError('net::ERR_CONNECTION_RESET')),
    };
    const client = createClient(dropping, {}, { retryDelayMs: 0 });
    const queryClient = createQueryClient();
    const wrapper = ({ children }: { children: ReactNode }) => (
      <ApiProvider client={client}><QueryClientProvider client={queryClient}>{children}</QueryClientProvider></ApiProvider>
    );
    const started = Date.now();
    const { result } = renderHook(() => useOp(mePermissions, {}), { wrapper });
    await waitFor(() => expect(result.current.isError).toBe(true));
    expect(result.current.error).toMatchObject({ status: 0, code: 'network', detail: 'retried' });
    expect(sent).toBe(2);
    // no query-level backoff (1 s + 2 s) on top
    expect(Date.now() - started).toBeLessThan(900);
  });
});
