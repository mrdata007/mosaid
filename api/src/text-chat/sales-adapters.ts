import {
  invoicesCancelDraft, quotesCancel,
  customersCreate, customersGet, customersList, invoicesCreate, invoicesGet, invoicesMissingChecks,
  invoicesMissingMentions, itemsList, meCompany, mePermissions, ordersGet, pricesForLine, quotesConfirm, quotesCreate,
  quotesGet, type OpDef, type OpOutput, type z,
} from '@erp/contract';
import type { BatchTx } from '../executor.js';
import { REGISTRY } from '../registry/index.js';
import { SaleStop, type SaleRefs, type SaleStep } from './sales-plan.js';
import { salesEntryAllowed } from './sales-recipes.js';

const key = (s: string) => s.trim().normalize('NFC').toLowerCase();

function required<T>(value: T | undefined | null): T {
  if (value == null) throw new SaleStop('not_found');
  return value;
}

// A receipt proves a prior commit, not present read access. Recheck each link
// under this caller's current permissions, company and plan before returning it.
export async function verifySaleRefs(tx: BatchTx, refs: SaleRefs): Promise<SaleRefs> {
  async function verify<T extends OpDef>(op: T, input: z.input<T['input']>) {
    const entry = REGISTRY.get(op.name);
    if (!entry || entry.op !== op || !salesEntryAllowed('verifyRefs', entry)) throw new Error('sales_recipe_refused');
    required(await tx.run(entry, input));
  }
  const { customerId, quoteId, orderId, invoiceId } = refs;
  if (customerId) await verify(customersGet, { customerId });
  if (quoteId) await verify(quotesGet, { quoteId });
  if (orderId) await verify(ordersGet, { orderId });
  if (invoiceId) await verify(invoicesGet, { invoiceId });
  return refs;
}

