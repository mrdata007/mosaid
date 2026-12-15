// Owner 2026-12-15: "Retour" goes to the page he was on just before, like the browser's Back, not up to the apps grid.
// This page load's trail of in-app entries (keyed by the router's location.key), kept in memory: browser storage is for
// screen preferences alone (api/__tests__/no-token-storage.test.ts) and the paths carry filters, so after a reload Back
// uses the "up" address. Recorded from the first navigation (useTrailRecorder, in the first load), so a fast click on
// Retour never misses the page behind; the scroll keeping and leaveTo are in trail-steps.ts (lazy).

import { useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router';

export interface TrailEntry {
  key: string;
  /** pathname + search */
  path: string;
}

export interface Trail {
  entries: TrailEntry[];
  index: number;
}

let current: Trail | null = null;

export const readTrail = (): Trail | null => current;

export function writeTrail(trail: Trail | null) {
  current = trail;
}

/** The in-app entry just behind the current one, if this page load has one. */
export function previousEntry(trail: Trail | null): TrailEntry | null {
  return trail && trail.index > 0 ? (trail.entries[trail.index - 1] ?? null) : null;
}

/** Where Back goes right now, when the history has an in-app page behind this one. */
export const inAppBack = (): TrailEntry | null => previousEntry(current);

export type NavKind = 'POP' | 'PUSH' | 'REPLACE';

const MAX_ENTRIES = 200;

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

/** Mounted once in the shell, in the first load: one trail step per navigation, from the very first one. */
export function useTrailRecorder() {
  const loc = useLocation();
  const kind = useNavigationType();
  const shown = useRef<string | null>(null);
  useLayoutEffect(() => {
    current = stepTrail(current, { kind, key: loc.key, path: loc.pathname + loc.search }, shown.current);
    shown.current = loc.key;
    // one step per entry: the key changes on every navigation, the kind and path come with it
  }, [loc.key, loc.pathname, loc.search, kind]);
}
