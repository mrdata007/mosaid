// Inventaire › Ajustements: count sheets (L3, docs/specs/2026-11-25/L3-stock.md part A; stock_counts.*, database 0591).
// - List (stock.view_movements): one row per sheet, Nouveau with stock.post.
// - New sheet (stock.post): one depot (never a site store), all its stock or chosen items; saving = stock_counts.start
//   (one clientEventId per new screen, events.ts rule). A second open sheet on the place is refused in plain words.
// - The sheet (tab "Comptage"): desktop = a table (article, lot, attendu, compté, écart, motif); phone = one card
//   per line with a large number field and - / + buttons. Search by name, code or barcode. Every change of a line is
//   saved at once (stock_counts.save_lines, stock.post): a lost phone keeps what was counted. Uncounted lines stay
//   "non comptés" and are left alone. An item or lot found is added (a new lot number is created by the server).
// - Valider l'inventaire (stock.correct + PIN, one clientEventId kept across the PIN retry): all or nothing. When the
//   stock moved since the start the server posts nothing and lists the lines: they turn orange ("le stock a bougé,
//   recompter") with Rafraîchir (re-reads the expected quantity, clears the count). Values only with stock_value.view.
// - A posted sheet is read only (a wrong line is corrected by a new sheet); a draft can be cancelled.
import {
  barcodesList,
  itemsList,
  locationsList,
  stockCountsCancel,
  stockCountsGet,
  stockCountsList,
  stockCountsPost,
  stockCountsRefreshLine,
  stockCountsSaveLines,
  stockCountsStart,
  type OpInput,
  type OpOutput,
} from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ApiClient } from '../../api/client';
import { ApiFailure } from '../../api/errors';
import { useApiClient, useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { formatMoney } from '../../i18n/format';
import { useLabel, usePermissions } from '../../shell/context';
import { useMediaQuery } from '../../styles/useMediaQuery';
import { qtyInput, parseQty } from '../../views/form/parse';
import type { FieldDef, FormAction, FormDef, Option } from '../../views/form/types';
import { defineList } from '../../views/list/types';
import { useToast } from '../../views/states/states';
import type { LabelKey } from '../registry';
import { StockEvent, stockRefusal, withStockEvent } from './events';
import { PICKING_STATE, refusalText } from './receptions';

const k = (s: string) => `inventaire:counts.${s}` as LabelKey;
const MINUS = String.fromCharCode(0x2212);
const PLUS = String.fromCharCode(0x2b);
const TIMES = String.fromCharCode(0xd7);
const itemText = (i: { code: string; name: string }) => [i.code, i.name].join(String.fromCharCode(0x20));
const NO_ID = '00000000-0000-4000-8000-000000000000';

export type CountSheet = NonNullable<OpOutput<typeof stockCountsGet>>;
export type CountLine = CountSheet['lines'][number];
type CountRow = OpOutput<typeof stockCountsList>['rows'][number];
type LineChange = OpInput<typeof stockCountsSaveLines>['lines'][number];
export type CountReason = NonNullable<CountLine['reason']>;
export const COUNT_REASONS: readonly CountReason[] = ['count', 'breakage', 'loss', 'theft', 'expiry', 'entry_error', 'other'];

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

/** Counted lines with a difference but no reason, or 'other' without a note (the server refuses them: invalid_input). */
export function linesMissingReason(lines: readonly CountLine[]): string[] {
  return lines
    .filter((l) => l.countedQtyBase !== null && differenceOf(Number(l.countedQtyBase), l.expectedQtyBase) !== 0 && (l.reason === null || (l.reason === 'other' && !l.note)))
    .map((l) => l.id);
}

/** Search on name, code, lot, or a barcode of the item (exact code). */
export function matchLines(lines: readonly CountLine[], text: string, barcodes: readonly { code: string; itemId: string }[] = []): CountLine[] {
  const t = text.trim().toLowerCase();
  if (!t) return [...lines];
  const byCode = new Set(barcodes.filter((b) => b.code.toLowerCase() === t).map((b) => b.itemId));
  return lines.filter((l) => byCode.has(l.itemId) || l.itemName.toLowerCase().includes(t) || l.itemCode.toLowerCase().includes(t) || (l.batchNumber ?? '').toLowerCase().includes(t));
}

// ---- list ------------------------------------------------------------------------------------------------

export const AJUSTEMENTS_LIST = defineList({
  op: stockCountsList,
  key: 'inventaire.ajustements.list',
  rowId: (r: CountRow) => r.id,
  columns: [
    { id: 'reference', labelKey: k('columns.number'), widget: 'text', value: (r) => countTitle(r), sort: 'number', strong: true, width: 160 },
    { id: 'location', labelKey: k('columns.location'), widget: 'text', value: (r) => r.locationName, sort: 'location', grow: true },
    { id: 'date', labelKey: k('columns.date'), widget: 'date', value: (r) => r.startedAt.slice(0, 10), sort: 'date', width: 130 },
    { id: 'lines', labelKey: k('columns.lines'), widget: 'number', value: (r) => r.lineCount, width: 80, optional: 'show' },
    { id: 'counted', labelKey: k('columns.counted'), widget: 'number', value: (r) => r.countedCount, width: 90 },
    { id: 'differences', labelKey: k('columns.differences'), widget: 'number', value: (r) => r.differenceCount, width: 80 },
    { id: 'status', labelKey: k('columns.status'), widget: 'badge', value: (r) => r.status, badge: (r) => COUNT_STATE[r.status], sort: 'status', width: 90 },
  ],
  search: {
    filters: [
      { id: 'draft', labelKey: k('status.draft'), group: 1 },
      { id: 'posted', labelKey: k('status.posted'), group: 1 },
      { id: 'cancelled', labelKey: k('status.cancelled'), group: 1 },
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
  groupLabel: (by, key, label) => (by === 'status' && key && key in COUNT_STATE ? i18n.t(`counts.status.${key}` as 'counts.status.draft', { ns: 'inventaire' }) : label),
});

// ---- new sheet -------------------------------------------------------------------------------------------

export interface CountDraft {
  seed: string;
  locationId: string | null;
  scope: 'all' | 'chosen';
  itemIds: string[];
  note: string;
}

export function countDraft(seed: () => string = () => crypto.randomUUID()): CountDraft {
  return { seed: seed(), locationId: null, scope: 'all', itemIds: [], note: '' };
}

export function validateCount(d: CountDraft): Record<string, 'required'> {
  const e: Record<string, 'required'> = {};
  if (!d.locationId) e.location = 'required';
  if (d.scope === 'chosen' && d.itemIds.length === 0) e.items = 'required';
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
  return (q.data ?? []).filter((l) => l.active && l.kind !== 'site').map((l) => ({ value: l.id, label: l.name }));
}
function useItemOptions(): Option[] {
  const q = useOp(itemsList, {});
  return (q.data ?? []).filter((i) => i.active && i.itemType !== 'service').map((i) => ({ value: i.id, label: `${i.code} ${i.name}` }));
}

// ---- the sheet -----------------------------------------------------------------------------------------

/** One line being typed: its text and whether its save failed. */
function useLineSaver(sheet: CountSheet) {
  const client = useApiClient();
  const queryClient = useQueryClient();
  const [error, setError] = useState<string | null>(null);
  /** true = saved; false = refused or lost (said above the lines; the caller may try again). */
  async function save(changes: LineChange[]): Promise<boolean> {
    setError(null);
    try {
      await client.callOp(stockCountsSaveLines, { countId: sheet.id, lines: changes });
      return true;
    } catch (e) {
      setError(i18n.t('counts.sheet.saveFailed', { ns: 'inventaire', error: refusalText(e) }));
      return false;
    } finally {
      await queryClient.invalidateQueries();
    }
  }
  return { save, error };
}

export function CountSheetPanel({ rec }: { rec: CountSheet }) {
  const label = useLabel();
  const granted = usePermissions();
  const phone = useMediaQuery('(width < 48em)');
  const editable = rec.status === 'draft' && granted.has('stock.post');
  const [search, setSearch] = useState('');
  const barcodes = useOp(barcodesList, {}, { enabled: search.trim() !== '' });
  const shown = useMemo(() => matchLines(rec.lines, search, barcodes.data ?? []), [rec.lines, search, barcodes.data]);
  const saver = useLineSaver(rec);
  const summary = countSummary(rec.lines);
  const showValue = granted.has('stock_value.view') && rec.status === 'posted';
  const sid = useId();

  return (
    <div className="o-count" data-phone={phone ? '' : undefined}>
      {rec.status === 'posted' && <p className="o-form-banner" data-tone="info" role="status">{label(k('sheet.readOnly'))}</p>}
      {rec.status === 'cancelled' && <p className="o-form-banner" data-tone="info" role="status">{label(k('sheet.cancelledNote'))}</p>}
      <div className="o-count__bar">
        <input id={`${sid}-search`} aria-label={label(k('sheet.search'))} className="o-field__input o-count__search" type="search" placeholder={label(k('sheet.search'))} value={search} onChange={(e) => setSearch(e.target.value)} />
        <span className="o-count__summary" role="status">
          {summaryText(summary)}
        </span>
      </div>
      {saver.error && <p className="o-inv-refusal" role="alert">{saver.error}</p>}
      {rec.lines.length === 0 ? (
        <p className="o-state">{label(k('sheet.empty'))}</p>
      ) : shown.length === 0 ? (
        <p className="o-state">{label(k('sheet.noMatch'))}</p>
      ) : phone ? (
        <ul className="o-count__cards">
          {shown.map((l) => (
            <li key={l.id} className="o-count__card" data-stale={l.stale ? '' : undefined}>
              <CountLineEditor line={l} sheet={rec} editable={editable} layout="card" showValue={showValue} save={saver.save} />
            </li>
          ))}
        </ul>
      ) : (
        <table className="o-list o-count__table">
          <thead>
            <tr>
              <th>{label(k('sheet.item'))}</th>
              <th>{label(k('sheet.lot'))}</th>
              <th data-num>{label(k('sheet.expected'))}</th>
              <th data-num>{label(k('sheet.counted'))}</th>
              <th data-num>{label(k('sheet.difference'))}</th>
              <th>{label(k('sheet.reason'))}</th>
              {showValue && <th data-num>{label(k('sheet.value'))}</th>}
              <th />
            </tr>
          </thead>
          <tbody>
            {shown.map((l) => (
              <CountLineEditor key={l.id} line={l} sheet={rec} editable={editable} layout="row" showValue={showValue} save={saver.save} />
            ))}
          </tbody>
        </table>
      )}
      {editable && <AddFound save={saver.save} />}
      {editable && granted.has('stock.correct') && <ValidateCount rec={rec} />}
    </div>
  );
}

function CountLineEditor({ line, sheet, editable, layout, showValue, save }: { line: CountLine; sheet: CountSheet; editable: boolean; layout: 'row' | 'card'; showValue: boolean; save: (c: LineChange[]) => Promise<boolean> }) {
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

  async function commit(next: string) {
    const v = parseCount(next);
    if (v === 'invalid') return setBad(true);
    setBad(false);
    const saved = line.countedQtyBase === null ? null : Number(line.countedQtyBase);
    if (v === (sent.current === undefined ? saved : sent.current)) return;
    sent.current = v;
    // review S2: a count not saved is sent again (next pause, blur, Enter or the retry below) and said on its line
    const ok = await save([{ lineId: line.id, countedQtyBase: v }]);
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
  const reason = editable ? (
    <span className="o-count__reason">
      <select
        className="o-field__input"
        aria-label={`${label(k('sheet.reason'))} ${name}`}
        value={line.reason ?? ''}
        onChange={(e) => void save([{ lineId: line.id, reason: (e.target.value || null) as CountReason | null }])}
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
          onBlur={() => void (note.trim() !== (line.note ?? '') && save([{ lineId: line.id, note: note.trim() === '' ? null : note.trim() }]))}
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

  if (layout === 'card') {
    return (
      <>
        <div className="o-count__card-head">
          <strong>{line.itemName}</strong>
          <span className="o-count__muted">{line.itemCode}{line.batchNumber ? ` · ${label(k('sheet.lot'))} ${line.batchNumber}` : ''}</span>
        </div>
        <div className="o-count__card-row">
          <span className="o-count__muted">{label(k('sheet.expected'))} {qtyInput(line.expectedQtyBase)} {line.unitCode}</span>
          {diffCell}
        </div>
        {qty}
        {bad && <span className="o-inv-refusal" role="alert">{label(k('sheet.qtyInvalid'))}</span>}
        {diff !== null && diff !== 0 && reason}
        {stale}
        {remove}
      </>
    );
  }
  return (
    <tr className="o-count__row" data-stale={line.stale ? '' : undefined}>
      <td>
        <strong>{line.itemName}</strong> <span className="o-count__muted">{line.itemCode}</span>
        {stale && <div>{stale}</div>}
      </td>
      <td>{line.batchNumber ?? ''}</td>
      <td data-num>{qtyInput(line.expectedQtyBase)} {line.unitCode}</td>
      <td data-num>
        {qty}
        {bad && <div className="o-inv-refusal" role="alert">{label(k('sheet.qtyInvalid'))}</div>}
      </td>
      <td data-num>{diffCell}</td>
      <td>{diff !== null && diff !== 0 ? reason : null}</td>
      {showValue && <td data-num>{value}</td>}
      <td>{remove}</td>
    </tr>
  );
}

/** "Ajouter un article ou un lot trouvé": item, and for a lot-tracked item its lot number (existing or new) and expiry. */
function AddFound({ save }: { save: (c: LineChange[]) => Promise<boolean> }) {
  const label = useLabel();
  const items = useOp(itemsList, {});
  const [itemId, setItemId] = useState('');
  const [lot, setLot] = useState('');
  const [expiry, setExpiry] = useState('');
  const fid = useId();
  const item = (items.data ?? []).find((i) => i.id === itemId);
  const ready = item !== undefined && (!item.tracksBatches || lot.trim() !== '');
  async function add() {
    if (!item || !ready) return;
    const change: LineChange = item.tracksBatches
      ? { itemId: item.id, batchNumber: lot.trim(), expiryDate: /^\d{4}-\d{2}-\d{2}$/.test(expiry) ? expiry : null }
      : { itemId: item.id };
    await save([change]);
    setItemId('');
    setLot('');
    setExpiry('');
  }
  return (
    <details className="o-count__add">
      <summary>{label(k('sheet.add'))}</summary>
      <div className="o-count__add-row">
        <label htmlFor={`${fid}-item`}>{label(k('sheet.addItem'))}</label>
        <select id={`${fid}-item`} className="o-field__input" value={itemId} onChange={(e) => setItemId(e.target.value)}>
          <option value="" />
          {(items.data ?? []).filter((i) => i.active && i.itemType !== 'service').map((i) => (
            <option key={i.id} value={i.id}>{itemText(i)}</option>
          ))}
        </select>
        {item?.tracksBatches && (
          <>
            <label htmlFor={`${fid}-lot`}>{label(k('sheet.lotNumber'))}</label>
            <input id={`${fid}-lot`} className="o-field__input" maxLength={100} value={lot} onChange={(e) => setLot(e.target.value)} />
            <label htmlFor={`${fid}-exp`}>{label(k('sheet.expiry'))}</label>
            <input id={`${fid}-exp`} className="o-field__input" type="date" value={expiry} onChange={(e) => setExpiry(e.target.value)} />
          </>
        )}
        <button type="button" className="o-btn o-btn--outline" disabled={!ready} onClick={() => void add()}>{label(k('sheet.addButton'))}</button>
      </div>
    </details>
  );
}

/** The post: stock.correct + PIN; staleLines -> the lines turn orange and nothing moved. */
function ValidateCount({ rec }: { rec: CountSheet }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const missing = linesMissingReason(rec.lines);
  async function post() {
    if (busy) return;
    if (missing.length) return setMessage(label(k('sheet.reasonMissing')));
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
      {message && <p className="o-inv-refusal" role="alert">{message}</p>}
      <button type="button" className="o-btn o-btn--primary o-count__validate" disabled={busy} onClick={() => void post()}>
        {label(k('sheet.validate'))}
      </button>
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
  { value: 'chosen', label: i18n.t('counts.fields.scopeChosen', { ns: 'inventaire' }) },
];
/** STK-07: a moment as the person reads it: 26/11/2026 20:16, Morocco time (never raw UTC ISO). */
export const when = (s: string | null) =>
  s
    ? new Intl.DateTimeFormat('fr-FR', { timeZone: 'Africa/Casablanca', day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' }).format(new Date(s)).replace(',', '')
    : null;

/** STK-07: "1 compté sur 4 · 1 écart · 3 non comptés" (singular on 1). */
export function summaryText(s: { counted: number; total: number; differences: number; left: number }): string {
  const t = (key: string, count: number) => (i18n.t as unknown as (k: string, v: Record<string, unknown>) => string)(`counts.sheet.${key}`, { ns: 'inventaire', count, total: s.total });
  return [t('summaryCounted', s.counted), t('summaryDifferences', s.differences), t('summaryLeft', s.left)].join(' · ');
}

export const COMPTAGE_FORM: FormDef<CountSheet, CountDraft> = {
  key: 'inventaire.count.form',
  editNeeds: ['stock.post'],
  useRecord(rid) {
    const q = useOp(stockCountsGet, { countId: rid ?? NO_ID }, { enabled: rid !== null });
    return { data: q.data, isPending: q.isPending, error: q.error, refetch: () => void q.refetch() };
  },
  recordId: (r) => r.id,
  title: (r) => (r ? countTitle(r) : null),
  toDraft: (r) => (r ? { seed: r.id, locationId: r.locationId, scope: r.scope, itemIds: [], note: r.note ?? '' } : countDraft()),
  validate: (d) => validateCount(d),
  save: startCount,
  // STK-07: the database answers invalid_transition when this place already has an open count sheet
  saveErrorKeys: { invalid_transition: 'inventaire:counts.alreadyOpen', invalid_movement: 'inventaire:errors.invalid_movement', invalid_event: 'inventaire:errors.invalid_event' },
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
    { id: 'scope', labelKey: k('fields.scope'), widget: 'selection', get: (d, r) => r?.scope ?? d.scope, set: (d, v) => ({ ...d, scope: v === 'chosen' ? 'chosen' : 'all' }), useOptions: useScopeOptions, readOnly: saved } satisfies CF,
    { id: 'items', labelKey: k('fields.items'), widget: 'tags', get: (d) => d.itemIds, set: (d, v) => ({ ...d, itemIds: Array.isArray(v) ? (v as string[]) : [] }), useOptions: () => useItemOptions(), hidden: saved, useHidden: (d) => d.scope !== 'chosen' } satisfies CF,
  ],
  right: [
    { id: 'startedAt', labelKey: k('fields.startedAt'), widget: 'char', get: (_d, r) => (r ? `${when(r.startedAt) ?? ''}${r.startedByName ? ` · ${r.startedByName}` : ''}` : null), readOnly: () => true, hidden: (r) => r === null } satisfies CF,
    { id: 'postedAt', labelKey: k('fields.postedAt'), widget: 'char', get: (_d, r) => (r?.postedAt ? `${when(r.postedAt) ?? ''}${r.postedByName ? ` · ${r.postedByName}` : ''}` : null), readOnly: () => true, hidden: (r) => !r?.postedAt } satisfies CF,
    { id: 'note', labelKey: k('fields.note'), widget: 'text', get: (d, r) => r?.note ?? d.note, set: (d, v) => ({ ...d, note: String(v ?? '') }), readOnly: saved } satisfies CF,
  ],
  tabs: [{ id: 'count', labelKey: k('tab'), when: saved, panel: CountSheetPanel }],
};
