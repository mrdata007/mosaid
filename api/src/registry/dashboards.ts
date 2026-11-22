import { DashboardState, DashboardConflict, dashboardsList, dashboardsCreate, dashboardsRename, dashboardsDelete, dashboardsSelect, dashboardsReorder, dashboardsSaveLayout, dashboardsReset } from '@erp/contract';
import { DashboardConflictError } from '../errors.js';
import { registerOp } from '../op-registry.js';

function result(rows: Record<string, unknown>[]) {
  const value = rows[0]?.state;
  const conflict = DashboardConflict.safeParse(value);
  if (conflict.success) throw new DashboardConflictError(conflict.data);
  return DashboardState.parse(value);
}

const params = ({ clientEventId, ...body }: { clientEventId: string }) => [clientEventId, JSON.stringify(body)];
export const DASHBOARD_ENTRIES = [
  registerOp(dashboardsList, {
    sql: "SELECT app.dashboard_once('list', $1, $2::jsonb) AS state",
    guard: 'member', params, map: result,
  }),
  registerOp(dashboardsCreate, {
    sql: "SELECT app.dashboard_once('create', $1, $2::jsonb) AS state",
    guard: 'member', params, map: result,
  }),
  registerOp(dashboardsRename, {
    sql: "SELECT app.dashboard_once('rename', $1, $2::jsonb) AS state",
    guard: 'member', params, map: result,
  }),
  registerOp(dashboardsDelete, {
    sql: "SELECT app.dashboard_once('delete', $1, $2::jsonb) AS state",
    guard: 'member', params, map: result,
  }),
  registerOp(dashboardsSelect, {
    sql: "SELECT app.dashboard_once('select', $1, $2::jsonb) AS state",
    guard: 'member', params, map: result,
  }),
  registerOp(dashboardsReorder, {
    sql: "SELECT app.dashboard_once('reorder', $1, $2::jsonb) AS state",
    guard: 'member', params, map: result,
  }),
  registerOp(dashboardsSaveLayout, {
    sql: "SELECT app.dashboard_once('save_layout', $1, $2::jsonb) AS state",
    guard: 'member', params, map: result,
  }),
  registerOp(dashboardsReset, {
    sql: "SELECT app.dashboard_once('reset', $1, $2::jsonb) AS state",
    guard: 'member', params, map: result,
  }),
];
