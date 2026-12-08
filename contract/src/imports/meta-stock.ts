// Import targets T2 "Articles", T3 "Stock d'ouverture" and T3b "Stock d'ouverture chantier" (pack)
// (plan 2026-11-19 §3 T2, T3, T3b): the columns as the web and the API see them. The line rules live
// in api/src/imports/targets/{items,stock-opening,site-opening-stock}.ts.
import { withArabic } from './ar-texts.js';
import type { ImportFieldDef, ImportTargetMeta } from './fields.js';

const ITEM_FIELDS: readonly ImportFieldDef[] = [
  {
    key: 'code',
    labelFr: 'Code',
    labelAr: 'الرمز',
    aliases: ['Code article', 'Référence', 'Réf', 'Ref', 'Référence interne', 'SKU', 'Item code', 'Internal Reference', 'default_code', 'المرجع', 'المرجع الداخلي', 'رمز السلعة'],
    kind: 'code',
    example: 'CIM-35',
    help: '40 caractères au plus. Vide : Mosaid donne le prochain numéro IT-nnnn.',
  },
  {
    key: 'name',
    labelFr: 'Désignation',
    labelAr: 'التسمية',
    aliases: ['Nom', 'Nom du produit', 'Nom produit', "Nom de l'article", "Nom d'article", 'Article', 'Libellé', 'Produit', 'Description', 'Nom article', 'Name', 'Product name', 'السلعة', 'المنتج', 'اسم السلعة', 'اسم المنتج'],
    required: true,
    kind: 'text',
    example: 'Ciment CPJ 35 sac 50 kg',
    help: '120 caractères au plus.',
  },
  {
    key: 'unit',
    labelFr: 'Unité',
    labelAr: 'الوحدة',
    aliases: ['Unités', 'Unité de mesure', 'Unité de base', 'UdM', 'UoM', 'Unit', 'Unit of Measure', 'uom_id', 'وحدة القياس'],
    required: true,
    kind: 'text',
    example: 'sac',
    help: "Code d'une unité de Mosaid. Inconnue : refusée, sauf si « Créer les unités manquantes » est coché.",
  },
  {
    key: 'salePrice',
    labelFr: 'Prix de vente',
    labelAr: 'ثمن البيع',
    aliases: ['Prix', 'Prix unitaire', 'PV', 'Prix de vente unitaire', 'Sale price', 'Sales Price', 'list_price', 'السعر', 'سعر البيع'],
    kind: 'money',
    example: '78,50',
    help: "En dirhams, HT ou TTC selon le réglage de la société (indiqué à l'écran). Un prix sans TVA utilise le taux choisi pour le fichier.",
    helpAr: "بالدرهم، دون الضريبة أو مع الضريبة حسب إعداد الشركة. تُطبّق النسبة المختارة للملف على السعر الذي لا تصاحبه نسبة ضريبية.",
    needs: ['sale_prices.view'],
  },
  {
    key: 'vatRate',
    labelFr: 'TVA %',
    labelAr: 'الضريبة على القيمة المضافة',
    aliases: ['TVA', 'Taux TVA', 'Taux de TVA', 'VAT', 'Tax', 'taxes_id', 'Taxes à la vente', 'Taxes clients', 'Taxes client', 'Customer Taxes', 'Sales Taxes', 'الضريبة'],
    kind: 'decimal',
    example: '20',
    help: 'Un taux actif de la société (20, 14, 10, 7, 0…). Un libellé Odoo « 20% 80 » donne 20.',
    needs: ['sale_prices.view'],
  },
  {
    key: 'minQty',
    labelFr: 'Stock minimum',
    labelAr: 'الحد الأدنى للمخزون',
    aliases: ['Stock min', 'Minimum', 'Seuil', 'Seuil de réapprovisionnement', 'Qté min', 'Quantité minimum', 'Quantité minimale', 'Min qty', 'الحد الأدنى', 'الكمية الدنيا'],
    kind: 'decimal',
    example: '20',
    help: "Dans l'unité de base, 3 décimales au plus.",
  },
  {
    key: 'tracksBatches',
    labelFr: 'Suivi par lot',
    labelAr: 'تتبع الدفعات',
    aliases: ['Suivi par lots', 'Par lot', 'Suivi lot', 'Lot', 'Tracks batches', 'Batch', 'tracking', 'Suivi', 'Tracking'],
    kind: 'boolean',
    example: 'non',
    help: "oui / non, ou Odoo : Aucun suivi / Par lots / Par numéro de série. Un article suivi par lot n'accepte pas de stock d'ouverture importé.",
  },
  {
    key: 'weightGrams',
    labelFr: 'Poids (g)',
    labelAr: 'الوزن (غ)',
    aliases: ['Poids g', 'Poids en grammes', 'Poids (grammes)', 'Weight (g)', 'Weight in grams', 'الوزن بالغرام'],
    kind: 'integer',
    example: '50000',
    help: 'En grammes, nombre entier.',
  },
  {
    key: 'weightKg',
    labelFr: 'Poids (kg)',
    labelAr: 'الوزن (كغ)',
    // Odoo's own weight column is in kilograms (decimal): a plain « Poids » / « Weight » is kg, never grams.
    aliases: ['Poids', 'Poids kg', 'Poids en kg', 'Poids en kilogrammes', 'Poids net', 'Weight', 'Weight (kg)', 'Weight in kg', 'الوزن', 'الوزن بالكيلوغرام'],
    kind: 'decimal',
    example: '2,5',
    help: 'En kilogrammes (décimal, comme Odoo) : converti en grammes. « Poids (g) » reste en grammes.',
  },
  {
    key: 'barcode',
    labelFr: 'Code-barres',
    labelAr: 'الباركود',
    aliases: ['Code barre', 'Code barres', 'EAN', 'EAN13', 'GTIN', 'Barcode'],
    kind: 'code',
    example: '6111234567890',
    help: "Un code, pour l'unité de base.",
  },
  { key: 'cost', labelFr: 'Coût', labelAr: 'التكلفة', aliases: ['Coût unitaire', 'Cost', 'standard_price', 'تكلفة الوحدة'], kind: 'money', example: '8,25', needs: ['costs.edit'] },
  { key: 'category', labelFr: 'Catégorie de produits', labelAr: 'فئة المنتجات', aliases: ['Catégorie de produit', 'Catégorie', 'Product Category', 'categ_id'], kind: 'text', example: 'Test / Série' },
  { key: 'itemType', labelFr: 'Type', labelAr: 'النوع', aliases: ['Type de produit', 'Product Type', 'detailed_type'], kind: 'text', example: 'Consommable' },
  {
    key: 'isStorable',
    labelFr: "Suivi de l'inventaire",
    labelAr: 'تتبع المخزون',
    // Odoo 18: type « Biens » (consu) is stockable only when this box is ticked.
    aliases: ['is_storable', 'Suivre l’inventaire', "Suivre l'inventaire", 'Suivi de l’inventaire', "Suivi d'inventaire", 'Track Inventory', 'Is Storable', 'Storable'],
    kind: 'boolean',
    example: 'non',
    help: "oui / non (Odoo 18). Avec le type « Biens » : oui = stockable, non = consommable.",
  },
];

