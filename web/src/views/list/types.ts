// A list screen is data (plan W-D2 "screens are data"): one ListViewDef per action, rendered by ListView.
import { defineOp, listPage, z, type ImportTargetKey, type OpDef, type OpOutput } from '@erp/contract';
import type { EmptyProps } from '../states/nothing-yet';
import type { ComponentType } from 'react';
import type { PermissionCode, PermissionNeeds } from '../../apps/permissions';
import type { RecordKind } from '../../apps/record-links';
import type { LabelKey } from '../../apps/registry';
import type { Status } from '../../mosaid/Shape';
import type { Priority } from './fit';
import type { PdfKind } from '../form/types';
import type { ListQueryLike, SearchDef } from '../search/model';

/** Fill of the reference's status pill (W-D4b: solid, measured colours in brand-map.css). */
export type BadgeTone = 'success' | 'info' | 'primary' | 'danger' | 'warning' | 'neutral';

/** number = a quantity (decimal string from the server), right-aligned, 2 decimals as the reference. */
export type Widget = 'phone' | 'text' | 'date' | 'money' | 'number' | 'badge' | 'avatar' | 'activity' | 'handle' | 'star';

/** One record a cell names (audit L5): drawn as a link only when the person may open its screen (apps/record-links.ts). */
export interface CellLink {
  kind: RecordKind;
  id: string;
  text: string;
}

/** The rows of a ListPage answer. */
export type RowOf<T extends OpDef> = OpOutput<T> extends { rows: (infer R)[] } ? R : never;

/** Sums the server sends per group (ListGroup); nullable there (lists without amounts). */
/** openCentimes: invoices.list / bills.list only ("Montant dû"; null without the payment right: nothing drawn). */
export type GroupSum = 'htCentimes' | 'ttcCentimes' | 'openCentimes';

export interface ColumnDef<Row> {
  id: string;
  labelKey: LabelKey;
  widget: Widget;
  /** Use the first two name parts for the partner's avatar. */
  monogram?: boolean;
  /** The value shown (text / date ISO string / centimes / avatar name). */
  value: (row: Row) => string | number | null;
  /** Badge: the reference pill's fill (tone) + label; s = the Mosaid status shape (layer off until Block 4). */
  /** Reserve the width of the longest complete badge label when fitting the table. */
  singleLineBadge?: boolean;
  /** `text` (already translated, e.g. with a date) replaces the label of `labelKey` when given. */
  badge?: (row: Row) => { tone: BadgeTone; s?: Status; labelKey: LabelKey; text?: string; to?: string } | null;
  /** Sort field of the op when the header is clicked. */
  sort?: string;
  /** Absent = always shown; 'show' / 'hide' = in the optional-columns menu, shown / hidden by default. */
  optional?: 'show' | 'hide';
  /** Optional column automatically shown whenever any of these filter ids is active (e.g. "Montant dû" on ?f=unpaid). */
  showWhenFilter?: readonly string[];
  /** Group rows show this server sum in the column. */
  groupSum?: GroupSum;
  /** Label when the server reuses a sum field for a different measure, such as estimated revenue. */
  groupSumLabelKey?: LabelKey;
  /** The flexible column that takes the remaining width. */
  grow?: boolean;
  /** Width in CSS px as measured on the reference (table-layout: fixed); none = shares the rest. */
  width?: number;
  /** When the column does not fit, its value is said under the record (a date the person must still see). */
  sayUnder?: boolean;
  /** Width of a leading column on the phone layout. */
  phoneWidth?: number;
  /** Left out of the table on a narrow screen (64em and under, not the phone cards): a less important column, so the list does not scroll sideways. */
  narrowHide?: boolean;
  /**
   * G1: which columns go first when the table has not the room for all (views/list/fit.ts): 0 never ... 5 first.
   * Absent = from the widget (money last, then status / quantity / main name, dates, people, icons).
   */
  priority?: Priority;
  /** Left out of the table while no row on the page has a value (e.g. the "Type" of an invoice list without a deposit). */
  hideEmpty?: boolean;
  /** Whole cell in the strong weight (e.g. the reference column). */
  strong?: boolean;
  /** Extra context underneath the primary cell on a phone. */
  phoneDetail?: ComponentType<{ row: Row }>;
  /** Phone cards: keep this column's label even if its value explains itself (default: no label for dates, amounts, chips, activity, title). */
  phoneLabel?: boolean;
  /** Short label for a phone card and its compact sort button. */
  phoneLabelKey?: LabelKey;
  /** A quantity on a labelled phone card, said with its unit in words ("36 unités"); null = the two cells as drawn. */
  unitText?: (row: Row) => string | null;
  /** Only the value in the strong weight (e.g. totals), the cell keeps the normal weight. */
  emphasis?: boolean;
  /** Align tabular values (rates, codes, factors) cleanly across non-Bureau and Bureau lists. */
  tabular?: boolean;
  /** The reference's text-info decoration on this cell (e.g. totals of confirmed orders, #0180a5). */
  info?: (row: Row) => boolean;
  /** The reference's text-danger decoration on this cell (e.g. C-10 overdue rows: number and "il y a N jours" in red). */
  danger?: (row: Row) => boolean;
  /** Drawn to match, inert, shown only in replica builds (VITE_REPLICA=1); never fakes data. */
  stub?: boolean;
  /** Drawn in the live build only: left out of the replica build, so its diff with the reference does not move. */
  liveOnly?: boolean;
  /** Permissions the column needs (me.permissions); without them it is not drawn, not even in the optional menu. */
  needs?: readonly PermissionCode[];
  /**
   * text: the records the cell names, each a link to its screen when the person holds the target app's and action's
   * codes (registry grantsApp / grantsAction), plain text otherwise; a click on a link does not open the row.
   */
  links?: (row: Row) => readonly CellLink[];
}

