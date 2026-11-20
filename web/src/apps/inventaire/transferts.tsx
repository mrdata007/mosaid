// Inventaire › Interne (catalogue inventaire.md I-16) and Rebut (I-21) on transfers.list (stock.view_movements):
// one row per transfer (its two ledger legs). A transfer is done at once (no draft, no "À traiter"): every row is
// "Fait". Nouveau opens the transfer / scrap screen; saving it IS the stock move: stock.transfer / stock.scrap
// (stock.post, PIN). One clientEventId per new screen (its seed), kept after a failure of unknown outcome (a
// network retry never moves the goods twice), renewed only after a refusal that wrote nothing (not enough stock,
// same place twice…); invalid_event never renewed (events.ts). The saved transfer is shown from the first list
// page (no transfers.get op: gaps I-00). A batch-tracked item needs a batch the screen does not offer yet (the
// server answers batch_required / invalid_movement in plain words; gaps).
import { locationsList, stockScrap, stockTransfer, transfersList, type OpOutput } from '@erp/contract';
import type { ApiClient } from '../../api/client';
import { useOp } from '../../api/query';
import { parseQty, qtyInput } from '../../views/form/parse';
import type { FieldDef, FormDef, Option } from '../../views/form/types';
import { defineList, type ListViewDef } from '../../views/list/types';
import type { LabelKey } from '../registry';
import { StockEvent, stockRefusal } from './events';
import { itemSource, PICKING_STATE } from './receptions';

const k = (s: string) => `inventaire:transfers.${s}` as LabelKey;
const sk = (s: string) => `inventaire:scrap.${s}` as LabelKey;
const p = (s: string) => `inventaire:picking.${s}` as LabelKey;
export type Transfer = OpOutput<typeof transfersList>['rows'][number];

