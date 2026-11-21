import { bankAccountant, bankWindow, bankConfirm, bankUndo, bankVoid, bankMarkPersonal, statementAccounts, bankMatches, bankStatementGrid, bankStatementLines, bankStatementProposals, bankStatementsList } from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { idOf } from '../rows.js';

const view = { permission: 'bank.view' } as const;
export const BANK_STATEMENT_ENTRIES = [
  registerOp(bankStatementsList, {
    guard: view, params: () => [],
    sql: `SELECT id::text,account_id::text AS "accountId", period_start::text AS start,period_end::text AS "end",
      opening_centimes::text AS opening,closing_centimes::text AS closing,status,checks FROM app.bank_statements_list()`,
  }),
  registerOp(bankStatementLines, {
    guard: view, params: i => [i.statementId],
    sql: `SELECT id::text,line_no AS line,booked_on::text AS date,label,amount_centimes::text AS amount,
      printed_centimes::text AS balance,accountant_review AS "accountantReview",keyword_flag AS "keywordFlag" FROM app.bank_lines($1)`,
  }),
  registerOp(bankStatementProposals, {
    guard: view, params: i => [i.lineId],
    sql: `SELECT target_kind AS kind,target_id::text AS id,amount_centimes::text AS amount,reference_hit AS "referenceHit",
      partner_hit AS "partnerHit",days_apart AS "daysApart",action,reference FROM app.bank_line_choices($1)`,
  }),
  registerOp(bankStatementGrid, {
    guard: { permission: 'bank.import' },
    sql: 'SELECT app.bank_statement_grid_once($1,$2,$3,$4,$5,$6,$7,$8)::text AS id',
    params: i => [i.clientEventId, i.accountId, i.start, i.end, i.opening, i.closing, JSON.stringify(i.rows), i.fileSha256 ?? null], map: idOf,
  }),
  registerOp(statementAccounts, { guard: view, params: () => [], sql: 'SELECT id::text,label FROM app.statement_accounts()' }),
  registerOp(bankMatches, {
    guard: view, params: i => [i.lineId], sql:`SELECT id::text AS "matchId",target_kind AS kind,
    target_id::text AS id,amount_centimes::text AS amount,action,manual_override AS "manualOverride" FROM app.bank_line_matches($1)`}),
  registerOp(bankConfirm, {
    guard: { permission: 'bank.reconcile' }, params: i => [i.clientEventId, i.lineId, JSON.stringify(i.items)],
    sql: 'SELECT app.bank_confirm_once($1,$2,$3)::text AS id', map: idOf
  }),
  registerOp(bankUndo, {
    guard: { permission: 'bank.reconcile' }, params: i => [i.clientEventId, i.matchId],
    sql: 'SELECT app.bank_undo_once($1,$2)::text AS id', map: idOf
  }),
  registerOp(bankVoid, {
    guard: { permission: 'bank.reconcile' }, params: i => [i.clientEventId, i.statementId],
    sql: 'SELECT app.bank_void_once($1,$2)::text AS id', map: idOf
  }),
  registerOp(bankMarkPersonal, {
    guard: { permission: 'bank.import' }, params: i => [i.clientEventId, i.lineId],
    sql: 'SELECT app.bank_mark_personal_once($1,$2)::text AS id', map: idOf
  }),
  registerOp(bankAccountant, {
    guard: { permission: 'cash.manage' }, params: i => [i.clientEventId, i.lineId, i.flag],
    sql: 'SELECT app.bank_accountant_once($1,$2,$3)::text AS id', map: idOf
  }),
  registerOp(bankWindow, {
    guard: { permission: 'company.edit' }, params: i => [i.clientEventId, i.days],
    sql: 'SELECT app.bank_window_once($1,$2)::text AS id', map: idOf
  }),
] as const;