/** What a live selection action's dialog gets: the chosen rows' ids (in the list's order) and a way to close. */
export interface SelectionDialogProps {
  ids: string[];
  /** The matching rows as shown at click time, for revisions on a bulk write. */
  rows?: readonly unknown[];
  onClose: () => void;
}

export interface SelectionAction {
  id: string;
  labelKey: LabelKey;
  /** Live actions call an op; stubs are drawn only in replica builds. */
  stub: boolean;
  /** A live action opens this dialog on the selection (e.g. V5 "Créer des factures"). */
  dialog?: ComponentType<SelectionDialogProps>;
  /** Permissions the action needs (me.permissions); without them it is not drawn. */
  needs?: readonly PermissionCode[];
}

/** One document of the reading page's side list: who, its number (null = a draft) and, where the list has one, a status pill. */
export type RecordPreview = { id: string; name: string; number: string | null; status: string; badge?: { tone: BadgeTone; s?: Status; labelKey: LabelKey } | null };

export interface ListViewDef<T extends OpDef = OpDef> {
  op: T;
  /** Prefs key (optional columns, favourites) — one per screen. */
  key: string;
  /** Stack the customer, amount and status on narrow sales records. */
  phoneCards?: boolean;
  /** Priority of the selected fields on a labelled phone card. Other selected fields follow. */
  phoneOrder?: readonly string[];
  /** Labelled phone cards of 2 or 3 lines: name and main figure first, a label only where the value needs one. */
  phoneCompact?: boolean;
  /** A visible link to the record alongside the first value, separate from exported data. */
  openRowLabel?: LabelKey;
  /** Wide screen filter panel. Move the partner first and the amount last in the table only. */
  bureauList?: { partner: string; amount: string };
  rowId: (row: RowOf<T>) => string;
  /** Identity in the document switcher, from the already loaded result page. */
  recordPreview?: (row: RowOf<T>) => RecordPreview;
  columns: ColumnDef<RowOf<T>>[];
  /** Columns and search fields (by id) that leave the screen while the company's construction pack is off (0175). */
  packColumns?: readonly string[];
  search: SearchDef;
  sortFields: readonly string[];
  defaultSort: { field: string; dir: 'asc' | 'desc' };
  pageSize: number;
  selectionActions: SelectionAction[];
  selectionSummary?: (rows: RowOf<T>[]) => string;
  /** Nothing ticked yet: the selection actions stay in sight, disabled, above this sentence saying to tick rows. */
  selectionHint?: LabelKey;
  createLabel?: LabelKey;
  /** Screen-specific entries of the Actions menu (after the common Exporter / Dupliquer / Supprimer). */
  actionMenu: SelectionAction[];
  /** "Nouveau" opens the form (W11); until then a stub. */
  createStub: boolean;
  /** Where "Nouveau" leads when it is not this action's new record (e.g. an order starts as a quote). */
  newPath?: string;
  /** Permissions "Nouveau" needs (me.permissions); without them it is not drawn (e.g. units.save: catalog.edit). */
  createNeeds?: PermissionNeeds;
  /**
   * "Nouveau" opens this dialog on the list instead of a form (a record made by a short dialog, e.g. a payment: no
   * form screen). Needs `createNeeds` like the form's "Nouveau"; the list is reloaded when the dialog has written.
   */
  createDialog?: ComponentType<{ onClose: () => void }>;
  /**
   * Where the rows come from when the op does not take the ListQuery (default: the server cuts the page).
   * 'local': the op answers the whole small set as an array (e.g. units.list); search, sort and paging are
   * done in the page by `page` (see localPage). 'none': a stub of a table the database lacks (replica build
   * only; the pilot build shows "not built"): no op is called, the header and blank rows are drawn.
   */
  source?: { kind: 'local'; page: (all: unknown, query: ListQueryLike) => LocalPage<unknown> } | { kind: 'none' } | { kind: 'empty' };
  /**
   * Guidance for an empty, unfiltered list. Permanently empty catalogue views use the illustrated help box.
   * An optional related screen is linked only if the user can open its action.
   */
  emptyHelp?: { titleKey: LabelKey; bodyKeys: LabelKey[]; exampleKey?: LabelKey; link?: { labelKey: LabelKey; to: string } };
  /** No "Nouveau" at all, not even as a stub (catalogue V-08 Commandes à facturer has none). */
  noCreate?: boolean;
  /** A real "Imprimer" in the selection bar for exactly one selected row: the same PDF path as the form's print (openPdf). */
  printPdf?: PdfKind;
  /** false: a row opens nothing (no form screen for these records yet). Default true. */
  rowOpens?: boolean;
  /**
   * A row opens this path instead of the action's own record (e.g. a stock move opens its receipt or transfer);
   * null = this row opens nothing. Followed only when the person may open the target (apps/links.ts canOpenPath).
   */
  rowPath?: (row: RowOf<T>) => string | null;
  /**
   * Hook: more op input beside the ListQuery, from the page address (e.g. A3d Réceptions of one order:
   * `?po=<id>` -> receipts.list purchaseOrderId). Called on every render of the list.
   */
  useInput?: () => Record<string, unknown>;
  /** Document filters read by useInput that must survive paging, sorting and search. */
  retainParams?: readonly string[];
  /** Odoo pads a short list with blank rows up to this many (configuration lists: 4); such a list has no empty-state box. */
  minRows?: number;
  /**
   * A block between the control panel and the rows, on the list and the kanban of this definition only (catalogue
   * A-01: the purchase KPI header; never on pivot / graph / calendar / activity).
   */
  banner?: ComponentType;
  /**
   * `nothing`: only the screen's default filters are on and nothing exists without them (use nothing-yet.ts).
   * G12: the app's own empty state for the list and the kanban of this definition (why it is empty, e.g. a default
   * filter that hides everything with a one-click way to clear it, else one next step). Default: the generic one.
   * Not in the replica build (the reference draws its own).
   */
  empty?: ComponentType<EmptyProps>;
  /**
   * Excel / CSV import (plan 2026-11-19 §6): the gear shows "Importer" and "Imports récents" when the caller holds
   * data.import and the target's codes (contract IMPORT_TARGET_METAS; views/import). A key of IMPORT_TARGET_KEYS.
   */
  importTarget?: ImportTargetKey;
  /**
   * The footer sums only part of the rows (deliberate, in the op's SQL): only the CONFIRMED bills / POSTED invoices. The
   * footer then says so ("Total confirmé" / "Total comptabilisé") instead of passing for the sum of every row shown.
   */
  totalsOnly?: 'confirmed' | 'posted';
  /** The empty state (nothing filtered) also carries buttons: "Nouveau" when the person may create, "Importer depuis Excel" when an importTarget is set. */
  emptyActions?: boolean;
  /**
   * The words of a group whose server label is a code that no status chip of a column with the same id names (e.g. GW5
   * reason "abime" -> "Abîmé"; codeGroups in group-label.ts). Absent = the chip's words, else the server's label.
   */
  groupLabel?: (groupBy: string, key: string | null, label: string | null) => string | null;
  /** Optional expandable detail panel rendered inline below an expanded row (e.g. W3-D Stock per store). */
  rowExpand?: { labelKey: LabelKey; render: ComponentType<{ row: RowOf<T> }> };
}

