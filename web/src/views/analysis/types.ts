// Definitions of the views fed by fixed aggregate / period ops (plan W14; W-D4: dimensions, measures and
// filters are enums of the contract, every sum is made by the database). Screens are data: an action
// gives one definition per view; the generic components in views/{pivot,graph,calendar,activity} draw it.
import type { OpDef } from '@erp/contract';
import type { LabelKey } from '../../apps/registry';
import type { BadgeTone } from '../list/types';
import type { SearchDef } from '../search/model';

export type MeasureId = 'count' | 'htCentimes' | 'vatCentimes' | 'ttcCentimes';

export interface MeasureDef {
  id: MeasureId;
  labelKey: LabelKey;
}

export interface DimensionDef {
  id: string;
  labelKey: LabelKey;
}

/** Pivot and graph: one aggregate op (rows, cols, filters) with its dimensions and measures. */
export interface AggregateViewDef {
  /** The action's search (shared with the list: the facets stay when the view changes). */
  search: SearchDef;
  prefsKey: string;
  op: OpDef;
  /** Filter ids of the search that the op takes (the text search is always sent); any other active filter is shown as "not applied". */
  opFilters: readonly string[];
  /** The filters actually sent, from the applied ones (e.g. Commandes: no status picked = open + closed). Default: as they are. */
  sendFilters?: (filters: readonly string[]) => string[];
  dimensions: DimensionDef[];
  /** Search group-by id -> dimension (a group-by facet sets the rows / the x axis). */
  groupByDimension: Record<string, string>;
  measures: MeasureDef[];
  defaultMeasure: MeasureId;
  /** Pivot rows / graph x when no group-by facet is set. */
  defaultRows: string;
  /** Label of a dimension value the server gives as a code (status), else null = the server's label. */
  valueLabelKey?: (dimension: string, key: string | null) => LabelKey | null;
}

/** Calendar: a period op (dateFrom, dateTo, filters, search; at most maxDays) returning dated records. */
export interface CalendarViewDef<Row = unknown> {
  search: SearchDef;
  prefsKey: string;
  op: OpDef;
  /** Filter ids of the search that the op takes (same meaning as the list op); the text search is always sent. */
  opFilters: readonly string[];
  maxDays: number;
  rows: (answer: unknown) => { rows: Row[]; truncated: boolean };
  rowId: (row: Row) => string;
  date: (row: Row) => string;
  label: (row: Row) => string;
  tone: (row: Row) => BadgeTone;
}

/** Activity view: records x activity types, from the caller's own planned activities (activities.mine). */
export interface ActivityViewDef {
  search: SearchDef;
  prefsKey: string;
  /** Record type of this action's records (chatter RecordType). */
  recordType: string;
}
