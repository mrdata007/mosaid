import { defineOp } from '../op.js';
import { moneyWeekly, moneyWeeklyRows } from './weekly-money.js';

export const moneyFinanceWeekly = defineOp({
  name: 'money.finance_weekly',
  input: moneyWeekly.input,
  output: moneyWeekly.output,
});

export const moneyFinanceWeeklyRows = defineOp({
  name: 'money.finance_weekly_rows',
  input: moneyWeeklyRows.input,
  output: moneyWeeklyRows.output,
});
