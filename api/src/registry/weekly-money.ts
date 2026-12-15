import { moneyWeekly, moneyWeeklyRows } from '@erp/contract';
import { registerOp } from '../op-registry.js';

// 1524. Membership, owner, rollout and all underlying visibility checks run in SQL.
// Non-owners get the same empty summary as an owner outside the rollout.
export const WEEKLY_MONEY_ENTRIES = [
  registerOp(moneyWeekly, {
    sql: 'SELECT app.money_weekly() AS v',
    params: () => [],
    guard: 'member_no_shop',
    map: (rows) => rows[0]?.v as never,
  }),
  registerOp(moneyWeeklyRows, {
    sql: 'SELECT app.money_weekly_rows($1::text, $2::text, $3::text) AS v',
    params: (i) => [i.key, i.revision, i.cursor],
    guard: 'owner',
    map: (rows) => rows[0]?.v as never,
  }),
];
