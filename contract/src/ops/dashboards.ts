import { z } from 'zod';
import { defineOp } from '../op.js';

export const DashboardTileId = z.enum([
  'owed', 'owe', 'cash', 'check', 'activities', 'attendance', 'requests',
  'papers', 'tenders', 'reco', 'purchases', 'stock', 'sites', 'photos',
]);
export const DashboardSize = z.enum(['s', 'm', 'w']);
export const DashboardIcon = z.enum(['home', 'star', 'building', 'cash']);
const name = z.string().trim().refine(s => [...s].length >= 1 && [...s].length <= 40 && !/[\u0000\uD800-\uDFFF]/u.test(s));
const event = { clientEventId: z.uuid() };
const target = { ...event, id: z.uuid() };
const version = z.number().int().positive().max(2147483647);
const slot = z.strictObject({ tile: z.string().min(1), size: DashboardSize });
export const DashboardLayout = z.array(slot).max(24).refine(items => new Set(items.map(s => s.tile)).size === items.length);
export const DashboardConflict = z.strictObject({ code: z.literal('conflict'), layout: DashboardLayout, version });
export type DashboardConflictBody = z.infer<typeof DashboardConflict>;
export const DashboardState = z.strictObject({
  activeId: z.uuid(),
  dashboards: z.array(z.strictObject({
    id: z.uuid(), name, defaultName: z.boolean().optional(), icon: DashboardIcon.nullable(), position: z.number().int().nonnegative(),
    layout: DashboardLayout, version, defaultPresentation: z.boolean(),
  })).min(1).max(10),
});
const tile = DashboardTileId;
const after = tile.nullable();
export const DashboardEdit = z.discriminatedUnion('op', [
  z.strictObject({ op: z.literal('add'), tile, size: DashboardSize, after }),
  z.strictObject({ op: z.literal('remove'), tile }),
  z.strictObject({ op: z.literal('resize'), tile, size: DashboardSize }),
  z.strictObject({ op: z.literal('move'), tile, after }),
]);
const ids = z.array(z.uuid()).min(1).max(10).refine(a => new Set(a).size === a.length);
function dashboard<I extends z.ZodType>(action: string, input: I) {
  return defineOp({ name: 'dashboards.' + action, input, output: DashboardState, shop: true });
}
export const dashboardsList = dashboard('list', z.strictObject(event));
export const dashboardsCreate = dashboard('create', z.strictObject({ ...event, name, icon: DashboardIcon.nullable().optional() }));
export const dashboardsRename = dashboard('rename', z.strictObject({ ...target, name, icon: DashboardIcon.nullable() }));
export const dashboardsDelete = dashboard('delete', z.strictObject(target));
export const dashboardsSelect = dashboard('select', z.strictObject(target));
export const dashboardsReorder = dashboard('reorder', z.strictObject({ ...event, ids }));
export const dashboardsSaveLayout = dashboard('save_layout', z.strictObject({ ...target, version, edits: z.array(DashboardEdit) }));
export const dashboardsReset = dashboard('reset', z.strictObject({ ...target, version }));
export const DASHBOARD_OPS = [dashboardsList, dashboardsCreate, dashboardsRename, dashboardsDelete, dashboardsSelect, dashboardsReorder, dashboardsSaveLayout, dashboardsReset] as const;
