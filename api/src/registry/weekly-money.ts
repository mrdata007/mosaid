import { weeklyMoneyMailEnabled } from '../mail/lifecycle-send.js';
import { moneySetWeeklyEmail, moneyWeekly, moneyWeeklyEmail, moneyWeeklyRows } from '@erp/contract';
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
  // The rollout comes from the service configuration. The browser only supplies consent.
  registerOp(moneyWeeklyEmail, {
    sql: 'SELECT app.money_weekly_email($1::boolean) AS v',
    params: () => [weeklyMoneyMailEnabled(process.env)],
    guard: 'owner',
    map: (rows) => rows[0]?.v as never,
  }),
  registerOp(moneySetWeeklyEmail, {
    sql: 'SELECT app.money_set_weekly_email($1::boolean, $2::boolean) AS v',
    params: i => [i.enabled, weeklyMoneyMailEnabled(process.env)],
    guard: 'owner',
    map: (rows) => rows[0]?.v as never,
  }),
];
