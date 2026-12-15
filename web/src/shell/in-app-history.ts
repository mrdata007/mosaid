// Owner 2026-12-15: "Retour" goes to the page he was on just before, like the browser's Back, not up to the apps grid.
// This page load's trail of in-app entries (keyed by the router's location.key), kept in memory: browser storage is for
// screen preferences alone (api/__tests__/no-token-storage.test.ts) and the paths carry filters, so after a reload Back
// uses the "up" address. Kept tiny (first load); the rules that move the trail are in trail-steps.ts (lazy).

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
