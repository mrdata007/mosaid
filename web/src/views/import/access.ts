// Who sees "Importer" (plan D7): data.import and every code the target needs (contract IMPORT_TARGET_METAS, the
// same metas the API serves). A target not built yet has no meta: no button. Pack targets need pack codes
// (tenders.manage...), which me.permissions leaves out while the pack is off: hidden by themselves.
// The server checks all of it again on every route; this only decides what is drawn.
import { IMPORT_TARGET_METAS, type ImportTargetMeta } from '@erp/contract';

export const IMPORT_CODE = 'data.import';

export function targetMeta(target: string): ImportTargetMeta | undefined {
  return Object.prototype.hasOwnProperty.call(IMPORT_TARGET_METAS, target) ? IMPORT_TARGET_METAS[target] : undefined;
}

export function canImport(granted: ReadonlySet<string>, target: string | undefined): boolean {
  if (!target || !granted.has(IMPORT_CODE)) return false;
  const meta = targetMeta(target);
  return meta !== undefined && meta.needs.every((c) => granted.has(c));
}
