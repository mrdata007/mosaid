import { defineOp, z } from '@erp/contract';
import type { BatchTx } from '../executor.js';
import { registerOp, type RegistryEntry } from '../op-registry.js';
import type { SaleKey, SaleRefs } from './sales-plan.js';

const keySchema = z.strictObject({
  conversationId: z.uuid(),
  requestId: z.uuid(),
  ordinal: z.number().int().min(1).max(64),
  digest: z.string().regex(/^[a-f0-9]{64}$/),
  kind: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/),
});
const refsSchema = z.strictObject({
  customerId: z.uuid().optional(),
  quoteId: z.uuid().optional(),
  orderId: z.uuid().optional(),
  invoiceId: z.uuid().optional(),
});

const params = (key: SaleKey) => [key.conversationId, key.requestId, key.ordinal, key.digest, key.kind];
const claim = registerOp(defineOp({
  name: 'agent_sale.claim',
  input: keySchema,
  output: refsSchema.nullable(),
}), {
  sql: 'SELECT app.agent_sale_receipt($1, $2, $3, $4, $5, NULL) AS refs',
  params,
  guard: 'users_admin',
  map: rows => refsSchema.nullable().parse(rows[0]?.refs),
});
const finish = registerOp(defineOp({
  name: 'agent_sale.finish',
  input: keySchema.extend({ refs: refsSchema }),
  output: refsSchema,
}), {
  sql: 'SELECT app.agent_sale_receipt($1, $2, $3, $4, $5, $6::jsonb) AS refs',
  params: input => [...params(input), JSON.stringify(input.refs)],
  guard: 'users_admin',
  map: rows => refsSchema.parse(rows[0]?.refs),
});

// Identity check keeps these bookkeeping operations private to this batch.
export function receiptEntryAllowed(entry: RegistryEntry): boolean {
  return entry === claim || entry === finish;
}

// The lock survives until the caller's batch commits. A non-null result skips the business write.
export async function claimSale(tx: BatchTx, key: SaleKey): Promise<SaleRefs | null> {
  return (await tx.run(claim, key)) as SaleRefs | null;
}

export async function finishSale(tx: BatchTx, key: SaleKey, refs: SaleRefs): Promise<void> {
  await tx.run(finish, { ...key, refs });
}
