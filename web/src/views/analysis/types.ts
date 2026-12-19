// Definitions of the views fed by fixed aggregate / period ops (plan W14; W-D4: dimensions, measures and
// filters are enums of the contract, every sum is made by the database). Screens are data: an action
// gives one definition per view; the generic components in views/{pivot,graph,calendar,activity} draw it.
import type { OpDef } from '@erp/contract';
import type { LabelKey } from '../../apps/registry';
import type { BadgeTone } from '../list/types';
import type { SearchDef } from '../search/model';

export type MeasureId = 'count' | 'htCentimes' | 'vatCentimes' | 'ttcCentimes' | 'toInvoiceHtCentimes';

/**
 * A measure of the Mesures menu. A stub (no figure in the database: quantities, discount, weight…) is drawn
 * inert in the replica build only, in the reference's order; it never gets a value.
 */
export type MeasureDef = { id: MeasureId; labelKey: LabelKey; stub?: undefined } | { id: null; labelKey: LabelKey; stub: true };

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
  dimensions: DimensionDef[];
  /** Search group-by id -> dimension (a group-by facet sets the rows / the x axis). */
  groupByDimension: Record<string, string>;
  measures: MeasureDef[];
  defaultMeasure: MeasureId;
  /** Pivot rows / graph x when no group-by facet is set. */
  defaultRows: string;
  /** Label of a dimension value the server gives as a code (status), else null = the server's label. */
  valueLabelKey?: (dimension: string, key: string | null) => LabelKey | null;
  /**
   * Search filters that stand for several op filters (e.g. "Bons de commandes" = open + closed). A mapped
   * filter is applied (never shown as "not applied").
   */
  filterMap?: Record<string, readonly string[]>;
  /** The search's date filter whose option sets the op's period (dateFrom / dateTo; see analysis/query.ts). */
  periodFilter?: string;
  /** Graph only: the reference's starting chart (V-13 line, V-15 pie, V-16 sorted descending). */
  graph?: { mode?: 'bar' | 'line' | 'pie'; order?: 'asc' | 'desc' | null };
  /**
   * No op gives these figures yet (e.g. sales per salesperson, per product): the view's chrome is drawn in the
   * replica build, nothing is asked and no number is shown; the pilot build shows "not built".
   */
  stub?: true;
}

import type { Status } from '../../mosaid/Shape';

/** Calendar: a period op (dateFrom, dateTo, filters, search; at most maxDays) returning dated records. */
export interface CalendarViewDef<Row = unknown> {
  search: SearchDef;
  prefsKey: string;
  op: OpDef;
  /** The op's input for one period when it is not { dateFrom, dateTo, filters, search } (e.g. tasks.calendar { from, to }). */
  input?: (period: { from: string; to: string }) => unknown;
  /** Filter ids of the search that the op takes (same meaning as the list op); the text search is always sent. */
  opFilters: readonly string[];
  maxDays: number;
  rows: (answer: unknown) => { rows: Row[]; truncated: boolean };
  rowId: (row: Row) => string;
  date: (row: Row) => string;
  label: (row: Row) => string;
  tone: (row: Row) => BadgeTone;
  /** The record's status in words and shape (the colour never carries it alone). No `s` = a plain grey tag, no shape. */
  status: (row: Row) => { s?: Status; labelKey: LabelKey };
}

/** Activity view: records x activity types, from the caller's own planned activities (activities.mine). */
export interface ActivityViewDef {
  search: SearchDef;
  prefsKey: string;
  /** Record type of this action's records (chatter RecordType). */
  recordType: string;
}
