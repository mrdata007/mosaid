// Internal only. The route orchestrates one claim, one delivery and one finish.
import { defineOp, PurchaseSendKind, z } from '@erp/contract';
import { registerOp } from '../op-registry.js';

const value = <T>(rows: Record<string, unknown>[]): T => rows[0]?.v as T;

export const purchaseSendPrepareOp = defineOp({
  name: 'purchases._send_prepare',
  input: z.strictObject({ kind: PurchaseSendKind, id: z.uuid() }),
  output: z.record(z.string(), z.unknown()),
});

export const purchaseSendClaimOp = defineOp({
  name: 'purchases._send_claim',
  input: z.strictObject({ kind: PurchaseSendKind, id: z.uuid(), to: z.string(), clientEventId: z.uuid() }),
  output: z.record(z.string(), z.unknown()),
});

export const purchaseSendFinishOp = defineOp({
  name: 'purchases._send_finish',
  input: z.strictObject({
    outboxId: z.uuid(),
    kind: PurchaseSendKind,
    id: z.uuid(),
    to: z.string(),
    status: z.enum(['sent', 'failed', 'unknown']),
    error: z.string().nullable(),
    save: z.boolean(),
  }),
  output: z.strictObject({ done: z.boolean() }),
});

export const PURCHASE_SEND_INTERNAL_ENTRIES = [
  registerOp(purchaseSendPrepareOp, {
    sql: `SELECT app.purchase_send_prepare($1::text, $2::uuid) AS v`,
    params: (i) => [i.kind, i.id],
    guard: { permission: 'purchases.manage' },
    map: (rows) => value(rows),
  }),
  registerOp(purchaseSendClaimOp, {
    sql: `SELECT app.purchase_send_claim($1::text, $2::uuid, $3::text, $4::uuid) AS v`,
    params: (i) => [i.kind, i.id, i.to, i.clientEventId],
    guard: { permission: 'purchases.manage' },
    map: (rows) => value(rows),
  }),
  registerOp(purchaseSendFinishOp, {
    sql: `SELECT app.purchase_send_finish($1::uuid, $2::text, $3::uuid, $4::text, $5::text, $6::text, $7::boolean) AS done`,
    params: (i) => [i.outboxId, i.kind, i.id, i.to, i.status, i.error, i.save],
    guard: { permission: 'purchases.manage' },
    map: () => ({ done: true }),
  }),
];
