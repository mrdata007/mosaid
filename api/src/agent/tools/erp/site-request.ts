import { chantiersGet, itemsList, mePermissions, unitsList } from '@erp/contract';
import { parseSiteRequest } from '../../site-request.js';
import { ToolStop, type Lang, type Prepared, type ReadOp } from './shared.js';

function display(value: string) {
  if (!value.trim() || value.length > 200 || /[\p{C}\p{Zl}\p{Zp}]|(?![0-9])\p{Nd}/u.test(value))
    throw new ToolStop('invalid_input');
  return value;
}

export async function prepareSiteRequest(
  read: ReadOp, lang: Lang, input: { projectId: string; request: string },
): Promise<Prepared> {
  const parsed = parseSiteRequest(input.request);
  if (!parsed) throw new ToolStop('invalid_input');
  const { projectId } = input;
  const permissions = await read(mePermissions, {});
  if (!permissions.includes('site_requests.draft') || !permissions.includes('sites.view')) throw new ToolStop('denied');
  const site = await read(chantiersGet, { projectId });
  if (!site || site.projectId !== projectId) throw new ToolStop('not_found');
  if (site.archived || !['draft', 'accepted'].includes(site.projectStatus)) throw new ToolStop('invalid_transition');
  const matches = (await read(itemsList, {})).filter(i => i.active && i.code === parsed.code);
  if (matches.length > 1) throw new ToolStop('ambiguous_item');
  const item = matches[0];
  if (!item || item.itemType !== 'stockable') throw new ToolStop('item_not_found');
  const unit = (await read(unitsList, {})).find(u => u.id === item.baseUnitId);
  if (!unit) throw new ToolStop('invalid_unit');
  const ar = lang === 'ar';
  const title = ar ? 'طلب مواد للورش' : 'Demande de matériel de chantier';
  return {
    requiredPermission: 'site_requests.draft',
    payload: { projectId, neededOn: null, note: '', lines: [
      { itemId: item.id, unitId: unit.id, qty: parsed.quantity, text: '', photoPath: null },
    ] },
    preview: {
      title,
      summary: [ar ? 'سيُسجّل الطلب دون شراء أو تحويل للمخزون.' :
        'La demande sera enregistrée sans commande ni transfert de stock.'],
      diff: [
        { field: 'site', label: ar ? 'الورش' : 'Chantier', before: null, after: display(site.name) },
        { field: 'item', label: ar ? 'المادة' : 'Article', before: null, after: display(item.code + ' · ' + display(item.name)) },
        { field: 'quantity', label: ar ? 'الكمية' : 'Quantité', before: null, after: display(parsed.quantity + ' ' + display(unit.code)) },
      ],
      amounts: [], needsPin: false, reversible: false,
      records: [{ type: 'site_request', id: null, change: 'create', label: title, route: '/a/chantiers/demandes' }],
    },
  };
}
