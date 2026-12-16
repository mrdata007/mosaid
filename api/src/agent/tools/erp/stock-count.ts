import { locationsList, mePermissions, stockCountsList } from '@erp/contract';
import { ToolStop, type Lang, type Prepared, type ReadOp } from './shared.js';

// A whole-warehouse sheet records no counted quantities. A person enters the
// actual counts and handles any stock correction separately in inventory.
export async function prepareStockCount(read: ReadOp, lang: Lang): Promise<Prepared> {
  const rights = await read(mePermissions, {});
  if (!['stock.post', 'stock.view_movements'].every(p => rights.includes(p))) throw new ToolStop('denied');
  const defaults = (await read(locationsList, {})).filter(l => l.active && l.isDefault);
  const location = defaults[0];
  if (defaults.length !== 1 || !location || location.kind !== 'warehouse' || !location.name.trim()
      || location.name.length > 80 || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]|(?![0-9])\p{Nd}/u.test(location.name)) throw new ToolStop('invalid_transition');
  const drafts = await read(stockCountsList, { filters: ['draft'], limit: 80 });
  if (drafts.total !== drafts.rows.length || drafts.rows.some(d => d.locationId === location.id))
    throw new ToolStop('invalid_transition');
  const ar = lang === 'ar';
  const title = ar ? 'مسودة جرد كامل' : 'Brouillon d’inventaire complet';
  return {
    requiredPermission: 'stock.post',
    payload: { locationId: location.id, itemIds: null, area: null, note: null },
    preview: {
      title,
      summary: [ar ? 'يشمل كل المواد الموجودة في المستودع الافتراضي عند إنشاء المسودة.'
        : 'Tous les articles en stock dans le dépôt par défaut à la création de la fiche.',
        ar ? 'أدخل الكميات يدوياً بعد العد. لن يتغير المخزون الآن.'
          : 'Quantités à saisir après comptage. Aucun mouvement de stock à cette étape.'],
      diff: [{ field: 'location', label: ar ? 'المستودع' : 'Dépôt', before: null, after: location.name }],
      amounts: [],
      records: [{ type: 'stock_count', id: null, label: title, route: '/a/inventaire/ajustements', change: 'create' }],
      needsPin: false, reversible: false,
    },
  };
}
