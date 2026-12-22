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
    status: z.enum(['proposed', 'needs_check', 'balanced', 'reconciled', 'void']), checks: z.array(check),
  })),
});
export const bankStatementLines = defineOp({
  name: 'bank_statements.lines', input: statement,
  output: z.array(z.strictObject({ id, line: z.int().positive(), date: day, label: z.string(), amount: cents, balance: cents.nullable(), accountantReview: z.boolean(), keywordFlag: z.boolean() })),
});
export const BANK_STATEMENT_MAX_ROWS = 5000;
export const bankStatementGrid = defineOp({
  name: 'bank_statements.grid',
  input: z.strictObject({
    clientEventId: id, accountId: id, start: day, end: day, opening: cents, closing: cents,
    fileSha256: z.string().regex(/^[a-f0-9]{64}$/).optional(),
    rows: z.array(z.tuple([day, z.string().trim().min(1).max(2000), cents, cents.nullable()])).max(BANK_STATEMENT_MAX_ROWS)
  }),
  output: z.strictObject({ id }),
});
// Reading a statement file: POST /v1/bank/statements/preview, the file's bytes in, nothing saved (so not an op). Lines are numbered as
// Excel numbers them; `text` and `value` repeat a cell of the file, account numbers masked. In a PDF, a line left out has its rank among
// the operations, and `line` of an issue is the page.
const skippedLine = z.strictObject({ line: z.int().positive(), kind: z.enum(['balance', 'zero', 'text']), text: z.string() });
const unreadPart = z.strictObject({ kind: z.enum(['sheet', 'hiddenColumn']), name: z.string() });
const fileIssue = z.strictObject({
  kind: z.enum([
    // the headings: none found, one missing, two for the same thing, one hidden in Excel; and the one sheet read, when the workbook has others
    'headings', 'dateColumn', 'labelColumn', 'amountColumn', 'twoColumns', 'hiddenColumn', 'sheet',
    // one line
    'missing', 'formula', 'date', 'amount', 'noAmount', 'bothSides', 'sign', 'direction', 'currency', 'tooLong', 'total', 'balances',
    // the whole file: money in or out is not said, the day and the month may be swapped (in the text, or by Excel), no operation
    'unsigned', 'dateOrder', 'mixedDates', 'empty',
    // a PDF: locked, without text, of a bank or layout we do not know, not one whole statement, not in dirhams, a line, the sums
    'pdfPassword', 'pdfScan', 'pdfBank', 'pdfOne', 'pdfCurrency', 'pdfLine', 'pdfTotals',
  ]),
  line: z.int().positive().nullable(),
  /** The column's heading, as the file writes it. */
  column: z.string().nullable(),
  value: z.string(),
});
export type StatementSkippedLine = z.output<typeof skippedLine>;
export type StatementUnreadPart = z.output<typeof unreadPart>;
export type StatementFileIssue = z.output<typeof fileIssue>;
/** The signed lines, for the person to check in the grid. `skipped`: lines left out because they are not operations. `unread`: the other
 *  sheets of the workbook that hold something, and the hidden columns the statement does not need. Both absent when empty. */
export const bankStatementPreview = bankStatementGrid.input.pick({ rows: true, fileSha256: true }).required()
  .extend({ skipped: z.array(skippedLine).optional(), unread: z.array(unreadPart).optional() });
/** The refusal of a file that opens but cannot be read for certain ({ code: 'invalid_input' } too): the first faults, and how many in all. */
export const bankStatementRefusal = z.object({ issues: z.array(fileIssue).min(1), count: z.int().positive() });
export const bankStatementProposals = defineOp({
  name: 'bank_statements.proposals', input: line,
  output: z.array(z.strictObject({
    kind: z.enum(['payment', 'deposit', 'expense', 'cash_movement', 'issued_instrument', 'customer_refund']), id, amount: cents,
    action: z.enum(['link', 'clear', 'bounce']), reference: z.string(), referenceHit: z.boolean(), partnerHit: z.boolean(), daysApart: z.int().nonnegative()
  })),
});
const result = z.strictObject({ id });
const event = z.strictObject({ clientEventId: id });
const allocation = z.strictObject({
  kind: z.enum(['payment', 'deposit', 'expense', 'cash_movement', 'issued_instrument', 'customer_refund']), id,
  amount: z.string().regex(/^[1-9]\d{0,18}$/), action: z.enum(['link', 'clear', 'bounce'])
});
export const bankConfirm = defineOp({
  name: 'bank_statements.confirm',
  input: event.extend({ lineId: id, items: z.array(allocation).min(1).max(50) }), output: result
});
export const bankUndo = defineOp({ name: 'bank_statements.undo', input: event.extend({ matchId: id }), output: result });
export const bankVoid = defineOp({ name: 'bank_statements.void', stepUp: true, input: event.extend({ statementId: id }), output: result });
export const bankMarkPersonal = defineOp({ name: 'bank_statements.personal', input: event.extend({ lineId: id }), output: result });
export const statementAccounts = defineOp({ name: 'bank_statements.accounts', input: z.strictObject({}), output: z.array(result.extend({ label: z.string() })) });
export const bankMatches = defineOp({ name: 'bank_statements.matches', input: line, output: z.array(allocation.extend({ matchId: id, manualOverride: z.boolean() })) });
export const bankAccountant = defineOp({ name: 'bank_statements.accountant', input: event.extend({ lineId: id, flag: z.boolean() }), output: result });
export const bankWindow = defineOp({ name: 'bank_statements.window', stepUp: true, input: event.extend({ days: z.int().min(0).max(366) }), output: result });
export const BANK_STATEMENT_OPS = [bankStatementsList, bankStatementLines, bankStatementProposals, bankStatementGrid, bankConfirm, bankUndo, bankVoid, bankMarkPersonal, statementAccounts, bankMatches, bankAccountant, bankWindow] as const;
