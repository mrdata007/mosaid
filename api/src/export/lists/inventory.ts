import { column, type Column } from '../columns.js';
import { choice } from './labels.js';
import * as value from './values.js';

export const inventory: Record<string, Column[]> = {
  'stock.on_hand': [
    column('location', 'Emplacement', 'الموقع', 'text', 'locationName'),
    column('product', 'Produit', 'المنتج', 'text', value.product),
    column('batch', 'Lot', 'الدفعة', 'code', 'batchNumber'),
    column('expiry', 'Expiration', 'انتهاء الصلاحية', 'date', 'expiryDate'),
    column('qty', 'Quantité', 'الكمية', 'qty', 'qtyBase'),
    column('unit', 'Unité', 'الوحدة', 'code', 'unitCode'),
    column('id', 'Identifiant', 'المعرف', 'code', 'itemId'),
  ],
  'stock.items': [
    column('cost', 'Coût', 'التكلفة', 'money', 'unitCostCentimes', ['costs.view']),
    column('onHand', 'En stock', 'في المخزون', 'qty', 'usableQtyBase'), // BTP-006: as the screens, the scrap place (Rebut) left out
    column('product', 'Produit', 'المنتج', 'text', value.product),
    column('name', 'Nom', 'الاسم'),
    column('code', 'Référence interne', 'المرجع الداخلي', 'code'),
    column('unitCost', 'Coût unitaire', 'تكلفة الوحدة', 'money', 'unitCostCentimes', [
      'stock_value.view',
      'costs.view',
    ]),
    column('value', 'Valeur du stock', 'قيمة المخزون', 'money', 'valueCentimes', ['stock_value.view']),
    column('qty', 'En stock', 'في المخزون', 'qty', 'usableQtyBase'),
    column('usable', 'Disponible', 'متاح', 'qty', 'usableQtyBase'),
    column('damaged', 'Au rebut', 'في الإتلاف', 'qty', value.damaged),
    column('chip', 'État', 'الحالة', 'text', (r) => (Number(r.usableQtyBase) <= 0 ? 'Rupture' : r.belowMin === true ? 'Bas' : null)),
    column('unit', 'Unité', 'الوحدة', 'code', 'unitCode'),
    column('min', 'Quantité minimale', 'الكمية الدنيا', 'qty', 'minQtyBase'),
    column('price', 'Prix de vente', 'سعر البيع', 'money', 'salePriceCentimes', ['sale_prices.view']),
    column('id', 'Identifiant', 'المعرف', 'code', 'id'),
  ],
  'stock.moves': [
    choice('status', 'Statut', 'الحالة', 'delivery', () => 'posted'),
    column('date', 'Date', 'التاريخ', 'datetime', 'occurredAt'),
    choice('type', 'Type', 'النوع', 'move'),
    column('product', 'Produit', 'المنتج', 'text', value.product),
    column('location', 'Emplacement', 'الموقع', 'text', 'locationName'),
    column('batch', 'Lot', 'الدفعة', 'code', 'batchNumber'),
    column('qty', 'Quantité', 'الكمية', 'qty', 'qtyBase'),
    column('unit', 'Unité', 'الوحدة', 'code', 'unitCode'),
    column('value', 'Valeur', 'القيمة', 'money', 'valueCentimes', ['stock_value.view']),
    column('reason', 'Motif', 'السبب'),
    column('id', 'Identifiant', 'المعرف', 'code', 'id'),
  ],
  'transfers.list': [
    choice('status', 'Statut', 'الحالة', 'delivery', () => 'posted'),
    column('date', 'Date', 'التاريخ', 'datetime', 'occurredAt'),
    column('product', 'Produit', 'المنتج', 'text', (row, lang) => {
      const n = Number(row.lineCount ?? 0);
      if (n > 1) return lang === 'ar' ? `${n} أصناف` : `${n} articles`;
      return value.product(row);
    }),
    column('from', 'De', 'من', 'text', 'fromLocationName'),
    column('to', 'Vers', 'إلى', 'text', 'toLocationName'),
    column('qty', 'Quantité', 'الكمية', 'qty', 'qtyBase'),
    column('unit', 'Unité', 'الوحدة', 'code', 'unitCode'),
    column('batch', 'Lot', 'الدفعة', 'code', 'batchNumber'),
    column('reason', 'Motif', 'السبب'),
    column('id', 'Identifiant', 'المعرف', 'code', 'id'),
  ],
  // L3 (0590-0595), same columns as the screens (web/src/apps/inventaire/comptages.tsx, lots.tsx).
  'stock_counts.list': [
    column('reference', 'Numéro', 'الرقم', 'code', value.number),
    column('location', 'Emplacement', 'الموقع', 'text', 'locationName'),
    column('date', 'Date', 'التاريخ', 'datetime', 'startedAt'),
    column('lines', 'Lignes', 'السطور', 'int', 'lineCount'),
    column('counted', 'Comptées', 'المعدودة', 'int', 'countedCount'),
    column('differences', 'Écarts', 'الفروقات', 'int', 'differenceCount'),
    choice('status', 'Statut', 'الحالة', 'status'),
    column('posted', 'Validé le', 'تاريخ المصادقة', 'datetime', 'postedAt'),
    column('note', 'Note', 'ملاحظة'),
    column('id', 'Identifiant', 'المعرف', 'code', 'id'),
  ],
  'stock_lots.list': [
    column('item', 'Produit', 'المنتج', 'text', value.product),
    column('lot', 'Lot', 'الدفعة', 'code', 'batchNumber'),
    column('expiry', 'Expiration', 'انتهاء الصلاحية', 'date', 'expiryDate'),
    choice('state', 'Périmé', 'منتهي الصلاحية', 'yesNo', 'expired'),
    column('location', 'Emplacement', 'الموقع', 'text', 'locationName'),
    column('qty', 'Quantité', 'الكمية', 'qty', 'qtyBase'),
    column('unit', 'Unité', 'الوحدة', 'code', 'unitCode'),
    column('id', 'Identifiant', 'المعرف', 'code', 'id'),
  ],
  'batches.list': [
    column('product', 'Produit', 'المنتج', 'text', value.product),
    column('batch', 'Lot', 'الدفعة', 'code', 'batchNumber'),
    column('expiry', 'Expiration', 'انتهاء الصلاحية', 'date', 'expiryDate'),
    column('qty', 'Quantité', 'الكمية', 'qty', 'qtyBase'),
    column('unit', 'Unité', 'الوحدة', 'code', 'unitCode'),
    column('id', 'Identifiant', 'المعرف', 'code', 'id'),
  ],
  'runs.list': [
    column('source', 'Projet', 'المشروع', 'text', 'projectName'),
    column('reference', 'Référence', 'المرجع', 'code', value.number),
    column('start', 'Début', 'البداية', 'datetime', 'createdAt'),
    column('product', 'Produit', 'المنتج', 'text', 'productName'),
    choice('check', 'À vérifier', 'للتحقق', 'yesNo', 'needsCheck'),
    column('qty', 'Quantité', 'الكمية', 'qty', 'quantity'),
    column('unit', 'Unité', 'الوحدة', 'code', 'unitCode'),
    choice('abnormal', 'Anomalie', 'خلل', 'yesNo', 'isAbnormal'),
    column('end', 'Fin', 'النهاية', 'datetime', 'closedAt'),
    choice('status', 'Statut', 'الحالة', 'run'),
    column('id', 'Identifiant', 'المعرف', 'code', 'id'),
  ],
};
