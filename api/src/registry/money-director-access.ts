import { moneyDirectorAccess, moneyFinanceWeekly, moneyFinanceWeeklyRows } from '@erp/contract';
import { registerOp } from '../op-registry.js';

export const directorAccessEntry = registerOp(moneyDirectorAccess, {
  // taxSocial: the access rules of app.money_tax_social() (1547); that function still decides on every read.
  sql: `SELECT a.v || CASE WHEN $1::boolean THEN jsonb_build_object('taxSocial',
                 (a.v->>'cash')::boolean AND app.has_permission('vat.view') AND 'sites_all' = ANY(app.project_access()))
               ELSE '{}'::jsonb END AS v
          FROM (SELECT app.money_director_access() AS v) a`,
  params: i => [i.includeTaxSocial === true],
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
