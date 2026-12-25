// Ties the engine to the session (auth/session.tsx), in one lazy chunk:
//   follow    after every session answer: keeps, updates or erases what this phone holds
//   openPass  no answer at opening: the person this phone was last signed in as (their own phone, 7 days at most)
//   leave     signing out: the copies and the pass go at once, connection or not
// No PIN can be checked without the server: a personal phone opens as it was left. Boss was told (docs/offline.md).
import type { QueryClient } from '@tanstack/react-query';
import type { ApiClient } from '../api/client';
import { writePref } from '../lib/prefs';
import { createEngine, type Engine, type Person } from './engine';
import { KEEP_MS, READS } from './policy';
import { setOfflineEngine } from './slot';
import { memoryStore, openStore, type OfflineStore } from './store';
import { startWorker, stopWorker } from './worker';

export interface SessionTies {
  background: ApiClient;
  queryClient: QueryClient;
  /** Asks the server again who is signed in. */
  refresh: () => Promise<void>;
}

export interface SessionNews {
  state: string;
  pwa: 'on' | 'off' | 'kill';
  shared: boolean;
  personKey: string | null;
  displayName?: string;
}

interface Pass extends Person {
  at: number;
}

/** How often a phone without an answer asks again. */
export const PROBE_MS = 20_000;

let engine: Engine | null = null;
let store: OfflineStore | null = null;
let ties: SessionTies | null = null;
let stopWatch: (() => void) | null = null;
const news = new Set<(n: { sent: number; refused: number }) => void>();

/** The engine for the bar and the page; null while the feature is off here. */
export const currentEngine = (): Engine | null => engine;
export function onNews(l: (n: { sent: number; refused: number }) => void): () => void {
  news.add(l);
  return () => void news.delete(l);
}

async function ready(t: SessionTies): Promise<Engine> {
  if (engine && ties?.background === t.background) return engine;
  store ??= await openStore().catch(() => memoryStore());
  ties = t;
  const e = createEngine({
    store,
    background: t.background,
    alone: (run) => (navigator.locks ? navigator.locks.request('mosaid-offline-send', { ifAvailable: true }, (lock) => (lock ? run() : undefined)) as ReturnType<typeof run> : run()),
    onNews: (n) => {
      void t.queryClient.invalidateQueries();
      for (const l of news) l(n);
    },
  });
  // without a connection the reads must still run: the saved copies answer them
  const now = t.queryClient.getDefaultOptions();
  t.queryClient.setDefaultOptions({ queries: { ...now.queries, networkMode: 'always', refetchOnReconnect: true, refetchOnWindowFocus: (q) => e.state().reachable || READS.has(String(q.queryKey[0])) }, mutations: { ...now.mutations, networkMode: 'always' } });
  engine = e;
  setOfflineEngine(e);
  watch(e, t);
  return e;
}

function watch(e: Engine, t: SessionTies): void {
  stopWatch?.();
  let asking = false;
  const ask = () => {
    if (asking || e.state().person === null) return;
    asking = true;
    void (e.state().unconfirmed ? t.refresh() : e.probe()).finally(() => (asking = false));
  };
  const visible = () => {
    if (document.visibilityState === 'visible') ask();
  };
  const timer = window.setInterval(ask, PROBE_MS);
  window.addEventListener('online', ask);
  document.addEventListener('visibilitychange', visible);
  stopWatch = () => {
    window.clearInterval(timer);
    window.removeEventListener('online', ask);
    document.removeEventListener('visibilitychange', visible);
  };
}

function stop(): void {
  stopWatch?.();
  stopWatch = null;
  engine = null;
  ties = null;
  setOfflineEngine(null);
  for (const l of news) l({ sent: 0, refused: 0 });
}

export async function follow(s: SessionNews, t: SessionTies): Promise<void> {
  const person = s.state === 'signed_in' && s.personKey ? { key: s.personKey, name: s.displayName ?? '' } : null;
  if (s.pwa !== 'on') {
    const e = await ready(t);
    await e.forget().catch(() => undefined);
    await stopWorker().catch(() => undefined);
    if (person) await e.start(person, { copies: false, unconfirmed: false, keeps: false });
    else await e.reload().catch(() => undefined);
    const left = e.state().kept.length;
    if (left === 0) {
      writePref(`offline.start`, '');
      stop();
    } else void e.flush();
    return;
  }
  if (!person) {
    // signed out by time: the copies wait for the same person; a browser that is no longer theirs keeps nothing
    if (s.state === 'signed_out') engine?.pause();
    else await (await ready(t)).forget().catch(() => undefined);
    return;
  }
  const e = await ready(t);
  const personal = !s.shared;
  if (!personal) await e.forget().catch(() => undefined);
  await e.start(person, { copies: personal, unconfirmed: false });
  writePref(`offline.start`, 'on');
  if (personal) {
    await store!.put('meta', 'pass', { ...person, at: Date.now() } satisfies Pass).catch(() => undefined);
    await e.prune().catch(() => undefined);
    void navigator.storage?.persist?.().catch(() => false);
  }
  void startWorker();
  void e.flush();
  if (personal) void readAhead(e);
}

/** What the sites and the depot need, read while there is a connection (warm.ts), at most every half hour. */
export async function readAhead(e: Engine, force = false): Promise<boolean> {
  const { warm, WARM_EVERY_MS } = await import('./warm');
  const who = e.state().person?.key;
  const last = await store?.get<{ who: string; at: number }>('meta', 'warm').catch(() => undefined);
  if (!who || !ties || (!force && last && last.who === who && Date.now() - last.at < WARM_EVERY_MS)) return true;
  if (!(await warm(e, ties.background))) return false;
  await store?.put('meta', 'warm', { who, at: Date.now() }).catch(() => undefined);
  for (const l of news) l({ sent: 0, refused: 0 });
  return true;
}

export const lastReadAhead = async (): Promise<number | null> => (await store?.get<{ at: number }>('meta', 'warm').catch(() => undefined))?.at ?? null;

export async function openPass(t: SessionTies): Promise<Person | null> {
  store ??= await openStore().catch(() => memoryStore());
  const pass = await store.get<Pass>('meta', 'pass').catch(() => undefined);
  if (!pass || pass.at < Date.now() - KEEP_MS) return null;
  const e = await ready(t);
  await e.start({ key: pass.key, name: pass.name }, { copies: true, unconfirmed: true });
  return pass;
}

export async function leave(t: SessionTies): Promise<void> {
  const e = await ready(t);
  await e.forget();
}
