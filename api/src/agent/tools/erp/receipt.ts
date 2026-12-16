import {
  AgentPreview, itemsList, locationsList, mePermissions, PositiveQty, purchaseOrdersGet, suppliersGet, unitsList,
} from '@erp/contract';
import { ToolStop, type Lang, type Prepared, type ReadOp } from './shared.js';

const localDay = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Africa/Casablanca' });

// purchase_orders.get returns numeric(14,3) strings. Compare quantities as
// thousandths, never rounding a residual or multiplying by a pack size.
function milli(value: string): number {
  if (!/^[0-9]{1,11}(?:\.[0-9]{1,3})?$/u.test(value)) throw new ToolStop('invalid_quantity');
  const [whole, fraction = ''] = value.split('.');
  return Number(whole) * 1000 + Number(fraction.padEnd(3, '0'));
}

// A preview must show the actual label. Do not replace digits or truncate it.
function label(value: string): string {
  if (!value.trim() || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]|(?![0-9])\p{Nd}/u.test(value)) throw new ToolStop('invalid_value');
  return value;
}

export async function prepareReceipt(
  read: ReadOp, lang: Lang, input: { purchaseOrderId: string }, now: Date,
): Promise<Prepared> {
  const requiredPermission = 'purchases.manage';
  const permissions = await read(mePermissions, {});
  if (!permissions.includes(requiredPermission) || !permissions.includes('purchases.view')) throw new ToolStop('denied');
  const order = await read(purchaseOrdersGet, { purchaseOrderId: input.purchaseOrderId });
  if (!order || order.id !== input.purchaseOrderId) throw new ToolStop('not_found');
  if (order.status !== 'sent' || !order.displayNumber || order.projectId != null ||
      !['nothing', 'partial'].includes(order.receiptStatus) || order.receipts.some(r => r.status === 'draft'))
    throw new ToolStop('invalid_transition');

  const supplier = await read(suppliersGet, { supplierId: order.supplierId });
  if (!supplier?.active || supplier.id !== order.supplierId || supplier.name !== order.supplierName)
    throw new ToolStop('supplier_not_found');
  const defaults = (await read(locationsList, {})).filter(l => l.isDefault && l.active);
  const warehouse = defaults[0];
  if (defaults.length !== 1 || warehouse?.kind !== 'warehouse') throw new ToolStop('invalid_location');
  const items = new Map((await read(itemsList, {})).map(i => [i.id, i]));
  const units = new Map((await read(unitsList, {})).map(u => [u.id, u.code]));
  const expectedDate = localDay.format(now);
  const t = (fr: string, ar: string) => lang === 'ar' ? ar : fr;
  const lines = [];
  const diff = [];
  const seen = new Set<string>();
  let position = 0;
  for (const line of [...order.lines].sort((a, b) => a.position - b.position)) {
    if (line.position <= position || seen.has(line.poLineId)) throw new ToolStop('invalid_value');
    seen.add(line.poLineId);
    position = line.position;
    const item = line.itemId && items.get(line.itemId);
    if (!item || !item.active || item.tracksBatches || item.itemType === 'service' ||
        line.serviceUnit != null || item.name !== line.itemName) throw new ToolStop('invalid_item');
    const unit = units.get(item.baseUnitId);
    if (!line.unitId || !units.has(line.unitId) || !unit) throw new ToolStop('invalid_unit');
    const remaining = milli(line.remainingQtyBase);
    const ordered = milli(line.orderedQtyBase);
    if (!ordered || milli(line.overQtyBase) !== 0 || ordered !== milli(line.receivedQty) + remaining)
      throw new ToolStop('invalid_quantity');
    if (!remaining) continue;
    const qty = remaining / 1000;
    if (!PositiveQty.safeParse(qty).success) throw new ToolStop('invalid_quantity');
    if (lines.length >= 40) throw new ToolStop('preview_too_large');
    lines.push({ itemId: item.id, unitId: item.baseUnitId, qty, poLineId: line.poLineId });
    diff.push({
      field: 'line_' + position, label: t('Ligne de commande ', 'بند الطلب ') + position, before: null,
      after: label(item.code) + ' · ' + label(item.name) + ' × ' + qty + ' ' + label(unit),
    });
  }
  if (!lines.length) throw new ToolStop('invalid_quantity');
  const title = t('Préparer un brouillon de réception', 'إعداد مسودة استلام');
  const preview = AgentPreview.safeParse({
    title,
    summary: [
      t('Commande ', 'طلب الشراء ') + label(order.displayNumber),
      t('Fournisseur · ', 'المورد · ') + label(supplier.name),
      t('Entrepôt · ', 'المستودع · ') + label(warehouse.name),
      t('Date de réception · ', 'تاريخ الاستلام · ') + expectedDate,
      t('Tout le reliquat en unités de base. Aucun mouvement de stock.',
        'جميع الكميات المتبقية بالوحدات الأساسية. لن تتغير كميات المخزون.'),
    ],
    diff, amounts: [],
    records: [{ type: 'receipt', id: null, label: t('Réception en brouillon', 'مسودة استلام'),
      route: '/a/achats/receptions', change: 'create' }],
    needsPin: false, reversible: true,
  });
  if (!preview.success) throw new ToolStop('preview_too_large');
  return {
    requiredPermission, preview: preview.data,
    payload: { supplierId: supplier.id, purchaseOrderId: order.id, photoPath: null,
      expectedLocationId: warehouse.id, expectedDate, lines },
  };
}
