import { contactPhoneUpdate, customersGet, mePermissions, suppliersGet } from '@erp/contract';
import { parseContactPhone } from '../../contact-phone-request.js';
import { ToolStop, type Lang, type Prepared, type ReadOp } from './shared.js';

const contact = (read: ReadOp, kind: 'customer' | 'supplier', id: string) =>
  kind === 'customer' ? read(customersGet, { customerId: id }) : read(suppliersGet, { supplierId: id });

export async function prepareContactPhone(read: ReadOp, lang: Lang,
  { partnerId, request }: { partnerId: string; request: string }): Promise<Prepared> {
  const parsed = parseContactPhone(request);
  if (!parsed) throw new ToolStop('invalid_input');
  const { kind, phone } = parsed;
  const rights = await read(mePermissions, {});
  if (!rights.includes('partners.view') || !rights.includes('partners.edit')) throw new ToolStop('denied');
  const row = await contact(read, kind, partnerId);
  if (!row || row.id !== partnerId) throw new ToolStop('not_found');
  if (!row.active || row.phone === phone) throw new ToolStop('invalid_transition');
  if (!row.name.trim() || row.name.length > 100 || /[\p{C}\p{Zl}\p{Zp}]|(?![0-9])\p{Nd}/u.test(row.name) ||
      (row.phone !== null && !/^[+()0-9 .-]{1,40}$/u.test(row.phone))) throw new ToolStop('invalid_input');
  const supplier = kind === 'supplier';
  const ar = lang === 'ar';
  return {
    requiredPermission: 'partners.edit',
    payload: { kind, partnerId, expectedName: row.name, previousPhone: row.phone, phone },
    preview: {
      title: supplier ? (ar ? 'تغيير هاتف المورد' : 'Modifier le téléphone du fournisseur') :
        (ar ? 'تغيير هاتف الزبون' : 'Modifier le téléphone du client'),
      summary: [row.name, ar ? 'لن يتم إرسال أي رسالة.' : 'Aucun message ne sera envoyé.'],
      diff: [{ field: 'phone', label: ar ? 'الهاتف' : 'Téléphone', before: row.phone, after: phone }],
      amounts: [], needsPin: false, reversible: true,
      records: [{ type: kind, id: partnerId, label: row.name, change: 'update',
        route: supplier ? '/a/achats/fournisseurs' : '/a/ventes/clients' }],
    },
  };
}

export async function verifyContactPhone(read: ReadOp, payload: Prepared['payload'], event: string, id: string) {
  const data = contactPhoneUpdate.input.parse({ ...payload, clientEventId: event });
  if (id !== data.partnerId) throw new ToolStop('stale_proposal');
  const row = await contact(read, data.kind, id);
  if (!row || row.id !== id || !row.active || row.name !== data.expectedName || row.phone !== data.phone)
    throw new ToolStop('stale_proposal');
  return { resultRefs: [{ type: data.kind, id }] };
}