function transferList(o: { key: string; implicit: 'internal' | 'to_damaged'; reason: boolean }): ListViewDef<typeof transfersList> {
  return defineList({
    op: transfersList,
    key: o.key,
    rowId: (r: Transfer) => r.id,
    columns: [
      { id: 'date', labelKey: k('columns.date'), widget: 'date', value: (r) => r.occurredAt, sort: 'date', width: 150 },
      { id: 'product', labelKey: k('columns.product'), widget: 'text', value: (r) => r.itemName, sort: 'item', grow: true, strong: true },
      { id: 'from', labelKey: p('columns.from'), widget: 'text', value: (r) => r.fromLocationName, width: 170 },
      ...(o.reason ? [] : [{ id: 'to', labelKey: p('columns.to'), widget: 'text' as const, value: (r: Transfer) => r.toLocationName, width: 170 }]),
      { id: 'qty', labelKey: k('columns.qty'), widget: 'number', value: (r) => r.qtyBase, sort: 'qty', width: 110 },
      { id: 'unit', labelKey: k('columns.unit'), widget: 'text', value: (r) => r.unitCode, width: 80 },
      { id: 'batch', labelKey: k('columns.batch'), widget: 'text', value: (r) => r.batchNumber, optional: 'hide', width: 110 },
      ...(o.reason ? [{ id: 'reason', labelKey: sk('columns.reason'), widget: 'text' as const, value: (r: Transfer) => r.reason, width: 220 }] : []),
      { id: 'status', labelKey: p('columns.status'), widget: 'badge', value: () => 'posted', badge: () => PICKING_STATE.posted!, width: 78 },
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
    createNeeds: ['stock.post'],
    // no transfers.get: a past transfer opens nothing (its row says everything)
    rowOpens: false,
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
}

export function moveDraft(seed: () => string = () => crypto.randomUUID()): MoveDraft {
  return { seed: seed(), item: null, from: null, to: null, qty: '', reason: '' };
}

export function validateMove(d: MoveDraft, scrap: boolean): Record<string, 'required' | 'invalidNumber'> {
  const e: Record<string, 'required' | 'invalidNumber'> = {};
  if (!d.item) e.item = 'required';
  if (!d.from) e.from = 'required';
  if (!scrap && !d.to) e.to = 'required';
  const q = parseQty(d.qty);
  if (d.qty.trim() === '') e.qty = 'required';
  else if (q === null || q <= 0) e.qty = 'invalidNumber';
  if (scrap && !d.reason.trim()) e.reason = 'required';
  return e;
}

const events = new Map<string, StockEvent>();
export function moveEvent(seed: string): StockEvent {
  let e = events.get(seed);
  if (!e) events.set(seed, (e = new StockEvent()));
  return e;
}

/** stock.transfer / stock.scrap with the screen's event (kept / renewed by the rule of events.ts). */
export async function saveMove(client: ApiClient, d: MoveDraft, scrap: boolean): Promise<string> {
  const event = moveEvent(d.seed);
  const base = { clientEventId: event.current, itemId: d.item!.value, fromLocationId: d.from!, batchId: null, qtyBase: parseQty(d.qty)! };
  try {
    const out = scrap ? await client.callOp(stockScrap, { ...base, reason: d.reason.trim() }) : await client.callOp(stockTransfer, { ...base, toLocationId: d.to! });
    events.delete(d.seed);
    return out.transferId;
  } catch (e) {
    event.afterFailure(stockRefusal(e));
    throw e;
  }
}

/** Active locations; a scrap starts anywhere but the scrap location. */
function useLocations(kinds: 'any' | 'not_damaged'): Option[] {
  const q = useOp(locationsList, {});
  return (q.data ?? []).filter((l) => l.active && (kinds === 'any' || l.kind !== 'damaged')).map((l) => ({ value: l.id, label: l.name }));
}
function useDamagedName(): string {
  const q = useOp(locationsList, {});
  return q.data?.find((l) => l.kind === 'damaged' && l.active)?.name ?? '';
}

/** A transfer just made, read from the first page (newest first); null = not there (someone made 80 since). */
function useTransfer(id: string | null, implicit: 'internal' | 'to_damaged') {
  const q = useOp(transfersList, { filters: [implicit], groupBy: null, search: null, sort: { field: 'date', dir: 'desc' }, offset: 0, limit: 80, groupKey: null }, { enabled: id !== null });
  const data = q.data === undefined ? undefined : (q.data.rows.find((r) => r.id === id) ?? null);
  return { data, isPending: q.isPending, error: q.error, refetch: () => void q.refetch() };
}

type MF = FieldDef<MoveDraft, Transfer>;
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
    set: (d, v) => ({ ...d, item: (v as Option | null) ?? null }),
    readOnly: isSaved,
  };
  const qtyField: MF = {
    id: 'qty',
    labelKey: k('columns.qty'),
    widget: 'char',
    required: true,
    get: (d, r) => (r ? qtyInput(r.qtyBase) : d.qty),
    set: (d, v) => ({ ...d, qty: String(v ?? '') }),
    suffix: (_d, r) => r?.unitCode ?? null,
    readOnly: isSaved,
  };
  const fromField: MF = {
    id: 'from',
    labelKey: k('fields.from'),
    widget: 'selection',
    required: true,
    get: (d, r) => (r ? r.fromLocationId : d.from),
    set: (d, v) => ({ ...d, from: (v as string | null) ?? null }),
    useOptions: () => {
      const opts = useLocations(scrap ? 'not_damaged' : 'any');
      return opts;
    },
    readOnly: isSaved,
  };
  const toField: MF = scrap
    ? { id: 'to', labelKey: sk('fields.to'), widget: 'char', get: (_d, r) => r?.toLocationName ?? null, useHint: (_d, r) => (r ? null : useDamagedName() || null), readOnly: () => true }
    : {
        id: 'to',
        labelKey: k('fields.to'),
        widget: 'selection',
        required: true,
        get: (d, r) => (r ? r.toLocationId : d.to),
        set: (d, v) => ({ ...d, to: (v as string | null) ?? null }),
        useOptions: () => useLocations('any'),
        readOnly: isSaved,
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
  return {
    key: scrap ? 'inventaire.scrap.form' : 'inventaire.transfer.form',
    editNeeds: ['stock.post'],
    useRecord: (id) => useTransfer(id, scrap ? 'to_damaged' : 'internal'),
    recordId: (r) => r.id,
    title: (r) => (r ? r.itemName : null),
    titleLabelKey: scrap ? sk('subtitle') : k('subtitle'),
    toDraft: () => moveDraft(),
    validate: (d) => validateMove(d, scrap),
    save: (client, d) => saveMove(client, d, scrap),
    saveErrorKeys: {
      insufficient_stock: 'inventaire:errors.insufficient_stock',
      invalid_movement: 'inventaire:errors.invalid_movement',
      batch_required: 'inventaire:errors.batch_required',
      expired_only: 'inventaire:errors.expired_only',
      not_found: 'inventaire:errors.not_found',
      invalid_event: 'inventaire:errors.invalid_event',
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
    left: scrap ? [itemField, qtyField] : [itemField, fromField, toField],
    right: scrap ? [fromField, toField, reasonField, { id: 'origin', labelKey: p('columns.origin'), widget: 'char', get: () => null, stub: true }] : [qtyField, { id: 'date', labelKey: p('fields.effective'), widget: 'date', get: (_d, r) => r?.occurredAt.slice(0, 10) ?? null, readOnly: () => true, hidden: (r) => r === null }],
    tabs: [],
  };
}

export const TRANSFER_FORM = moveForm(false);
export const SCRAP_FORM = moveForm(true);
