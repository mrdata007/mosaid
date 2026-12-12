// Document numbers as people read them (plan W10c rulings): the database builds `displayNumber`
// (quote DV-YYYY-NNNN, order BC-…, delivery note BL-…; null for a draft) and the web prints that string,
// never builds it. A draft has no number: the list says "Brouillon", the saved form title "Devis".
import { i18n } from '../../i18n';

export interface Numbered {
  displayNumber: string | null;
}

/** List cell: the server's number, or "Brouillon" for a draft. */
export const listNumber = (r: Numbered): string => r.displayNumber ?? i18n.t('devis.draftNumber', { ns: 'ventes' });

/** Form title and breadcrumb: the server's number, or "Devis" for a saved draft. */
export const titleNumber = (r: Numbered): string => r.displayNumber ?? i18n.t('devisForm.draftTitle', { ns: 'ventes' });
