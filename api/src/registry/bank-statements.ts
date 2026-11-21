import { bankStatementGrid, bankStatementLines, bankStatementProposals, bankStatementsList } from '@erp/contract';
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
      printed_centimes::text AS balance FROM app.bank_lines($1)`,
  }),
  registerOp(bankStatementProposals, {
    guard: view, params: i => [i.lineId],
    sql: `SELECT target_kind AS kind,target_id::text AS id,amount_centimes::text AS amount,reference_hit AS "referenceHit",
      partner_hit AS "partnerHit",days_apart AS "daysApart" FROM app.bank_proposals($1)`,
  }),
  registerOp(bankStatementGrid, {
    guard: { permission: 'bank.import' },
    sql: 'SELECT app.bank_statement_grid_once($1,$2,$3,$4,$5,$6,$7)::text AS id',
    params: i => [i.clientEventId,i.accountId,i.start,i.end,i.opening,i.closing,JSON.stringify(i.rows)], map: idOf,
  }),
] as const;
