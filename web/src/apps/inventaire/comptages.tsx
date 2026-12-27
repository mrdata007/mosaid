// Inventaire › Ajustements: count sheets (L3, docs/specs/2026-11-25/L3-stock.md part A; stock_counts.*, database 0591).
// - List (stock.view_movements): one row per sheet, Nouveau with stock.post.
// - New sheet (stock.post): one depot (never a site store), all its stock, ONE AREA (0741: a category, the start of a
//   reference, or a search; "N articles à compter" said before saving) or chosen items; saving = stock_counts.start
//   (one clientEventId per new screen, events.ts rule). A second open sheet on the place is refused in plain words.
// - The sheet (tab "Comptage"): desktop = a table (article, lot, attendu, compté, écart, motif); phone = one card
//   per line with a large number field and - / + buttons. 0741: the lines are read by page from the server
//   (stock_counts.lines: 13 000 imported items stay fast), searched there by name, code, lot or barcode, filtered (à
//   compter, comptés, écarts, coût à vérifier); the counters are the server's (stock_counts.get summary). Every change
//   of a line is saved at once (stock_counts.save_lines, stock.post): a lost phone keeps what was counted (STK-07 /
//   review S2: saved after a pause, on blur, Enter, leaving; retried and said on its line). Uncounted lines stay
//   "non comptés" and are left alone. An item or lot found is added (searched on the server, stock.items).
// - 0741 first count: a line whose item has no stock movement yet ("Premier comptage") opens the stock at counted
//   quantity x unit cost; the cost is pre-filled from the Odoo import, shown and changed with costs.view only;
//   counted by someone else the line says "Coût à vérifier" to the cost readers. Such a line needs no reason.
// - Valider l'inventaire (stock.correct + PIN, one clientEventId kept across the PIN retry): all or nothing. When the
//   stock moved since the start the server posts nothing and lists the lines: they turn orange ("le stock a bougé,
//   recompter") with Rafraîchir (re-reads the expected quantity, clears the count). Values only with stock_value.view.
// - A posted sheet is read only (a wrong line is corrected by a new sheet); a draft can be cancelled.
import { showStubs } from '../../views/replica';
import { locationLabel } from './location-label';
import {
  itemsList,
  locationsList,
  moroccoFormat,
  stockCountsAreaOptions,
  stockCountsCancel,
  stockCountsGet,
  stockCountsLines,
  stockCountsList,
  stockCountsPost,
  stockCountsRefreshLine,
  stockCountsSaveLines,
  stockCountsStart,
  stockItems,
  type OpInput,
  type OpOutput,
} from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router';
import type { ApiClient } from '../../api/client';
import { ApiFailure } from '../../api/errors';
import { useApiClient, useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { formatMoney } from '../../i18n/format';
import { badDateIn } from '../../lib/bad-date';
import { useLabel, usePermissions } from '../../shell/context';
import { useMediaQuery } from '../../styles/useMediaQuery';
import { moneyInput, parseMoney, qtyInput, parseQty } from '../../views/form/parse';
import type { FieldDef, FormAction, FormDef, Option } from '../../views/form/types';
import { defineList } from '../../views/list/types';
import { Dialog } from '../../views/dialog/Dialog';
import { DateInput } from '../../views/form/DateInput';
import { useToast } from '../../views/states/states';
import type { LabelKey } from '../registry';
import { StockEvent, stockCode, stockRefusal, withStockEvent } from './events';
import { BarcodeScanButton, type ScanApplied } from '../../views/scan/BarcodeScanner';
import { countScan } from '../../views/scan/lines';
import { milli, qtyText, type ScanHit } from '../../views/scan/resolve';
import { iso } from '../../views/scan/bidi';
import { PICKING_STATE, refusalText } from './receptions';
import { refreshKept } from '../../offline/kept';
import { sendOrKeep } from '../../offline/slot';
import { InfoHint } from '../../views/info/InfoHint';
import { unitLabel } from '../../i18n/seed-label';

const k = (s: string) => `inventaire:counts.${s}` as LabelKey;
const MINUS = String.fromCharCode(0x2212);
const PLUS = String.fromCharCode(0x2b);
const TIMES = String.fromCharCode(0xd7);
const itemText = (i: { code: string; name: string }) => [i.code, i.name].join(String.fromCharCode(0x20));
const NO_ID = '00000000-0000-4000-8000-000000000000';
/** Lines per page of the sheet (stock_counts.lines allows 80). */
export const COUNT_PAGE = 40;

export type CountSheet = NonNullable<OpOutput<typeof stockCountsGet>>;
export type CountLine = CountSheet['lines'][number];
type CountRow = OpOutput<typeof stockCountsList>['rows'][number];
type LineChange = OpInput<typeof stockCountsSaveLines>['lines'][number];
export type CountReason = NonNullable<CountLine['reason']>;
export type CountLineFilter = OpInput<typeof stockCountsLines>['filter'];
export const COUNT_REASONS: readonly CountReason[] = ['count', 'breakage', 'loss', 'theft', 'expiry', 'entry_error', 'other'];
const LINE_FILTERS: readonly CountLineFilter[] = ['all', 'todo', 'counted', 'differences', 'flagged'];

const COUNT_STATE = {
  draft: { ...PICKING_STATE.draft!, labelKey: k('status.draft') },
  posted: { ...PICKING_STATE.posted!, labelKey: k('status.posted') },
  cancelled: { ...PICKING_STATE.cancelled!, labelKey: k('status.cancelled') },
} as const;
const reasonLabel = (r: string) => i18n.t(`counts.reason.${r}` as 'counts.reason.count', { ns: 'inventaire' });
/** INV-YYYY-NNNN once posted, else "Inventaire en cours" / the status. */
export const countTitle = (r: { displayNumber: string | null; status: string }) =>
  r.displayNumber ?? i18n.t(r.status === 'cancelled' ? 'counts.status.cancelled' : 'counts.draftTitle', { ns: 'inventaire' });

// ---- pure rules (unit-tested) -------------------------------------------------------------------------

/** A typed count -> base quantity: '' = not counted (null); 0 or more with at most 3 decimals; else 'invalid'. */
export function parseCount(text: string): number | null | 'invalid' {
  if (text.trim() === '') return null;
  const n = parseQty(text);
  if (n === null || n < 0 || n > 99_999_999_999 || Math.round(n * 1000) / 1000 !== n) return 'invalid';
  return n;
}

/** The - / + buttons: one base unit around what is typed (an empty field starts from the expected quantity); never below 0. */
export function bumpCount(text: string, expected: string, delta: 1 | -1): string {
  const now = parseCount(text);
  const base = now === null || now === 'invalid' ? Number(expected) : now;
  const next = Math.max(0, Math.round((base + delta) * 1000) / 1000);
  return qtyInput(next.toFixed(3));
}

/** Difference counted - expected in thousandths (exact integers, never floats), null when not counted. */
export function differenceOf(counted: number | null, expected: string): number | null {
  if (counted === null) return null;
  return Math.round(counted * 1000) - Math.round(Number(expected) * 1000);
}

/** "+1,5" / "-2" / "0" for a difference in thousandths. */
export function differenceText(milli: number | null): string {
  if (milli === null) return '';
  const s = qtyInput((Math.abs(milli) / 1000).toFixed(3));
  return milli > 0 ? `+${s}` : milli < 0 ? `-${s}` : '0';
}

export function countSummary(lines: readonly Pick<CountLine, 'countedQtyBase' | 'expectedQtyBase'>[]) {
  let counted = 0;
  let differences = 0;
  for (const l of lines) {
    if (l.countedQtyBase === null) continue;
    counted += 1;
    if (differenceOf(Number(l.countedQtyBase), l.expectedQtyBase) !== 0) differences += 1;
  }
  return { total: lines.length, counted, differences, left: lines.length - counted };
}

/** The sheet's counters: the server's summary (every line, not one page), else counted from the lines it sent. */
export function sheetSummary(rec: Pick<CountSheet, 'summary' | 'lines'>) {
  const s = rec.summary ?? { ...countSummary(rec.lines), missingReason: linesMissingReason(rec.lines).length, firstCount: 0, flagged: 0 };
  return { ...s, flaggedCounted: s.flaggedCounted ?? 0, zeroCostCounted: s.zeroCostCounted ?? 0 };
}

/**
 * What Valider does for this person (0741 review S1): blocked while a counted line misses its reason; blocked for
 * someone without costs.view while counted lines are still "coût à vérifier" (the server refuses too); a costs.view
 * user is asked to confirm first when counted lines have no cost at all (they open at 0 DH).
 */
export function validateGate(s: { missingReason: number; flaggedCounted: number; zeroCostCounted: number }, costs: boolean): 'reason' | 'costs' | 'confirmZero' | 'go' {
  if (s.missingReason > 0) return 'reason';
  if (s.flaggedCounted > 0 && !costs) return 'costs';
  if (s.zeroCostCounted > 0 && costs) return 'confirmZero';
  return 'go';
}

/** The unit cost's label: the company's cost basis ("Coût unitaire HT" / "TTC"). */
export const costLabelKey = (basis: CountSheet['costBasis']) => k(basis === 'ttc' ? 'sheet.unitCostTtc' : 'sheet.unitCostHt');

/**
 * Counted lines with a difference but no reason, or 'other' without a note (the server refuses them: invalid_input).
 * 0741: a first-count line needs none (its count opens the stock).
 */
export function linesMissingReason(lines: readonly CountLine[]): string[] {
  return lines
    .filter((l) => !l.firstCount && l.countedQtyBase !== null && differenceOf(Number(l.countedQtyBase), l.expectedQtyBase) !== 0 && (l.reason === null || (l.reason === 'other' && !l.note)))
    .map((l) => l.id);
}

/** Search on name, code, lot, or a barcode of the item (exact code). The sheet screen searches on the server (0741). */
export function matchLines(lines: readonly CountLine[], text: string, barcodes: readonly { code: string; itemId: string }[] = []): CountLine[] {
  const t = text.trim().toLowerCase();
  if (!t) return [...lines];
  const byCode = new Set(barcodes.filter((b) => b.code.toLowerCase() === t).map((b) => b.itemId));
  return lines.filter((l) => byCode.has(l.itemId) || l.itemName.toLowerCase().includes(t) || l.itemCode.toLowerCase().includes(t) || (l.batchNumber ?? '').toLowerCase().includes(t));
}

/** A typed unit cost -> centimes; '' = 0 is NOT assumed (null: nothing to send); bad text -> 'invalid'. */
export function parseCost(text: string): number | null | 'invalid' {
  if (text.trim() === '') return null;
  const c = parseMoney(text);
  return c === null || c > 1_000_000_000_000 ? 'invalid' : c;
}

/** "41–80 sur 230" for a page. */
export function pageRange(offset: number, shown: number, total: number): { from: number; to: number; total: number } {
  return { from: total === 0 ? 0 : offset + 1, to: offset + shown, total };
}

// ---- list ------------------------------------------------------------------------------------------------

export const AJUSTEMENTS_LIST = defineList({
  op: stockCountsList,
  key: 'inventaire.ajustements.list',
  phoneOrder: ['reference', 'location', 'counted', 'differences', 'status'],
  rowId: (r: CountRow) => r.id,
  columns: [
    { id: 'reference', labelKey: k('columns.number'), widget: 'text', value: (r) => r.status === 'draft' ? `${countTitle(r)} · ${i18n.t('resumeCount', { ns: 'inventaire' })}` : countTitle(r), sort: 'number', strong: true, width: 160 },
    { id: 'location', labelKey: k('columns.location'), widget: 'text', value: (r) => locationLabel(r.locationName), sort: 'location', grow: true },
    { id: 'date', labelKey: k('columns.date'), widget: 'date', value: (r) => r.startedAt.slice(0, 10), sort: 'date', width: 130 },
    { id: 'lines', labelKey: k('columns.lines'), widget: 'text', value: (r) => String(r.lineCount), width: 80, optional: 'show' },
    { id: 'counted', labelKey: k('columns.counted'), widget: 'text', value: (r) => i18n.t('countProgress', { ns: 'inventaire', n: r.countedCount, count: r.lineCount }), width: 150 },
    { id: 'differences', labelKey: k('columns.differences'), widget: 'text', value: (r) => !r.countedCount && r.status === 'draft' ? i18n.t('pendingCount', { ns: 'inventaire' }) : String(r.differenceCount), width: 135 },
    { id: 'status', labelKey: k('columns.status'), widget: 'badge', value: (r) => r.status, badge: (r) => COUNT_STATE[r.status], sort: 'status', width: showStubs() ? 90 : 120 },
  ],
  search: {
    filters: [
      { id: 'draft', labelKey: 'inventaire:filterSets.countDraft', group: 1 },
      { id: 'posted', labelKey: 'inventaire:filterSets.countPosted', group: 1 },
      { id: 'cancelled', labelKey: 'inventaire:filterSets.countCancelled', group: 1 },
    ],
    groupBys: [
      { id: 'location', labelKey: k('columns.location') },
      { id: 'status', labelKey: k('columns.status') },
    ],
    searchFields: [
      { id: 'location', labelKey: k('search.location') },
      { id: 'number', labelKey: k('search.number') },
    ],
    defaultFilters: [],
    maxGroupBys: 1,
  },
  sortFields: ['date', 'number', 'location', 'status'],
  defaultSort: { field: 'date', dir: 'desc' },
  pageSize: 80,
  selectionActions: [],
  actionMenu: [],
  createStub: false,
  createNeeds: ['stock.post'],
  emptyHelp: { titleKey: 'inventaire:listEmpty.countsTitle', bodyKeys: ['inventaire:listEmpty.countsHelp'] },
  groupLabel: (by, key, label) => (by === 'status' && key && key in COUNT_STATE ? i18n.t(`counts.status.${key}` as 'counts.status.draft', { ns: 'inventaire' }) : label),
});

// ---- new sheet -------------------------------------------------------------------------------------------

export interface CountDraft {
  seed: string;
  locationId: string | null;
  /** 0741 'area': one part of the catalogue (category, reference start, search). */
  scope: 'all' | 'area' | 'chosen';
  itemIds: string[];
  note: string;
  category: string | null;
  codePrefix: string;
  areaSearch: string;
}

export function countDraft(seed: () => string = () => crypto.randomUUID()): CountDraft {
  return { seed: seed(), locationId: null, scope: 'all', itemIds: [], note: '', category: null, codePrefix: '', areaSearch: '' };
}

/** The area as stock_counts.start / area_options take it; null when nothing is chosen. */
export function areaOf(d: Pick<CountDraft, 'category' | 'codePrefix' | 'areaSearch'>): OpInput<typeof stockCountsStart>['area'] {
  const prefix = d.codePrefix.trim();
  const search = d.areaSearch.trim();
  if (d.category === null && prefix === '' && search === '') return null;
  return { category: d.category, codePrefix: prefix === '' ? null : prefix, search: search === '' ? null : search };
}

export function validateCount(d: CountDraft): Record<string, 'required'> {
  const e: Record<string, 'required'> = {};
  if (!d.locationId) e.location = 'required';
  if (d.scope === 'chosen' && d.itemIds.length === 0) e.items = 'required';
  if (d.scope === 'area' && areaOf(d) === null) e.category = 'required';
  return e;
}

const startEvents = new Map<string, StockEvent>();
export function countStartEvent(seed: string): StockEvent {
  let e = startEvents.get(seed);
  if (!e) startEvents.set(seed, (e = new StockEvent()));
  return e;
}

/** stock_counts.start with the screen's event (a network retry never starts two sheets). */
export async function startCount(client: ApiClient, d: CountDraft, rec: CountSheet | null): Promise<string> {
  if (rec) return rec.id;
  const event = countStartEvent(d.seed);
  try {
    const { countId } = await client.callOp(stockCountsStart, {
      clientEventId: event.current,
      locationId: d.locationId!,
      itemIds: d.scope === 'chosen' ? d.itemIds : null,
      area: d.scope === 'area' ? areaOf(d) : null,
      note: d.note.trim() === '' ? null : d.note.trim(),
    });
    startEvents.delete(d.seed);
    return countId;
  } catch (e) {
    event.afterFailure(stockRefusal(e));
    throw e;
  }
}

/** Depots a count may be made in: active, never a site store (the server refuses it). */
function useCountLocations(): Option[] {
  const q = useOp(locationsList, {});
  return (q.data ?? []).filter((l) => l.active && l.kind !== 'site').map((l) => ({ value: l.id, label: locationLabel(l.name, l.isDefault) }));
}
function useItemOptions(): Option[] {
  const q = useOp(itemsList, {});
  return (q.data ?? []).filter((i) => i.active && i.itemType !== 'service').map((i) => ({ value: i.id, label: `${i.code} ${i.name}` }));
}
/** 0741: the categories of the catalogue ("Bois (120)"), from the server. */
function useCategoryOptions(): Option[] {
  const q = useOp(stockCountsAreaOptions, { area: null });
  return (q.data?.categories ?? []).map((c) => ({ value: c.value, label: `${c.value} (${c.count})` }));
}

/** A value that follows `value` once it stops changing for `ms` (typing a search does not ask the server per key). */
export function useSettled<T>(value: T, ms = 300): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const timer = window.setTimeout(() => setV(value), ms);
    return () => window.clearTimeout(timer);
  }, [value, ms]);
  return v;
}

