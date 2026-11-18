// Document numbers as people read them (plan W10c rulings): the server builds `displayNumber`
// (quote DV-YYYY-NNNN, order BC-…, delivery note BL-…; null for a draft) and the web prints that
// string. A draft has no number: the list says "Brouillon", the form title "Nouveau".
//
// FALLBACK until the API's W10c-3 merges: today's contract has no `displayNumber` yet, so the same fixed
// format is built here from the stored year and number. As soon as the record carries `displayNumber`
// that string wins and this fallback is never reached; it is removed with the merge.
import { i18n } from '../../i18n';

export interface Numbered {
  number: number | null;
  year: number | null;
  displayNumber?: string | null;
}

/** The record's display number, or null for a draft. */
export function displayNumber(r: Numbered, prefix: 'DV' | 'BC' | 'BL' = 'DV'): string | null {
  if (r.displayNumber !== undefined) return r.displayNumber;
  if (r.number === null || r.year === null) return null;
  return `${prefix}-${r.year}-${String(r.number).padStart(4, '0')}`;
}

/** List cell: the number, or "Brouillon" for a draft. */
export const listNumber = (r: Numbered): string => displayNumber(r) ?? i18n.t('devis.draftNumber', { ns: 'ventes' });

/** Form title and breadcrumb: the number, or "Nouveau" for a draft. */
export const titleNumber = (r: Numbered): string => displayNumber(r) ?? i18n.t('devisForm.draftTitle', { ns: 'ventes' });
