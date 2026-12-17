import { inboxBillArithmetic, inboxGet, mePermissions, suppliersGet } from '@erp/contract';
import { verifyInvoice } from '../../verify/invoice.js';
import { verifyLegalIds } from '../../verify/legal-ids.js';
import { ToolStop, type Lang, type Prepared, type ReadOp } from './shared.js';

// Only the current selection supplies the item. Never substitute digits in a supplier identity.
export async function prepareInboxBill(read: ReadOp, lang: Lang, itemId: string): Promise<Prepared> {
  const rights = await read(mePermissions, {});
  if (!['inbox.process', 'purchases.view', 'purchases.draft', 'partners.view'].every(p => rights.includes(p)))
    throw new ToolStop('denied');
  const item = await read(inboxGet, { id: itemId });
  const f = item.fields;
  if (item.id !== itemId || !item.full || item.hrGate !== 'clear' || (item.external && !item.acceptedAtLocal)
      || item.class !== 'supplier_invoice' || item.status !== 'needs_check' || !item.partnerId
      || !((item.checkReason === 'partner_suggested' && item.matchBasis === 'name')
        || (item.checkReason === 'no_draft_right' && item.matchBasis === 'ice'))
      || item.duplicateOf || item.linkedId || item.linkedType || !item.firstFileId || !item.files.length
      || !f || f.lowConfidence.length || !f.lines.length || !f.documentDate || !f.reference?.trim()
      || !f.totalCentimes || f.vatCentimes === null || f.vatCentimes > f.totalCentimes)
    throw new ToolStop('manual_only');
  const arithmetic = await read(inboxBillArithmetic, { id: itemId });
  if (!arithmetic || arithmetic.vat !== f.vatCentimes || arithmetic.lines.length !== f.lines.length)
    throw new ToolStop('manual_only');
  const check = verifyInvoice({
    htCentimes: arithmetic.ht, vatCentimes: arithmetic.vat, totalCentimes: f.totalCentimes,
    lines: arithmetic.lines.map((line, i) => ({
      qty: f.lines[i]!.qty, totalCentimes: f.lines[i]!.totalCentimes,
      htCentimes: line.ht, unitHtCentimes: line.unit, vatRateBp: line.rate,
    })),
  }, new Set(arithmetic.lines.map(line => line.rate))); // SQL validates every rate against the VAT schedule.
  if (check.status !== 'valid' || check.issues.length) throw new ToolStop('manual_only');
  const supplierId = item.partnerId;
  const supplier = await read(suppliersGet, { supplierId });
  if (!supplier?.active || supplier.id !== supplierId) throw new ToolStop('supplier_not_found');
  const label = supplier.legalName || supplier.name;
  if (!label.trim() || label.length > 200 || /\p{Nd}/u.test(label.replace(/[0-9]/g, '')) || /[\p{Cc}\p{Cf}]/u.test(label)
      || (item.matchBasis === 'ice' && !f.partnerIce)
      || (f.partnerIce !== null && (supplier.ice !== f.partnerIce || verifyLegalIds({ ice: f.partnerIce }).issues.length))
      || (item.matchBasis === 'name' && (!f.partnerName || ![supplier.name, supplier.legalName].includes(f.partnerName))))
    throw new ToolStop('manual_only');

  const ar = lang === 'ar';
  const title = ar ? 'مسودة فاتورة مورد' : 'Brouillon de facture fournisseur';
  return {
    requiredPermission: 'purchases.draft',
    payload: { id: itemId, supplierId, expected: { fields: f, supplier: label, fileId: item.firstFileId, arithmetic } },
    preview: {
      title,
      summary: [ar ? 'تحقق من المورد والسطور في المستند قبل الموافقة. لن يتم ترحيل الفاتورة.'
        : 'Vérifiez le fournisseur et les lignes sur le document avant accord. Aucune comptabilisation.'],
      diff: [
        { field: 'supplier', label: ar ? 'المورد' : 'Fournisseur', before: null, after: label },
        { field: 'date', label: ar ? 'تاريخ الفاتورة' : 'Date de facture', before: null, after: f.documentDate },
        { field: 'due', label: ar ? 'الاستحقاق' : 'Échéance', before: null, after: f.dueDate },
        { field: 'lines', label: ar ? 'عدد السطور' : 'Nombre de lignes', before: null, after: String(f.lines.length) },
      ],
      amounts: [
        { label: ar ? 'الضريبة' : 'TVA', centimes: f.vatCentimes, currency: 'MAD' },
        { label: ar ? 'المجموع مع الضريبة' : 'Total TTC', centimes: f.totalCentimes, currency: 'MAD' },
      ],
      records: [
        { type: 'supplier_invoice', id: null, label: title, route: '/a/comptabilite/factures-fournisseurs', change: 'create' },
        { type: 'inbox_item', id: itemId, label: ar ? 'ربط المستند' : 'Lier le document',
          route: '/a/inbox/boite?item=' + itemId, change: 'update' },
      ],
      needsPin: false, reversible: false,
    },
  };
}