/** 0741: "42 articles à compter" under the area fields (the server's count, before saving). */
function useAreaHint(d: CountDraft): string | null {
  const categories = useCategoryOptions();
  const area = useSettled(areaOf(d));
  const q = useOp(stockCountsAreaOptions, { area }, { enabled: d.scope === 'area' && area !== null, keepPrevious: true });
  if (d.scope !== 'area') return null;
  if (area === null) return i18n.t(categories.length === 0 ? 'counts.area.chooseNoCategory' : 'counts.area.choose', { ns: 'inventaire' });
  if (q.data?.matching === undefined || q.data.matching === null) return null;
  return q.data.matching > 5000 ? i18n.t('counts.area.tooMany', { ns: 'inventaire', count: q.data.matching }) : i18n.t('counts.area.matching', { ns: 'inventaire', count: q.data.matching });
}

/** C6: hide the Category dropdown in "Une zone" when the company has no categories. */
function useHideCategory(d: CountDraft): boolean {
  const categories = useCategoryOptions();
  return d.scope !== 'area' || categories.length === 0;
}

/** C1: plain-language refusal when a zone count overlaps another open count on the same store. */
function overlapText(e: unknown): string | null {
  if (!(e instanceof ApiFailure) || e.code !== 'stock_count_overlap') return null;
  return e.detail ? i18n.t('counts.overlapNamed', { ns: 'inventaire', other: e.detail }) : i18n.t('counts.overlap', { ns: 'inventaire' });
}

