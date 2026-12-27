// Inventaire › Interne (catalogue inventaire.md I-16) and Rebut (I-21) on transfers.list (stock.view_movements):
// one row per transfer (its two ledger legs). A transfer is done at once (no draft, no "À traiter"): every row is
// "Fait". Nouveau opens the transfer / scrap screen; saving it IS the stock move: stock.transfer / stock.scrap
// (stock.post, PIN). One clientEventId per new screen (its seed), kept after a failure of unknown outcome (a
// network retry never moves the goods twice), renewed only after a refusal that wrote nothing (not enough stock,
// same place twice…); invalid_event never renewed (events.ts). A saved transfer is read with transfers.get (0102):
// a row opens it, and other screens link to it (L10). A batch-tracked item needs a batch the screen does not offer yet (the
// server answers batch_required / invalid_movement in plain words; gaps).
import { showStubs } from '../../views/replica';
import { locationLabel } from './location-label';
import { batchesSuggest, itemsList, stockOnHand, stockTransferBatch, FILE_MAX_BYTES, FileUploadAnswer, locationsList, StockDestructionPV, stockScrap, stockTransfer, transfersGet, transfersList, unitsList, type OpOutput } from '@erp/contract';
import type { ApiClient } from '../../api/client';
import { ApiFailure } from '../../api/errors';
import type { Transport } from '../../api/transport';
import { useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { useLabel, usePermissions } from '../../shell/context';
import { dateText, parseQty, qtyInput } from '../../views/form/parse';
import type { FieldDef, FormDef, Option } from '../../views/form/types';
import { defineList, type ListViewDef } from '../../views/list/types';
import { sendOrKeep, type KeepInfo } from '../../offline/slot';
import type { LabelKey } from '../registry';
import { StockEvent, stockRefusal } from './events';
import { itemSource, PICKING_STATE } from './receptions';
import { isStockSiteScoped } from './site-scope';
import { todayMorocco } from '../ventes/vat2026';
import { scanIntoBaseLines } from '../../views/scan/lines';
import { qtyText, type ScanHit } from '../../views/scan/resolve';
import { iso } from '../../views/scan/bidi';
import { unitLabel } from '../../i18n/seed-label';

const k = (s: string) => `inventaire:transfers.${s}` as LabelKey;
const sk = (s: string) => `inventaire:scrap.${s}` as LabelKey;
const dk = (s: string) => `inventaire:stockDestruction.${s}` as LabelKey;
const p = (s: string) => `inventaire:picking.${s}` as LabelKey;
export type Transfer = OpOutput<typeof transfersList>['rows'][number];

function transferList(o: { key: string; implicit: 'internal' | 'to_damaged'; reason: boolean }): ListViewDef<typeof transfersList> {
  return defineList({
    op: transfersList,
    key: o.key,
    phoneOrder: ['product', 'qty', 'reason', 'from', 'to', 'date', 'status'],
    phoneCompact: true,
    rowId: (r: Transfer) => r.id,
    columns: [
      { id: 'date', labelKey: k('columns.date'), widget: 'date', value: (r) => r.occurredAt, sort: 'date', width: 150 },
      {
        id: 'product',
        labelKey: k('columns.product'),
        widget: 'text',
        value: (r) => (r.lineCount && r.lineCount > 1 ? i18n.t('transfers.multiItems', { ns: 'inventaire', count: r.lineCount }) : r.itemName),
        sort: 'item',
        grow: true,
        strong: true,
      },
      { id: 'from', labelKey: p('columns.from'), widget: 'text', value: (r) => locationLabel(r.fromLocationName), width: 170 },
      ...(o.reason ? [] : [{ id: 'to', labelKey: p('columns.to'), widget: 'text' as const, value: (r: Transfer) => locationLabel(r.toLocationName), width: 170 }]),
      { id: 'qty', labelKey: k('columns.qty'), widget: 'number', value: (r) => (r.lineCount && r.lineCount > 1 ? null : r.qtyBase), sort: 'qty', width: 110 },
      { id: 'unit', labelKey: k('columns.unit'), widget: 'text', value: (r) => (r.lineCount && r.lineCount > 1 ? null : unitLabel(r.unitCode ?? '')), width: 80 },
      { id: 'batch', labelKey: k('columns.batch'), widget: 'text', value: (r) => r.batchNumber, optional: 'hide', width: 110 },
      ...(o.reason ? [{ id: 'reason', labelKey: sk('columns.reason'), widget: 'text' as const, value: (r: Transfer) => r.reason, width: 220 }] : []),
      { id: 'status', labelKey: p('columns.status'), widget: 'badge', value: () => 'posted', badge: () => PICKING_STATE.posted!, width: showStubs() ? 78 : 120 },
    ],
    search: {
      filters: [],
      groupBys: [
        { id: 'item', labelKey: k('columns.product') },
        { id: 'from_location', labelKey: p('columns.from') },
        { id: 'to_location', labelKey: p('columns.to') },
      ],
      searchFields: [
        { id: 'item', labelKey: k('columns.product') },
        { id: 'location', labelKey: k('search.location') },
      ],
      defaultFilters: [],
      implicitFilters: [{ id: o.implicit, unless: [] }],
      maxGroupBys: 1,
    },
    sortFields: ['date', 'item', 'qty'],
    defaultSort: { field: 'date', dir: 'desc' },
    pageSize: 80,
    selectionActions: [],
    actionMenu: [],
    createStub: false,
    emptyActions: true,
    createNeeds: ['stock.post'],
  });
}

export const INTERNE_LIST = transferList({ key: 'inventaire.interne.list', implicit: 'internal', reason: false });
export const REBUT_LIST = transferList({ key: 'inventaire.rebut.list', implicit: 'to_damaged', reason: true });

// ---- the new transfer / scrap screen -----------------------------------------------------------------

export interface MoveDraft {
  /** The screen's own id: keys its event (one move per screen). */
  seed: string;
  item: Option | null;
  from: string | null;
  to: string | null;
  qty: string;
  reason: string;
  scrapKind: 'quarantine' | 'destruction';
  pvNumber: string;
  pvDate: string | null;
  pvScan: { id: string; file: File } | null;
  /** N6: the batch taken (a batch-tracked item only; null = none chosen: the database says batch_required). */
  batch: string | null;
}

export function moveDraft(seed: () => string = () => crypto.randomUUID()): MoveDraft {
  return { seed: seed(), item: null, from: null, to: null, qty: '', reason: '', batch: null, scrapKind: 'quarantine', pvNumber: '', pvDate: null, pvScan: null };
}

export function validateMove(d: MoveDraft, scrap: boolean): Record<string, 'required' | 'invalidNumber' | 'invalidDate'> {
  const e: Record<string, 'required' | 'invalidNumber' | 'invalidDate'> = {};
  if (!d.item) e.item = 'required';
  if (!d.from) e.from = 'required';
  if (!scrap && !d.to) e.to = 'required';
  const q = parseQty(d.qty);
  if (d.qty.trim() === '') e.qty = 'required';
  else if (q === null || q <= 0) e.qty = 'invalidNumber';
  if (scrap && !d.reason.trim()) e.reason = 'required';
  if (scrap && d.scrapKind === 'destruction') {
    if (!d.pvNumber.trim()) e.pvNumber = 'required';
    if (!d.pvDate) e.pvDate = 'required';
    else if (!StockDestructionPV.shape.date.safeParse(d.pvDate).success) e.pvDate = 'invalidDate';
    if (!d.pvScan?.file.size) e.pvScan = 'required';
  }
  return e;
}

const events = new Map<string, StockEvent>();
export function moveEvent(seed: string): StockEvent {
  let e = events.get(seed);
  if (!e) events.set(seed, (e = new StockEvent()));
  return e;
}

/** stock.transfer / stock.scrap with the screen's event (kept / renewed by the rule of events.ts). */
export async function saveMove(client: ApiClient, d: MoveDraft, scrap: boolean, transport?: Transport): Promise<string> {
  const event = moveEvent(d.seed);
  const base = { clientEventId: event.current, itemId: d.item!.value, fromLocationId: d.from!, batchId: d.batch, qtyBase: parseQty(d.qty)! };
  const reason = d.reason.trim();
  const destruction = scrap && d.scrapKind === 'destruction';
  let pv;
  if (destruction) {
    const scan = d.pvScan;
    const parsed = StockDestructionPV.safeParse({ number: d.pvNumber, date: d.pvDate, scanFileId: scan?.id });
    if (!scan || !parsed.success) throw new ApiFailure(400, 'invalid_input');
    if (scan.file.size > FILE_MAX_BYTES) throw new ApiFailure(413, 'too_large');
    const upload = transport?.upload?.bind(transport);
    if (!upload) throw new ApiFailure(400, 'invalid_file');
    await client.route(() => upload(`/v1/files?id=${encodeURIComponent(scan.id)}&kind=stock_destruction`, scan.file), FileUploadAnswer);
    pv = parsed.data;
  }
  // EPI-014: no lot chosen and ONE lot holds the whole quantity here -> that lot (else the database asks for it)
  // #102: the lot is picked ONCE per event id (a retry sends the same payload, never a re-pick)
  if (base.batchId === null) base.batchId = await pickedLot(client, event.current, 0, base.itemId, base.fromLocationId, base.qtyBase);
  try {
    const out = scrap
      ? await client.callOp(stockScrap, { ...base, reason, ...(pv ? { kind: 'destruction' as const, pv } : {}) })
      : await client.callOp(stockTransfer, { ...base, toLocationId: d.to! });
    events.delete(d.seed);
    forgetPicks(base.clientEventId);
    return out.transferId;
  } catch (e) {
    event.afterFailure(stockRefusal(e));
    if (event.current !== base.clientEventId) forgetPicks(base.clientEventId);
    // BUG-004: the site wall (0079) answers not_found for a site store the person is not allowed to move stock into;
    // said as a refusal of the right, never as "not found".
    if (e instanceof ApiFailure && e.code === 'not_found' && !scrap && d.to) {
      const to = (await client.callOp(locationsList, {}).catch(() => [])).find((l) => l.id === d.to);
      if (to?.kind === 'site') throw new ApiFailure(403, 'forbidden_role');
    }
    throw e;
  }
}

/** The lots-here query of one item at one place (stock.on_hand rows of the item, in stock, earliest expiry first). */
export const lotsHereInput = (itemId: string, locationId: string) =>
  ({ filters: ['in_stock' as const], groupBy: 'item' as const, groupKey: { value: itemId }, search: null, sort: { field: 'expiry' as const, dir: 'asc' as const }, offset: 0, limit: 50, locationId });

/**
 * Review B1 / #102: the lot taken when none is chosen: ONLY when this place holds exactly one NOT expired lot of the
 * item and it covers the quantity; otherwise null and the database asks (batch_required) or takes FEFO (0755, which
 * skips expired lots). An expired lot is never taken silently: when every lot here is expired the answer is the
 * refusal expired_only (nothing written; a scrap names the expired lot in the Lot field).
 */
export async function onlyLot(client: ApiClient, itemId: string, locationId: string, qtyBase: number, today = todayMorocco()): Promise<string | null> {
  const page = await client.callOp(stockOnHand, lotsHereInput(itemId, locationId)).catch(() => null);
  const lots = (page?.rows ?? []).filter((r) => r.batchId !== null);
  const valid = lots.filter((r) => r.expiryDate === null || r.expiryDate >= today);
  if (lots.length > 0 && valid.length === 0) throw new ApiFailure(409, 'expired_only');
  return valid.length === 1 && Number(valid[0]!.qtyBase) >= qtyBase ? valid[0]!.batchId : null;
}

/** #102: the lots picked for an event id, kept while that id lives (a retry of the same event sends the same lines). */
const picks = new Map<string, Map<number, string | null>>();
async function pickedLot(client: ApiClient, eventId: string, line: number, itemId: string, locationId: string, qtyBase: number): Promise<string | null> {
  let m = picks.get(eventId);
  if (!m) picks.set(eventId, (m = new Map()));
  if (m.has(line)) return m.get(line)!;
  const lot = await onlyLot(client, itemId, locationId, qtyBase);
  m.set(line, lot);
  return lot;
}
const forgetPicks = (eventId: string) => void picks.delete(eventId);

/**
 * BUG-004 (retest 2026-11-26): a site store takes stock only from a person who may see its chantier (0079 site wall:
 * owner, sites.view_all, or a member). A site-scoped person's list already holds only their sites (0170); anybody
 * else without sites.view_all is not offered site stores at all (the server would refuse them).
 */
export function siteStoresAllowed(granted: ReadonlySet<string>): boolean {
  return granted.has('sites.view_all') || isStockSiteScoped(granted);
}

/** Active locations; a scrap starts anywhere but the scrap location; site stores only when allowed. */
export function moveLocationOptions(
  all: readonly { id: string; name: string; kind: string; active: boolean; isDefault?: boolean }[],
  o: { includeDamaged: boolean; includeSites: boolean },
): Option[] {
  return all
    .filter((l) => l.active && (o.includeDamaged || l.kind !== 'damaged') && (o.includeSites || l.kind !== 'site'))
    .map((l) => ({ value: l.id, label: locationLabel(l.name, l.isDefault) }));
}
function useLocations(includeDamaged: boolean): Option[] {
  const q = useOp(locationsList, {});
  const granted = usePermissions();
  return moveLocationOptions(q.data ?? [], { includeDamaged, includeSites: siteStoresAllowed(granted) });
}
function useDamagedName(): string {
  const q = useOp(locationsList, {});
  return locationLabel(q.data?.find((l) => l.kind === 'damaged' && l.active)?.name ?? '');
}
function useDefaultWarehouseId(): string | null {
  const q = useOp(locationsList, {});
  return q.data?.find((l) => l.isDefault && l.active)?.id ?? null;
}

/**
 * N6: the batches that can leave this place for this quantity, earliest expiry first (batches.suggest: expired batches are
 * never offered). Only asked once the item, the place and a valid quantity are typed; an item without batches answers [].
 */
export function useBatchSuggestions(d: Pick<MoveDraft, 'item' | 'from' | 'qty'>) {
  const qty = parseQty(d.qty);
  const on = d.item !== null && d.from !== null && qty !== null && qty > 0;
  const q = useOp(batchesSuggest, { itemId: d.item?.value ?? NO_ID, locationId: d.from ?? NO_ID, qtyBase: qty !== null && qty > 0 ? qty : 1 }, { enabled: on });
  return on ? (q.data ?? []) : [];
}

/**
 * STK-06 (Atelier Bois 2026-11-26): the lots of this item at this place, as soon as the item and the place are chosen
 * (no quantity needed): stock.on_hand rows of the item (group key) at the place, in stock, earliest expiry first.
 * Review B1: an expired lot is offered too, said "périmé" (it must be scrappable; a move names it, never FEFO).
 */
export function useLotsHere(d: Pick<MoveDraft, 'item' | 'from'>, today = todayMorocco()) {
  const on = d.item !== null && d.from !== null;
  const q = useOp(stockOnHand, lotsHereInput(d.item?.value ?? NO_ID, d.from ?? NO_ID), { enabled: on });
  if (!on) return [];
  return (q.data?.rows ?? [])
    .filter((r): r is typeof r & { batchId: string; batchNumber: string } => r.batchId !== null && r.batchNumber !== null)
    .map((r) => ({ batchId: r.batchId, batchNumber: r.batchNumber, expiryDate: r.expiryDate, qtyBase: r.qtyBase, expired: r.expiryDate !== null && r.expiryDate < today }));
}

/** "LOT-7 · exp. 31/12/2027 · 40" (what the batch holds here, as the database says); "périmé" after an expired one's date. */
export function batchLabel(b: { batchNumber: string; expiryDate: string | null; qtyBase: string; expired?: boolean }): string {
  const expiry = b.expiryDate ? `exp. ${dateText(b.expiryDate)}${b.expired ? ` (${i18n.t('lots.expired', { ns: 'inventaire' }).toLowerCase()})` : ''}` : null;
  return [b.batchNumber, expiry, qtyInput(b.qtyBase)].filter(Boolean).join(' · ');
}

/** One transfer or scrap (transfers.get, stock.view_movements); null = not found. */
function useTransfer(id: string | null) {
  const q = useOp(transfersGet, { transferId: id ?? '00000000-0000-4000-8000-000000000000' }, { enabled: id !== null });
  return { data: q.data, isPending: q.isPending, error: q.error, refetch: () => void q.refetch() };
}

type MF = FieldDef<MoveDraft, Transfer>;
const NO_ID = '00000000-0000-4000-8000-000000000000';
const isSaved = (r: Transfer | null) => r !== null;

function moveForm(scrap: boolean): FormDef<Transfer, MoveDraft> {
  const itemField: MF = {
    id: 'item',
    labelKey: k('columns.product'),
    widget: 'many2one',
    opens: 'item',
    required: true,
    source: itemSource,
    get: (d, r) => (r ? { value: r.itemId, label: r.itemName } : d.item),
    set: (d, v) => ({ ...d, item: (v as Option | null) ?? null, batch: null }),
    readOnly: isSaved,
  };
  const qtyField: MF = {
    id: 'qty',
    labelKey: k('columns.qty'),
    widget: 'char',
    required: true,
    get: (d, r) => (r ? (r.qtyBase !== null ? qtyInput(r.qtyBase) : '') : d.qty),
    set: (d, v) => ({ ...d, qty: String(v ?? ''), batch: null }),
    suffix: (_d, r) => (r?.unitCode ? unitLabel(r.unitCode) : null),
    readOnly: isSaved,
  };
  const fromField: MF = {
    id: 'from',
    labelKey: k('fields.from'),
    widget: 'selection',
    required: true,
    get: (d, r) => (r ? r.fromLocationId : d.from),
    set: (d, v) => ({ ...d, from: (v as string | null) ?? null, batch: null }),
    useOptions: (d) => useLocations(!scrap || d.scrapKind === 'destruction'),
    readOnly: isSaved,
  };
  const toField: MF = scrap
    ? {
        id: 'to', labelKey: sk('fields.to'), widget: 'char',
        get: (_d, r) => locationLabel(r?.toLocationName) ?? null,
        hintAlways: true, useHint: (_d, r) => (r ? null : useDamagedName() || null),
        useHidden: (d, r) => (r ? r.pv != null : d.scrapKind === 'destruction'),
        readOnly: () => true,
      }
    : {
        id: 'to',
        labelKey: k('fields.to'),
        widget: 'selection',
        required: true,
        get: (d, r) => (r ? r.toLocationId : d.to),
        set: (d, v) => ({ ...d, to: (v as string | null) ?? null }),
        // EPI-014: the scrap place (Rebut) is reached by Rebut, never offered as a transfer's destination
        useOptions: () => useLocations(false),
        readOnly: isSaved,
      };
  // N6 / STK-06: only for an item that has lots at this place, shown once the item and the place are chosen; one lot
  // only = said under the field (it is taken when nothing is chosen); a saved move shows none
  const batchField: MF = {
    id: 'batch',
    labelKey: k('fields.batch'),
    widget: 'selection',
    get: (d, r) => (r ? null : d.batch),
    set: (d, v) => ({ ...d, batch: (v as string | null) || null }),
    useOptions: (d) => useLotsHere(d).map((b) => ({ value: b.batchId, label: batchLabel(b) })),
    hintAlways: true, useHint: (d, r) => {
      const lots = useLotsHere(d);
      const today = todayMorocco();
      const valid = lots.filter((b) => !b.expired && (b.expiryDate === null || b.expiryDate >= today));
      return r === null && d.batch === null && valid.length === 1 ? i18n.t('transfers.onlyLot', { ns: 'inventaire', lot: valid[0]!.batchNumber }) : null;
    },
    useHidden: (d, r) => {
      const found = useLotsHere(d);
      return r !== null || found.length === 0;
    },
  };
  const reasonField: MF = {
    id: 'reason',
    labelKey: sk('columns.reason'),
    widget: 'text',
    required: true,
    get: (d, r) => (r ? r.reason : d.reason),
    set: (d, v) => ({ ...d, reason: String(v ?? '') }),
    readOnly: isSaved,
  };
  const hidePV = (d: MoveDraft, r: Transfer | null) => r ? !r.pv : d.scrapKind !== 'destruction';
  const scrapFields: MF[] = [
    {
      id: 'scrapKind', labelKey: dk('kind'), widget: 'selection', required: true,
      get: (d, r) => r ? r.pv ? 'destruction' : 'quarantine' : d.scrapKind,
      set: (d, v) => ({ ...d, scrapKind: v === 'destruction' ? 'destruction' : 'quarantine', from: null, batch: null }),
      useOptions: () => {
        const label = useLabel();
        return ['quarantine', 'destruction'].map((value) => ({ value, label: label(dk(value)) }));
      },
      readOnly: isSaved,
    },
    {
      id: 'pvNumber', labelKey: dk('pvNumber'), widget: 'char', required: true,
      get: (d, r) => r ? r.pv?.number : d.pvNumber,
      set: (d, v) => ({ ...d, pvNumber: String(v ?? '') }),
      readOnly: isSaved, useHidden: hidePV,
    },
    {
      id: 'pvDate', labelKey: dk('pvDate'), widget: 'date', required: true,
      get: (d, r) => r ? r.pv?.date : d.pvDate,
      set: (d, v) => ({ ...d, pvDate: typeof v === 'string' ? v : null }),
      readOnly: isSaved, useHidden: hidePV,
    },
    {
      id: 'pvScan', labelKey: dk('pvScan'), widget: 'file', required: true,
      accept: 'application/pdf,image/jpeg,image/png,image/webp',
      get: (d, r) => r ? r.pv?.scanFileId : d.pvScan?.file,
      set: (d, v) => ({ ...d, pvScan: v instanceof File ? { id: crypto.randomUUID(), file: v } : null }),
      readOnly: isSaved, useHidden: hidePV,
    },
  ];
  return {
    key: scrap ? 'inventaire.scrap.form' : 'inventaire.transfer.form',
    editNeeds: ['stock.post'],
    useRecord: useTransfer,
    recordId: (r) => r.id,
    title: (r) => (r ? r.itemName : null),
    titleLabelKey: scrap ? sk('subtitle') : k('subtitle'),
    toDraft: () => moveDraft(),
    useDefaults: (r) => {
      const def = useDefaultWarehouseId();
      return r || !def ? null : { from: def };
    },
    validate: (d) => validateMove(d, scrap),
    save: (client, d, _r, transport) => saveMove(client, d, scrap, transport),
    saveErrorKeys: {
      insufficient_stock: 'inventaire:errors.insufficient_stock',
      invalid_movement: 'inventaire:errors.invalid_movement',
      batch_required: 'inventaire:transfers.batchRequired',
      expired_only: 'inventaire:errors.expired_only',
      not_found: 'inventaire:errors.not_found',
      forbidden_role: k('siteNotAllowed'),
      invalid_event: 'inventaire:errors.invalid_event',
      invalid_input: 'inventaire:errors.invalid_input',
      invalid_file: dk('invalidFile'),
      too_large: dk('fileTooLarge'),
      quota_exceeded: dk('quotaExceeded'),
    },
    savedKey: () => (scrap ? sk('done') : k('done')),
    canEdit: (r) => r === null,
    status: (r) => (r ? 'done' : 'draft'),
    steps: [
      { id: 'draft', labelKey: p('status.draft') },
      { id: 'done', labelKey: p('status.done') },
    ],
    extraSteps: [],
    actions: () => [],
    left: scrap ? [itemField, qtyField, ...scrapFields] : [itemField, fromField, toField],
    right: scrap ? [fromField, toField, batchField, reasonField, { id: 'origin', labelKey: p('columns.origin'), widget: 'char', get: () => null, stub: true }] : [qtyField, batchField, { id: 'date', labelKey: p('fields.effective'), widget: 'date', get: (_d, r) => r?.occurredAt.slice(0, 10) ?? null, readOnly: () => true, hidden: (r) => r === null }],
    tabs: [],
  };
}

// ---- multi-line internal transfers (0746, W3-D / GA-07) ----------------------------------------------

export interface TransferLineDraft {
  key: string;
  item: Option | null;
  qty: string;
  batch: string | null;
  batchNumber: string | null;
  unitCode: string;
  fromLocationId: string | null;
}

export interface BatchTransferDraft {
  seed: string;
  from: string | null;
  to: string | null;
  note: string;
  lines: TransferLineDraft[];
}

let transferLineSeq = 0;
export function newTransferLine(fromLocationId: string | null = null): TransferLineDraft {
  return { key: `tr-new-${++transferLineSeq}`, item: null, qty: '', batch: null, batchNumber: null, unitCode: '', fromLocationId };
}

export function batchTransferDraft(r: Transfer | null, seed: () => string = () => crypto.randomUUID()): BatchTransferDraft {
  if (!r) return { seed: seed(), from: null, to: null, note: '', lines: [newTransferLine(null)] };
  const rawLines = r.lines && r.lines.length > 0
    ? r.lines
    : [{ position: 1, itemId: r.itemId, itemCode: r.itemCode, itemName: r.itemName, unitCode: r.unitCode ?? '', batchId: r.batchId, batchNumber: r.batchNumber, qtyBase: r.qtyBase ?? '0.000' }];
  return {
    seed: r.id,
    from: r.fromLocationId,
    to: r.toLocationId,
    note: r.note ?? '',
    lines: rawLines.map((l) => ({
      key: `${r.id}-${l.position}`,
      item: { value: l.itemId, label: l.itemName },
      qty: qtyInput(l.qtyBase),
      batch: l.batchId,
      batchNumber: l.batchNumber,
      unitCode: l.unitCode,
      fromLocationId: r.fromLocationId,
    })),
  };
}

export function validateBatchTransfer(d: BatchTransferDraft): Record<string, 'required' | 'invalidNumber' | 'noLines'> {
  const e: Record<string, 'required' | 'invalidNumber' | 'noLines'> = {};
  if (!d.from) e.from = 'required';
  if (!d.to) e.to = 'required';
  const filled = d.lines.filter((l) => l.item !== null || l.qty.trim() !== '');
  if (filled.length === 0) {
    e.lines = 'noLines';
    return e;
  }
  for (const l of filled) {
    if (!l.item) {
      e.lines = 'required';
      return e;
    }
    const q = parseQty(l.qty);
    if (l.qty.trim() === '' || q === null || q <= 0) {
      e.lines = 'invalidNumber';
      return e;
    }
  }
  return e;
}

/**
 * Posts an internal transfer (1..200 lines) with one clientEventId (kept on unknown failure,
 * renewed only on a refusal that wrote nothing). A single-line transfer without a note calls
 * stock.transfer for backward compatibility; 2+ lines (or a transfer with a note) call
 * stock.transfer_batch atomically in one transaction.
 */
export async function saveBatchTransfer(client: ApiClient, d: BatchTransferDraft): Promise<string | { kept: true }> {
  const event = moveEvent(d.seed);
  const from = d.from!;
  const to = d.to!;
  const note = d.note.trim() || null;
  const filled = d.lines.filter((l) => l.item !== null || l.qty.trim() !== '');
  const resolved: { itemId: string; batchId: string | null; qtyBase: number }[] = [];
  const eventId = event.current;
  for (const [i, l] of filled.entries()) {
    const qtyBase = parseQty(l.qty)!;
    const batchId = l.batch ?? (await pickedLot(client, eventId, i, l.item!.value, from, qtyBase));
    resolved.push({ itemId: l.item!.value, batchId, qtyBase });
  }
  try {
    const info: KeepInfo = {
      kind: 'transfer',
      title: filled[0]!.item!.label,
      amount: filled.length > 1 ? `+ ${filled.length - 1}` : [qtyInput(String(resolved[0]!.qtyBase)), unitLabel(filled[0]!.unitCode, resolved[0]!.qtyBase)].filter(Boolean).join(' '),
      path: '/a/inventaire/interne',
    };
    const sent =
      resolved.length === 1 && note === null
        ? await sendOrKeep(client, stockTransfer, {
            clientEventId: event.current,
            itemId: resolved[0]!.itemId,
            fromLocationId: from,
            toLocationId: to,
            batchId: resolved[0]!.batchId,
            qtyBase: resolved[0]!.qtyBase,
          }, info)
        : await sendOrKeep(client, stockTransferBatch, {
            clientEventId: event.current,
            fromLocationId: from,
            toLocationId: to,
            lines: resolved,
            note,
          }, info);
    events.delete(d.seed);
    forgetPicks(eventId);
    return sent.kept ? sent : sent.out.transferId;
  } catch (e) {
    event.afterFailure(stockRefusal(e));
    if (event.current !== eventId) forgetPicks(eventId);
    if (e instanceof ApiFailure && e.code === 'not_found' && to) {
      const target = (await client.callOp(locationsList, {}).catch(() => [])).find((l) => l.id === to);
      if (target?.kind === 'site') throw new ApiFailure(403, 'forbidden_role');
    }
    throw e;
  }
}

function useItemUnitCode(itemId: string | null): string {
  const items = useOp(itemsList, {}, { enabled: itemId !== null });
  const units = useOp(unitsList, {}, { enabled: itemId !== null });
  if (!itemId) return '';
  const unitId = items.data?.find((i) => i.id === itemId)?.baseUnitId;
  return unitId ? unitLabel(units.data?.find((u) => u.id === unitId)?.code ?? '') : '';
}

function useTransferLineLots(line: TransferLineDraft) {
  const defaultFrom = useDefaultWarehouseId();
  return useLotsHere({ item: line.item, from: line.fromLocationId ?? defaultFrom });
}

type BTF = FieldDef<BatchTransferDraft, Transfer>;

/**
 * A scan on a transfer's lines (base units only): the item's line + factor; a changed quantity drops the lot chosen,
 * as typing the quantity does (the lots offered depend on it).
 */
function useTransferScan() {
  return transferScan;
}

export function transferScan(lines: TransferLineDraft[], hit: ScanHit, qty: number): { lines: TransferLineDraft[]; text: string } {
  const r = scanIntoBaseLines(lines, hit, qty, () => newTransferLine(null), (l) => ({ ...l, batch: null }));
  // review S2-3: a lot chosen on the line is dropped by the new quantity: the sentence says to choose it again
  const dropped = lines.some((l) => l.key === r.line.key && l.batch !== null);
  const words = { ns: 'inventaire' as const, item: iso(hit.itemName), amount: iso(`${qtyText(r.total)} ${unitLabel(hit.baseUnitCode, r.total)}`) };
  return { lines: r.lines, text: i18n.t(dropped ? 'scan.transferLotReset' : 'scan.linesAdded', words) };
}

export const TRANSFER_FORM: FormDef<Transfer, BatchTransferDraft, TransferLineDraft> = {
  key: 'inventaire.transfer.form',
  createLabelKey: k('save'),
  editNeeds: ['stock.post'],
  useRecord: useTransfer,
  recordId: (r) => r.id,
  title: (r) => (r ? (r.lineCount && r.lineCount > 1 ? i18n.t('transfers.multiTitle', { ns: 'inventaire', count: r.lineCount }) : r.itemName) : null),
  titleLabelKey: k('subtitle'),
  toDraft: (r) => batchTransferDraft(r),
  useDefaults: (r) => {
    const def = useDefaultWarehouseId();
    return r || !def ? null : { from: def };
  },
  validate: (d) => validateBatchTransfer(d),
  save: (client, d) => saveBatchTransfer(client, d),
  saveErrorKeys: {
    insufficient_stock: 'inventaire:errors.insufficient_stock',
    invalid_movement: 'inventaire:errors.invalid_movement',
    batch_required: 'inventaire:transfers.batchRequired',
    expired_only: 'inventaire:errors.expired_only',
    not_found: 'inventaire:errors.not_found',
    forbidden_role: k('siteNotAllowed'),
    invalid_event: 'inventaire:errors.invalid_event',
    invalid_input: 'inventaire:errors.invalid_input',
  },
  savedKey: () => k('done'),
  canEdit: (r) => r === null,
  status: (r) => (r ? 'done' : 'draft'),
  steps: [
    { id: 'draft', labelKey: p('status.draft') },
    { id: 'done', labelKey: p('status.done') },
  ],
  extraSteps: [],
  actions: () => [],
  left: [
    {
      id: 'from',
      labelKey: k('fields.from'),
      widget: 'selection',
      required: true,
      get: (d, r) => (r ? r.fromLocationId : d.from),
      set: (d, v) => {
        const next = (v as string | null) ?? null;
        return { ...d, from: next, lines: d.lines.map((l) => ({ ...l, fromLocationId: next, batch: null })) };
      },
      useOptions: () => useLocations(true),
      readOnly: isSaved,
    } satisfies BTF,
    {
      id: 'to',
      labelKey: k('fields.to'),
      widget: 'selection',
      required: true,
      get: (d, r) => (r ? r.toLocationId : d.to),
      set: (d, v) => ({ ...d, to: (v as string | null) ?? null }),
      // UI sweep B (F006): saving IS the validation (no second button): said once, under the destination
      hintAlways: true, useHint: (_d, r) => (r ? null : i18n.t('transfers.saveHint', { ns: 'inventaire' })),
      useOptions: () => useLocations(false),
      readOnly: isSaved,
    } satisfies BTF,
  ],
  right: [
    {
      id: 'note',
      labelKey: k('fields.note'),
      widget: 'char',
      get: (d, r) => (r ? (r.note ?? '') : d.note),
      set: (d, v) => ({ ...d, note: String(v ?? '') }),
      readOnly: isSaved,
      hidden: (r) => r !== null && !r.note,
    } satisfies BTF,
    {
      id: 'date',
      labelKey: p('fields.effective'),
      widget: 'date',
      get: (_d, r) => r?.occurredAt.slice(0, 10) ?? null,
      readOnly: () => true,
      hidden: (r) => r === null,
    } satisfies BTF,
  ],
  tabs: [{ id: 'operations', labelKey: p('tabs.operations') }],
  lines: {
    get: (d) => (d.lines.some((l) => l.fromLocationId !== d.from) ? d.lines.map((l) => ({ ...l, fromLocationId: d.from })) : d.lines),
    set: (d, lines) => ({ ...d, lines: lines.map((l) => ({ ...l, fromLocationId: d.from ?? l.fromLocationId })) }),
    key: (l) => l.key,
    newLine: () => newTransferLine(null),
    stubLinks: [],
    // camera scan (Ali 2026-12-03): + 1 piece (or + the packaging's factor) on the item's line, else the empty / a new line
    scan: { titleKey: 'inventaire:scan.transferTitle', useApply: useTransferScan },
    columns: [
      {
        id: 'product',
        labelKey: k('columns.product'),
        widget: 'many2one',
        wrap: true,
        required: true,
        source: itemSource,
        get: (l) => l.item,
        set: (l, v) => ({ ...l, item: (v as Option | null) ?? null, batch: null, batchNumber: null, unitCode: '' }),
      },
      {
        id: 'qty',
        labelKey: k('columns.qty'),
        widget: 'number',
        positive: true,
        width: 120,
        required: true,
        get: (l) => l.qty,
        set: (l, v) => ({ ...l, qty: String(v ?? ''), batch: null }),
      },
      {
        id: 'batch',
        labelKey: k('columns.batch'),
        widget: 'selection',
        width: 240,
        get: (l) => l.batch,
        set: (l, v) => ({ ...l, batch: (v as string | null) || null }),
        useLineOptions: (l) => {
          const lots = useTransferLineLots(l);
          if (lots.length > 0) return lots.map((b) => ({ value: b.batchId, label: batchLabel(b) }));
          return l.batch && l.batchNumber ? [{ value: l.batch, label: l.batchNumber }] : [];
        },
        useReadOnly: (l) => useTransferLineLots(l).length === 0,
      },
      {
        id: 'unit',
        labelKey: k('columns.unit'),
        widget: 'char',
        width: 90,
        get: (l) => l.unitCode,
        useDisplay: (l) => {
          const looked = useItemUnitCode(l.unitCode ? null : (l.item?.value ?? null));
          return unitLabel(l.unitCode || looked);
        },
      },
    ],
  },
};

export const SCRAP_FORM = moveForm(true);
