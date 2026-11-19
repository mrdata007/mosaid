// The start page of this browser (Accueil or the app grid): read by the home route in the first load, so it is
// apart from logic.ts (whose tiles load with the Accueil screens; bundle budget, W10b-8).
import { readPref, writePref } from '../../lib/prefs';

export type HomeStart = 'apps' | 'accueil';
const isStart = (v: unknown): v is HomeStart => v === 'apps' || v === 'accueil';

/** The start page of this browser: the app grid (default) or Accueil. */
export const readHomeStart = (): HomeStart => readPref<HomeStart>(`home.start`, 'apps', isStart);
export const writeHomeStart = (v: HomeStart): void => writePref(`home.start`, v);

export const ACCUEIL_PATH = '/a/accueil/accueil';

/**
 * The home route sends to Accueil until Accueil has been seen once in this page load (after sign-in); then the
 * app grid stays one click away (the navbar's home button). Marked by the Accueil page itself (an effect), so a
 * double render never loses the redirect.
 */
let seen = false;
export const startOnAccueil = (): boolean => !seen && readHomeStart() === 'accueil';
export function markAccueilSeen(): void {
  seen = true;
}
/** Tests only: a fresh page load. */
export function resetAccueilSeen(): void {
  seen = false;
}
