import { mePermissions } from '@erp/contract';
import { QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { createClient } from '../client';
import { ApiProvider, createQueryClient, opKey, useLazyOp } from '../query';
import { fixtureTransport } from '../transport';
import { DEMO_PERMISSIONS, demoFixtures } from '../../apps/fixtures';

function setup() {
  const client = createClient(fixtureTransport(demoFixtures()));
  const queryClient = createQueryClient();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>
      <ApiProvider client={client}>{children}</ApiProvider>
    </QueryClientProvider>
  );
  return { queryClient, wrapper };
}

describe('useLazyOp (op definition loaded on first use)', () => {
  it('loads the op, then answers under the same key as useOp', async () => {
    const { wrapper, queryClient } = setup();
    const load = vi.fn(() => Promise.resolve(mePermissions));
    const { result } = renderHook(() => useLazyOp<typeof mePermissions>('me.permissions', load, {}), { wrapper });
    await waitFor(() => expect(result.current.isSuccess).toBe(true));
    expect(result.current.data).toEqual(DEMO_PERMISSIONS);
    expect(queryClient.getQueryData(opKey(mePermissions, {}))).toEqual(DEMO_PERMISSIONS);
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('refuses a loaded op of another name (the key would lie)', async () => {
    const { wrapper } = setup();
    const { result } = renderHook(() => useLazyOp<typeof mePermissions>('activities.my_summary', () => Promise.resolve(mePermissions), {}), { wrapper });
    await waitFor(() => expect(result.current.isError).toBe(true), { timeout: 10_000 });
    expect(String(result.current.error)).toMatch(/expected activities\.my_summary/);
  });
});