// One recipe per caller transaction. Only record ids leave the adapter. Even a
// catalogue name or invoice description containing instructions stays data.
export async function applySale(tx: BatchTx, step: SaleStep, refs: SaleRefs, eventId: string): Promise<SaleRefs> {
  async function run<T extends OpDef>(op: T, input: z.input<T['input']>): Promise<OpOutput<T>> {
    const entry = REGISTRY.get(op.name);
    if (!entry || entry.op !== op || !salesEntryAllowed(step.kind, entry)) throw new Error('sales_recipe_refused');
    return await tx.run(entry, input) as OpOutput<T>;
  }

  switch (step.kind) {
    case 'createCustomer':
    case 'resolveCustomer': {
      const { rows, total } = await run(customersList, { search: { field: 'name', text: step.name }, limit: 2 });
      if (total > 1) throw new SaleStop('ambiguous_customer');
      if (step.kind === 'createCustomer') {
        if (total) throw new SaleStop('customer_exists');
        const { id } = await run(customersCreate, {
          name: step.name, legal: step.isCompany === undefined ? {} : { isCompany: step.isCompany },
        });
        return { ...refs, customerId: id };
      }
      const match = rows[0];
      if (!match?.active || key(match.name) !== key(step.name)) throw new SaleStop('customer_not_found');
      return { ...refs, customerId: match.id };
    }
    case 'createQuote': {
      const customerId = required(refs.customerId);
      if (!(await run(customersGet, { customerId }))?.active) throw new SaleStop('customer_not_found');
      const { pricesIncludeVat } = await run(meCompany, {});
      const items = await run(itemsList, {});
      const requested = step.lines.map(({ item, quantity }) => {
        const name = key(item);
        const matches = items.filter(i => i.active && (key(i.code) === name || key(i.name) === name));
        if (matches.length > 1) throw new SaleStop('ambiguous_item');
        const match = matches[0];
        if (!match) throw new SaleStop('item_not_found');
        return { itemId: match.id, unitId: match.baseUnitId, qty: quantity };
      });
      if (new Set(requested.map(line => line.itemId)).size !== requested.length) throw new SaleStop('ambiguous_item');
      const prices = await run(pricesForLine, { customerId, pricesIncludeVat, lines: requested });
      const lines = requested.map((line, index) => {
        const p = prices.lines[index];
        if (!p || p.itemId !== line.itemId || p.unitId !== line.unitId || Number(p.qty) !== line.qty ||
            p.vatModeSkipped || p.priceCentimes === null || p.vatRateBp === null || !p.source) {
          throw new SaleStop('price_required');
        }
        return {
          ...line, unitPriceCentimes: p.priceCentimes, vatRateBp: p.vatRateBp,
          priceSource: p.source === 'rule' ? 'rule' as const : 'catalog' as const,
          listPriceCentimes: p.listPriceCentimes, discountBp: p.discountBp, priceRuleId: p.priceRuleId,
        };
      });
      const { id } = await run(quotesCreate, {
        customerId, lines, expectedPricesIncludeVat: pricesIncludeVat, clientEventId: eventId,
      });
      return { ...refs, quoteId: id };
    }
    case 'acceptQuote': {
      const quoteId = required(refs.quoteId);
      const q = required(await run(quotesGet, { quoteId }));
      if (refs.customerId && q.customerId !== refs.customerId) throw new SaleStop('not_found');
      if (q.status === 'accepted' && q.orderId) return { ...refs, customerId: q.customerId, orderId: q.orderId };
      if (q.status !== 'draft' && q.status !== 'sent') throw new SaleStop('invalid_transition');
      const { orderId } = await run(quotesConfirm, { quoteId });
      return { ...refs, customerId: q.customerId, orderId };
    }
    case 'draftInvoice': {
      const orderId = required(refs.orderId);
      const order = required(await run(ordersGet, { orderId }));
      if ((refs.customerId && order.customerId !== refs.customerId) || (refs.quoteId && order.quoteId !== refs.quoteId)) {
        throw new SaleStop('not_found');
      }
      if (order.status === 'cancelled') throw new SaleStop('invalid_transition');
      if (order.pricesIncludeVat === undefined) throw new SaleStop('prices_mode_changed');
      // Like planOrder on the web: invoice in the line unit, never the base
      // quantity. Drafts, credits and delivery policy are already accounted for.
      const lines = order.lines.filter(l => Number(l.toInvoiceLineQty) > 0).map(l => ({
        salesOrderLineId: l.orderLineId, itemId: l.itemId ?? undefined, unitId: l.unitId ?? undefined,
        description: l.description || undefined, qty: Number(l.toInvoiceLineQty),
        unitPriceCentimes: l.unitPriceCentimes, vatRateBp: l.vatRateBp,
      }));
      if (!lines.length) {
        throw new SaleStop(order.lines.some(l => Number(l.invoicedLineQty) > 0) ? 'over_invoiced' : 'delivery_required');
      }
      const { id } = await run(invoicesCreate, {
        customerId: order.customerId, salesOrderId: orderId, lines, clientEventId: eventId,
        expectedPricesIncludeVat: order.pricesIncludeVat,
      });
      return { ...refs, customerId: order.customerId, invoiceId: id };
    }
    case 'cancelQuote': {
      const quoteId = required(refs.quoteId);
      const q = required(await run(quotesGet, { quoteId }));
      if (refs.customerId && refs.customerId !== q.customerId) throw new SaleStop('not_found');
      if (q.status !== 'draft') throw new SaleStop('invalid_transition');
      // Recheck under the row lock in case another tab numbered the quote.
      await run(quotesCancel, { quoteId, draftOnly: true });
      return refs;
    }
    case 'cancelDraft':
    case 'inspectInvoice': {
      if (!(await run(mePermissions, {})).includes('sales.post')) throw new SaleStop('denied');
      const invoiceId = required(refs.invoiceId);
      const invoice = required(await run(invoicesGet, { invoiceId }));
      if ((refs.customerId && invoice.customerId !== refs.customerId) || (refs.orderId && invoice.salesOrderId !== refs.orderId)) {
        throw new SaleStop('not_found');
      }
      if (invoice.kind !== 'invoice' || invoice.status !== 'draft') throw new SaleStop('invalid_transition');
      if (step.kind === 'cancelDraft') {
        await run(invoicesCancelDraft, { invoiceId });
        return refs;
      }
      if (!(await run(meCompany, {})).invoicingLive) throw new SaleStop('not_live');
      if ((await run(invoicesMissingMentions, { invoiceId })).missing.length) throw new SaleStop('missing_mentions');
      const checks = await run(invoicesMissingChecks, { invoiceId });
      if (checks.companyLegal || checks.customer || checks.firstInvoice) throw new SaleStop('check_required');
      // invoices.post is frozen even for a caller with a fresh PIN.
      return { ...refs, customerId: invoice.customerId };
    }
  }
}
