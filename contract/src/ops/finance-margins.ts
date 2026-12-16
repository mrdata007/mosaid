import { z } from 'zod';
import { defineOp } from '../op.js';
import { Id } from './common.js';

export const marginPermissions = ['cash.view', 'payments.view', 'supplier_payments.view', 'sales.view', 'sale_prices.view', 'purchases.view', 'purchase_prices.view', 'expenses.view', 'costs.view'] as const;
const scope = z.enum(['site','contract','product','price']);
const cents = z.string().regex(/^-?[0-9]+$/).nullable();
const decimal = z.string().regex(/^[0-9]+(?:\.[0-9]+)?$/).nullable();
const row = z.strictObject({
  kind: z.enum(['sale','credit','sold','material','labour','subcontract','other','steps','sheets','days','runMaterial','runTime','price']),
  id: Id, reference: z.string().nullable(), date: z.iso.date().nullable(),
  centimes: cents, minutes: decimal, quantity: decimal, amount: cents,
});
const detail = z.strictObject({
  state: z.literal('detail'), name: z.string(), unit: z.string().nullable(), basis: z.enum(['ht','ttc']),
  sales: cents, costs: cents, margin: cents, rows: z.array(row),
  issues: z.array(z.enum(['conversion','unlinked','unmatched','restricted','shared','pending','unpriced','noSales','noCosts','unreconciled'])),
}).refine(report => {
  // A margin is valid only when all its signed source amounts reconcile.
  // Run history and time evidence are context, never additional costs.
  if (report.margin === null) return true;
  if (report.issues.length || report.sales === null || report.costs === null) return false;
  function sum(kinds: string[]) {
    const lines = report.rows.filter(r => kinds.includes(r.kind));
    if (!lines.length) return null;
    let total = 0n;
    for (const line of lines) {
      if (line.centimes === null) return null;
      total += BigInt(line.centimes);
    }
    return total;
  }
  const sales = sum(['sale','credit']);
  const costs = sum(['material','labour','subcontract','other','sold']);
  return sales !== null && costs !== null && sales === BigInt(report.sales) && costs === BigInt(report.costs)
    && sales - costs === BigInt(report.margin);
});
export type MarginScope = z.infer<typeof scope>;
export type MarginDetail = z.infer<typeof detail>;
export const moneyMargins = defineOp({
  name: 'money.margins',
  input: z.strictObject({ scope, id: Id.nullable(), search: z.string().max(100) }),
  output: z.discriminatedUnion('state', [
    z.strictObject({ state: z.literal('off') }),
    z.strictObject({ state: z.literal('list'), scopes: z.array(scope), items: z.array(z.strictObject({ id: Id, name: z.string() })).max(40), more: z.boolean() }),
    detail,
  ]),
});
