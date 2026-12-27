import { AgentPreview, billsPropose, inboxGet, mePermissions, suppliersGet, suppliersList, z } from '@erp/contract';
import { fingerprint } from '../../../mcp/audit.js';
import { pinOp } from '../../../mcp/run.js';
import { REGISTRY } from '../../../registry/index.js';
import { defineTool, deriveOpEventId } from '../../types.js';
import { ToolStop, type Lang, type ReadOp } from '../erp/shared.js';
import { approval, reader, type FinanceRuntime } from '../finance/runtime.js';

const name = 'document.draft_supplier_bill';
const input = z.union([
  z.strictObject({ itemId: z.uuid(), supplierId: z.uuid() }),
  z.strictObject({ itemId: z.uuid(), supplierName: z.string().trim().min(1).max(100) }),
]);
const ops = Object.freeze([mePermissions.name, inboxGet.name, suppliersList.name, suppliersGet.name, billsPropose.name]);

async function prepare(read: ReadOp, selection: z.output<typeof input>, lang: Lang) {
  const rights = await read(mePermissions, {});
  if (!['inbox.process', 'purchases.view', 'purchases.draft', 'partners.view'].every(p => rights.includes(p))) throw new ToolStop('denied');
  const { itemId } = selection;
  let supplierId: string;
  if ('supplierName' in selection) {
    const matches = await read(suppliersList, { exactName: true, search: { field: 'name', text: selection.supplierName }, limit: 2 });
    const match = matches.rows[0];
    if (matches.total !== 1 || !match?.active || match.name.normalize('NFC') !== selection.supplierName)
      throw new ToolStop('supplier_not_found');
    supplierId = match.id;
  } else supplierId = selection.supplierId;
  const item = await read(inboxGet, { id: itemId });
  // 1513 accepts manual entry from an unread item only. An extracted
  // invoice belongs to erp.draft_inbox_bill. Never detach the file or bypass its status.
  if (item.id !== itemId || !item.full || item.hrGate !== 'clear' || !item.firstFileId || item.files.length === 0
      || (item.external && !item.acceptedAtLocal) || item.duplicateOf || item.linkedId
      || (item.partnerId && item.partnerId !== supplierId)
      || !['received', 'not_read', 'failed'].includes(item.status)
      || (item.class !== null && !['supplier_invoice', 'other', 'unreadable'].includes(item.class))) {
    throw new ToolStop('manual_only');
  }
  const supplier = await read(suppliersGet, { supplierId });
  if (!supplier?.active || supplier.id !== supplierId) throw new ToolStop('supplier_not_found');
  const ar = lang === 'ar';
  const title = ar ? 'مسودة فاتورة مورد' : 'Brouillon de facture fournisseur';
  const label = (supplier.legalName || supplier.name).slice(0, 120);
  const preview = AgentPreview.parse({
    title, summary: [ar ? 'الوثيقة غير مقروءة. أكمل المبالغ في المشتريات.' : 'Document non lu. Montants à compléter dans les achats.'],
    diff: [{ field: 'supplier', label: ar ? 'المورد' : 'Fournisseur', before: null, after: label }],
    amounts: [],
    records: [
      { type: 'supplier_invoice', id: null, label: title, route: '/a/comptabilite/factures-fournisseurs', change: 'create' },
      { type: 'inbox_item', id: itemId, label: ar ? 'ربط الوثيقة' : 'Lier le document',
        route: '/a/inbox/boite?item=' + itemId, change: 'update' },
    ],
    needsPin: false, reversible: false,
  });
  const sourceDigest = fingerprint(name, {
    itemId, supplierId, label, files: item.files, status: item.status, classification: item.class,
    partnerId: item.partnerId, acceptedAt: item.acceptedAtLocal,
  });
  return { preview, sourceDigest, supplierId };
}

export function supplierBillTool(runtime: FinanceRuntime) {
  return defineTool({
    name, kind: 'write', agent: 'document', input, ops, requiredPermission: 'purchases.draft',
    async propose(ctx, raw) {
      ctx.signal.throwIfAborted();
      const selection = input.parse(raw);
      const { preview, sourceDigest } = await runtime.read(ctx, tx => prepare(reader(tx, ops, ctx.signal), selection, ctx.lang));
      return { preview, sourceDigest };
    },
    async commit(ctx, raw, clientEventId) {
      const { tx, stored, preview } = approval(ctx, name, input.parse(raw), clientEventId);
      const selection = input.parse(stored.logicalInput);
      let current;
      try {
        current = await prepare(reader(tx, ops, ctx.signal), selection, stored.lang);
      } catch (err) {
        if (err instanceof ToolStop) throw new ToolStop('stale_proposal');
        throw err;
      }
      if (stored.sourceDigest !== current.sourceDigest || fingerprint(name, current.preview) !== fingerprint(name, preview)) {
        throw new ToolStop('stale_proposal');
      }
      const entry = REGISTRY.get(billsPropose.name);
      if (entry?.op !== billsPropose || pinOp(billsPropose.name, entry)
          || !/^\s*SELECT\s+app\.propose_supplier_bill_with_source_once\(/i.test(entry.sql)) throw new ToolStop('op_not_allowed');
      ctx.signal.throwIfAborted();
      const payload = billsPropose.input.parse({
        clientEventId: deriveOpEventId(clientEventId, 0), inboxItemId: selection.itemId, header: { supplierId: current.supplierId },
      });
      const { id } = billsPropose.output.parse(await tx.run(entry, payload));
      return { resultRefs: [{ type: 'supplier_invoice', id }, { type: 'inbox_item', id: selection.itemId }] };
    },
  });
}
