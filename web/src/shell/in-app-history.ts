// Owner 2026-12-15: "Retour" goes to the page he was on just before, like the browser's Back, not up to the apps grid.
// The shell keeps its own trail of this tab's in-app entries (keyed by the router's location.key, kept in sessionStorage
// so a reload still knows what lies behind), and the scroll of each entry's screen, so Back lands where he left.
// Pure functions + an injectable store, for the unit tests.
import type { NavigateFunction } from 'react-router';

export interface TrailEntry {
  key: string;
  /** pathname + search */
  path: string;
}

export interface Trail {
  entries: TrailEntry[];
  index: number;
}

export type NavKind = 'POP' | 'PUSH' | 'REPLACE';

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

const TRAIL_KEY = 'mosaid.trail';
const SCROLL_KEY = 'mosaid.trail.scroll';
const MAX_ENTRIES = 200;
const MAX_SCROLLS = 60;

const fresh = (entry: TrailEntry): Trail => ({ entries: [entry], index: 0 });

/**
 * The trail after one navigation. `previousKey` is the entry the shell was showing just before (null on first mount):
 * a PUSH or REPLACE only extends the trail when it starts from where the trail says we are, anything else (a page
 * outside the shell in between, a stale trail from an earlier visit) starts a fresh trail, so Back never leaves the app.
 */
export function stepTrail(trail: Trail | null, nav: { kind: NavKind; key: string; path: string }, previousKey: string | null): Trail {
  const entry = { key: nav.key, path: nav.path };
  const at = trail && trail.index >= 0 && trail.index < trail.entries.length ? trail.entries[trail.index] : undefined;
  if (!trail || !at) return fresh(entry);
  if (nav.kind === 'POP') {
    const found = trail.entries.findIndex((e) => e.key === nav.key);
    return found >= 0 && trail.entries[found]!.path === nav.path ? { entries: trail.entries, index: found } : fresh(entry);
  }
  if (!previousKey || at.key !== previousKey) return fresh(entry);
  if (nav.kind === 'REPLACE') {
    const entries = trail.entries.slice();
    entries[trail.index] = entry;
    return { entries, index: trail.index };
  }
  const entries = [...trail.entries.slice(0, trail.index + 1), entry];
  const drop = Math.max(0, entries.length - MAX_ENTRIES);
  return { entries: entries.slice(drop), index: entries.length - 1 - drop };
}

/** The in-app entry just behind the current one, if this tab has one. */
export function previousEntry(trail: Trail | null): TrailEntry | null {
  return trail && trail.index > 0 ? (trail.entries[trail.index - 1] ?? null) : null;
}

function storage(): Store | null {
  try {
    return typeof window === 'undefined' ? null : window.sessionStorage;
  } catch {
    return null;
  }
}

function isTrail(value: unknown): value is Trail {
  if (!value || typeof value !== 'object') return false;
  const { entries, index } = value as Trail;
  return (
    Array.isArray(entries) &&
    Number.isInteger(index) &&
    index >= 0 &&
    index < entries.length &&
    entries.every((e) => e && typeof e.key === 'string' && typeof e.path === 'string' && e.path.startsWith('/'))
  );
}

export function readTrail(s: Store | null = storage()): Trail | null {
  try {
    const value: unknown = JSON.parse(s?.getItem(TRAIL_KEY) ?? 'null');
    return isTrail(value) ? value : null;
  } catch {
    return null;
  }
}

export function writeTrail(trail: Trail, s: Store | null = storage()) {
  try {
    s?.setItem(TRAIL_KEY, JSON.stringify(trail));
  } catch {
    /* private mode or full: Back falls back to the "up" destination */
  }
}

/** Where Back goes right now, when the history has an in-app page behind this one. */
export function inAppBack(s: Store | null = storage()): TrailEntry | null {
  return previousEntry(readTrail(s));
}

/** The scrolled areas of one entry's screen, by class (the screen, or a list's own scroller). */
export type ScrollSpot = Record<string, number>;
type ScrollMap = Record<string, ScrollSpot>;

function readScrolls(s: Store | null): ScrollMap {
  try {
    const value: unknown = JSON.parse(s?.getItem(SCROLL_KEY) ?? '{}');
    return value && typeof value === 'object' && !Array.isArray(value) ? (value as ScrollMap) : {};
  } catch {
    return {};
  }
}

export function rememberScroll(key: string, area: string, top: number, s: Store | null = storage()) {
  const map = readScrolls(s);
  const spot = { ...map[key], [area]: Math.max(0, Math.round(top) || 0) };
  delete map[key];
  map[key] = spot; // most recent last, the oldest dropped first
  const keys = Object.keys(map);
  for (const old of keys.slice(0, Math.max(0, keys.length - MAX_SCROLLS))) delete map[old];
  try {
    s?.setItem(SCROLL_KEY, JSON.stringify(map));
  } catch {
    /* ignore */
  }
}

/** The first entry of a page load is always "default": what was stored under it belongs to an earlier load. */
export function forgetScroll(key: string, s: Store | null = storage()) {
  const map = readScrolls(s);
  if (!(key in map)) return;
  delete map[key];
  try {
    s?.setItem(SCROLL_KEY, JSON.stringify(map));
  } catch {
    /* ignore */
  }
}

export function recallScroll(key: string, s: Store | null = storage()): ScrollSpot {
  const spot = readScrolls(s)[key];
  if (!spot || typeof spot !== 'object') return {};
  return Object.fromEntries(Object.entries(spot).filter(([, v]) => typeof v === 'number' && v > 0));
}

/** The scrolling areas the shell remembers, in the order a screen nests them. */
export const SCROLL_AREAS = ['o-content', 'o-list__scroll'] as const;

/**
 * Leaving a page that should not stay behind in the history (a discarded new record): straight back when the page
 * behind is the destination (its filters and scroll intact), else replace this entry so Back cannot reopen it.
 */
export function leaveTo(navigate: NavigateFunction, path: string, s: Store | null = storage()) {
  const back = inAppBack(s);
  if (back && back.path.split('?')[0] === path.split('?')[0]) void navigate(-1);
  else void navigate(path, { replace: true });
}
