import {
  instrumentBookAccounts, instrumentBooksCreate, instrumentBooksGet, instrumentBooksList,
  issuedBankLineCandidates, issuedCancel, issuedDocumentReserved, issuedDuplicateCandidates, issuedGet, issuedLinkBankLine,
  issuedList, issuedNonSupplierCategories, issuedSave, issuedUnlinkBankLine, leavesVoid,
} from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { idOf, int, jsonOf, ok, snakeKeys } from '../rows.js';

const read = { permission: 'supplier_payments.view' } as const;
const issue = { permission: 'cheques.issue' } as const;
const bankRead = { permission: 'bank.view' } as const;
const bankReconcile = { permission: 'bank.reconcile' } as const;

export const ISSUED_INSTRUMENT_ENTRIES = [
  registerOp(instrumentBookAccounts, {
    sql: 'SELECT app.instrument_book_accounts() AS v', params: () => [], guard: issue, map: (rows) => rows[0]?.v as never,
  }),
  registerOp(instrumentBooksCreate, {
    sql: 'SELECT app.instrument_book_create($1::jsonb)::text AS id',
    params: (input) => [jsonOf(input)], guard: issue, map: idOf,
  }),
  registerOp(instrumentBooksList, {
    sql: 'SELECT app.instrument_books_list() AS v', params: () => [], guard: read, map: (rows) => rows[0]?.v as never,
  }),
  registerOp(instrumentBooksGet, {
    sql: 'SELECT app.instrument_book_get($1) AS v', params: (input) => [input.id], guard: read, map: (rows) => rows[0]?.v as never,
  }),
  registerOp(issuedSave, {
    sql: 'SELECT app.issued_save_for_api($1::jsonb)::text AS id',
    params: ({ printOptions, ...input }) => [JSON.stringify({
      ...snakeKeys(input),
      // The ticked print options travel as flat columns; absent means off.
      ...(printOptions && snakeKeys({
        printCrossed: printOptions.crossed, printPayableAtSight: printOptions.payableAtSight,
        printAcceptanceDate: printOptions.acceptanceDate ?? undefined, printBonPourAval: printOptions.bonPourAval,
      })),
      allocations: input.allocations.map((line) => ({
        ...snakeKeys(line), ...(line.fiscal && { fiscal: snakeKeys(line.fiscal) }),
      })),
    })],
    guard: { permission: 'cheques.prepare' }, map: idOf,
  }),
  registerOp(issuedGet, {
    sql: 'SELECT app.issued_get($1) AS v', params: (input) => [input.id], guard: read, map: (rows) => rows[0]?.v as never,
  }),
  registerOp(issuedList, {
    sql: 'SELECT app.issued_list() AS v', params: () => [], guard: read, map: (rows) => rows[0]?.v as never,
  }),
  registerOp(issuedCancel, {
    sql: 'SELECT app.issued_cancel($1, $2) AS done', params: (input) => [input.id, input.reason ?? null], guard: issue, map: ok,
  }),
  registerOp(leavesVoid, {
    sql: 'SELECT app.instrument_leaf_void($1, $2, $3, $4) AS done',
    params: (input) => [input.leafId, input.state, input.reason, input.photoFileId ?? null], guard: issue, map: ok,
  }),
  registerOp(issuedDocumentReserved, {
    sql: 'SELECT app.document_reserved($1) AS reserved',
    params: (input) => [input.documentId], guard: read, map: (rows) => ({ reservedCentimes: int(rows[0]?.reserved) }),
  }),
  registerOp(issuedNonSupplierCategories, {
    sql: 'SELECT app.cheque_non_supplier_categories_list() AS v',
    params: () => [], guard: read, map: (rows) => (rows[0]?.v ?? []) as never,
  }),
  registerOp(issuedDuplicateCandidates, {
    sql: 'SELECT app.issued_duplicate_candidates($1) AS v', params: (input) => [input.bookId],
    guard: { permission: 'cheques.prepare' }, map: (rows) => (rows[0]?.v ?? []) as never,
  }),
  registerOp(issuedBankLineCandidates, {
    sql: `SELECT line_id::text AS "lineId", statement_id::text AS "statementId", booked_on::text AS date,
                 label, amount_centimes::text AS amount, reference_hit AS "referenceHit", days_apart AS "daysApart"
            FROM app.issued_bank_line_candidates($1)`,
    params: (input) => [input.id],
    guard: bankRead,
  }),
  registerOp(issuedLinkBankLine, {
    sql: 'SELECT app.issued_link_bank_line_once($1, $2, $3)::text AS id',
    params: (input) => [input.clientEventId, input.paperId, input.lineId],
    guard: bankReconcile,
    map: idOf,
  }),
  registerOp(issuedUnlinkBankLine, {
    sql: 'SELECT app.issued_unlink_bank_line_once($1, $2, $3)::text AS id',
    params: (input) => [input.clientEventId, input.paperId, input.reason],
    guard: bankReconcile,
    map: idOf,
  }),
];
