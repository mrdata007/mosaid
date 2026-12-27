// Import target T4 "Factures impayées d'ouverture" (plan 2026-11-19 §3 T4; Ali Q3: an OPENING BALANCE):
// the columns as the web and the API see them. One target per side (customer_open_items /
// supplier_open_items). The line rules live in api/src/imports/targets/open-items.ts.
// All or nothing (one transaction, ≤ 1 000 lines); the options "date de reprise" and "total attendu"
// are typed on the screen (OpenItemsImportOptions in the API target).
import { LEGAL_ID_HEADER_SYNONYMS } from '../legal-ids.js';
import { withArabic } from './ar-texts.js';
import type { ImportFieldDef, ImportTargetMeta } from './fields.js';
import { normHeader } from './headers.js';

/** Lines per opening-invoice file (one transaction). */
export const OPEN_ITEMS_MAX_ROWS = 1000;

function openItemFields(side: 'customer' | 'supplier'): ImportFieldDef[] {
  const customer = side === 'customer';
  const fields: ImportFieldDef[] = [
    {
      key: 'reference',
      labelFr: 'N° de facture',
      labelAr: 'رقم الفاتورة',
      aliases: ['Numéro', 'N° facture', 'No facture', 'Numéro de facture', 'Numéro facture', 'Facture', 'Référence', 'Reference', 'Réf', 'Invoice', 'Invoice number', 'Number', 'name', 'الفاتورة'],
      required: true,
      kind: 'code',
      example: customer ? 'FA-2025-0142' : 'FF-2025-0077',
      help: customer
        ? "Numéro de l'ancien logiciel, unique dans la société."
        : "Numéro de l'ancien logiciel ; enregistré « <n°> — <fournisseur> » quand deux fournisseurs du fichier ont le même numéro.",
    },
    {
      key: 'partner',
      labelFr: customer ? 'Client' : 'Fournisseur',
      labelAr: customer ? 'الزبون' : 'المورد',
      aliases: customer
        ? ['Nom du client', 'Nom client', 'Customer', 'Partenaire', 'Partner', 'partner_id', 'Raison sociale', 'العميل']
        : ['Nom du fournisseur', 'Nom fournisseur', 'Supplier', 'Vendor', 'Partenaire', 'Partner', 'partner_id', 'Raison sociale'],
      required: true,
      kind: 'text',
      example: customer ? 'Atlas Négoce' : 'Sud Matériaux',
      help: "Nom exact de la fiche dans Mosaid (utilisé quand l'ICE est vide).",
    },
    {
      key: 'ice',
      labelFr: 'ICE',
      labelAr: 'المعرّف الموحد للمقاولة',
      aliases: [...LEGAL_ID_HEADER_SYNONYMS.ice, customer ? 'ICE client' : 'ICE fournisseur'],
      kind: 'ice',
      example: '001234567000089',
      help: "15 chiffres. Si rempli, la fiche est cherchée par l'ICE d'abord.",
    },
    {
      key: 'date',
      labelFr: 'Date',
      labelAr: 'التاريخ',
      aliases: ['Date de facturation', 'Date facture', 'Date de facture', 'Date de la facture', 'Invoice date', 'تاريخ الفاتورة'],
      required: true,
      kind: 'date',
      example: '2025-11-30',
      help: 'Au plus tard la date de reprise. JJ/MM/AAAA ou AAAA-MM-JJ.',
    },
    {
      key: 'dueDate',
      labelFr: 'Échéance',
      labelAr: 'تاريخ الاستحقاق',
      aliases: ['Date échéance', "Date d'échéance", 'Date limite', 'Due date', 'invoice_date_due', 'استحقاق'],
      kind: 'date',
      example: '2025-12-30',
      help: 'Pas avant la date de la facture.',
    },
    {
      key: 'amount',
      labelFr: 'Reste à payer',
      labelAr: 'المبلغ المتبقي',
      // S2-2: never "Montant TTC" / "Total TTC" / "Net à payer" (OPEN_AMOUNT_TTC_HEADERS): the full
      // invoice, not what is still owed. Still choosable by hand in the column list.
      aliases: ['Reste dû', 'Restant dû', 'Montant dû', 'Montant restant', 'Solde', 'Solde dû', 'Reste', 'Amount due', 'Residual', 'Montant résiduel', 'amount_residual', 'الباقي'],
      required: true,
      satisfiedBy: ['amountSigned'],
      kind: 'money',
      example: '12 500,00',
      help: "Montant TTC encore dû (ce qui reste à payer), en dirhams, plus grand que 0. Une colonne « Montant TTC » / « Total TTC » / « Net à payer » ne convient que si rien n'a été réglé sur ces factures.",
    },
    // Odoo 18 account.move columns. Each one is optional; when mapped, a row that is not a posted, open,
    // MAD invoice of the right side is refused (api/src/imports/targets/open-items.ts), never imported.
    {
      key: 'amountSigned',
      labelFr: 'Reste dû signé',
      labelAr: 'المتبقي بإشارته',
      aliases: ['amount_residual_signed', 'Montant dû signé', 'Montant résiduel signé', 'Solde signé', 'Amount Due Signed', 'Residual signed'],
      kind: 'money',
      example: customer ? '12 500,00' : '-12 500,00',
      help: 'Colonne signée : positive pour une facture client, négative pour une facture fournisseur. Le signe écarte les avoirs.',
    },
    {
      key: 'docType',
      labelFr: 'Type de pièce',
      labelAr: 'نوع الوثيقة',
      // 'نوع المستند' was the Arabic heading before: a file downloaded then keeps it
      aliases: ['move_type', 'Type', 'Type de facture', 'Type de document', 'Type de mouvement', 'Invoice type', 'نوع المستند'],
      kind: 'text',
      example: customer ? 'Facture client' : 'Facture fournisseur',
      help: customer ? 'Facture client. Un avoir (out_refund) est refusé.' : 'Facture fournisseur. Un avoir (in_refund) est refusé.',
    },
    {
      key: 'state',
      labelFr: 'Statut',
      labelAr: 'الحالة',
      aliases: ['state', 'État', 'Etat', 'Status', 'status_in_payment'],
      kind: 'text',
      example: 'Comptabilisé',
      help: 'Seules les factures comptabilisées (posted) sont reprises, pas les brouillons ni les annulées.',
    },
    {
      key: 'paymentState',
      labelFr: 'Statut de paiement',
      labelAr: 'حالة الأداء',
      aliases: ['payment_state', 'État de paiement', 'Etat de paiement', 'Payment Status', 'Payment State'],
      kind: 'text',
      example: 'Non payé',
      help: 'Non payé, en cours de paiement et partiellement payé restent à payer ; payé et inversé sont refusés.',
    },
    {
      key: 'currency',
      labelFr: 'Devise',
      labelAr: 'العملة',
      aliases: ['currency_id', 'Currency'],
      kind: 'text',
      example: 'MAD',
      help: 'Seulement MAD : une autre devise est refusée.',
    },
  ];
  if (!customer) {
    fields.push({
      key: 'supplierRef',
      labelFr: 'N° facture fournisseur',
      labelAr: 'رقم فاتورة المورد',
      aliases: ['Référence fournisseur', 'Réf fournisseur', 'Facture fournisseur', 'Vendor reference', 'Bill reference'],
      kind: 'code',
      example: 'F-2025-301',
      help: 'Le numéro imprimé par le fournisseur (vide : le N° de facture).',
    });
  }
  return fields;
}