// ---- the sheet -----------------------------------------------------------------------------------------

/** One line being typed: its text and whether its save failed. */
function useLineSaver(sheet: CountSheet) {
  const client = useApiClient();
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  /** true = saved; false = refused or lost (said above the lines; the caller may try again). */
  async function save(changes: LineChange[], line?: CountLine): Promise<boolean> {
    setError(null);
    let kept = false;
    try {
      const [change] = changes;
      if (!change?.lineId || !line) await client.callOp(stockCountsSaveLines, { countId: sheet.id, lines: changes });
      else {
        const sent = await sendOrKeep(client, stockCountsSaveLines, { countId: sheet.id, lines: [change] }, {
          kind: 'line',
          title: line.batchNumber ? `${line.itemName} · ${line.batchNumber}` : line.itemName,
          ...(change.countedQtyBase == null ? {} : { amount: `${qtyInput(String(change.countedQtyBase))} ${unitLabel(line.unitCode, change.countedQtyBase)}` }),
          place: locationLabel(sheet.locationName),
          path: `/a/inventaire/ajustements/${sheet.id}`,
          seen: line.countedQtyBase,
          key: `line:${line.id}`,
        });
        kept = sent.kept;
      }
      return true;
    } catch (e) {
      setError(i18n.t('counts.sheet.saveFailed', { ns: 'inventaire', error: overlapText(e) ?? refusalText(e) }));
      return false;
    } finally {
      await (kept ? refreshKept(queryClient) : queryClient.invalidateQueries());
    }
  }
  return { save, error };
}

/**
 * A camera scan on the sheet (Ali 2026-12-03): the item's line + 1 (a packaging code: + its factor, in base units),
 * saved at once like a typed count. Several lines (lots): the sheet is searched on the item, the person taps the
 * line. Not on the sheet: added as a found item (the "Ajouter un article trouvé" rule; a lot-tracked item needs its
 * lot there, said plainly).
 */
/** Lines read per page while looking for the scanned item, and the most pages read before saying "réessayez". */
const SCAN_PAGE = 80;
const SCAN_PAGES = 25;

