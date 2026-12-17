import { z, isPlanReadOp, isPayrollOp } from '@erp/contract';
import { pinOp } from '../../../mcp/run.js';
import type { RegistryEntry } from '../../../op-registry.js';
import { REGISTRY } from '../../../registry/index.js';

const label = z.string().trim().min(1).max(100);
const line = z.strictObject({ item: label, quantity: z.number().int().positive().max(999999) });
const customer = z.strictObject({ name: label });
const quote = z.strictObject({ quoteId: z.uuid() });
const invoice = z.strictObject({ invoiceId: z.uuid() });

// Static catalogue only. B2 owns approval state and supplies the approved action
// and client event key. Neither may be supplied as model input.
export const erpSales = {
  resolveCustomer: { input: customer, reads: ['customers.list'] },
  createSupplier: { input: z.strictObject({ name: label }), reads: ['suppliers.list'], write: 'suppliers.create' },
  createCustomer: { input: customer.extend({ isCompany: z.boolean().optional() }),
    reads: ['customers.list'], write: 'customers.create' },
  draftJournal: {
    input: z.strictObject({ request: z.string().min(1).max(280) }),
    reads: ['me.permissions','ledger.settings','ledger.accounts','ledger.rules','ledger.journals','ledger.periods','ledger.od_drafts'],
    write: 'ledger.od_draft_create',
  },
  draftTransfer: { input: z.strictObject({ itemId: z.uuid(), request: z.string().min(1).max(320) }),
    reads: ['me.permissions','items.get','locations.list','stock.by_location'], write: 'ai_drafts.transfer_create' },
  draftPurchaseOrder: {
    input: z.strictObject({ supplierId: z.uuid(), request: z.string().min(1).max(1000) }),
    reads: ['me.permissions','suppliers.get','me.company','items.list','units.list','vat.rates','purchase_orders.get'], write: 'purchase_orders.create',
  },
  createQuote: { input: z.strictObject({ customerId: z.uuid(), catalogueOnly: z.literal(true).optional(), lines: z.array(line).min(1).max(12) }),
    reads: ['customers.get','me.company','items.list','prices.for_line'], write: 'quotes.create' },
  acceptQuote: { input: quote, reads: ['quotes.get'], write: 'quotes.confirm' },
  draftInboxBill: { input: z.strictObject({ itemId: z.uuid() }),
    reads: ['me.permissions','inbox.get','inbox.bill_arithmetic','suppliers.get'], write: 'inbox.create_draft' },
  draftReceipt: { input: z.strictObject({ purchaseOrderId: z.uuid() }),
    reads: ['me.permissions','purchase_orders.get','suppliers.get','locations.list','items.list','units.list'],
    write: 'receipts.draft' },
  draftInvoice: { input: z.strictObject({ orderId: z.uuid() }),
    reads: ['orders.get'], write: 'invoices.create' },
  inspectInvoice: { input: invoice,
    reads: ['me.permissions','me.company','invoices.get','invoices.missing_mentions','invoices.missing_checks'] },
  cancelQuote: { input: quote, reads: ['quotes.get'], write: 'quotes.cancel' },
  cancelDraft: { input: invoice, reads: ['invoices.get'], write: 'invoices.cancel_draft' },
} as const;

export type SalesTool = keyof typeof erpSales;

// This predicate only restricts registry access within an authenticated context.
// It never establishes approval or grants permissions on its own.
export function permitsSalesOp(tool: SalesTool, phase: 'propose' | 'commit', entry: RegistryEntry): boolean {
  if (!Object.hasOwn(erpSales, tool)) return false;
  const spec = erpSales[tool];
  const name = entry.op.name;
  if (REGISTRY.get(name) !== entry || pinOp(name, entry) || isPayrollOp(name)) return false;
  if (isPlanReadOp(name)) return (spec.reads as readonly string[]).includes(name);
  return phase === 'commit' && (tool === 'draftJournal' || tool === 'draftTransfer' || tool === 'draftPurchaseOrder' || tool === 'draftInboxBill' || tool === 'draftReceipt' || tool === 'acceptQuote' || tool === 'createSupplier' || tool === 'createCustomer' || tool === 'createQuote' || tool === 'draftInvoice') && 'write' in spec && spec.write === name;
}
