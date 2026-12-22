// TanStack Query on top of callOp: query key = [op name, input]. 4xx answers are never retried
// (asking again will not change them); offline and 5xx are retried twice; a dropped request that callOp
// already asked twice (detail 'retried') is not asked again here.
import { isPlanReadOp, type OpDef, type OpInput, type OpOutput } from '@erp/contract';
import { keepPreviousData, QueryClient, useMutation, useQuery, type Query, type UseMutationResult, type UseQueryResult } from '@tanstack/react-query';
import { createContext, createElement, useContext, type ReactNode } from 'react';
import { badDateIn } from '../lib/bad-date';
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

/** The client of a page (shell/ActionPage.tsx): it writes nothing while a date box of the page holds a mistyped date. */
export function pageClient(client: ApiClient): ApiClient {
  return {
    ...client,
    callOp: async (op, input, signal) => {
      if (!isPlanReadOp(op.name) && badDateIn(document, 'page')) throw new ApiFailure(0, 'invalid_input');
      return client.callOp(op, input, signal);
    },
  };
}

export function opKey<T extends OpDef>(op: T, input: OpInput<T>): readonly [string, OpInput<T>] {
  return [op.name, input] as const;
}

export function shouldRetry(failureCount: number, error: unknown): boolean {
  if (error instanceof ApiFailure && error.detail === 'cancelled') return false;
  // callOp already asked this read a second time after a dropped request (client.ts RETRIED): show the failure now
  if (error instanceof ApiFailure && error.detail === 'retried') return false;
  if (error instanceof ApiFailure && error.status >= 400 && error.status < 500) return false;
  if (error instanceof ApiFailure && (error.code === 'bad_answer' || error.code === 'invalid_input')) return false;
  return failureCount < 2;
}

/**
 * GA-04 (W3-C): lookups that do not change while a person works, kept fresh this long (ms): a screen of 20 lines
 * asks vat.rates / units.list once, not once per line (each line mounting its pickers used to refetch them).
 * A write that changes one of them still refreshes it (refreshAfterWrite 'all', or a scope naming it).
 */
export const LOOKUP_STALE_MS: Readonly<Record<string, number>> = Object.freeze({
  'me.company': 10 * 60_000,
  'vat.rates': 30 * 60_000,
  'units.list': 30 * 60_000,
  'items.packaging': 10 * 60_000,
  'items.names': 10 * 60_000,
  'items.pick': 60_000,
  // W5-3d: overdue / bounced status does not change while editing a quote/order; payment writes use 'all' scope.
  'customers.late_status': 5 * 60_000,
});

export function createQueryClient(): QueryClient {
  const client = new QueryClient({ defaultOptions: { queries: { retry: shouldRetry }, mutations: { retry: false } } });
  for (const [name, staleTime] of Object.entries(LOOKUP_STALE_MS)) client.setQueryDefaults([name], { staleTime });
  return client;
}

/**
 * Reads a sales or purchase document's write (create, update, confirm, cancel, send ...) never changes: the shell
 * (plan, me, notices) and the catalogue lookups. An op name, or a prefix ending with '.'.
 */
export const DOCUMENT_WRITE_KEEPS: readonly string[] = Object.freeze([
  'plan.',
  'me.',
  'notices.',
  'voice_chat.status',
  'text_chat.status',
  'vat.rates',
  'units.list',
  'locations.list',
  'items.list',
  'items.pick',
  'items.names',
  'items.packaging',
  'items.find_by_code',
  'customers.late_status',
]);

/**
 * What a write refreshes (GA-04): 'all' = every query (the safe default); 'document' = all but DOCUMENT_WRITE_KEEPS
 * (a quote, order, invoice or purchase order: its own reads, lists, counters, chatter and checks still refresh);
 * { only } = the queries of these op names / prefixes (e.g. a price list rule: the price list reads).
 */
export type RefreshScope = 'all' | 'document' | { only: readonly string[] };

const opName = (q: Query): string => (typeof q.queryKey[0] === 'string' ? q.queryKey[0] : '');
const named = (list: readonly string[], name: string) => list.some((x) => (x.endsWith('.') ? name.startsWith(x) : name === x));

/** Which cached queries a write with this scope refreshes (exported for the tests). */
export function refreshes(scope: RefreshScope, name: string): boolean {
  if (scope === 'all') return true;
  if (scope === 'document') return !named(DOCUMENT_WRITE_KEEPS, name);
  return named(scope.only, name);
}

/** After a write: mark the queries of the scope stale; the ones on screen are asked again (others when next shown). */
export function refreshAfterWrite(client: QueryClient, scope: RefreshScope = 'all'): Promise<void> {
  if (scope === 'all') return client.invalidateQueries();
  return client.invalidateQueries({ predicate: (q) => refreshes(scope, opName(q)) });
}

/** keepPrevious: while the next page / filter loads, the current rows stay on screen (no flash). */
export function useOp<T extends OpDef>(op: T, input: OpInput<T>, options: { enabled?: boolean; keepPrevious?: boolean; retry?: false } = {}): UseQueryResult<OpOutput<T>, ApiFailure> {
  const client = useApiClient();
  return useQuery<OpOutput<T>, ApiFailure>({
    queryKey: opKey(op, input),
    queryFn: ({ signal }) => client.callOp(op, input, signal),
    enabled: options.enabled ?? true,
    ...(options.retry === false ? { retry: false } : {}),
    ...(options.keepPrevious ? { placeholderData: keepPreviousData } : {}),
  });
}

/**
 * useOp for an op whose definition loads on first use (`load`: a dynamic import), so a shell widget's op module
 * stays out of the first load (bundle budget, W10b-8). Same query key as useOp (the op's name), so caches and
 * invalidations are shared; a loaded op of another name is refused.
 */
export function useLazyOp<T extends OpDef>(name: string, load: () => Promise<T>, input: OpInput<T>, options: { enabled?: boolean; retry?: false } = {}): UseQueryResult<OpOutput<T>, ApiFailure> {
  const client = useApiClient();
  return useQuery<OpOutput<T>, ApiFailure>({
    queryKey: [name, input] as const,
    queryFn: async ({ signal }) => {
      const op = await load();
      if (op.name !== name) throw new Error(`useLazyOp: loaded ${op.name}, expected ${name}`);
      return client.callOp(op, input, signal);
    },
    enabled: options.enabled ?? true,
    ...(options.retry === false ? { retry: false } : {}),
  });
}

export function useOpMutation<T extends OpDef>(op: T): UseMutationResult<OpOutput<T>, ApiFailure, OpInput<T>> {
  const client = useApiClient();
  return useMutation<OpOutput<T>, ApiFailure, OpInput<T>>({ mutationFn: (input) => client.callOp(op, input) });
}
