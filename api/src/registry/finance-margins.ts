import { moneyMargins, marginPermissions } from '@erp/contract';
import { registerOp } from '../op-registry.js';

export const marginEntry = registerOp(moneyMargins, {
  guard: { allOf: marginPermissions },
  sql: 'SELECT app.money_margins($1::text, $2::uuid, $3::text) AS v',
  params: i => [i.scope, i.id, i.search],
  map: rows => rows[0]?.v as never,
});
