import { itemsGet, locationsList, mePermissions, stockByLocation } from '@erp/contract';
import { parseTransferRequest } from '../../transfer-request.js';
import { ToolStop, type Lang, type Prepared, type ReadOp } from './shared.js';

const key = (s: string) => s.normalize('NFC').toLowerCase();
function checkLabel(s: string) {
  if (!s.trim() || s !== s.trim() || s.length > 80 || /[\p{C}\p{Zl}\p{Zp}]|(?![0-9])\p{Nd}/u.test(s))
    throw new ToolStop('invalid_input');
}

export async function prepareTransfer(read: ReadOp, lang: Lang, input: { itemId: string; request: string }): Promise<Prepared> {
  const args = parseTransferRequest(input.request);
  if (!args) throw new ToolStop('invalid_input');
  const rights = await read(mePermissions, {});
  if (!rights.includes('purchases.draft') || !rights.includes('stock.view_movements')) throw new ToolStop('denied');
  const item = await read(itemsGet, { itemId: input.itemId });
  if (!item || item.id !== input.itemId || !item.active || item.itemType !== 'stockable' || item.tracksBatches)
    throw new ToolStop('invalid_transition');
  [item.code, item.name, item.unitCode].forEach(checkLabel);
  const locations = await read(locationsList, {});
  function warehouse(name: string) {
    const matches = locations.filter(l => l.active && key(l.name) === key(name));
    const l = matches[0];
    if (matches.length !== 1 || !l || l.kind !== 'warehouse') throw new ToolStop('invalid_transition');
    checkLabel(l.name);
    return l;
  }
  const source = warehouse(args.from);
  const target = warehouse(args.to);
  if (source.id === target.id) throw new ToolStop('invalid_transition');
  const levels = await read(stockByLocation, { itemIds: [item.id] });
  const available = levels.filter(l => l.itemId === item.id && l.locationId === source.id);
  const row = available[0];
  if (available.length !== 1 || !row?.active || row.locationKind !== 'warehouse'
      || row.locationName !== source.name || !/^\d+(\.\d+)?$/.test(row.qtyBase)
      || BigInt(row.qtyBase.split('.')[0]!) < BigInt(args.qtyBase)) throw new ToolStop('invalid_transition');
  const ar = lang === 'ar';
  const title = ar ? 'مسودة تحويل بين مستودعين' : 'Brouillon de transfert entre dépôts';
  return {
    requiredPermission: 'purchases.draft',
    payload: { fromLocationId: source.id, toLocationId: target.id, lines: [{ itemId: item.id, batchId: null, qtyBase: args.qtyBase }], note: null },
    preview: {
      title, summary: [ar ? 'لا يتغير المخزون. أكّد التحويل يدوياً في المقترحات.' : 'Aucun mouvement. Validez ensuite le transfert dans les propositions de Mosaid IA.'],
      diff: [
        { field: 'item', label: ar ? 'المادة' : 'Article', before: null, after: item.code + ' · ' + item.name },
        { field: 'location', label: ar ? 'من مستودع إلى آخر' : 'Dépôt de départ et arrivée', before: source.name, after: target.name },
        { field: 'quantity', label: ar ? 'الكمية المنقولة' : 'Quantité transférée', before: null, after: args.qtyBase + ' ' + item.unitCode },
      ],
      records: [{ type: 'ai_draft', id: null, label: title, route: '/a/inbox/propositions-ia', change: 'create' }],
      amounts: [], needsPin: false, reversible: false,
    },
  };
}
