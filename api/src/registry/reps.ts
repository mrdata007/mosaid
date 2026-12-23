// Wholesale G4 (0166): sales reps. Rep reads are app.rep_* definer functions (sales.own checked inside, the
// row rule of 0166 applied there); writes are one app.* call each. Rep quote writes are the replay-safe
// wrappers (no restatement of app.create_quote / update_quote / send_quote).
import {
  customersSetSalesperson,
  customersSetVisit,
  deliveryZonesList,
  deliveryZonesSave,
  repCustomers,
  repOrders,
  repQuoteCreate,
  repQuoteGet,
  repQuoteSubmit,
  repQuoteUpdate,
  repQuotes,
  repScopesList,
  repScopesSet,
} from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { idOf, jsonOf, ok, snakeKeys, str, withRevision } from '../rows.js';

const col = (rows: Record<string, unknown>[], name: string): unknown => rows[0]?.[name] ?? null;
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const linesJson = (lines: readonly Record<string, unknown>[]): string => JSON.stringify(lines.map((l) => snakeKeys(l)));

export const REPS_ENTRIES = [
  registerOp(customersSetSalesperson, {
    sql: `SELECT app.set_customer_salesperson($1, $2) AS done`,
    params: (i) => [i.customerId, i.userId],
    guard: { permission: 'sales.manage' },
    map: ok,
  }),
  registerOp(customersSetVisit, {
    sql: `SELECT app.set_customer_visit($1, $2, $3) AS done`,
    params: (i) => [i.customerId, i.zoneId, i.visitNote],
    guard: { permission: 'partners.edit' },
    map: ok,
  }),
  registerOp(deliveryZonesList, {
    sql: `SELECT z.id::text AS id, z.name, z.position, z.active
            FROM public.delivery_zones z
           WHERE z.company_id = app.current_company_id()
           ORDER BY z.position, lower(z.name), z.id`,
    params: () => [],
    guard: 'member_no_shop',
    map: (rows) => rows.map((r) => ({ id: str(r.id), name: str(r.name), position: Number(r.position), active: r.active === true })),
  }),
  registerOp(deliveryZonesSave, {
    sql: `SELECT app.save_delivery_zone($1::jsonb)::text AS id`,
    params: (i) => [jsonOf(i)],
    guard: { permission: 'partners.edit' },
    map: idOf,
  }),
  registerOp(repScopesList, {
    sql: `SELECT o.kind, o.role_id::text AS role_id, o.user_id::text AS user_id, o.name, o.scope, o.effective
            FROM app.rep_scopes_overview() o`,
    params: () => [],
    guard: { permission: 'pricelists.manage' },
    map: (rows) => ({
      roles: rows
        .filter((r) => r.kind === 'role')
        .map((r) => ({ roleId: str(r.role_id), roleName: str(r.name), scope: (r.scope ?? null) as never, effective: str(r.effective) as never })),
      people: rows
        .filter((r) => r.kind === 'person')
        .map((r) => ({
          userId: str(r.user_id),
          name: str(r.name),
          roleId: str(r.role_id),
          scope: (r.scope ?? null) as never,
          effective: str(r.effective) as never,
        })),
    }),
  }),
  registerOp(repScopesSet, {
    sql: `SELECT app.set_rep_scope($1, $2, $3) AS done`,
    params: (i) => [i.roleId, i.userId, i.scope],
    guard: { permission: 'pricelists.manage' },
    map: ok,
  }),
  registerOp(repCustomers, {
    sql: `SELECT app.rep_customers() AS list`,
    params: () => [],
    guard: { permission: 'sales.own' },
    map: (rows) => arr(col(rows, 'list')) as never,
  }),
  registerOp(repQuotes, {
    sql: `SELECT app.rep_quotes() AS list`,
    params: () => [],
    guard: { permission: 'sales.own' },
    map: (rows) => arr(col(rows, 'list')) as never,
  }),
  registerOp(repOrders, {
    sql: `SELECT app.rep_orders() AS list`,
    params: () => [],
    guard: { permission: 'sales.own' },
    map: (rows) => arr(col(rows, 'list')) as never,
  }),
  registerOp(repQuoteGet, {
    sql: `SELECT app.rep_quote($1) AS quote, CASE WHEN $2::boolean THEN app.draft_revision('rep_quote', $1) END AS revision`,
    params: (i) => [i.quoteId, i.withRevision ?? false],
    guard: { permission: 'sales.own' },
    map: (rows) => withRevision(col(rows, 'quote'), rows) as never,
  }),
  registerOp(repQuoteCreate, {
    sql: `SELECT app.rep_create_quote_once($1, $2, $3::jsonb, $4::timestamptz)::text AS id`,
    params: (i) => [i.clientEventId, i.customerId, linesJson(i.lines), i.deviceAt],
    guard: { permission: 'sales.own' },
    map: idOf,
  }),
  registerOp(repQuoteUpdate, {
    // 1608: the office may have changed the rep's draft meanwhile: refused (draft_changed), never overwritten
    sql: `SELECT app.save_rep_quote_draft($1, $2, $3::jsonb, $4::timestamptz, $5::text) AS revision, $2::uuid::text AS id`,
    params: (i) => [i.clientEventId, i.quoteId, linesJson(i.lines), i.deviceAt, i.expectedRevision ?? null],
    guard: { permission: 'sales.own' },
    map: (rows) => withRevision(idOf(rows), rows),
  }),
  registerOp(repQuoteSubmit, {
    sql: `SELECT app.rep_submit_quote_checked_once($1, $2, $3::timestamptz, $4::text)::text AS id`,
    params: (i) => [i.clientEventId, i.quoteId, i.deviceAt, i.expectedRevision ?? null],
    guard: { permission: 'sales.own' },
    map: idOf,
  }),
];