export async function scanCountLine(client: ApiClient, sheet: Pick<CountSheet, 'id'>, hit: ScanHit, qty: number): Promise<ScanApplied & { choose?: boolean }> {
  const item = iso(hit.itemName);
  // review S2-2: every page of the search is read; an item is called "missing" only when the whole search was read
  const lines: CountLine[] = [];
  let offset = 0;
  let total = 0;
  for (let n = 0; n < SCAN_PAGES; n++) {
    const page = await client.callOp(stockCountsLines, { countId: sheet.id, search: hit.itemCode, filter: 'all', offset, limit: SCAN_PAGE });
    lines.push(...page.rows.filter((l) => l.itemId === hit.itemId));
    total = page.total;
    offset += page.rows.length;
    if (page.rows.length < SCAN_PAGE || offset >= total) break;
  }
  if (offset < total) return { tone: 'warn', text: i18n.t('scan.countTooMany', { ns: 'inventaire', item }) };
  const todo = countScan(lines, hit, qty);
  const line = todo.kind === 'add' ? lines.find((l) => l.id === todo.lineId) : undefined;
  const unit = (qty: string | number) => unitLabel(lines[0]?.unitCode ?? hit.baseUnitCode, qty);
  const words = { ns: 'inventaire' as const, item };
  if (todo.kind === 'choose') return { tone: 'warn', text: i18n.t('scan.countChoose', words), choose: true };
  const counted = todo.kind === 'add' ? todo.total : milli(qty * hit.factor);
  try {
    await client.callOp(stockCountsSaveLines, { countId: sheet.id, lines: [todo.kind === 'add' ? { lineId: todo.lineId, countedQtyBase: counted } : { itemId: hit.itemId, countedQtyBase: counted }] });
  } catch (e) {
    if (todo.kind === 'missing' && stockCode(e) === 'batch_required') return { tone: 'warn', text: i18n.t('scan.countLotNeeded', words) };
    return { tone: 'warn', text: i18n.t('scan.countRefused', { ...words, error: overlapText(e) ?? refusalText(e) }) };
  }
  const amount = iso(`${qtyText(counted)} ${unit(counted)}`);
  if (todo.kind === 'missing') return { tone: 'ok', text: i18n.t('scan.countAddedNew', { ...words, amount }) };
  // review S2-3: the lot counted is named
  if (line?.batchNumber) return { tone: 'ok', text: i18n.t('scan.countAddedLot', { ...words, lot: iso(line.batchNumber), amount }) };
  return { tone: 'ok', text: i18n.t('scan.countAdded', { ...words, amount }) };
}

/** review S3-1: after a scan only the sheet's own reads are asked again (not every query of the app). */
export const COUNT_SHEET_QUERIES: readonly string[] = [stockCountsLines.name, stockCountsGet.name];

/** What a filter is called on the sheet. */
const filterLabel = (f: CountLineFilter) => i18n.t(`counts.filter.${f}` as 'counts.filter.all', { ns: 'inventaire' });

export function CountSheetPanel({ rec }: { rec: CountSheet }) {
  const label = useLabel();
  const granted = usePermissions();
  const phone = useMediaQuery('(width < 48em)');
  const editable = rec.status === 'draft' && granted.has('stock.post');
  const costs = granted.has('costs.view');
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<CountLineFilter>('all');
  const settled = useSettled(search.trim());
  // a new search or filter starts again at the first page (the page is kept per search and filter)
  const [pageAt, setPageAt] = useState({ key: '', offset: 0 });
  const pageKey = `${filter}|${settled}`;
  const offset = pageAt.key === pageKey ? pageAt.offset : 0;
  const setOffset = (o: number) => setPageAt({ key: pageKey, offset: o });
  const page = useOp(stockCountsLines, { countId: rec.id, search: settled === '' ? null : settled, filter, offset, limit: COUNT_PAGE }, { keepPrevious: true });
  const saver = useLineSaver(rec);
  const client = useApiClient();
  const queryClient = useQueryClient();
  const summary = sheetSummary(rec);
  const showValue = granted.has('stock_value.view') && rec.status === 'posted';
  const sid = useId();
  const lines = page.data?.rows ?? [];
  const total = page.data?.total ?? 0;
  const range = pageRange(offset, lines.length, total);
  const filters = LINE_FILTERS.filter((f) => f !== 'flagged' || (costs && summary.firstCount > 0));

  const body = () => {
    if (page.isPending) return <p className="o-state o-state--loading">{label(k('sheet.loading'))}</p>;
    if (page.isError) {
      return (
        <p className="o-inv-refusal" role="alert">
          {refusalText(page.error)}
          <button type="button" className="o-btn o-btn--link" onClick={() => void page.refetch()}>{label(k('sheet.retry'))}</button>
        </p>
      );
    }
    if (summary.total === 0) return <p className="o-state">{label(k('sheet.empty'))}</p>;
    if (lines.length === 0) return <p className="o-state">{label(k('sheet.noMatch'))}</p>;
    if (phone) {
      return (
        <ul className="o-count__cards">
          {lines.map((l) => (
            <li key={l.id} className="o-count__card" data-stale={l.stale ? '' : undefined} data-first={l.firstCount ? '' : undefined}>
              <CountLineEditor line={l} sheet={rec} editable={editable} layout="card" showValue={showValue} costs={costs} save={saver.save} />
            </li>
          ))}
        </ul>
      );
    }
    return (
      <table className="o-list o-count__table">
        <thead>
          <tr>
            <th>{label(k('sheet.item'))}</th>
            <th>{label(k('sheet.lot'))}</th>
            <th data-num>{label(k('sheet.expected'))}</th>
            <th data-num className={editable ? 'o-count__counted' : undefined}>{label(k('sheet.counted'))}</th>
            <th data-num>{label(k('sheet.difference'))}</th>
            <th>{label(k('sheet.reason'))}</th>
            {costs && summary.firstCount > 0 && <th data-num>{label(costLabelKey(rec.costBasis))}</th>}
            {showValue && <th data-num>{label(k('sheet.value'))}</th>}
            <th className="o-count__remove" />
          </tr>
        </thead>
        <tbody>
          {lines.map((l) => (
            <CountLineEditor key={l.id} line={l} sheet={rec} editable={editable} layout="row" showValue={showValue} costs={costs} costColumn={summary.firstCount > 0} save={saver.save} />
          ))}
        </tbody>
      </table>
    );
  };

  return (
    <div className="o-count" data-phone={phone ? '' : undefined}>
      {rec.status === 'posted' && <p className="o-form-banner" data-tone="info" role="status">{label(k('sheet.readOnly'))}</p>}
      {rec.status === 'cancelled' && <p className="o-form-banner" data-tone="info" role="status">{label(k('sheet.cancelledNote'))}</p>}
      {rec.area && <p className="o-count__area">{areaText(rec.area)}</p>}
      {rec.status === 'draft' && summary.firstCount > 0 && (
        <p className="o-form-banner" data-tone="info" role="status">
          {label(k(costs ? 'first.helpCosts' : 'first.help'))}
          {costs && <InfoHint label={label(k('first.costInfoLabel'))}>{label(k('first.costInfo'))}</InfoHint>}
        </p>
      )}
      <div className="o-count__bar">
        <input id={`${sid}-search`} aria-label={label(k('sheet.search'))} className="o-field__input o-count__search" type="search" placeholder={label(k('sheet.search'))} value={search} onChange={(e) => setSearch(e.target.value)} />
        {editable && (
          <BarcodeScanButton
            title={label('inventaire:scan.countTitle')}
            qtyToggle
            apply={async (hit, qty) => {
              const out = await scanCountLine(client, rec, hit, qty);
              if (out.choose) setSearch(hit.itemCode);
              await queryClient.invalidateQueries({ predicate: (q) => COUNT_SHEET_QUERIES.includes(String(q.queryKey[0])) });
              return out;
            }}
          />
        )}
        <select className="o-field__input o-count__filter" aria-label={label(k('sheet.filter'))} value={filter} onChange={(e) => setFilter(e.target.value as CountLineFilter)}>
          {filters.map((f) => (
            <option key={f} value={f}>{filterLabel(f)}</option>
          ))}
        </select>
        <span className="o-count__summary" role="status">
          {summaryText(summary)}
        </span>
      </div>
      {saver.error && <p className="o-inv-refusal" role="alert">{saver.error}</p>}
      {body()}
      {total > COUNT_PAGE && (
        <nav className="o-count__pager" aria-label={label(k('sheet.pages'))}>
          <button type="button" className="o-btn o-btn--outline" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - COUNT_PAGE))}>{label(k('sheet.previous'))}</button>
          <span>{i18n.t('counts.sheet.range', { ns: 'inventaire', ...range })}</span>
          <button type="button" className="o-btn o-btn--outline" disabled={offset + COUNT_PAGE >= total} onClick={() => setOffset(offset + COUNT_PAGE)}>{label(k('sheet.next'))}</button>
        </nav>
      )}
      {editable && <AddFound save={saver.save} />}
      {editable && !granted.has('stock.correct') && (
        <p className="o-form-banner" data-tone="info" role="status">{label(k('sheet.waitingOwner'))}</p>
      )}
      {editable && granted.has('stock.correct') && <ValidateCount rec={rec} onShowFlagged={() => setFilter('flagged')} />}
    </div>
  );
}

