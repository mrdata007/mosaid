// Import target T6 "Tarifs de gros" (plan 2026-11-19 §3 T6): the rules of ONE price list (the option,
// chosen on the list's page). The only target that changes what is there (D6, Q7): a line naming a
// rule already in the list (same article + unit + minimum + period) with another price replaces its
// price; the same price leaves it untouched. The line rules live in api/src/imports/targets/price-rules.ts.
import { withArabic } from './ar-texts.js';
import type { ImportFieldDef, ImportTargetMeta } from './fields.js';

const PRICE_RULE_FIELDS: readonly ImportFieldDef[] = Object.freeze([
  {
    key: 'itemCode',
    labelFr: 'Code article',
    labelAr: 'رمز المنتج',
    aliases: ['Code', 'Code produit', 'Référence article', 'Réf article', 'Article', 'Item code', 'SKU', 'Référence interne', 'الرمز'],
    required: true,
    kind: 'code',
    example: 'IT-0001',
    help: "Le code de l'article dans Mosaid.",
  },
  {
    key: 'unit',
    labelFr: 'Unité',
    labelAr: 'الوحدة',
    aliases: ['Unite', 'Conditionnement', 'Unit', 'UoM', 'Unité de mesure'],
    kind: 'code',
    example: 'carton',
    help: "Vide : l'unité de base. Sinon l'unité de base ou un conditionnement de l'article.",
  },
  {
    key: 'minQty',
    labelFr: 'Quantité minimum',
    labelAr: 'الكمية الدنيا',
    aliases: ['Quantité min', 'Qté min', 'Qte min', 'À partir de', 'A partir de', 'Min qty', 'Minimum quantity', 'Quantité minimale'],
    kind: 'decimal',
    example: '10',
    help: "Vide : 0. Dans l'unité de la ligne, 3 décimales au plus.",
  },
  {
    key: 'fixedPrice',
    labelFr: 'Prix fixe',
    labelAr: 'الثمن الثابت',
    // 'السعر الثابت' was the Arabic heading before: a file downloaded then keeps it
    aliases: ['Prix', 'Prix unitaire', 'Prix de vente', 'Fixed price', 'Price', 'Tarif', 'السعر الثابت'],
    kind: 'money',
    example: '45,50',
    help: 'En dirhams, dans le mode de prix de la liste (HT ou TTC). Prix fixe OU remise, pas les deux.',
  },
  {
    key: 'discount',
    labelFr: 'Remise %',
    labelAr: 'الخصم',
    aliases: ['Remise', 'Remise (%)', 'Discount', 'Discount %', 'Taux de remise'],
    kind: 'decimal',
    example: '',
    help: "Sur le prix de vente de l'article, de 0 à 100 (12,5 = 12,5 %).",
  },
  {
    key: 'validFrom',
    labelFr: 'Valable du',
    labelAr: 'تاريخ بدء الصلاحية',
    aliases: ['Date début', 'Date de début', 'Début', 'Du', 'Valid from', 'Start date'],
    kind: 'date',
    example: '',
    help: 'Vide : sans date de début.',
  },
  {
    key: 'validTo',
    labelFr: 'Valable au',
    labelAr: 'تاريخ انتهاء الصلاحية',
    aliases: ['Date fin', 'Date de fin', 'Fin', 'Au', "Jusqu'au", 'Valid to', 'End date'],
    kind: 'date',
    example: '',
    help: 'Vide : sans date de fin.',
  },
]);

export const PRICE_RULES_IMPORT_META: ImportTargetMeta = Object.freeze(withArabic({
  key: 'price_rules',
  labelFr: 'Tarifs de gros (règles de la liste de prix)',
  pack: false,
  maxRows: 5000,
  partial: true,
  needs: ['pricelists.manage'],
  fields: PRICE_RULE_FIELDS,
}));
