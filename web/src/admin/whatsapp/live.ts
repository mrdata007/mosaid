// The inbox refreshes itself: only while the tab is on screen and somebody is there. After 30 minutes without a touch or
// a key nothing is asked any more (each call would push back the 12 hours idle sign-out); the first touch starts it again.
import { useCallback, useEffect, useRef, useState } from 'react';
import { AdminFailure } from '../api';
import { useAdminSession } from '../session';

export const REFRESH_IDLE_MS = 30 * 60 * 1000;
export const THREAD_MS = 6_000;
export const LIST_MS = 15_000;
export const BADGE_MS = 30_000;

/** Somebody read or changed something here: the list and the badge ask again at once. */
const CHANGED = 'mosaid:wa-changed';
export const announceChange = (): void => void window.dispatchEvent(new Event(CHANGED));

let lastTouch = Date.now();
let listening = false;
const wakers = new Set<() => void>();

function touched(): void {
  const slept = Date.now() - lastTouch >= REFRESH_IDLE_MS;
  lastTouch = Date.now();
  if (slept) for (const w of wakers) w();
}
function listen(): void {
  if (listening) return;
  listening = true;
  lastTouch = Date.now();
  for (const e of ['pointerdown', 'touchstart', 'keydown'] as const) window.addEventListener(e, touched, { capture: true, passive: true });
}

export const isAwake = (): boolean => document.visibilityState !== 'hidden' && Date.now() - lastTouch < REFRESH_IDLE_MS;

/** Calls `ask` every `ms` while awake, and at once when the page wakes up. */
export function usePolling(ask: () => void, ms: number, on = true): void {
  const latest = useRef(ask);
  useEffect(() => {
    latest.current = ask;
  }, [ask]);
  useEffect(() => {
    if (!on) return;
    listen();
    const go = () => {
      if (isAwake()) latest.current();
    };
    const timer = setInterval(go, ms);
    wakers.add(go);
    document.addEventListener('visibilitychange', go);
    return () => {
      clearInterval(timer);
      wakers.delete(go);
      document.removeEventListener('visibilitychange', go);
    };
  }, [ms, on]);
}

export interface Live<T> {
  data: T | null;
  /** The last call failed; the data of the call before stays. */
  error: unknown;
  reload: () => void;
}

/** One GET that keeps itself fresh. path null = nothing to ask. */
export function useLive<T>(path: string | null, ms: number): Live<T> {
  const { api } = useAdminSession();
  const [res, setRes] = useState<{ path: string; data: T | null; error: unknown } | null>(null);
  const flight = useRef<{ path: string; again: boolean } | null>(null);
  const askRef = useRef<() => void>(() => undefined);

  const ask = useCallback(() => {
    if (path === null) return;
    if (flight.current?.path === path) return void (flight.current.again = true); // one at a time, then once more
    const mine = { path, again: false };
    flight.current = mine;
    const done = (next: (prev: T | null) => { data: T | null; error: unknown }) => {
      if (flight.current !== mine) return; // another conversation was opened meanwhile
      flight.current = null;
      setRes((p) => ({ path, ...next(p?.path === path ? p.data : null) }));
      if (mine.again) askRef.current();
    };
    api.get<T>(path).then(
      (data) => done(() => ({ data, error: null })),
      (error: unknown) => done((prev) => ({ data: prev, error })),
    );
  }, [api, path]);

  useEffect(() => {
    askRef.current = ask;
    ask();
    window.addEventListener(CHANGED, ask);
    return () => {
      window.removeEventListener(CHANGED, ask);
      flight.current = null;
    };
  }, [ask]);
  usePolling(ask, ms, path !== null);

  const current = res?.path === path ? res : null;
  return { data: current?.data ?? null, error: current?.error ?? null, reload: ask };
}

/** Conversations that wait for a reader; 0 while unknown. */
export function useUnread(on: boolean): number {
  const { data } = useLive<{ unread: number }>(on ? '/whatsapp/unread' : null, BADGE_MS);
  return typeof data?.unread === 'number' ? data.unread : 0;
}

export const isGone = (e: unknown): boolean => e instanceof AdminFailure && e.code === 'not_found';
