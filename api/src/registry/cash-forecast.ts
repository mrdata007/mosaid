// W5-2: Cash forecast and recurring fixed items (1190-1192).
// Never declared to any AI model tool; database functions also enforce app._payroll_ai_channel().
import {
  cashForecastGet,
  cashRecurringArchive,
  cashRecurringCreate,
  cashRecurringList,
  cashRecurringUpdate,
} from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { idOf } from '../rows.js';

export const CASH_FORECAST_ENTRIES = [
  registerOp(cashForecastGet, {
    sql: `SELECT app.cash_forecast($1::int) AS forecast`,
    params: (i) => [i.days ?? 30],
    guard: { allOf: ['payments.view', 'cash.view', 'supplier_payments.view'] },
    map: (rows) => rows[0]?.forecast as never,
  }),
  registerOp(cashRecurringList, {
    sql: `SELECT app.cash_recurring_list($1::boolean) AS items`,
    params: (i) => [i.includeInactive ?? false],
    guard: { permission: 'cash_forecast.manage' },
    map: (rows) => (rows[0]?.items ?? []) as never,
  }),
  registerOp(cashRecurringCreate, {
    sql: `SELECT app.cash_recurring_create($1::text, $2::text, $3::bigint, $4::text, $5::text, $6::int, $7::date, $8::date)::text AS id`,
    params: (i) => [
      i.label,
      i.direction,
      i.amountCentimes,
      i.category,
      i.frequency,
      i.dayOfMonth,
      i.startOn,
      i.endOn ?? null,
    ],
    guard: { permission: 'cash_forecast.manage' },
    map: idOf,
  }),
  registerOp(cashRecurringUpdate, {
    sql: `SELECT app.cash_recurring_update($1::uuid, $2::text, $3::text, $4::bigint, $5::text, $6::text, $7::int, $8::date, $9::date)::text AS id`,
    params: (i) => [
      i.id,
      i.label,
      i.direction,
      i.amountCentimes,
      i.category,
      i.frequency,
      i.dayOfMonth,
      i.startOn,
      i.endOn ?? null,
    ],
    guard: { permission: 'cash_forecast.manage' },
    map: idOf,
  }),
  registerOp(cashRecurringArchive, {
    sql: `SELECT app.cash_recurring_archive($1::uuid, $2::boolean) AS active`,
    params: (i) => [i.id, i.active ?? false],
    guard: { permission: 'cash_forecast.manage' },
    map: (rows) => ({ active: rows[0]?.active === true }),
  }),
];
