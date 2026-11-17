// A list screen is data (plan W-D2 "screens are data"): one ListViewDef per action, rendered by ListView.
import type { OpDef, OpOutput, z } from '@erp/contract';
import type { LabelKey } from '../../apps/registry';
import type { Status } from '../../mosaid/Shape';
import type { SearchDef } from '../search/model';

export type Widget = 'text' | 'date' | 'money' | 'badge' | 'avatar' | 'activity' | 'handle';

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
  /** Badge: status shape + label. */
  badge?: (row: Row) => { s: Status; labelKey: LabelKey };
  /** Sort field of the op when the header is clicked. */
  sort?: string;
  /** Absent = always shown; 'show' / 'hide' = in the optional-columns menu, shown / hidden by default. */
  optional?: 'show' | 'hide';
  /** Group rows show this server sum in the column. */
  groupSum?: GroupSum;
  /** The flexible column that takes the remaining width. */
  grow?: boolean;
  strong?: boolean;
  /** Drawn to match, inert, shown only in replica builds (VITE_REPLICA=1); never fakes data. */
  stub?: boolean;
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
  /** Row field compared with a server group's key (row belongs to the group). */
  groupKeyOf: Record<string, (row: RowOf<T>) => string | null>;
  columns: ColumnDef<RowOf<T>>[];
  search: SearchDef;
  sortFields: readonly string[];
  defaultSort: { field: string; dir: 'asc' | 'desc' };
  pageSize: number;
  selectionActions: SelectionAction[];
  /** "Nouveau" opens the form (W11); until then a stub. */
  createStub: boolean;
}

/** Helper so a definition is checked against its op's row type. */
export function defineList<T extends OpDef>(def: ListViewDef<T>): ListViewDef<T> {
  return def;
}

export type QueryOf<T extends OpDef> = z.input<T['input']>;
