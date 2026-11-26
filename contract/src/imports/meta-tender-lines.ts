// Import target T7 "Bordereau des prix" (plan 2026-11-19 §3 T7; construction pack, see
// CONSTRUCTION_PACK_IMPORT_TARGETS): the price lines of ONE tender (and lot), the options taken from the
// tender's Bordereau tab. Same columns as the paste box (web/src/apps/marches/logic.ts parsePasted): a
// line with only a designation is a section. All or nothing, ≤ 500 lines. The line rules live in
// api/src/imports/targets/tender-lines.ts.
import { withArabic } from './ar-texts.js';
import type { ImportFieldDef, ImportTargetMeta } from './fields.js';

/** Lines per bordereau file (tender_lines.import takes 1..500). */
export const TENDER_LINES_MAX_ROWS = 500;

const TENDER_LINE_FIELDS: readonly ImportFieldDef[] = Object.freeze([
  {
    key: 'priceNo',
    labelFr: 'N° prix',
    labelAr: 'رقم الثمن',
    aliases: ['N°', 'No prix', 'Numéro de prix', 'Numéro', 'Prix n°', 'Art', 'Article', 'Item', 'رقم'],
    kind: 'code',
    example: '1.1',
    help: '30 caractères au plus.',
  },
  {
    key: 'designation',
    labelFr: 'Désignation',
    labelAr: 'البيان',
    aliases: ['Designation', 'Désignation des ouvrages', 'Désignation des prestations', 'Libellé', 'Description', 'Ouvrage', 'Prestation', 'التعيين'],
    required: true,
    kind: 'text',
    example: 'Fouilles en pleine masse',
    help: 'Une ligne avec seulement la désignation est un titre de section.',
  },
  {
    key: 'unit',
    labelFr: 'Unité',
    labelAr: 'الوحدة',
    aliases: ['Unite', 'U', 'Unit', 'Unité de mesure'],
    kind: 'code',
    example: 'm3',
  },
  {
    key: 'quantity',
    labelFr: 'Quantité',
    labelAr: 'الكمية',
    aliases: ['Quantite', 'Qté', 'Qte', 'Quantity', 'Qty'],
    kind: 'decimal',
    example: '120',
    help: 'Plus grande que 0, 3 décimales au plus.',
  },
  {
    key: 'unitPrice',
    labelFr: 'Prix unitaire HT',
    labelAr: 'الثمن الأحادي',
    aliases: ['Prix unitaire', 'PU HT', 'PU', 'P.U. HT', 'P.U.', 'Prix HT', 'Unit price', 'الثمن الوحدوي'],
    kind: 'money',
    example: '85,00',
    help: 'En dirhams.',
  },
  {
    key: 'vatRate',
    labelFr: 'TVA %',
    labelAr: 'الضريبة على القيمة المضافة',
    aliases: ['TVA', 'Taux TVA', 'Taux de TVA', 'VAT', 'VAT %'],
    kind: 'decimal',
    example: '20',
    help: 'Un taux actif de la société (20 = 20 %).',
  },
]);

export const TENDER_LINES_IMPORT_META: ImportTargetMeta = Object.freeze(withArabic({
  key: 'tender_lines',
  labelFr: 'Bordereau des prix',
  pack: true,
  maxRows: TENDER_LINES_MAX_ROWS,
  partial: false,
  needs: ['tenders.manage'],
  fields: TENDER_LINE_FIELDS,
}));
