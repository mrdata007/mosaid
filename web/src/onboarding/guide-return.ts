// Live 2026-12-15 (owner): from Premiers pas he opened a step (the company's details), landed on that screen and found
// no way back to the guide. A step link now leaves a marker for this page load (in memory, never in the URL; browser
// storage is for screen preferences alone, api/__tests__/no-token-storage.test.ts): while the
// person stays on that step's screens (the record, its save, its own sub-pages) the shell draws "Retour aux premiers
// pas" (GuideReturnBar). Going back to the guide, or anywhere else on his own, drops the marker.
// The guide's own scroll position is kept apart (guideScroll), so the browser's Back also lands where he left it.
import type { OnboardingDestination } from '@erp/contract';

export const GUIDE_PATH = '/premiers-pas';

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

let marked: GuideReturn | null = null;
let guideTop = 0;

export function markGuideReturn(mark: GuideReturn): void {
  const scopes = mark.scopes.filter((x) => x.startsWith('/a/'));
  marked = scopes.length ? { scopes } : null;
}

/** The marker, or null. */
export const readGuideReturn = (): GuideReturn | null => marked;

export function clearGuideReturn(): void {
  marked = null;
}

/**
 * What the bar does on this pathname: 'show' while on the step's screens, 'clear' anywhere else (the guide itself
 * included: the person is back). Pure.
 */
export function guideReturnState(pathname: string, mark: GuideReturn | null): 'show' | 'clear' | 'none' {
  if (!mark) return 'none';
  return inGuideScope(pathname, mark.scopes) ? 'show' : 'clear';
}

export function saveGuideScroll(top: number): void {
  guideTop = Math.max(0, Math.round(top) || 0);
}

export const readGuideScroll = (): number => guideTop;

/** Tests: no marker, no scroll kept. */
export function resetGuideReturn(): void {
  marked = null;
  guideTop = 0;
}
