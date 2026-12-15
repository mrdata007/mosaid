// How the in-app trail (in-app-history.ts) moves with each navigation, the scroll kept per entry, and leaving a page
// that must not stay behind. Used by the lazy HistoryTrail and by forms, so it stays out of the first load.
import type { NavigateFunction } from 'react-router';
import { inAppBack, writeTrail, type Trail, type TrailEntry } from './in-app-history';

export type NavKind = 'POP' | 'PUSH' | 'REPLACE';

const MAX_ENTRIES = 200;
const MAX_SCROLLS = 60;

const fresh = (entry: TrailEntry): Trail => ({ entries: [entry], index: 0 });

/**
 * The trail after one navigation. `previousKey` is the entry the shell was showing just before (null on first mount):
 * a PUSH or REPLACE only extends the trail when it starts from where the trail says we are, anything else (a page
 * outside the shell in between, a stale trail) starts a fresh trail, so Back never leaves the app.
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

/** The scrolled areas of one entry's screen, by class (the screen, or a list's own scroller). */
export type ScrollSpot = Record<string, number>;

/** The scrolling areas the shell remembers, in the order a screen nests them. */
export const SCROLL_AREAS = ['o-content', 'o-list__scroll'] as const;

const scrolls = new Map<string, ScrollSpot>();

export function rememberScroll(key: string, area: string, top: number) {
  const spot = { ...scrolls.get(key), [area]: Math.max(0, Math.round(top) || 0) };
  scrolls.delete(key);
  scrolls.set(key, spot); // most recent last, the oldest dropped first
  for (const old of [...scrolls.keys()].slice(0, Math.max(0, scrolls.size - MAX_SCROLLS))) scrolls.delete(old);
}

/** The first entry of a page load is always "default": nothing stored under it may be put back. */
export function forgetScroll(key: string) {
  scrolls.delete(key);
}

export function recallScroll(key: string): ScrollSpot {
  return Object.fromEntries(Object.entries(scrolls.get(key) ?? {}).filter(([, v]) => v > 0));
}

/** Tests: an empty trail and no scroll kept. */
export function resetTrail() {
  writeTrail(null);
  scrolls.clear();
}

/**
 * Leaving a page that should not stay behind in the history (a discarded new record): straight back when the page
 * behind is the destination (its filters and scroll intact), else replace this entry so Back cannot reopen it.
 */
export function leaveTo(navigate: NavigateFunction, path: string, back = inAppBack()) {
  if (back && back.path.split('?')[0] === path.split('?')[0]) void navigate(-1);
  else void navigate(path, { replace: true });
}