export const CUSTOMER_OPEN_ITEMS_IMPORT_META: ImportTargetMeta = Object.freeze(withArabic({
  key: 'customer_open_items',
  labelFr: "Factures clients impayées d'ouverture",
  pack: false,
  maxRows: OPEN_ITEMS_MAX_ROWS,
  partial: true,
  needs: ['sales.post'],
  fields: Object.freeze(openItemFields('customer')),
}));

export const SUPPLIER_OPEN_ITEMS_IMPORT_META: ImportTargetMeta = Object.freeze(withArabic({
  key: 'supplier_open_items',
  labelFr: "Factures fournisseurs impayées d'ouverture",
  pack: false,
  maxRows: OPEN_ITEMS_MAX_ROWS,
  partial: false,
  needs: ['purchases.post'],
  fields: Object.freeze(openItemFields('supplier')),
}));

/** S2-2: headers of a full invoice amount (TTC), not of what is still owed. Never suggested as "Reste à payer". */
export const OPEN_AMOUNT_TTC_HEADERS: readonly string[] = Object.freeze(['Montant TTC', 'Total TTC', 'Net à payer', 'Montant facture TTC', 'Total facture TTC']);
/** S2-2: a word of these in a header = a column of what was already paid (folded by normHeader). */
const PAID_WORDS: ReadonlySet<string> = new Set(['regle', 'reglee', 'regles', 'reglees', 'paye', 'payee', 'payes', 'payees', 'encaisse', 'encaissee', 'encaisses', 'acompte', 'acomptes', 'reglement', 'reglements', 'avance', 'avances', 'verse', 'versement', 'versements', 'paid']);

/** True for a header of a column of what was already paid ("Réglé", "Montant payé", "Acompte"...). */
export function isPaidHeader(header: string): boolean {
  return normHeader(header).split(' ').some((w) => PAID_WORDS.has(w));
}

/**
 * True for an opening-invoice file mapped with none of the Odoo currency, state and document-type columns: the file
 * does not say whether the invoices are in MAD, posted and unpaid. A warning (message `open_file_unchecked`), never a
 * refusal, so files from other software still import.
 */
export function openFileUnchecked(target: string, mapping: Readonly<Record<string, number | null | undefined>>): boolean {
  if (target !== CUSTOMER_OPEN_ITEMS_IMPORT_META.key && target !== SUPPLIER_OPEN_ITEMS_IMPORT_META.key) return false;
  return !['currency', 'state', 'docType'].some((k) => typeof mapping[k] === 'number');
}

/**
 * S2-2: the file-level warning of an opening-invoice file whose "Reste à payer" is mapped to a TTC
 * column ("Montant TTC", "Total TTC", "Net à payer") while a paid column ("Réglé", "Payé", "Acompte"...)
 * is left unmapped: the full TTC would be booked as still owed. Null otherwise (other targets too).
 * Answers {column, paid}: the two headers, for the message `open_amount_is_ttc`.
 */
export function openAmountWarning(
  target: string,
  headers: readonly string[],
  mapping: Readonly<Record<string, number | null | undefined>>,
): { column: string; paid: string } | null {
  if (target !== CUSTOMER_OPEN_ITEMS_IMPORT_META.key && target !== SUPPLIER_OPEN_ITEMS_IMPORT_META.key) return null;
  const col = mapping.amount;
  if (typeof col !== 'number') return null;
  const header = headers[col] ?? '';
  const ttc = new Set(OPEN_AMOUNT_TTC_HEADERS.map(normHeader));
  if (!ttc.has(normHeader(header))) return null;
  const used = new Set(Object.values(mapping).filter((c): c is number => typeof c === 'number'));
  const paid = headers.findIndex((h, i) => !used.has(i) && isPaidHeader(h));
  return paid < 0 ? null : { column: header, paid: headers[paid]! };
}
