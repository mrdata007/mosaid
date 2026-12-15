import { pinOp } from '../mcp/run.js';
import type { RegistryEntry } from '../op-registry.js';
import { REGISTRY } from '../registry/index.js';

// Only server-side adapters may select a recipe. This is the upper bound for
// BatchOptions.allowEntry, never a replacement for tx.run or caller checks.
export const salesRecipes = {
  verifyRefs: ['customers.get', 'quotes.get', 'orders.get', 'invoices.get'],
  resolveCustomer: ['customers.list'],
  createCustomer: ['customers.list', 'customers.create'],
  createQuote: ['customers.get', 'items.list', 'me.company', 'prices.for_line', 'quotes.create'],
  acceptQuote: ['quotes.get', 'quotes.confirm'],
  draftInvoice: ['orders.get', 'invoices.create'],
  inspectInvoice: ['me.permissions', 'me.company', 'invoices.get', 'invoices.missing_mentions', 'invoices.missing_checks'],
  requestCustomerCheck: ['customers.get', 'customers.request_check'],
  requestInvoiceCheck: ['invoices.get', 'invoices.request_check'],
  cancelQuote: ['quotes.get', 'quotes.cancel'],
  cancelOrder: ['orders.get', 'orders.cancel'],
  cancelDraft: ['invoices.get', 'invoices.cancel_draft'],
} as const;

export type SalesRecipe = keyof typeof salesRecipes;

export function salesEntryAllowed(recipe: SalesRecipe, entry: RegistryEntry): boolean {
  if (!Object.hasOwn(salesRecipes, recipe)) return false;
  const name = entry.op.name;
  const allowed: readonly string[] = salesRecipes[recipe];
  return REGISTRY.get(name) === entry && allowed.includes(name) && !pinOp(name, entry);
}
