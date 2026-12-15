// How the in-app trail (in-app-history.ts) moves with each navigation, the scroll kept per entry, and leaving a page
// that must not stay behind. Used by the lazy HistoryTrail and by forms, so it stays out of the first load.
import type { NavigateFunction } from 'react-router';
import { inAppBack, writeTrail } from './in-app-history';

/** The scrolled areas of one entry's screen, by class (the screen, or a list's own scroller). */
export type ScrollSpot = Record<string, number>;

/** The scrolling areas the shell remembers, in the order a screen nests them. */
export const SCROLL_AREAS = ['o-content', 'o-list__scroll'] as const;

const scrolls = new Map<string, ScrollSpot>();

const MAX_SCROLLS = 60;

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
