import type { DashboardEdit, dashboardsList, OpOutput, z } from '@erp/contract';
import { TILE_ORDER, wanted, type TileId } from './logic';

export type Boards = OpOutput<typeof dashboardsList>;
export type Board = Boards['dashboards'][number];
export type Slot = Board['layout'][number];
export type Edit = z.infer<typeof DashboardEdit>;
export const BOARD_ICONS = { home: '⌂', star: '★', building: '▦', cash: '◈' };
export const boardTitle = (board: Board, homeTitle: string) => board.defaultName ? homeTitle : board.name;
export const isTile = (id: string): id is TileId => TILE_ORDER.some(tile => tile === id);

export function eligibleTiles(granted: ReadonlySet<string>, to: (id: TileId) => string | null) {
  const w = wanted(granted);
  const allowed: Record<TileId, boolean> = {
    owed: granted.has('sales.view') && granted.has('payments.view'),
    owe: granted.has('purchases.view') && granted.has('supplier_payments.view'),
    cash: granted.has('cash.view') && !!to('cash'), check: w.checks,
    activities: w.activities, attendance: w.attendance && !!to('attendance'),
    requests: w.requests && !!to('requests'), papers: w.papers && !!to('papers'),
    tenders: w.tenders, reco: w.tenders, purchases: w.kpis, stock: w.stock, sites: w.sites, photos: w.photos,
  };
  return TILE_ORDER.filter(id => allowed[id]);
}

/** Match the server's anchored edits. Opaque and temporarily invisible slots travel untouched. */
export function editLayout(layout: readonly Slot[], edit: Edit): Slot[] {
  if (edit.op === 'resize') return layout.map(slot => slot.tile === edit.tile ? { ...slot, size: edit.size } : slot);
  const rest = layout.filter(slot => slot.tile !== edit.tile);
  if (edit.op === 'remove') return rest;
  const slot = edit.op === 'add' ? { tile: edit.tile, size: edit.size } : layout.find(s => s.tile === edit.tile);
  if (!slot) return [...layout];
  const place = edit.after === null ? 0 : rest.findIndex(s => s.tile === edit.after) + 1;
  return [...rest.slice(0, place), slot, ...rest.slice(place)];
}

export function moveTo<T>(items: readonly T[], item: T, target: T): T[] {
  const index = items.indexOf(target);
  if (index < 0 || !items.includes(item)) return [...items];
  const rest = items.filter(value => value !== item);
  rest.splice(index, 0, item);
  return rest;
}
