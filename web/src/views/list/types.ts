// A list screen is data (plan W-D2 "screens are data"): one ListViewDef per action, rendered by ListView.
import type { OpDef, OpOutput, z } from '@erp/contract';
import type { PermissionCode } from '../../apps/permissions';
import type { LabelKey } from '../../apps/registry';
import type { Status } from '../../mosaid/Shape';
import type { SearchDef } from '../search/model';

/** Fill of the reference's status pill (W-D4b: solid, measured colours in brand-map.css). */
export type BadgeTone = 'success' | 'info' | 'primary' | 'danger' | 'warning' | 'neutral';

/** number = a quantity (decimal string from the server), right-aligned, 2 decimals as the reference. */
export type Widget = 'text' | 'date' | 'money' | 'number' | 'badge' | 'avatar' | 'activity' | 'handle' | 'star';

/** The rows of a ListPage answer. */
export type RowOf<T extends OpDef> = OpOutput<T> extends { rows: (infer R)[] } ? R : never;

/** Sums the server sends per group (ListGroup); nullable there (lists without amounts). */
export type GroupSum = 'htCentimes' | 'ttcCentimes';

export interface ColumnDef<Row> {
  id: string;
  labelKey: LabelKey;
  widget: Widget;
  /** The value shown (text / date ISO string / centimes / avatar name). */
  value: (row: Row) => string | number | null;
  /** Badge: the reference pill's fill (tone) + label; s = the Mosaid status shape (layer off until Block 4). */
  badge?: (row: Row) => { tone: BadgeTone; s: Status; labelKey: LabelKey };
  /** Sort field of the op when the header is clicked. */
  sort?: string;
  /** Absent = always shown; 'show' / 'hide' = in the optional-columns menu, shown / hidden by default. */
  optional?: 'show' | 'hide';
  /** Group rows show this server sum in the column. */
  groupSum?: GroupSum;
  /** The flexible column that takes the remaining width. */
  grow?: boolean;
  /** Width in CSS px as measured on the reference (table-layout: fixed); none = shares the rest. */
  width?: number;
  /** Whole cell in the strong weight (e.g. the reference column). */
  strong?: boolean;
  /** Only the value in the strong weight (e.g. totals), the cell keeps the normal weight. */
  emphasis?: boolean;
  /** The reference's text-info decoration on this cell (e.g. totals of confirmed orders, #0180a5). */
  info?: (row: Row) => boolean;
  /** Drawn to match, inert, shown only in replica builds (VITE_REPLICA=1); never fakes data. */
  stub?: boolean;
  /** Permissions the column needs (me.permissions); without them it is not drawn, not even in the optional menu. */
  needs?: readonly PermissionCode[];
}

export interface SelectionAction {
  id: string;
  labelKey: LabelKey;
  /** Live actions call an op; stubs are drawn only in replica builds. */
  stub: boolean;
}

export interface ListViewDef<T extends OpDef = OpDef> {
  op: T;
  /** Prefs key (optional columns, favourites) — one per screen. */
  key: string;
  rowId: (row: RowOf<T>) => string;
  columns: ColumnDef<RowOf<T>>[];
  search: SearchDef;
  sortFields: readonly string[];
  defaultSort: { field: string; dir: 'asc' | 'desc' };
  pageSize: number;
  selectionActions: SelectionAction[];
  /** Screen-specific entries of the Actions menu (after the common Exporter / Dupliquer / Supprimer). */
  actionMenu: SelectionAction[];
  /** "Nouveau" opens the form (W11); until then a stub. */
  createStub: boolean;
  /** Where "Nouveau" leads when it is not this action's new record (e.g. an order starts as a quote). */
  newPath?: string;
}

/** Helper so a definition is checked against its op's row type. */
export function defineList<T extends OpDef>(def: ListViewDef<T>): ListViewDef<T> {
  return def;
}

export type QueryOf<T extends OpDef> = z.input<T['input']>;