/** The columns shared by both opening-stock targets, after the place column. */
const OPENING_FIELDS: readonly ImportFieldDef[] = [
  {
    key: 'item',
    labelFr: 'Code article',
    labelAr: 'رمز السلعة',
    aliases: ['Article', 'Code', 'Référence', 'Réf', 'Ref article', 'Item code', 'المرجع', 'السلعة'],
    required: true,
    kind: 'code',
    example: 'CIM-35',
    help: "Le code d'un article de Mosaid.",
  },
  {
    key: 'qty',
    labelFr: 'Quantité',
    labelAr: 'الكمية',
    aliases: ['Qté', 'Qte', 'Quantité en stock', 'Stock', 'Quantity', 'Qty', 'الكمية في المخزون'],
    required: true,
    kind: 'decimal',
    example: '120',
    help: "Dans l'unité de base de l'article, plus que 0, 3 décimales au plus.",
  },
  {
    key: 'unitCost',
    labelFr: 'Coût unitaire',
    labelAr: 'تكلفة الوحدة',
    aliases: ['Cout unitaire', 'Prix unitaire', 'PU', "Prix d'achat", 'CMUP', 'Coût', 'Unit cost', 'التكلفة'],
    kind: 'money',
    example: '62,00',
    help: "Coût unitaire OU Valeur totale. Mosaid calcule coût × quantité. Sur la base de coût de la société (HT ou TTC, indiquée à l'écran).",
  },
  {
    key: 'totalValue',
    labelFr: 'Valeur totale',
    labelAr: 'القيمة الإجمالية',
    aliases: ['Valeur', 'Valeur du stock', 'Montant', 'Total', 'Total value', 'القيمة'],
    kind: 'money',
    example: '7 440,00',
    help: 'Valeur de toute la quantité, à la place du coût unitaire.',
  },
];

export const ITEMS_IMPORT_META: ImportTargetMeta = withArabic({
  key: 'items',
  labelFr: 'Articles',
  pack: false,
  maxRows: 20_000,
  partial: true,
  needs: ['catalog.edit'],
  fields: ITEM_FIELDS,
});

export const STOCK_OPENING_IMPORT_META: ImportTargetMeta = withArabic({
  key: 'stock_opening',
  labelFr: "Stock d'ouverture",
  pack: false,
  maxRows: 5000,
  partial: true,
  needs: ['stock.post'],
  fields: [
    {
      key: 'location',
      labelFr: 'Dépôt',
      labelAr: 'المستودع',
      aliases: ['Depot', 'Emplacement', 'Magasin', 'Entrepôt', 'Location', 'Warehouse', 'المخزن'],
      kind: 'text',
      example: 'Dépôt',
      help: "Nom d'un dépôt ou d'un véhicule. Vide : le dépôt choisi à l'écran (sinon le dépôt par défaut).",
    },
    ...OPENING_FIELDS,
  ],
});

export const SITE_OPENING_STOCK_IMPORT_META: ImportTargetMeta = withArabic({
  key: 'site_opening_stock',
  labelFr: "Stock d'ouverture chantier",
  pack: true,
  maxRows: 5000,
  partial: true,
  needs: ['stock.post', 'sites.view'],
  fields: [
    {
      key: 'site',
      labelFr: 'Chantier',
      labelAr: 'الورش',
      aliases: ['Nom du chantier', 'Magasin chantier', 'Magasin du chantier', 'Site', 'Projet', 'الورشة'],
      required: true,
      kind: 'text',
      example: 'Villa Anfa',
      help: 'Nom du chantier (ou de son magasin). Seulement un magasin de chantier en mode suivi.',
    },
    ...OPENING_FIELDS,
  ],
});
