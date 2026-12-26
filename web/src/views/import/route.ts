// Address of the import screens (read by shell/ActionPage, in the first load: nothing heavy here, no contract).
import { withArabic } from '../../i18n';
//   ?import=new | <job id> | recent       (&target=<key> on a record page)

export const IMPORT_PARAM = 'import';
export const IMPORT_TARGET_PARAM = 'target';

/**
 * Targets opened from a record page, each on ONE action (app/action): a price list's prices only on a price
 * list, a bordereau only on a tender, a site's opening stock only on a chantier. The record's id fills the
 * target's record option (logic.ts IMPORT_OPTIONS) where it has one.
 */
export const RECORD_IMPORT_TARGETS: Readonly<Record<string, string>> = {
  price_rules: 'ventes/listes-prix',
  tender_lines: 'marches/appels-offres',
  site_opening_stock: 'chantiers/chantiers',
};

/**
 * Targets opened from an action that is not a list (a page of an app with its own screen): the action's address -> its target.
 * Calculateur › Listes de prix: the supplier price lists.
 */
export const ACTION_IMPORT_TARGETS: Readonly<Record<string, string>> = {
  'calculateur/listes-prix': 'calc_price_list',
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const isJobId = (v: string): boolean => UUID.test(v);

/**
 * The target an action's import screen is for, or null (no import screen: the page renders as usual).
 * A list names its own; a record page only one of RECORD_IMPORT_TARGETS, given in the address.
 */
export function importTargetOf(params: URLSearchParams, recordId: string | undefined, listTarget: string | undefined, action: string): string | null {
  if (!params.get(IMPORT_PARAM)) return null;
  if (!recordId) return listTarget ?? (Object.prototype.hasOwnProperty.call(ACTION_IMPORT_TARGETS, action) ? ACTION_IMPORT_TARGETS[action]! : null);
  const t = params.get(IMPORT_TARGET_PARAM) ?? '';
  return Object.prototype.hasOwnProperty.call(RECORD_IMPORT_TARGETS, t) && RECORD_IMPORT_TARGETS[t] === action ? t : null;
}

/** "?import=new" kept with the page's other parameters (the list's filters come back after the import). */
export function importHref(search: string, value: string, target?: string): string {
  const p = new URLSearchParams(search);
  p.set(IMPORT_PARAM, value);
  if (target) p.set(IMPORT_TARGET_PARAM, target);
  return `?${p.toString()}`;
}

/** The import screens' chunk: loaded by the gear before it moves the address, and by ActionPage's lazy(). */
let chunk: Promise<typeof import('./ImportRoute')> | null = null;
export function loadImportRoute(): Promise<typeof import('./ImportRoute')> {
  chunk ??= withArabic(import('./ImportRoute')).catch((e: unknown) => {
    chunk = null;
    throw e;
  });
  return chunk;
}
