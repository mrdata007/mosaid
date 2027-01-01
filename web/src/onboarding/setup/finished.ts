// « The owner has been through the setup (or put its card away) on this browser »: a screen preference, per company.
import { isBooleanPref, readPref, writePref } from '../../lib/prefs';

export const SETUP_PATH = '/premiers-pas/activer';

export const setupFinished = (companyId: string): boolean => readPref(`setup.${companyId}.hiddenOn`, false, isBooleanPref);

export function finishSetup(companyId: string): void {
  writePref(`setup.${companyId}.hiddenOn`, true);
}