/** A page cut in the web from a small whole set (ListViewDef.source 'local'). */
export interface LocalPage<Row> {
  rows: Row[];
  total: number;
}

/** The op of a 'none' source: never called (the list is a stub); it only types the definition. */
export const NO_DATA = defineOp({ name: 'web.no_data', input: z.strictObject({}), output: listPage(z.never()) });

/**
 * Cuts a page from a small whole set: contains-search (case-insensitive) on the chosen field, sort, offset /
 * limit. Nothing is summed; the total is the number of matching rows.
 */
export function localPage<Row>(
  all: readonly Row[],
  query: ListQueryLike,
  fields: { search: Record<string, (r: Row) => string>; sort: Record<string, (r: Row) => string | number> },
): LocalPage<Row> {
  const text = query.search?.text.trim().toLocaleLowerCase('fr') ?? '';
  const searchOf = query.search ? fields.search[query.search.field] : undefined;
  const found = text && searchOf ? all.filter((r) => searchOf(r).toLocaleLowerCase('fr').includes(text)) : [...all];
  const key = fields.sort[query.sort.field];
  if (key) {
    const dir = query.sort.dir === 'asc' ? 1 : -1;
    found.sort((a, b) => {
      const x = key(a);
      const y = key(b);
      return dir * (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'fr', { sensitivity: 'base' }));
    });
  }
  return { rows: found.slice(query.offset, query.offset + query.limit), total: found.length };
}

