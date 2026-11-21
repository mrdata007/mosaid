import { z } from 'zod';
import { defineOp } from '../op.js';

const id = z.uuid();
const day = z.iso.date();
const cents = z.string().regex(/^-?(0|[1-9]\d{0,18})$/);
const statement = z.strictObject({ statementId: id });
const line = z.strictObject({ lineId: id });
const check = z.discriminatedUnion('issue', [
  z.strictObject({ issue: z.enum(['opening', 'closing']), gap: z.string().regex(/^-?\d+$/) }),
  z.strictObject({ issue: z.literal('date'), line: z.int().positive() }),
  z.strictObject({ issue: z.literal('running'), line: z.int().positive(), gap: z.string().regex(/^-?\d+$/) }),
  z.strictObject({ issue: z.literal('sequence') }),
]);
export const bankStatementsList = defineOp({
  name: 'bank_statements.list', input: z.strictObject({}),
  output: z.array(z.strictObject({
    id, accountId: id, start: day, end: day, opening: cents, closing: cents,
    status: z.enum(['proposed','needs_check','balanced','reconciled','void']), checks: z.array(check),
  })),
});
export const bankStatementLines = defineOp({
  name: 'bank_statements.lines', input: statement,
  output: z.array(z.strictObject({ id, line: z.int().positive(), date: day, label: z.string(), amount: cents, balance: cents.nullable() })),
});
export const bankStatementGrid = defineOp({
  name: 'bank_statements.grid',
  input: z.strictObject({ clientEventId: id, accountId: id, start: day, end: day, opening: cents, closing: cents,
    rows: z.array(z.tuple([day, z.string().trim().min(1).max(2000), cents, cents.nullable()])).max(5000) }),
  output: z.strictObject({id}),
});
export const bankStatementProposals = defineOp({
  name: 'bank_statements.proposals', input: line,
  output: z.array(z.strictObject({ kind: z.enum(['payment','deposit','expense','cash_movement']), id, amount: cents,
    referenceHit: z.boolean(), partnerHit: z.boolean(), daysApart: z.int().nonnegative() })),
});
export const BANK_STATEMENT_OPS = [bankStatementsList, bankStatementLines, bankStatementProposals, bankStatementGrid] as const;
