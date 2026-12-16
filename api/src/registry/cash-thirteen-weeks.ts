import { moneyCashThirteenWeeks } from '@erp/contract';
import { registerOp } from '../op-registry.js';

export const cashThirteenWeeksEntry = registerOp(moneyCashThirteenWeeks, {
  sql: 'SELECT app.money_cash_thirteen_weeks() AS projection',
  params: () => [],
  guard: { allOf: ['payments.view', 'cash.view', 'supplier_payments.view'] },
  map: rows => rows[0]?.projection as never,
});
