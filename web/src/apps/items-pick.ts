// GA-04 (W3-C, Grossiste Atlas swarm): the product picker of the quote, order, invoice and purchase lines asks the
// server for a few items (items.pick, 20 by default) instead of downloading the whole catalogue (items.list:
// 316 KB for 800 products, fetched once per line, 21 times for 20 lines). Typing waits a short pause before asking;
// a closed picker asks nothing. Each hit's packaging (the items.packaging answer) and name are put in the cache,
// so a picked line asks neither again. Saved lines get their names from items.names: ONE call for all the lines
// on screen (the ids asked in the same moment are sent together). Accents and case are the server's (0721).
import { itemsNames, itemsPackaging, itemsPick, type OpOutput } from '@erp/contract';
import { keepPreviousData, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import type { ApiClient } from '../api/client';
import type { ApiFailure } from '../api/errors';
import { LOOKUP_STALE_MS, opKey, useApiClient } from '../api/query';
import type { Many2OneSource, Option } from '../views/form/types';

export type PickHit = OpOutput<typeof itemsPick>[number];

/** Hits asked per search (the list shows them all; typing narrows). */
export const PICK_LIMIT = 20;
/** The pause after the last key before the picker asks (typing "TEST-0799" asks once, not nine times). */
export const PICK_PAUSE_MS = 200;
/**
 * Lead ruling 2026-11-30 (Ali: "the list of products does not appear"): the picker asks from the first click, with
 * nothing typed: items.pick with text '' gives the first PICK_LIMIT active items in the server's order (by name;
 * no "recently used" in the database). One letter asks too and narrows that list (the server's every-word search).
 * Still never the whole catalogue: PICK_LIMIT hits per answer.
 */

/** The value, once it has not changed for `ms`. */
export function usePaused<T>(value: T, ms: number): T {
  const [kept, setKept] = useState(value);
  useEffect(() => {
    if (Object.is(value, kept)) return;
    const timer = setTimeout(() => setKept(value), ms);
    return () => clearTimeout(timer);
  }, [value, kept, ms]);
  return kept;
}

/** The cache key of one item's name (items.names answers several ids; each name is kept on its own). */
export const nameKey = (id: string) => [itemsNames.name, id] as const;

/** What a pick answer teaches the cache: each hit's packaging (not overwriting a fresher one) and its name. */
export function rememberHits(cache: QueryClient, hits: readonly PickHit[]): void {
  for (const h of hits) {
    const key = opKey(itemsPackaging, { itemId: h.id });
    if (cache.getQueryData(key) === undefined) cache.setQueryData(key, h.packaging);
    cache.setQueryData(nameKey(h.id), h.name);
  }
}

/** The picker's hits for the typed text (nothing typed = the first items); nothing is asked while `enabled` is false (the list closed). */
export function useItemPick(text: string, enabled: boolean): { hits: PickHit[]; loading: boolean } {
  const client = useApiClient();
  const cache = useQueryClient();
  const wanted = text.trim().slice(0, 100);
  const typed = usePaused(wanted, PICK_PAUSE_MS);
  const input = { text: typed, limit: PICK_LIMIT };
  const q = useQuery<PickHit[], ApiFailure>({
    queryKey: opKey(itemsPick, input),
    queryFn: async () => {
      const hits = await client.callOp(itemsPick, input);
      rememberHits(cache, hits);
      return hits;
    },
    // asked once the typing pauses (a text left from before is never asked when the list opens)
    enabled: enabled && typed === wanted,
    // Another user may have just added the requested product. Recheck empty searches on reopening.
    staleTime: (query) => query.state.data?.length === 0 ? 0 : (LOOKUP_STALE_MS[itemsPick.name] ?? 0),
    placeholderData: keepPreviousData,
  });
  if (!enabled) return { hits: [], loading: false };
  const waiting = typed !== wanted;
  return { hits: q.data ?? [], loading: waiting || q.isPending || q.isPlaceholderData };
}

/**
 * A product picker over items.pick. `option` makes the choice from a hit (default: id and name); `onHits` sees
 * every answer (e.g. a form remembering the names it showed).
 */
export function itemPickSource(opts: { option?: (hit: PickHit) => Option; onHits?: (hits: readonly PickHit[]) => void } = {}): Many2OneSource {
  const option = opts.option ?? ((h: PickHit) => ({ value: h.id, label: h.name }));
  return {
    useOptions(text, _onCreated, open = true) {
      const { hits, loading } = useItemPick(text, open);
      opts.onHits?.(hits);
      return { options: open ? hits.map(option) : [], loading };
    },
  };
}

// ---- names of saved lines: one items.names call for the ids asked together ---------------------------------

type Waiter = { resolve: (name: string) => void; reject: (e: unknown) => void };
const batches = new WeakMap<ApiClient, Map<string, Waiter[]>>();
/** Most ids per call (the op's limit). */
const NAMES_MAX = 200;

async function send(client: ApiClient, waiting: Map<string, Waiter[]>): Promise<void> {
  const ids = [...waiting.keys()];
  for (let i = 0; i < ids.length; i += NAMES_MAX) {
    const part = ids.slice(i, i + NAMES_MAX);
    try {
      const rows = await client.callOp(itemsNames, { ids: part });
      const byId = new Map(rows.map((r) => [r.id, r.name]));
      // an unknown id answers '' (the cell falls back to the line's description)
      for (const id of part) for (const w of waiting.get(id) ?? []) w.resolve(byId.get(id) ?? '');
    } catch (e) {
      for (const id of part) for (const w of waiting.get(id) ?? []) w.reject(e);
    }
  }
}

/** One item's name; the ids asked within the same moment go in one items.names call. */
export function loadItemName(client: ApiClient, id: string): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    let waiting = batches.get(client);
    if (!waiting) {
      const fresh = new Map<string, Waiter[]>();
      waiting = fresh;
      batches.set(client, fresh);
      setTimeout(() => {
        batches.delete(client);
        void send(client, fresh);
      }, 0);
    }
    waiting.set(id, [...(waiting.get(id) ?? []), { resolve, reject }]);
  });
}

/** The name of a line's item (saved lines carry only the id); '' while unknown. Cached per item. */
export function useItemName(id: string | null): string {
  const client = useApiClient();
  const q = useQuery<string, ApiFailure>({
    queryKey: nameKey(id ?? ''),
    queryFn: () => loadItemName(client, id!),
    enabled: id !== null,
  });
  return id === null ? '' : (q.data ?? '');
}
