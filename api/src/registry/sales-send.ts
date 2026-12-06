// 1452: send a quote or a confirmed invoice by e-mail (POST /v1/sales/send-document[/prepare]).
// Internal ops, never reachable from /v1/op: the route runs them as the caller (sales.manage), around the mailer.
import { defineOp, SalesSendKind, z } from '@erp/contract';
import { registerOp } from '../op-registry.js';

const value = <T>(rows: Record<string, unknown>[]): T => rows[0]?.v as T;

export const salesSendPrepareOp = defineOp({
  name: 'sales._send_prepare',
  input: z.strictObject({ kind: SalesSendKind, id: z.uuid() }),
  output: z.record(z.string(), z.unknown()),
});

export const salesSendClaimOp = defineOp({
  name: 'sales._send_claim',
  input: z.strictObject({ kind: SalesSendKind, id: z.uuid(), to: z.string() }),
  output: z.record(z.string(), z.unknown()),
});

export const salesSendFinishOp = defineOp({
  name: 'sales._send_finish',
  input: z.strictObject({
    outboxId: z.uuid(),
    kind: SalesSendKind,
    id: z.uuid(),
    to: z.string(),
    status: z.enum(['sent', 'failed', 'unknown']),
    error: z.string().nullable(),
    save: z.boolean(),
  }),
  output: z.strictObject({ done: z.boolean() }),
});

export const SALES_SEND_INTERNAL_ENTRIES = [
  registerOp(salesSendPrepareOp, {
    sql: `SELECT app.sales_send_prepare($1::text, $2::uuid) AS v`,
    params: (i) => [i.kind, i.id],
    guard: { permission: 'sales.manage' },
    map: (rows) => value(rows),
  }),
  registerOp(salesSendClaimOp, {
    sql: `SELECT app.sales_send_claim($1::text, $2::uuid, $3::text) AS v`,
    params: (i) => [i.kind, i.id, i.to],
    guard: { permission: 'sales.manage' },
    map: (rows) => value(rows),
  }),
  registerOp(salesSendFinishOp, {
    sql: `SELECT app.sales_send_finish($1::uuid, $2::text, $3::uuid, $4::text, $5::text, $6::text, $7::boolean) AS done`,
    params: (i) => [i.outboxId, i.kind, i.id, i.to, i.status, i.error, i.save],
    guard: { permission: 'sales.manage' },
    map: () => ({ done: true }),
  }),
];