/** "Zone : Bois · réf. BOIS- · « chêne »" */
export function areaText(a: { category: string | null; codePrefix: string | null; search: string | null }): string {
  const parts = [
    a.category ? a.category : null,
    a.codePrefix ? i18n.t('counts.area.prefixShort', { ns: 'inventaire', prefix: a.codePrefix }) : null,
    a.search ? i18n.t('counts.area.searchShort', { ns: 'inventaire', search: a.search }) : null,
  ].filter((x): x is string => x !== null);
  return i18n.t('counts.area.title', { ns: 'inventaire', area: parts.join(' · ') });
}

/** 0741: the unit cost of a first-count line (costs.view): pre-filled, saved on blur or Enter. */
function CostEditor({ line, name, editable, basis, save }: { line: CountLine; name: string; editable: boolean; basis: CountSheet['costBasis']; save: (c: LineChange[]) => Promise<boolean> }) {
  const label = useLabel();
  const saved = line.unitCostCentimes ?? null;
  const [text, setText] = useState(saved === null ? '' : moneyInput(saved));
  const [bad, setBad] = useState(false);
  const fid = useId();
  async function commit() {
    const v = parseCost(text);
    if (v === 'invalid') return setBad(true);
    setBad(false);
    if (v === null || v === saved) return;
    await save([{ lineId: line.id, unitCostCentimes: v }]);
  }
  const flag = line.costFlagged ? <small className="o-count__flag" role="status">{label(k('first.flagged'))}</small> : null;
  if (!editable) {
    return (
      <span className="o-count__cost">
        {saved === null ? '' : formatMoney(saved)}
        {flag}
      </span>
    );
  }
  return (
    <span className="o-count__cost">
      <input
        id={`${fid}-cost`}
        className="o-field__input o-count__cost-input"
        inputMode="decimal"
        aria-label={`${label(costLabelKey(basis))} ${name}`}
        aria-invalid={bad || undefined}
        placeholder={label(k('first.noCost'))}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => void commit()}
        onKeyDown={(e) => {
          if (e.key === 'Enter') void commit();
        }}
      />
      {bad && <small className="o-field__error" role="alert">{label(k('first.costInvalid'))}</small>}
      {flag}
    </span>
  );
}

