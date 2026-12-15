import { moneyDirectorAccess, moneyFinanceWeekly, moneyFinanceWeeklyRows } from '@erp/contract';
import { registerOp } from '../op-registry.js';

export const directorAccessEntry = registerOp(moneyDirectorAccess, {
  sql: 'SELECT app.money_director_access() AS v',
  params: () => [],
  guard: 'member_no_shop',
  map: rows => rows[0]?.v as never,
});

export const financeWeeklyEntry = registerOp(moneyFinanceWeekly, {
  sql: 'SELECT app.money_finance_weekly_status($1::boolean) AS v',
  params: i => [i.includeProgress === true],
  guard: { allOf: ['cash.view', 'payments.view', 'supplier_payments.view'] },
  map: rows => rows[0]?.v as never,
});

export const financeWeeklyRowsEntry = registerOp(moneyFinanceWeeklyRows, {
  sql: 'SELECT app.money_finance_weekly_actions($1::text,$2::text,$3::text,$4::boolean) AS v',
  params: i => [i.key, i.revision, i.cursor, i.includeReminders === true],
  guard: { allOf: ['cash.view', 'payments.view', 'supplier_payments.view'] },
  map: rows => rows[0]?.v as never,
});
