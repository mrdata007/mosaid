// Live 2026-12-15 (owner): from Premiers pas he opened a step (the company's details), landed on that screen and found
// no way back to the guide. A step link now leaves a session-scoped marker (sessionStorage, never in the URL): while the
// person stays on that step's screens (the record, its save, its own sub-pages) the shell draws "Retour aux premiers
// pas" (GuideReturnBar). Going back to the guide, or anywhere else on his own, drops the marker.
// The guide's own scroll position is kept apart (guideScroll), so the browser's Back also lands where he left it.
import type { OnboardingDestination } from '@erp/contract';

export const GUIDE_PATH = '/premiers-pas';
const RETURN_KEY = 'mosaid.guide.return';
const SCROLL_KEY = 'mosaid.guide.scroll';

/** Where the person may go while working on one step: path prefixes (no query, no data). */
export interface GuideReturn {
  scopes: string[];
}

/** Other screens a step legitimately moves to (a new user, once created, opens his own card). */
const EXTRA_SCOPES: Partial<Record<OnboardingDestination, string[]>> = {
  team: ['/a/parametres/utilisateurs'],
  phone: ['/a/parametres/utilisateurs'],
};

/** The screens of a step: the link's /a/<app>/<action> (its records and sub-pages included) and the step's extras. Pure. */
export function guideScopes(destination: OnboardingDestination, to: string): string[] {
  const path = to.split(/[?#]/, 1)[0]!;
  const parts = path.split('/').filter(Boolean);
  const base = parts[0] === 'a' && parts.length >= 3 ? `/a/${parts[1]}/${parts[2]}` : path;
  return [...new Set([base, ...(EXTRA_SCOPES[destination] ?? [])])];
}

/** The pathname belongs to one of the scopes (the prefix itself or a path under it). Pure. */
export function inGuideScope(pathname: string, scopes: readonly string[]): boolean {
  return scopes.some((s) => pathname === s || pathname.startsWith(s.endsWith('/') ? s : `${s}/`));
}

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const store = (): Store | null => {
  try {
    return typeof sessionStorage === 'undefined' ? null : sessionStorage;
  } catch {
    return null;
  }
};

export function markGuideReturn(mark: GuideReturn, s: Store | null = store()): void {
  try {
    s?.setItem(RETURN_KEY, JSON.stringify(mark));
  } catch {
    // storage full or blocked: no bar, nothing else breaks
  }
}

/** The marker, or null when absent or not ours (a hand-edited value is ignored). */
export function readGuideReturn(s: Store | null = store()): GuideReturn | null {
  try {
    const raw = s?.getItem(RETURN_KEY);
    if (!raw) return null;
    const v = JSON.parse(raw) as unknown;
    if (!v || typeof v !== 'object' || !Array.isArray((v as GuideReturn).scopes)) return null;
    const scopes = (v as GuideReturn).scopes.filter((x): x is string => typeof x === 'string' && x.startsWith('/a/'));
    return scopes.length ? { scopes } : null;
  } catch {
    return null;
  }
}

export function clearGuideReturn(s: Store | null = store()): void {
  try {
    s?.removeItem(RETURN_KEY);
  } catch {
    // nothing to do
  }
}

/**
 * What the bar does on this pathname: 'show' while on the step's screens, 'clear' anywhere else (the guide itself
 * included: the person is back). Pure.
 */
export function guideReturnState(pathname: string, mark: GuideReturn | null): 'show' | 'clear' | 'none' {
  if (!mark) return 'none';
  return inGuideScope(pathname, mark.scopes) ? 'show' : 'clear';
}

export function saveGuideScroll(top: number, s: Store | null = store()): void {
  try {
    s?.setItem(SCROLL_KEY, String(Math.max(0, Math.round(top))));
  } catch {
    // nothing to do
  }
}

export function readGuideScroll(s: Store | null = store()): number {
  try {
    const n = Number(s?.getItem(SCROLL_KEY) ?? '0');
    return Number.isFinite(n) && n > 0 ? n : 0;
  } catch {
    return 0;
  }
}