function CountLineEditor({ line, sheet, editable, layout, showValue, costs, costColumn = false, save }: { line: CountLine; sheet: CountSheet; editable: boolean; layout: 'row' | 'card'; showValue: boolean; costs: boolean; costColumn?: boolean; save: (c: LineChange[], line?: CountLine) => Promise<boolean> }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const [text, setText] = useState(line.countedQtyBase === null ? '' : qtyInput(line.countedQtyBase));
  const [note, setNote] = useState(line.note ?? '');
  const [bad, setBad] = useState(false);
  // STK-07: what was last sent for this line, so a typed count is saved once (pause, blur, Enter or leaving the screen)
  const sent = useRef<number | null | undefined>(undefined);
  const [unsaved, setUnsaved] = useState(false);
  const typed = parseCount(text);
  const diff = typed === 'invalid' ? null : differenceOf(typed, line.expectedQtyBase);
  const fid = useId();
  const name = `${line.itemName}${line.batchNumber ? ` · ${line.batchNumber}` : ''}`;
  const first = line.firstCount === true;

  async function commit(next: string) {
    const v = parseCount(next);
    if (v === 'invalid') return setBad(true);
    setBad(false);
    const saved = line.countedQtyBase === null ? null : Number(line.countedQtyBase);
    if (v === (sent.current === undefined ? saved : sent.current)) return;
    sent.current = v;
    // review S2: a count not saved is sent again (next pause, blur, Enter or the retry below) and said on its line
    const ok = await save([{ lineId: line.id, countedQtyBase: v }], line);
    if (!ok) sent.current = undefined;
    setUnsaved(!ok);
  }
  // STK-07: a count typed and left without leaving the field was lost: saved after a short pause, and when the line goes
  const latest = useRef({ text, commit, editable });
  latest.current = { text, commit, editable };
  useEffect(() => {
    if (!editable) return;
    const timer = window.setTimeout(() => void commit(text), 900);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [text]);
  // review S2: a count the server did not take is tried again a few seconds later, while the line is on screen
  useEffect(() => {
    if (!unsaved || !editable) return;
    const timer = window.setTimeout(() => void latest.current.commit(latest.current.text), 4000);
    return () => window.clearTimeout(timer);
  }, [unsaved, editable]);
  useEffect(() => () => {
    const { text: last, commit: send, editable: on } = latest.current;
    if (on) void send(last);
  }, []);
  // a count saved elsewhere (a camera scan) shows here, unless the person has typed something not sent yet
  const server = line.countedQtyBase;
  const seen = useRef(server);
  useEffect(() => {
    if (seen.current === server) return;
    const before = seen.current === null ? null : Number(seen.current);
    seen.current = server;
    const shown = parseCount(text);
    if (shown !== (sent.current === undefined ? before : sent.current)) return;
    setText(server === null ? '' : qtyInput(server));
    sent.current = server === null ? null : Number(server);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [server]);
  function bump(delta: 1 | -1) {
    const next = bumpCount(text, line.expectedQtyBase, delta);
    setText(next);
    void commit(next);
  }
  async function refresh() {
    await client.callOp(stockCountsRefreshLine, { countId: sheet.id, lineId: line.id }).catch(() => null);
    setText('');
    await queryClient.invalidateQueries();
  }

  const qty = editable ? (
    <span className="o-count__qty">
      <button type="button" className="o-btn o-btn--outline o-count__step" aria-label={`${label(k('sheet.minus'))} ${name}`} onClick={() => bump(-1)}>{MINUS}</button>
      <input
        id={`${fid}-qty`}
        className="o-field__input o-count__input"
        inputMode="decimal"
        aria-label={`${label(k('sheet.counted'))} ${name}`}
        aria-invalid={bad || unsaved || undefined}
        title={unsaved ? label(k('sheet.unsaved')) : undefined}
        placeholder={label(k('sheet.notCounted'))}
        value={text}
        onChange={(e) => setText(e.target.value)}
        onBlur={() => void commit(text)}
        onKeyDown={(e) => {
          if (e.key === 'Enter') void commit(text);
        }}
      />
      <button type="button" className="o-btn o-btn--outline o-count__step" aria-label={`${label(k('sheet.plus'))} ${name}`} onClick={() => bump(1)}>{PLUS}</button>
      {unsaved && <small className="o-field__error" role="alert">{label(k('sheet.unsaved'))}</small>}
    </span>
  ) : (
    <span>{line.countedQtyBase === null ? label(k('sheet.notCounted')) : qtyInput(line.countedQtyBase)}</span>
  );
  // 0741: a first-count line needs no reason (its count opens the stock)
  const needsReason = !first && diff !== null && diff !== 0;
  const reason = editable ? (
    <span className="o-count__reason">
      <select
        className="o-field__input"
        aria-label={`${label(k('sheet.reason'))} ${name}`}
        value={line.reason ?? ''}
        onChange={(e) => void save([{ lineId: line.id, reason: (e.target.value || null) as CountReason | null }], line)}
      >
        <option value="" />
        {COUNT_REASONS.map((r) => (
          <option key={r} value={r}>{reasonLabel(r)}</option>
        ))}
      </select>
      {line.reason === 'other' && (
        <input
          className="o-field__input"
          aria-label={`${label(k('sheet.note'))} ${name}`}
          placeholder={label(k('sheet.note'))}
          maxLength={500}
          value={note}
          onChange={(e) => setNote(e.target.value)}
          onBlur={() => void (note.trim() !== (line.note ?? '') && save([{ lineId: line.id, note: note.trim() === '' ? null : note.trim() }], line))}
        />
      )}
    </span>
  ) : (
    <span>{line.reason ? reasonLabel(line.reason) : ''}{line.note ? ` · ${line.note}` : ''}</span>
  );
  const stale = line.stale && editable ? (
    <span className="o-count__stale" role="status">
      {label(k('sheet.stale'))}
      <button type="button" className="o-btn o-btn--link" onClick={() => void refresh()}>{label(k('sheet.refresh'))}</button>
    </span>
  ) : null;
  const remove = editable && line.added ? (
    <button type="button" className="o-btn o-btn--link" aria-label={`${label(k('sheet.remove'))} ${name}`} onClick={() => void save([{ lineId: line.id, remove: true }])}>{TIMES}</button>
  ) : null;
  const diffCell = <span className="o-count__diff" data-sign={diff === null ? undefined : diff > 0 ? 'up' : diff < 0 ? 'down' : 'zero'}>{differenceText(diff)}</span>;
  const value = showValue && line.valueCentimes !== null ? formatMoney(line.valueCentimes) : '';
  const firstTag = first ? <span className="o-count__first">{label(k('first.tag'))}</span> : null;
  const cost = first && costs ? <CostEditor line={line} name={name} editable={editable} basis={sheet.costBasis} save={save} /> : null;

  if (layout === 'card') {
    return (
      <>
        <div className="o-count__card-head">
          <strong>{line.itemName}</strong>
          <span className="o-count__muted">{line.itemCode}{line.batchNumber ? ` · ${label(k('sheet.lot'))} ${line.batchNumber}` : ''}</span>
          {firstTag}
        </div>
        <div className="o-count__card-row">
          <span className="o-count__muted">{label(k('sheet.expected'))} {qtyInput(line.expectedQtyBase)} {unitLabel(line.unitCode, line.expectedQtyBase)}</span>
          {diffCell}
        </div>
        {qty}
        {bad && <span className="o-inv-refusal" role="alert">{label(k('sheet.qtyInvalid'))}</span>}
        {cost && (
          <div className="o-count__card-row">
            <span className="o-count__muted">{label(costLabelKey(sheet.costBasis))}</span>
            {cost}
          </div>
        )}
        {needsReason && reason}
        {stale}
        {remove}
      </>
    );
  }
  return (
    <tr className="o-count__row" data-stale={line.stale ? '' : undefined} data-first={first ? '' : undefined}>
      <td>
        <strong>{line.itemName}</strong> <span className="o-count__muted">{line.itemCode}</span>
        {firstTag && <div>{firstTag}</div>}
        {stale && <div>{stale}</div>}
      </td>
      <td>{line.batchNumber ?? ''}</td>
      <td data-num>{qtyInput(line.expectedQtyBase)} {unitLabel(line.unitCode, line.expectedQtyBase)}</td>
      <td data-num>
        {qty}
        {bad && <div className="o-inv-refusal" role="alert">{label(k('sheet.qtyInvalid'))}</div>}
      </td>
      <td data-num>{diffCell}</td>
      <td>{needsReason ? reason : null}</td>
      {costs && costColumn && <td data-num>{cost}</td>}
      {showValue && <td data-num>{value}</td>}
      <td>{remove}</td>
    </tr>
  );
}

/**
 * "Ajouter un article ou un lot trouvé": the item searched on the server (stock.items, name or code: a 13 000-item
 * catalogue is never loaded whole), and for a lot-tracked item its lot number (existing or new) and expiry.
 */
function AddFound({ save }: { save: (c: LineChange[]) => Promise<boolean> }) {
  const label = useLabel();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [itemId, setItemId] = useState('');
  const [lot, setLot] = useState('');
  const [expiry, setExpiry] = useState('');
  const fid = useId();
  const q = useSettled(text.trim());
  const base = { filters: ['active' as const], groupBy: null, groupKey: null, sort: { field: 'code' as const, dir: 'asc' as const }, offset: 0, limit: 20 };
  const byName = useOp(stockItems, { ...base, search: { field: 'name', text: q } }, { enabled: open && q !== '', keepPrevious: true });
  const byCode = useOp(stockItems, { ...base, search: { field: 'code', text: q } }, { enabled: open && q !== '', keepPrevious: true });
  const found = q === '' ? [] : [...(byCode.data?.rows ?? []), ...(byName.data?.rows ?? [])].filter((r, i, all) => all.findIndex((x) => x.id === r.id) === i).slice(0, 20);
  const item = found.find((i) => i.id === itemId);
  const ready = item !== undefined && (!item.tracksBatches || lot.trim() !== '');
  async function add() {
    if (!item || !ready) return;
    const change: LineChange = item.tracksBatches
      ? { itemId: item.id, batchNumber: lot.trim(), expiryDate: /^\d{4}-\d{2}-\d{2}$/.test(expiry) ? expiry : null }
      : { itemId: item.id };
    await save([change]);
    setItemId('');
    setText('');
    setLot('');
    setExpiry('');
  }
  return (
    <details className="o-count__add" onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open)}>
      <summary>{label(k('sheet.add'))}</summary>
      <div className="o-count__add-row">
        <label htmlFor={`${fid}-find`}>{label(k('sheet.addFind'))}</label>
        <input id={`${fid}-find`} className="o-field__input" type="search" value={text} onChange={(e) => setText(e.target.value)} />
        <label htmlFor={`${fid}-item`}>{label(k('sheet.addItem'))}</label>
        <select id={`${fid}-item`} className="o-field__input" value={itemId} onChange={(e) => setItemId(e.target.value)}>
          <option value="" />
          {found.map((i) => (
            <option key={i.id} value={i.id}>{itemText(i)}</option>
          ))}
        </select>
        {item?.tracksBatches && (
          <>
            <label htmlFor={`${fid}-lot`}>{label(k('sheet.lotNumber'))}</label>
            <input id={`${fid}-lot`} className="o-field__input" maxLength={100} value={lot} onChange={(e) => setLot(e.target.value)} />
            <label htmlFor={`${fid}-exp`}>{label(k('sheet.expiry'))}</label>
            <DateInput id={`${fid}-exp`} value={expiry || null} formatHint stops="form" onChange={(iso) => setExpiry(iso ?? '')} />
          </>
        )}
        <button type="button" className="o-btn o-btn--outline" disabled={!ready} onClick={(e) => { if (!badDateIn(e.currentTarget.closest('details'))) void add(); }}>{label(k('sheet.addButton'))}</button>
      </div>
    </details>
  );
}

