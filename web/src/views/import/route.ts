// Address of the import screens (read by shell/ActionPage, in the first load: nothing heavy here, no contract).
//   ?import=new | <job id> | recent       (&target=<key> on a record page)

export const IMPORT_PARAM = 'import';
export const IMPORT_TARGET_PARAM = 'target';

/** Targets opened from a record page; the record's id fills their record option (logic.ts IMPORT_OPTIONS). */
export const RECORD_IMPORT_TARGETS: readonly string[] = ['price_rules', 'tender_lines'];

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const isJobId = (v: string): boolean => UUID.test(v);

/**
 * The target an action's import screen is for, or null (no import screen: the page renders as usual).
 * A list names its own; a record page only one of RECORD_IMPORT_TARGETS, given in the address.
 */
export function importTargetOf(params: URLSearchParams, recordId: string | undefined, listTarget: string | undefined): string | null {
  if (!params.get(IMPORT_PARAM)) return null;
  if (!recordId) return listTarget ?? null;
  const t = params.get(IMPORT_TARGET_PARAM) ?? '';
  return RECORD_IMPORT_TARGETS.includes(t) ? t : null;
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
  chunk ??= import('./ImportRoute').catch((e: unknown) => {
    chunk = null;
    throw e;
  });
  return chunk;
}
