import { inboxGet, z } from '@erp/contract';
import { defineTool } from '../../types.js';
import { verifyLegalIds } from '../../verify/legal-ids.js';
import { reader, type FinanceRuntime } from '../finance/runtime.js';
import { ToolStop } from '../erp/shared.js';
import { supplierBillTool } from './supplier-bill.js';

const input = z.strictObject({ itemId: z.uuid() });
const ops = Object.freeze([inboxGet.name]);

export function documentTools(runtime: FinanceRuntime) {
  function inspect(name: string, arithmetic: boolean) {
    return defineTool({
      kind: 'read', name, agent: 'document', input, ops,
      async run(ctx, raw) {
        const { itemId } = input.parse(raw);
        ctx.signal.throwIfAborted();
        return runtime.read(ctx, async tx => {
          const doc = await reader(tx, ops, ctx.signal)(inboxGet, { id: itemId, includeArithmetic: arithmetic });
          if (doc.id !== itemId || !doc.full || doc.hrGate !== 'clear' || (doc.external && !doc.acceptedAtLocal)
              || doc.class !== 'supplier_invoice' || !doc.fields) throw new ToolStop('document_unavailable');
          const f = doc.fields;
          const route = '/a/inbox/boite?item=' + itemId;
          // Document prose, file IDs, sender data and partner identifiers
          // never enter a tool prompt or become action arguments.
          const data = arithmetic
            ? { arithmetic: doc.arithmetic ?? { status: 'incomplete', codes: ['missing'] },
                ice: f.partnerIce === null ? 'missing' : verifyLegalIds({ ice: f.partnerIce }).issues.length ? 'invalid' : 'valid' }
            : { status: doc.status, documentDate: f.documentDate, dueDate: f.dueDate,
                totalCentimes: f.totalCentimes, vatCentimes: f.vatCentimes, lowConfidence: f.lowConfidence,
                lines: f.lines.map(({ qty, totalCentimes }) => ({ qty, totalCentimes })) };
          return { rows: [{ route, itemId, ...data }], resultRefs: [{ type: 'inbox_item', id: itemId }] };
        });
      },
    });
  }
  return {
    readExtraction: inspect('document.read_extraction', false),
    verifyInvoice: inspect('document.verify_invoice', true),
    draftSupplierBill: supplierBillTool(runtime),
  };
}