/** The post: stock.correct + PIN; staleLines -> the lines turn orange and nothing moved. */
function ValidateCount({ rec, onShowFlagged }: { rec: CountSheet; onShowFlagged: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const toast = useToast();
  const granted = usePermissions();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [confirmZero, setConfirmZero] = useState(false);
  const summary = sheetSummary(rec);
  const costs = granted.has('costs.view');
  const flagged = costs ? summary.flagged : 0;
  const gate = validateGate(summary, costs);
  async function post(confirmed = false) {
    if (busy) return;
    if (gate === 'reason') return setMessage(label(k('sheet.reasonMissing')));
    if (gate === 'costs') return setMessage(label(k('first.needsCostsCheck')));
    if (gate === 'confirmZero' && !confirmed) return setConfirmZero(true);
    setConfirmZero(false);
    setBusy(true);
    setMessage(null);
    try {
      const res = await withStockEvent(`count-post:${rec.id}`, async (clientEventId) => {
        const out = await client.callOp(stockCountsPost, { clientEventId, countId: rec.id });
        // nothing was posted: a refusal that wrote nothing (the next try is a new event)
        if ('staleLines' in out) throw Object.assign(new ApiFailure(409, 'stale'), { staleLines: out.staleLines });
        return out;
      });
      toast.success(i18n.t('counts.sheet.posted', { ns: 'inventaire', number: `INV-${res.posted.year}-${String(res.posted.number).padStart(4, '0')}` }));
    } catch (e) {
      const stale = (e as { staleLines?: string[] }).staleLines;
      // STK-07: every line is listed but none counted yet: say it, not "Ce document n'a aucune ligne"
      const none = e instanceof ApiFailure && e.code === 'empty_document';
      setMessage(stale ? i18n.t('counts.sheet.staleFound', { ns: 'inventaire', count: stale.length }) : none ? i18n.t('counts.sheet.noneCounted', { ns: 'inventaire' }) : refusalText(e));
    } finally {
      setBusy(false);
      await queryClient.invalidateQueries();
    }
  }
  return (
    <div className="o-count__footer">
      {flagged > 0 && (
        <p className="o-count__flag" role="status">
          {i18n.t('counts.first.flaggedCount', { ns: 'inventaire', count: flagged })}
          <button type="button" className="o-btn o-btn--link" onClick={onShowFlagged}>{label(k('first.showFlagged'))}</button>
        </p>
      )}
      {gate === 'costs' && !message && <p className="o-count__flag" role="status">{label(k('first.needsCostsCheck'))}</p>}
      {message && <p className="o-inv-refusal" role="alert">{message}</p>}
      {summary.counted > 0 && summary.left > 0 && <p role="status">{i18n.t('counts.sheet.uncounted', { ns: 'inventaire', count: summary.left })}</p>}
      <button type="button" className="o-btn o-btn--primary o-count__validate" disabled={busy || gate === 'costs'} onClick={() => void post()}>
        {label(k('sheet.validate'))}
      </button>
      {confirmZero && (
        <Dialog
          title={label(k('first.zeroTitle'))}
          onClose={() => setConfirmZero(false)}
          buttons={[
            { label: label(k('first.zeroConfirm')), primary: true, onClick: () => void post(true) },
            { label: label(k('first.zeroBack')), onClick: () => setConfirmZero(false) },
          ]}
        >
          <p>{i18n.t('counts.first.zeroBody', { ns: 'inventaire', count: summary.zeroCostCounted })}</p>
        </Dialog>
      )}
    </div>
  );
}

// ---- the form ----------------------------------------------------------------------------------------------

const cancelCountAction: FormAction<CountSheet> = {
  id: 'cancel',
  labelKey: k('actions.cancel'),
  destructive: true,
  needs: ['stock.post'],
  doneKey: k('cancelled'),
  reloadOn: ['invalid_transition', 'already_decided'],
  confirm: { titleKey: k('cancel.title'), bodyKey: k('cancel.body'), confirmKey: k('cancel.confirm'), backKey: k('cancel.back') },
  run: (c, r) => c.callOp(stockCountsCancel, { countId: r.id }),
};

type CF = FieldDef<CountDraft, CountSheet>;
const saved = (r: CountSheet | null) => r !== null;
const useScopeOptions = (): Option[] => [
  { value: 'all', label: i18n.t('counts.fields.scopeAll', { ns: 'inventaire' }) },
  { value: 'area', label: i18n.t('counts.fields.scopeArea', { ns: 'inventaire' }) },
  { value: 'chosen', label: i18n.t('counts.fields.scopeChosen', { ns: 'inventaire' }) },
];
const notArea = (d: CountDraft) => d.scope !== 'area';
/** STK-07: a moment as the person reads it: 26/11/2026 20:16, Morocco time (never raw UTC ISO). */
export const when = (s: string | null) =>
  s
    ? moroccoFormat('fr-FR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' })(new Date(s)).replace(',', '')
    : null;

