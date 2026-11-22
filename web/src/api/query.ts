// TanStack Query on top of callOp: query key = [op name, input]. 4xx answers are never retried
// (asking again will not change them); offline and 5xx are retried twice.
import type { OpDef, OpInput, OpOutput } from '@erp/contract';
import { hashKey, keepPreviousData, QueryCache, QueryClient, useMutation, useQuery, type UseMutationResult, type UseQueryResult } from '@tanstack/react-query';
import { createContext, createElement, useContext, type ReactNode } from 'react';
import type { ApiClient } from './client';
import { ApiFailure } from './errors';

const ClientContext = createContext<ApiClient | null>(null);

export function ApiProvider({ client, children }: { client: ApiClient; children: ReactNode }) {
  return createElement(ClientContext.Provider, { value: client }, children);
}

export function useApiClient(): ApiClient {
  const client = useContext(ClientContext);
  if (!client) throw new Error('useApiClient outside <ApiProvider>');
  return client;
}

export function opKey<T extends OpDef>(op: T, input: OpInput<T>): readonly [string, OpInput<T>] {
  return [op.name, input] as const;
}

export function shouldRetry(failureCount: number, error: unknown): boolean {
  if (error instanceof ApiFailure && error.status >= 400 && error.status < 500) return false;
  if (error instanceof ApiFailure && (error.code === 'bad_answer' || error.code === 'invalid_input')) return false;
  return failureCount < 2;
}

// A transient failure after a refusal cannot authorize the last successful response.
const refusedQueries = new WeakSet<object>();
export function queryAccessRefused(client: QueryClient, key: readonly unknown[]) {
  const query = client.getQueryCache().get(hashKey(key));
  return !!query && refusedQueries.has(query);
}

export function createQueryClient(): QueryClient {
  return new QueryClient({ queryCache: new QueryCache({
    onError(error, query) {
      if (error instanceof ApiFailure && (error.status === 401 || error.status === 403)) refusedQueries.add(query);
    },
    onSuccess(_data, query) { refusedQueries.delete(query); },
  }), defaultOptions: { queries: { retry: shouldRetry }, mutations: { retry: false } } });
}

/** keepPrevious: while the next page / filter loads, the current rows stay on screen (no flash). */
export function useOp<T extends OpDef>(op: T, input: OpInput<T>, options: { enabled?: boolean; keepPrevious?: boolean } = {}): UseQueryResult<OpOutput<T>, ApiFailure> {
  const client = useApiClient();
  return useQuery<OpOutput<T>, ApiFailure>({
    queryKey: opKey(op, input),
    queryFn: () => client.callOp(op, input),
    enabled: options.enabled ?? true,
    ...(options.keepPrevious ? { placeholderData: keepPreviousData } : {}),
  });
}

/**
 * useOp for an op whose definition loads on first use (`load`: a dynamic import), so a shell widget's op module
 * stays out of the first load (bundle budget, W10b-8). Same query key as useOp (the op's name), so caches and
 * invalidations are shared; a loaded op of another name is refused.
 */
export function useLazyOp<T extends OpDef>(name: string, load: () => Promise<T>, input: OpInput<T>): UseQueryResult<OpOutput<T>, ApiFailure> {
  const client = useApiClient();
  return useQuery<OpOutput<T>, ApiFailure>({
    queryKey: [name, input] as const,
    queryFn: async () => {
      const op = await load();
      if (op.name !== name) throw new Error(`useLazyOp: loaded ${op.name}, expected ${name}`);
      return client.callOp(op, input);
    },
  });
}

export function useOpMutation<T extends OpDef>(op: T): UseMutationResult<OpOutput<T>, ApiFailure, OpInput<T>> {
  const client = useApiClient();
  return useMutation<OpOutput<T>, ApiFailure, OpInput<T>>({ mutationFn: (input) => client.callOp(op, input) });
}
