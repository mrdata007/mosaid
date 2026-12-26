// Import target "Liste de prix fournisseur" (Calculateur de devis, phase 2c; plan: the supplier's own price list into a company
// price library). The rows of ONE dated list « Liste <fournisseur> <date> » (options: supplier, list date, and the file name the
// screen fills in), through calc.price_list_ensure + calc.price_list_upsert_row (calc.price). Partial: valid lines are imported,
// refused ones reported. Sending the same supplier and date again updates the rows by reference. Column rules live in
// api/src/imports/targets/calc-price-list.ts. Prices are in dirhams, HT, per one unit; plain Western digits.
import type { ImportFieldDef, ImportTargetMeta } from './fields.js';
import { withArabic } from './ar-texts.js';

/** Lines per file (a list may be completed by several files, up to 20 000 rows). */
export const CALC_PRICE_LIST_MAX_ROWS = 5000;

const CALC_PRICE_LIST_FIELDS: readonly ImportFieldDef[] = Object.freeze([
  {
    key: 'reference',
    labelFr: 'Référence',
    labelAr: 'المرجع',
    aliases: ['Réf', 'Ref', 'Référence article', 'Réf article', 'Référence fournisseur', 'Réf fournisseur', 'Code', 'Code article', 'Code produit', 'SKU', 'N° article', 'الرمز'],
    kind: 'code',
    example: 'IPE200',
    help: "60 caractères au plus. Vide : la désignation sert de référence. C'est la référence qui permet de mettre la liste à jour.",
    helpAr: 'ما لا يزيد عن 60 حرفاً. إذا تُرك فارغاً: يُستعمل البيان كمرجع. المرجع هو ما يسمح بتحديث اللائحة.',
  },
  {
    key: 'designation',
    labelFr: 'Désignation',
    labelAr: 'البيان',
    aliases: ['Designation', 'Libellé', 'Libelle', 'Description', 'Produit', 'Nom', 'Nom du produit', 'Article', 'التعيين'],
    required: true,
    kind: 'text',
    example: 'Profilé IPE 200',
    help: '300 caractères au plus.',
    helpAr: 'ما لا يزيد عن 300 حرف.',
  },
  {
    key: 'unit',
    labelFr: 'Unité',
    labelAr: 'الوحدة',
    aliases: ['Unite', 'U', 'Unit', 'UoM', 'Unité de vente', 'Unité de mesure'],
    kind: 'code',
    example: 'kg',
    help: "Le prix est pour UNE unité. Vide : le prix sert pour toute unité. 20 caractères au plus.",
    helpAr: 'الثمن لوحدة واحدة. إذا تُرك فارغاً: يصلح الثمن لأي وحدة. ما لا يزيد عن 20 حرفاً.',
  },
  {
    key: 'unitPrice',
    labelFr: 'Prix unitaire HT',
    labelAr: 'الثمن الأحادي دون الضريبة',
    aliases: ['Prix HT', 'PU HT', 'P.U. HT', 'P.U.', 'PU', 'Prix unitaire', 'Prix', 'Tarif', 'Tarif HT', "Prix d'achat", "Prix d'achat HT", 'PA HT', 'Unit price', 'Price', 'الثمن'],
    required: true,
    kind: 'money',
    example: '10,40',
    help: 'En dirhams, hors taxe, pour une unité. Zéro accepté.',
    helpAr: 'بالدرهم، دون الضريبة، لوحدة واحدة. يُقبل الصفر.',
  },
  {
    key: 'vatRate',
    labelFr: 'TVA %',
    labelAr: 'الضريبة على القيمة المضافة',
    aliases: ['TVA', 'Taux TVA', 'Taux de TVA', 'VAT', 'VAT %'],
    kind: 'decimal',
    example: '20',
    help: 'De 0 à 100 (20 = 20 %). Pour information : le Calculateur travaille hors taxe.',
    helpAr: 'من 0 إلى 100 (20 = 20 %). للإخبار فقط: الحاسبة تعمل دون الضريبة.',
  },
  {
    key: 'supplier',
    labelFr: 'Fournisseur',
    labelAr: 'المورد',
    aliases: ['Supplier', 'Vendor', 'Marque', 'المزود'],
    kind: 'text',
    example: 'Sotrafer',
    help: 'Facultatif : le fournisseur de la ligne, quand le fichier en mélange plusieurs. 120 caractères au plus.',
    helpAr: 'اختياري: مورد السطر، عندما يجمع الملف عدة موردين. ما لا يزيد عن 120 حرفاً.',
  },
  {
    key: 'priceDate',
    labelFr: 'Date du prix',
    labelAr: 'تاريخ الثمن',
    aliases: ['Date', 'Date prix', 'Date tarif', 'Date de mise à jour', 'Mise à jour', 'Valable du', 'Price date', 'تاريخ السعر'],
    kind: 'date',
    example: '2026-12-05',
    help: 'Facultatif. JJ/MM/AAAA ou AAAA-MM-JJ.',
    helpAr: 'اختياري. اليوم/الشهر/السنة (JJ/MM/AAAA) أو السنة-الشهر-اليوم (AAAA-MM-JJ).',
  },
]);

export const CALC_PRICE_LIST_IMPORT_META: ImportTargetMeta = Object.freeze(withArabic({
  key: 'calc_price_list',
  labelFr: 'Liste de prix fournisseur (Calculateur de devis)',
  labelAr: 'لائحة أثمان المورّد (حاسبة التكلفة)',
  pack: false,
  maxRows: CALC_PRICE_LIST_MAX_ROWS,
  partial: true,
  needs: ['calc.price'],
  fields: CALC_PRICE_LIST_FIELDS,
}));