/** STK-07: "1 compté sur 4 · 1 écart · 3 non comptés" (singular on 1). */
export function summaryText(s: { counted: number; total: number; differences: number; left: number }): string {
  const t = (key: string, count: number) => (i18n.t as unknown as (k: string, v: Record<string, unknown>) => string)(`counts.sheet.${key}`, { ns: 'inventaire', count, total: s.total });
  return [t('summaryCounted', s.counted), t('summaryDifferences', s.differences), t('summaryLeft', s.left)].join(' · ');
}

/** F007: warn upfront when the chosen location already has an open count sheet, with a direct link to open it. */
function OpenCountNotice({ draft, rec }: { draft: CountDraft; rec: CountSheet | null }) {
  const label = useLabel();
  const canView = usePermissions().has('stock.view_movements');
  const q = useOp(
    stockCountsList,
    { filters: ['draft'], groupBy: null, groupKey: null, search: null, sort: { field: 'date', dir: 'desc' }, offset: 0, limit: 20 },
    { enabled: canView && rec === null && Boolean(draft.locationId), retry: false },
  );
  if (!canView || rec !== null || !draft.locationId) return null;
  const open = (q.data?.rows ?? []).find(
    (c) => c.status === 'draft' && c.locationId === draft.locationId && (draft.scope === 'all' || (!c.area && c.scope === 'all')),
  );
  if (!open) return null;
  return (
    <p className="o-form-banner o-form-banner--row" role="status" data-tone="warning">
      <span>{label(k('openExistsBanner'))}</span>
      <Link className="o-link" to={`/a/inventaire/ajustements/${open.id}`}>{label(k('openExistingLink'))}</Link>
    </p>
  );
}

export const COMPTAGE_FORM: FormDef<CountSheet, CountDraft> = {
  key: 'inventaire.count.form',
  createLabelKey: k('sheet.start'),
  editNeeds: ['stock.post'],
  draftNotice: OpenCountNotice,
  useRecord(rid) {
    // 0741: the header and the counters only; the lines come by page (stock_counts.lines)
    const q = useOp(stockCountsGet, { countId: rid ?? NO_ID, withLines: false }, { enabled: rid !== null });
    return { data: q.data, isPending: q.isPending, error: q.error, refetch: () => void q.refetch() };
  },
  recordId: (r) => r.id,
  title: (r) => (r ? countTitle(r) : null),
  toDraft: (r) => (r ? { ...countDraft(() => r.id), locationId: r.locationId, scope: r.area ? 'area' : r.scope, note: r.note ?? '' } : countDraft()),
  prefill: (state, empty) => {
    const scope = state && typeof state === 'object' && 'scope' in state ? (state as { scope?: unknown }).scope : null;
    return scope === 'area' ? { ...empty, scope: 'area' } : null;
  },
  validate: (d) => validateCount(d),
  save: startCount,
  // STK-07: the database answers invalid_transition when this place already has an open count sheet
  saveErrorText: overlapText,
  saveErrorKeys: {
    invalid_transition: 'inventaire:counts.alreadyOpen',
    stock_count_overlap: 'inventaire:counts.overlap',
    invalid_movement: 'inventaire:errors.invalid_movement',
    invalid_event: 'inventaire:errors.invalid_event',
    empty_document: 'inventaire:counts.area.empty',
    too_many: 'inventaire:counts.area.tooManyRefused',
  },
  canEdit: (r) => r === null,
  status: (r) => r?.status ?? 'draft',
  steps: [
    { id: 'draft', labelKey: k('status.draft') },
    { id: 'posted', labelKey: k('status.posted') },
  ],
  extraSteps: [{ id: 'cancelled', labelKey: k('status.cancelled') }],
  actions: (r) => (r?.status === 'draft' ? [cancelCountAction] : []),
  left: [
    { id: 'location', labelKey: k('fields.location'), widget: 'selection', required: true, get: (d, r) => r?.locationId ?? d.locationId, set: (d, v) => ({ ...d, locationId: (v as string | null) ?? null }), useOptions: () => useCountLocations(), readOnly: saved } satisfies CF,
    {
      id: 'scope', labelKey: k('fields.scope'), widget: 'selection',
      get: (d, r) => (r ? (r.area ? 'area' : r.scope) : d.scope),
      set: (d, v) => ({ ...d, scope: v === 'chosen' ? 'chosen' : v === 'area' ? 'area' : 'all' }),
      useOptions: useScopeOptions, readOnly: saved,
    } satisfies CF,
    { id: 'category', labelKey: k('fields.category'), widget: 'selection', get: (d) => d.category, set: (d, v) => ({ ...d, category: (v as string | null) || null }), useOptions: () => useCategoryOptions(), hidden: saved, useHidden: useHideCategory } satisfies CF,
    { id: 'codePrefix', labelKey: k('fields.codePrefix'), widget: 'char', get: (d) => d.codePrefix, set: (d, v) => ({ ...d, codePrefix: String(v ?? '') }), hidden: saved, useHidden: notArea } satisfies CF,
    { id: 'areaSearch', labelKey: k('fields.areaSearch'), widget: 'char', get: (d) => d.areaSearch, set: (d, v) => ({ ...d, areaSearch: String(v ?? '') }), hidden: saved, useHidden: notArea, hintAlways: true, useHint: (d) => useAreaHint(d) } satisfies CF,
    { id: 'items', labelKey: k('fields.items'), widget: 'tags', get: (d) => d.itemIds, set: (d, v) => ({ ...d, itemIds: Array.isArray(v) ? (v as string[]) : [] }), useOptions: () => useItemOptions(), hidden: saved, useHidden: (d) => d.scope !== 'chosen' } satisfies CF,
  ],
  right: [
    { id: 'startedAt', labelKey: k('fields.startedAt'), widget: 'char', get: (_d, r) => (r ? `${when(r.startedAt) ?? ''}${r.startedByName ? ` · ${r.startedByName}` : ''}` : null), readOnly: () => true, hidden: (r) => r === null } satisfies CF,
    { id: 'postedAt', labelKey: k('fields.postedAt'), widget: 'char', get: (_d, r) => (r?.postedAt ? `${when(r.postedAt) ?? ''}${r.postedByName ? ` · ${r.postedByName}` : ''}` : null), readOnly: () => true, hidden: (r) => !r?.postedAt } satisfies CF,
    { id: 'note', labelKey: k('fields.note'), widget: 'text', get: (d, r) => r?.note ?? d.note, set: (d, v) => ({ ...d, note: String(v ?? '') }), readOnly: saved } satisfies CF,
  ],
  tabs: [{ id: 'count', labelKey: k('tab'), when: saved, panel: CountSheetPanel }],
};
