// Calculateur de devis, supplier price lists (1419-1420): the identity of a row inside its list. One function, used by the
// importer target (to match a file line with the rows already in the list) and by the registry op that writes the row, so a
// re-import of the same list matches by reference the same way everywhere.
import { fold } from '../imports/values.js';

/** Longest key the table accepts (calc_price_list_rows.ref_key). */
export const PRICE_LIST_REF_KEY_MAX = 80;

/**
 * The row's identity: the supplier's reference (folded: no accents, no case, one space), or, when the file has none, the
 * designation (marked with a leading '~' so a designation can never collide with a reference).
 */
export function priceListRefKey(ref: string | null | undefined, designation: string): string {
  const r = (ref ?? '').trim();
  const base = r !== '' ? fold(r) : `~${fold(designation)}`;
  return base.replace(/\s+/g, ' ').slice(0, PRICE_LIST_REF_KEY_MAX).trim();
}