/**
 * A list over an op that answers a plain array (source 'local'): rows are the array's items; `page` cuts them.
 * Stored as ListViewDef<any> like every other definition (the registry does not know row types).
 */
export function defineLocalList<T extends OpDef, Row = OpOutput<T> extends readonly (infer R)[] ? R : never>(
  def: Omit<ListViewDef<T>, 'columns' | 'rowId' | 'source' | 'rowExpand' | 'selectionSummary'> & { rowExpand?: { labelKey: LabelKey; render: ComponentType<{ row: Row }> }; columns: ColumnDef<Row>[]; rowId: (row: Row) => string; page: (all: OpOutput<T>, query: ListQueryLike) => LocalPage<Row> },
): ListViewDef<T> {
  const { page, ...rest } = def;
  return { ...rest, source: { kind: 'local', page: page as (all: unknown, q: ListQueryLike) => LocalPage<unknown> } } as unknown as ListViewDef<T>;
}

/** A stub list of a table the database lacks (source 'none'): its columns and search only, never rows. */
export function defineStubList(def: Omit<ListViewDef<typeof NO_DATA>, 'op' | 'rowId' | 'source' | 'createStub' | 'selectionActions' | 'actionMenu' | 'pageSize'>): ListViewDef<typeof NO_DATA> {
  return { ...def, op: NO_DATA, rowId: () => '', source: { kind: 'none' }, createStub: true, selectionActions: [], actionMenu: [], pageSize: 80 };
}

/** A list the database never fills (source 'empty'): its header and the help box, in every build. */
export function defineEmptyList(def: Omit<ListViewDef<typeof NO_DATA>, 'op' | 'rowId' | 'source' | 'createStub' | 'actionMenu' | 'pageSize'> & { emptyHelp: NonNullable<ListViewDef['emptyHelp']> }): ListViewDef<typeof NO_DATA> {
  return { ...def, op: NO_DATA, rowId: () => '', source: { kind: 'empty' }, createStub: true, actionMenu: [], pageSize: 80 };
}

/** Helper so a definition is checked against its op's row type. */
export function defineList<T extends OpDef>(def: ListViewDef<T>): ListViewDef<T> {
  return def;
}

export type QueryOf<T extends OpDef> = z.input<T['input']>;
