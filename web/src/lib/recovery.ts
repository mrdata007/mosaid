// A page that could not load comes back by itself (DESIGN.md, "Error state"). One timer for the whole tab, whatever the number
// of failed parts on screen: it asks the server whether it answers (/healthz), and only then reads the failed parts again, so
// the screen does not flicker while the connection is down. Reads only: never hand it a write (it would be sent twice).
import { useEffect, useRef, useState } from 'react';
import { ApiFailure } from '../api/errors';
import { isRecord, readPref, tryWritePref } from './prefs';

/** Wait before each new try (ms); the last one repeats. */
export const WAITS_MS = [3_000, 5_000, 10_000, 20_000, 30_000];
/** The server answers but the same page still fails: after this many tries it is not the connection, the person decides. */
export const MAX_READS = 5;
/** Page reloads in a row for a screen file that does not come. public/recover.js counts on the same preference. */
export const MAX_RELOADS = 3;
const FORGET_MS = 2 * 60_000;
const RELOADS_FORGET_MS = 10 * 60_000;
const PROBE_MS = 8_000;

/** screensOf (shell/app-screens.ts): the screen's own file did not come. */
export const SCREEN_FILE = 'screen_file';

/**
 * A file of the app did not come: the connection dropped, or a new version replaced it while the tab was open. React and the
 * browser both remember that failure, so only opening the page again helps. The words are each browser's own.
 */
export function isMissingFile(e: unknown): boolean {
  if (e instanceof ApiFailure) return e.detail === SCREEN_FILE;
  return e instanceof Error && /dynamically imported module|importing a module script failed|unable to preload css/i.test(e.message);
}

/** A failure that can pass by itself: no answer, a server that restarts, too many requests. Never a refusal. */
export function canPass(e: unknown): boolean {
  if (isMissingFile(e)) return true;
  if (!(e instanceof ApiFailure) || e.detail === 'cancelled') return false;
  return e.code === 'network' || e.code === 'rate_limited' || e.code === 'busy' || e.status === 429 || e.status >= 500;
}

const isCount = (v: unknown): v is { n: number; at: number } => isRecord(v) && typeof v.n === 'number' && typeof v.at === 'number';

function reloads(): number {
  const seen = readPref(`recover.reloads`, { n: 0, at: 0 }, isCount);
  return Date.now() - seen.at < RELOADS_FORGET_MS ? seen.n : 0;
}

/** Counts one more reload. The browser keeps the count, a reload empties the page's memory; false = it could not (storage full or off). */
const countReload = (): boolean => tryWritePref(`recover.reloads`, { n: reloads() + 1, at: Date.now() });

/** "Réessayer": opens the same address again. */
export function reloadPage(): void {
  countReload();
  window.location.reload();
}

interface Part {
  key: string;
  retry: () => void;
  /** Tells the part that nothing more is tried. */
  stop: () => void;
}

const parts = new Set<Part>();
const reads = new Map<string, { n: number; at: number }>();
let timer: ReturnType<typeof setTimeout> | undefined;
let step = 0;
let lastTry = 0;
let probing = false;

function spent(key: string): boolean {
  const seen = reads.get(key);
  return seen !== undefined && Date.now() - seen.at < FORGET_MS && seen.n >= MAX_READS;
}

function schedule(): void {
  if (timer !== undefined || probing || parts.size === 0 || document.hidden) return;
  if (Date.now() - lastTry > FORGET_MS) step = 0;
  const wait = WAITS_MS[Math.min(step, WAITS_MS.length - 1)]!;
  // up to a fifth more: the phones of a company do not all come back in the same second
  timer = setTimeout(() => void attempt(), wait * (1 + Math.random() / 5));
}

/** Any answer below 500 means that the server is there (429: it is there, and busy with this address). */
async function serverAnswers(): Promise<boolean> {
  const stop = new AbortController();
  const late = setTimeout(() => stop.abort(), PROBE_MS);
  try {
    return (await fetch('/healthz', { cache: 'no-store', credentials: 'omit', signal: stop.signal })).status < 500;
  } catch {
    return false;
  } finally {
    clearTimeout(late);
  }
}

async function attempt(): Promise<void> {
  clearTimeout(timer);
  timer = undefined;
  if (probing || parts.size === 0) return;
  probing = true;
  step++;
  lastTry = Date.now();
  const up = await serverAnswers();
  probing = false;
  if (up) {
    const now = [...parts];
    for (const key of new Set(now.map((p) => p.key))) {
      const seen = reads.get(key);
      reads.set(key, { n: seen && Date.now() - seen.at < FORGET_MS ? seen.n + 1 : 1, at: Date.now() });
    }
    for (const p of now) p.retry();
    // a part whose failure stays on screen while it is read again
    for (const p of parts) {
      if (!spent(p.key)) continue;
      parts.delete(p);
      p.stop();
    }
  }
  schedule();
}

function wake(): void {
  if (parts.size === 0) return;
  if (document.hidden) {
    clearTimeout(timer);
    timer = undefined;
  } else void attempt();
}

function join(part: Part): () => void {
  if (parts.size === 0) {
    window.addEventListener('online', wake);
    document.addEventListener('visibilitychange', wake);
  }
  parts.add(part);
  schedule();
  return () => {
    parts.delete(part);
    if (parts.size > 0) return;
    clearTimeout(timer);
    timer = undefined;
    window.removeEventListener('online', wake);
    document.removeEventListener('visibilitychange', wake);
  };
}

/** Reads a failed part again until it comes; true while it is going on. `retry` undefined = nothing to read again. */
export function useAutoRetry(error: unknown, retry: (() => void) | undefined): boolean {
  const latest = useRef(retry);
  useEffect(() => {
    latest.current = retry;
  });
  const file = isMissingFile(error);
  const code = file ? SCREEN_FILE : error instanceof ApiFailure ? error.code : '';
  const wanted = (file || retry !== undefined) && canPass(error);
  const key = `${window.location.pathname} ${code}`;
  const [stopped, setStopped] = useState(() => (file ? reloads() >= MAX_RELOADS : spent(key)));
  const on = wanted && !stopped;
  useEffect(() => {
    if (!on) return undefined;
    const stop = () => setStopped(true);
    const read = () => {
      if (!file) latest.current?.();
      // not counted = no limit: it would reload for ever, so the person decides
      else if (countReload()) window.location.reload();
      else stop();
    };
    return join({ key, retry: read, stop });
  }, [on, key, file]);
  return on;
}

/** Forgets every count (tests). */
export function resetRecovery(): void {
  parts.clear();
  reads.clear();
  clearTimeout(timer);
  timer = undefined;
  step = 0;
  lastTry = 0;
  probing = false;
}
