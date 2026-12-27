// Inventaire › Réceptions (catalogue inventaire.md I-10 list / kanban, I-11 transfer form) on the purchasing
// receipts (receipts.list / get, purchases.view). Our receipt states: draft "Brouillon" (waiting to be validated:
// the overview's "À traiter"), posted "Fait", cancelled "Annulé" (Odoo's Prêt / En attente do not exist: a
// receipt moves no stock until it is validated).
// Writes: Nouveau = receipts.draft (purchases.draft; the database replays the same clientEventId: one event per
// new form, kept after an edited retry, so a network failure never makes a second receipt); a draft's lines =
// receipts.update (purchases.manage); Valider = receipts.post and Annuler = receipts.cancel (purchases.post, PIN:
// stock moves). Event ids by the rule of events.ts (renewed only after a refusal that wrote nothing; never on
// invalid_event). Columns without data in receipts.list (De, Vers, Document d'origine) are replica stubs (gaps).
import { locationLabel } from './location-label';
import { StockPrint } from './stock-print';
import { itemsList, locationsList, mePermissions, receiptsCancel, receiptsDraft, receiptsGet, receiptsList, receiptsPost, receiptsUpdate, unitsList, type OpOutput } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import type { ApiClient } from '../../api/client';
import { expectedOf, found, saveDraft } from '../../api/draft-revision';
import { ApiFailure } from '../../api/errors';
import { useApiClient, useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { useLabel, usePermissions } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { dateText, moneyInput, parseDateText, parseMoney, parseStockQty, qtyInput } from '../../views/form/parse';
import { RECEIPT_DRAFT_NEEDS } from '../permissions';
import type { FieldDef, FormAction, FormDef, Many2OneSource, Option, SmartButton } from '../../views/form/types';
import { defineKanban } from '../../views/kanban/types';
import { defineList, type BadgeTone } from '../../views/list/types';
import type { Status } from '../../mosaid/Shape';
import { useToast } from '../../views/states/states';
import { showStubs } from '../../views/replica';
import { suppliers } from '../comptabilite/fournisseurs';
import type { LabelKey } from '../registry';
import { ReceiptReturnDialog } from './retours-fournisseurs';
import { OrderReceiptsBanner, useOrderFilter } from './order-receipts';
import { StockEvent, stockCode, stockRefusal, withStockEvent } from './events';
import { checkedReceiptPost, expiredLotConfirm, notOrderedRefusal, receiptRefusalText, useTrackedItems } from './receipt-lots';
import { overReceiptDialog } from './over-receipt';
import { scanIntoUnitLines } from '../../views/scan/lines';
import { qtyText, type ScanHit } from '../../views/scan/resolve';
import { iso } from '../../views/scan/bidi';
import { allocationAction, AllocationNotice, pickingGear, releaseSelected } from './picking-actions';
import { unitLabel } from '../../i18n/seed-label';

const k = (s: string) => `inventaire:receipts.${s}` as LabelKey;
const p = (s: string) => `inventaire:picking.${s}` as LabelKey;
export type Receipt = NonNullable<OpOutput<typeof receiptsGet>>;
type ReceiptRow = OpOutput<typeof receiptsList>['rows'][number];
type Badge = { tone: BadgeTone; s: Status; labelKey: LabelKey };
const NO_ID = '00000000-0000-4000-8000-000000000000';

export const valuationBadge: Badge = { tone: 'warning', s: 'warn', labelKey: k('valuation.pending') };
export const valuationFilter = { id: 'my_valuations', labelKey: k('valuation.mine'), group: 5 } as const;

/** Both receipt screens must honour the same hand-off. Ordered and priced receipts keep their post action. */
export function receiptPostAction(r: Receipt, action: FormAction<Receipt>): FormAction<Receipt> {
  return r.valuation ? { ...action, needs: ['purchases.post', 'purchases.manage', 'costs.view'] } : action;
}

function ValuationNotice({ rec }: { rec: Receipt }) {
  const v = rec.valuation;
  if (!v) return null;
  const ns = 'inventaire';
  return (
    <p className="o-form-banner" role="status" data-tone="warning">
      <strong>{i18n.t('receipts.valuation.pending', { ns })} </strong>
      {v.mine ? i18n.t('receipts.valuation.instructions', { ns })
        : v.assigneeName ? i18n.t('receipts.valuation.assigned', { ns, name: iso(v.assigneeName) })
        : i18n.t('receipts.valuation.unassigned', { ns })}
    </p>
  );
}

export const PICKING_STATE: Record<string, Badge> = {
  draft: { tone: 'neutral', s: 'draft', labelKey: p('status.draft') },
  posted: { tone: 'success', s: 'ok', labelKey: p('status.done') },
  cancelled: { tone: 'neutral', s: 'danger', labelKey: p('status.cancelled') },
};
/** A réception is feminine in French (« Validée »); the other goods papers above keep the masculine of their « bon ». */
const RECEPTION_STATE: Record<string, Badge> = {
  ...PICKING_STATE,
  posted: { ...PICKING_STATE.posted!, labelKey: p('receptionStatus.done') },
  cancelled: { ...PICKING_STATE.cancelled!, labelKey: p('receptionStatus.cancelled') },
};

/**
 * The printed reference of a receipt: the database's number (BRF-2026-0003, A3d), the one Achats and the supplier
 * returns show (STK-08: one number everywhere); year/number for an older answer; "Brouillon" before.
 */
export const receiptNumber = (r: { number: number | null; year: number | null; displayNumber?: string | null }) =>
  r.number === null ? i18n.t('picking.status.draft', { ns: 'inventaire' }) : (r.displayNumber ?? `${r.year ?? ''}/${String(r.number).padStart(4, '0')}`);

/** A plain sentence for a refused stock / receipt write. */
export function refusalText(e: unknown): string {
  return i18n.t(`errors.${stockCode(e)}` as 'errors.other', { ns: 'inventaire' });
}

// ---- list / kanban ----------------------------------------------------------------------------------

export const RECEPTIONS_LIST = defineList({
  op: receiptsList,
  key: 'inventaire.receptions.list',
  phoneOrder: ['contact', 'reference', 'date', 'status'],
  phoneCompact: true,
  rowId: (r: ReceiptRow) => r.id,
  columns: [
    { id: 'priority', labelKey: p('columns.priority'), widget: 'star', value: () => null, width: 31, stub: true },
    { id: 'reference', labelKey: p('columns.reference'), widget: 'text', value: (r) => r.number === null ? `${receiptNumber(r)} · ${r.id.slice(-6)}` : receiptNumber(r), sort: 'number', strong: true, width: 124 },
    { id: 'from', labelKey: p('columns.from'), widget: 'text', value: () => null, width: 151, stub: true },
    { id: 'to', labelKey: p('columns.to'), widget: 'text', value: () => null, width: 151, stub: true },
    { id: 'contact', labelKey: showStubs() ? p('columns.contact') : k('columns.supplier'), widget: 'text', value: (r) => r.supplierName || i18n.t('needSupplier', { ns: 'inventaire' }), sort: 'supplier', grow: true },
    { id: 'date', labelKey: showStubs() ? p('columns.scheduled') : k('columns.date'), widget: 'date', value: (r) => r.receiptDate, sort: 'date', width: 126 },
    { id: 'reference2', labelKey: k('columns.supplierRef'), widget: 'text', value: (r) => r.supplierRef, optional: 'hide', width: 140 },
    { id: 'origin', labelKey: p('columns.origin'), widget: 'text', value: () => null, width: 194, stub: true },
    { id: 'status', labelKey: p('columns.status'), widget: 'badge', value: (r) => r.status, badge: (r) => r.valuation ? valuationBadge : RECEPTION_STATE[r.status] ?? null, sort: 'status', width: 210 },
  ],
  search: {
    filters: [
      { id: 'draft', labelKey: 'inventaire:filterSets.receiptDraft', group: 1 },
      { id: 'posted', labelKey: 'inventaire:filterSets.receiptDone', group: 1 },
      { id: 'cancelled', labelKey: 'inventaire:filterSets.receiptCancelled', group: 1 },
      { id: 'needs_check', labelKey: k('filters.needsCheck'), group: 2 },
      valuationFilter,
      { id: 'late', labelKey: p('filters.late'), group: 3, stub: true },
      { id: 'backorders', labelKey: p('filters.backorders'), group: 4, stub: true },
    ],
    groupBys: [
      { id: 'status', labelKey: p('columns.status') },
      { id: 'supplier', labelKey: p('columns.contact') },
      { id: 'origin', labelKey: p('columns.origin'), stub: true },
    ],
    searchFields: [
      { id: 'number', labelKey: p('columns.reference') },
      { id: 'supplier', labelKey: p('columns.contact') },
      { id: 'reference', labelKey: k('columns.supplierRef') },
    ],
    defaultFilters: [],
    maxGroupBys: 1,
  },
  sortFields: ['date', 'number', 'supplier', 'status'],
  defaultSort: { field: 'date', dir: 'desc' },
  pageSize: 80,
  selectionActions: [
    releaseSelected('receipt'),
    { id: 'checkAvailability', labelKey: p('actions.checkAvailability'), stub: true },
    { id: 'print', labelKey: p('actions.print'), stub: true },
  ],
  actionMenu: [],
  createStub: false,
  // one definition for Achats and Inventaire: a new receipt is made on this screen, and an order's « Reçu N » filters it
  newPath: '/a/inventaire/receptions/new',
  useInput: useOrderFilter,
  banner: OrderReceiptsBanner,
  emptyActions: true,
  createNeeds: RECEIPT_DRAFT_NEEDS,
});

export const RECEPTIONS_KANBAN = defineKanban({
  list: RECEPTIONS_LIST,
  title: (r) => receiptNumber(r),
  subtitle: (r) => [r.supplierName ?? '', r.receiptDate ? r.receiptDate.split('-').reverse().join('/') : ''].filter(Boolean).join(' · '),
  badge: (r) => r.valuation ? valuationBadge : RECEPTION_STATE[r.status]!,
});

// ---- choices --------------------------------------------------------------------------------------

/** The catalogue's active items; typing narrows by code or name. */
export const itemSource: Many2OneSource = {
  useOptions(text) {
    const q = useOp(itemsList, {});
    const t = text.trim().toLowerCase();
    const all = (q.data ?? []).filter((i) => i.active);
    const hits = t ? all.filter((i) => i.name.toLowerCase().includes(t) || i.code.toLowerCase().includes(t)) : all;
    return { options: hits.slice(0, 8).map((i) => ({ value: i.id, label: i.name })), loading: q.isPending };
  },
};

export function useItemName(id: string | null): string {
  const q = useOp(itemsList, {}, { enabled: id !== null });
  return q.data?.find((i) => i.id === id)?.name ?? '';
}
export function useUnitCode(id: string | null): string {
  const q = useOp(unitsList, {}, { enabled: id !== null });
  return unitLabel(q.data?.find((u) => u.id === id)?.code ?? '');
}
/** A new document goes to the company's default depot (the database's choice): shown under this value. */
export const DEFAULT_LOCATION = 'default';
/** Every location the person may see (locations.list), each once. */
export function useLocationOptions(): Option[] {
  const q = useOp(locationsList, {});
  return (q.data ?? []).map((l) => ({ value: l.id, label: locationLabel(l.name, l.isDefault) }));
}

/**
 * BUG-007 (retest 2026-11-26): the receipt's store, each place ONCE. While the draft still says DEFAULT_LOCATION
 * (the database's default depot) that depot is offered under DEFAULT_LOCATION instead of its id; once a place is
 * chosen, the depot is offered by its id like the others.
 */
export function receiptLocationOptions(all: readonly { id: string; name: string; isDefault: boolean; kind?: string; active?: boolean }[], current: string): Option[] {
  // EPI-014: never the scrap place (Rebut) nor an inactive place; the receipt's own place stays listed so it still reads
  const places = all.filter((l) => l.id === current || ((l.active ?? true) && l.kind !== 'damaged'));
  return places.map((l) => ({ value: l.isDefault && current === DEFAULT_LOCATION ? DEFAULT_LOCATION : l.id, label: locationLabel(l.name, l.isDefault) }));
}
function useReceiptLocationOptions(current: string): Option[] {
  const q = useOp(locationsList, {});
  return receiptLocationOptions(q.data ?? [], current);
}

// ---- form ------------------------------------------------------------------------------------------

export interface ReceiptLineDraft {
  key: string;
  item: Option | null;
  qty: string;
  unitId: string | null;
  description: string | null;
  batchNumber: string | null;
  expiryDate: string | null;
  poLineId: string | null;
  lineTotalCentimes: number | null;
  vatCentimes: number | null;
  /** The expiry as typed (jj/mm/aaaa); converted when the receipt is saved. */
  expiryText: string;
  /** Standalone receipt line total TTC as typed (e.g. "1200,00"); null/empty on PO lines. */
  lineTotalText?: string;
  /** Standalone receipt line VAT as typed (optional; defaults to 0 when lineTotalText is set). */
  vatText?: string;
}
export interface ReceiptDraft {
  /** A new receipt's form: keys its receipts.draft event (one receipt per new form). */
  seed: string;
  supplier: Option | null;
  /** The store the goods go to (a draft receipt only): a location id, or DEFAULT_LOCATION = the default depot. */
  location: string;
  lines: ReceiptLineDraft[];
}

let seq = 0;
const newKey = () => `rc-new-${++seq}`;

export function receiptDraft(r: Receipt | null, seed: () => string = () => crypto.randomUUID()): ReceiptDraft {
  if (!r) return { seed: seed(), supplier: null, location: DEFAULT_LOCATION, lines: [] };
  return {
    seed: r.id,
    supplier: r.supplierId ? { value: r.supplierId, label: r.supplierName ?? '' } : null,
    location: r.locationId ?? DEFAULT_LOCATION,
    lines: r.lines.map((l) => ({
      key: `${r.id}-${l.position}`,
      item: l.itemId ? { value: l.itemId, label: l.description ?? '' } : null,
      qty: l.qty === null ? '' : qtyInput(l.qty),
      unitId: l.unitId,
      description: l.description,
      batchNumber: l.batchNumber,
      expiryDate: l.expiryDate,
      poLineId: l.poLineId,
      lineTotalCentimes: l.lineTotalCentimes,
      vatCentimes: l.vatCentimes,
      expiryText: dateText(l.expiryDate),
      lineTotalText: l.lineTotalCentimes === null ? '' : moneyInput(l.lineTotalCentimes),
      vatText: l.vatCentimes === null ? '' : moneyInput(l.vatCentimes),
    })),
  };
}

function linePricesInvalid(l: ReceiptLineDraft): boolean {
  if (l.poLineId !== null) return false;
  const totalRaw = (l.lineTotalText ?? '').trim();
  const vatRaw = (l.vatText ?? '').trim();
  if (totalRaw === '' && vatRaw === '') return false;
  const total = totalRaw === '' ? null : parseMoney(totalRaw);
  const vat = vatRaw === '' ? 0 : parseMoney(vatRaw);
  return total === null || total < 0 || vat === null || vat < 0 || vat > total;
}

export function validateReceipt(d: ReceiptDraft): Record<string, 'invalidNumber' | 'invalidAmount' | 'invalidDate' | 'noLines' | 'chooseProduct'> {
  const e: ReturnType<typeof validateReceipt> = {};
  if (d.lines.length === 0) e.lines = 'noLines';
  else if (d.lines.some((l) => !l.item)) e.lines = 'chooseProduct';
  else if (d.lines.some((l) => { const q = parseStockQty(l.qty); return q === null || q <= 0; })) e.lines = 'invalidNumber';
  else if (d.lines.some((l) => parseDateText(l.expiryText) === 'invalid')) e.lines = 'invalidDate';
  else if (d.lines.some(linePricesInvalid)) e.lines = 'invalidAmount';
  return e;
}

/** The line's expiry as the database takes it (validated before: an invalid text never gets here). */
function expiryOf(l: ReceiptLineDraft): string | null {
  const v = parseDateText(l.expiryText);
  return v === 'invalid' ? null : v;
}

/** receipts.draft lines: item and quantity in the item's unit (unit null = the base unit), never a price. */
export function newReceiptLines(lines: ReceiptLineDraft[]) {
  return lines.map((l) => ({ itemId: l.item!.value, unitId: l.unitId, qty: parseStockQty(l.qty)!, description: null, batchNumber: l.batchNumber?.trim() || null, expiryDate: expiryOf(l), poLineId: null }));
}

function resolvedPrices(l: ReceiptLineDraft): { lineTotalCentimes: number | null; vatCentimes: number | null } {
  if (l.poLineId === null && l.lineTotalText !== undefined) {
    const totalRaw = l.lineTotalText.trim();
    if (totalRaw !== '') {
      const total = parseMoney(totalRaw);
      const vatRaw = (l.vatText ?? '').trim();
      const vat = vatRaw === '' ? 0 : parseMoney(vatRaw);
      if (total !== null && vat !== null) return { lineTotalCentimes: total, vatCentimes: vat };
    }
    return { lineTotalCentimes: null, vatCentimes: null };
  }
  return l.lineTotalCentimes === null || l.vatCentimes === null
    ? { lineTotalCentimes: null, vatCentimes: null }
    : { lineTotalCentimes: l.lineTotalCentimes, vatCentimes: l.vatCentimes };
}

/** receipts.update lines: every line as typed, with standalone prices converted (or PO prices kept as they are). */
export function updateReceiptLines(lines: ReceiptLineDraft[]) {
  return lines.map((l) => {
    const prices = resolvedPrices(l);
    return {
      itemId: l.item!.value,
      unitId: l.unitId,
      qty: parseStockQty(l.qty)!,
      description: l.description,
      batchNumber: l.batchNumber?.trim() || null,
      expiryDate: expiryOf(l),
      poLineId: l.poLineId,
      lineTotalCentimes: prices.lineTotalCentimes,
      vatCentimes: prices.vatCentimes,
    };
  });
}

// Keep the identity of the draft and its unfinished initialization together.
interface Creation {
  event: StockEvent;
  content?: string;
  id?: string;
  update?: { content: string; event: StockEvent };
}
const createEvents = new Map<string, Creation>();
function creation(seed: string): Creation {
  let state = createEvents.get(seed);
  if (!state) createEvents.set(seed, (state = { event: new StockEvent() }));
  return state;
}
/** One receipts.draft event per new form (its seed): the database answers the same receipt for the same id. */
export function receiptCreateEvent(seed: string): StockEvent {
  return creation(seed).event;
}

export async function saveReceipt(client: ApiClient, d: ReceiptDraft, rec: Receipt | null): Promise<string> {
  if (!rec) {
    const priced = d.lines.some((l) => resolvedPrices(l).lineTotalCentimes !== null);
    const customLocation = d.location !== DEFAULT_LOCATION;
    // The basic draft cannot carry either field. Check before creating a partial receipt.
    if ((priced || customLocation) && !(await client.callOp(mePermissions, {})).includes('purchases.manage')) {
      throw new ApiFailure(403, 'forbidden_role');
    }
    const state = creation(d.seed);
    const draft = { supplierId: d.supplier?.value ?? null, purchaseOrderId: null, photoPath: null, lines: newReceiptLines(d.lines) };
    const content = JSON.stringify(draft);
    state.content ??= content;
    const changed = state.content !== content;
    if (!state.id) {
      try {
        // The create key resolves the same document even if the first response was lost.
        state.id = (await client.callOp(receiptsDraft, { clientEventId: state.event.current, ...draft })).id;
      } catch (e) {
        state.event.afterFailure(stockRefusal(e));
        throw e;
      }
    }
    const id = state.id;
    if (changed || priced || customLocation || state.update) {
      const lines = updateReceiptLines(d.lines);
      const header = {
        supplierId: draft.supplierId,
        locationId: customLocation ? d.location : null,
      };
      const payload = { receiptId: id, header, lines };
      const updateKey = JSON.stringify(payload);
      if (state.update?.content !== updateKey) state.update = { content: updateKey, event: new StockEvent() };
      try {
        await client.callOp(receiptsUpdate, { clientEventId: state.update.event.current, ...payload });
      } catch (e) {
        state.update.event.afterFailure(stockRefusal(e));
        throw e;
      }
    }
    if (createEvents.get(d.seed) === state) createEvents.delete(d.seed);
    return id;
  }
  if (rec.purchaseOrderId && (d.supplier?.value ?? null) !== rec.supplierId) throw new ApiFailure(409, 'partner_mismatch');
  const lines = updateReceiptLines(d.lines);
  const headerFrom = (base: Receipt) => ({
    ...((d.supplier?.value ?? null) !== base.supplierId ? { supplierId: d.supplier?.value ?? null } : {}),
    // N6: the store the goods go to (DEFAULT_LOCATION = active default warehouse on the server)
    ...(d.location !== (base.locationId ?? DEFAULT_LOCATION) ? { locationId: d.location === DEFAULT_LOCATION ? null : d.location } : {}),
  });
  try {
    await saveDraft(rec, async () => found(await client.callOp(receiptsGet, { receiptId: rec.id, withRevision: true })),
      (base) => ({ receiptId: rec.id, header: headerFrom(base), lines }), (input) => client.callOp(receiptsUpdate, input));
  } catch (e) {
    // another product on a line of the order: said with its line and the product ordered, not "déjà enregistré ?"
    throw (stockCode(e) === 'invalid_event' ? notOrderedRefusal(rec, d.lines) : null) ?? e;
  }
  return rec.id;
}

// ---- Annuler (reason required, PIN) ------------------------------------------------------------------

export function CancelReceiptDialog({ rec, onClose }: { rec: Receipt; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const toast = useToast();
  const fid = useId();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  async function submit() {
    if (!reason.trim()) return setMessage(label(p('cancel.reasonRequired')));
    if (busy) return;
    setBusy(true);
    setMessage(null);
    try {
      await withStockEvent(`receipt-cancel:${rec.id}:${reason.trim()}`, (clientEventId) => client.callOp(receiptsCancel, { clientEventId, receiptId: rec.id, reason: reason.trim() }));
      await queryClient.invalidateQueries();
      toast.success(label(p('cancel.done')));
      onClose();
    } catch (e) {
      setMessage(refusalText(e));
      const c = stockCode(e);
      if (c === 'already_decided' || c === 'invalid_event') await queryClient.invalidateQueries();
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      title={label(p('cancel.title'))}
      onClose={onClose}
      buttons={[
        { label: label(p('cancel.confirm')), destructive: true, disabled: busy, onClick: () => void submit() },
        { label: label(p('cancel.back')), onClick: onClose },
      ]}
    >
      <p className="o-dialog__text">{label(rec.status === 'posted' ? k('cancel.bodyPosted') : k('cancel.bodyDraft'))}</p>
      <div className="o-field">
        <label className="o-field__label" htmlFor={fid}>
          {label(p('cancel.reason'))}
        </label>
        <div className="o-field__value">
          <textarea id={fid} className="o-field__input" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
        </div>
      </div>
      {message && (
        <p className="o-inv-refusal" role="alert">
          {message}
        </p>
      )}
    </Dialog>
  );
}

// ---- buttons ----------------------------------------------------------------------------------------

const ra = (id: string, extra: Partial<FormAction<Receipt>> = {}): FormAction<Receipt> => ({ id, labelKey: p(`actions.${id}`), ...extra });
const STOCK_ERRORS = {
  insufficient_stock: 'inventaire:errors.insufficient_stock',
  document_linked: 'inventaire:errors.document_linked',
  empty_document: 'inventaire:errors.empty_document',
  invalid_event: 'inventaire:errors.invalid_event',
  no_default_location: 'inventaire:errors.no_default_location',
  price_required: 'inventaire:errors.price_required',
  over_receipt_unconfirmed: 'inventaire:errors.over_receipt_unconfirmed',
} as const satisfies FormAction<Receipt>['errorKeys'];

/** receipts.post of the sheet; `yes` = the person's yes to an over-receipt (0732 confirmOver). One event per receipt. */
const postReceipt = (c: ApiClient, r: Receipt, yes: boolean) =>
  checkedReceiptPost(c, r.id, (confirmOver) => withStockEvent(`receipt-post:${r.id}`, (clientEventId) => c.callOp(receiptsPost, { clientEventId, receiptId: r.id, confirmOver, ...expectedOf(r) })), yes);

/** 0732 (GA-03): "Recevoir quand même", the over-receipt question's second button: the same Valider with the yes. */
export const validateOverAction: FormAction<Receipt> = {
  id: 'validateOver',
  labelKey: 'inventaire:receiptLots.overConfirm' as LabelKey,
  needs: ['purchases.post'],
  reloadOnDecided: true,
  doneKey: k('posted'),
  errorKeys: STOCK_ERRORS,
  errorText: receiptRefusalText,
  run: (c, r) => postReceipt(c, r, true),
};

export const validateReceiptAction = ra('validate', {
  primary: true,
  needs: ['purchases.post'],
  reloadOnDecided: true,
  doneKey: k('posted'),
  errorKeys: STOCK_ERRORS,
  // W2-C: which line lacks its lot (or the supplier is missing) is said before anything is sent
  errorText: receiptRefusalText,
  // STK-02: an already expired lot is asked first
  ...expiredLotConfirm<Receipt>(),
  // 0732 (GA-03): a line beyond its order is asked (Corriger / Recevoir quand même), never sent silently
  errorDialogs: { over_receipt_unconfirmed: overReceiptDialog(validateOverAction) },
  run: (c, r) => postReceipt(c, r, false),
});
const cancelAction = ra('cancel', { destructive: true, needs: ['purchases.post'], dialog: CancelReceiptDialog });
// L3: a posted receipt sends goods back to its supplier (supplier_returns.create, purchases.post, no PIN).
const returnToSupplierAction: FormAction<Receipt> = {
  id: 'returnToSupplier',
  labelKey: 'inventaire:supplierReturns.actions.fromReceipt' as LabelKey,
  needs: ['purchases.post'],
  dialog: (props) => <ReceiptReturnDialog {...props} />,
};
const printAction = ra('print', { dialog: (props) => <StockPrint {...props} reference={receiptNumber(props.rec)} labels={false} /> });
const labelsAction = ra('printLabels', { dialog: (props) => <StockPrint {...props} reference={receiptNumber(props.rec)} labels /> });

/** Buttons by state (I-11): Brouillon = Valider · Annuler; Fait = Annuler (Odoo: Retourner, mirrored here); Annulé = none. */
export function receiptActions(r: Receipt | null): FormAction<Receipt>[] {
  if (!r) return [];
  if (r.status === 'draft') return [r.allocationReleased ? allocationAction(r) : receiptPostAction(r, validateReceiptAction), cancelAction];
  if (r.status === 'posted') return [returnToSupplierAction, cancelAction];
  return [];
}

export function receiptSmartButtons(r: Receipt): SmartButton[] {
  return [
    ...(r.number !== null ? [{ id: 'detailed', labelKey: p('smart.detailed'), count: null, icon: 'document' as const,
      to: `/a/inventaire/historique?receipt=${r.id}` }] : []),
    ...(r.purchaseOrderId ? [{ id: 'po', labelKey: k('smart.po'), count: null, icon: 'sales' as const, fit: true, to: `/a/achats/bons/${r.purchaseOrderId}` }] : []),
  ];
}

type RF = FieldDef<ReceiptDraft, Receipt>;

/** Review S4: Montant TTC / TVA left out without costs.view (the server does not send them). */
export function useAmountColumnsHidden(): readonly string[] {
  return usePermissions().has('costs.view') ? [] : ['total', 'vat'];
}

/** W2-C: the Lot / Péremption columns, shown by default once a line's item is lot-tracked. */
export function useLotColumns(lines: readonly { item: Option | null }[]): readonly string[] {
  const tracked = useTrackedItems();
  return lines.some((l) => l.item && tracked.has(l.item.value)) ? ['batch', 'expiry'] : [];
}
/** An item chosen that follows no lots: its lot cells stay empty (an empty line can still be typed). */
function useNoLots(l: { item: Option | null; batchNumber: string | null }): boolean {
  const tracked = useTrackedItems();
  return l.item !== null && !tracked.has(l.item.value) && !l.batchNumber;
}
const ro = () => true;

export const newReceiptLine = (): ReceiptLineDraft => ({ key: newKey(), item: null, qty: '', unitId: null, description: null, batchNumber: null, expiryDate: null, poLineId: null, lineTotalCentimes: null, vatCentimes: null, expiryText: '', lineTotalText: '', vatText: '' });

/**
 * A scan on a receipt's lines (views/scan/lines.ts): the item's line in the code's unit + 1, its base-unit line +
 * factor, else a new base-unit line (as "Ajouter un produit" + the item). A lot-tracked item: its lot is typed on the
 * line as before (the Lot column shows itself; Valider still asks for it).
 */
export function useReceiptScan() {
  const tracked = useTrackedItems();
  return (lines: ReceiptLineDraft[], hit: ScanHit, qty: number) => {
    const r = scanIntoUnitLines(lines, hit, qty, newReceiptLine);
    const unit = unitLabel(r.unitId !== null && r.unitId === hit.unitId ? hit.unitCode : hit.baseUnitCode, r.total);
    const words = { ns: 'inventaire' as const, item: iso(hit.itemName), amount: iso(`${qtyText(r.total)} ${unit}`) };
    // review S2-3: the lot of the line that took the scan is named; a lot-tracked item without one is asked for it
    if (r.line.batchNumber) return { lines: r.lines, text: i18n.t('scan.linesAddedLotNamed', { ...words, lot: iso(r.line.batchNumber) }) };
    return { lines: r.lines, text: i18n.t(tracked.has(hit.itemId) ? 'scan.linesAddedLot' : 'scan.linesAdded', words) };
  };
}

export const RECEPTION_FORM: FormDef<Receipt, ReceiptDraft, ReceiptLineDraft> = {
  key: 'inventaire.receipt.form',
  editNeeds: (r) => (r ? ['purchases.manage'] : RECEIPT_DRAFT_NEEDS),
  useRecord(rid) {
    const q = useOp(receiptsGet, { receiptId: rid ?? NO_ID, withRevision: true }, { enabled: rid !== null });
    return { data: q.data, isPending: q.isPending, error: q.error, refetch: () => void q.refetch() };
  },
  recordId: (r) => r.id,
  chatter: (r) => ({ recordType: 'receipt', recordId: r.id }),
  titleStar: true,
  title: (r) => (r ? receiptNumber(r) : null),
  toDraft: (r) => receiptDraft(r),
  validate: (d) => validateReceipt(d),
  save: saveReceipt,
  saveErrorKeys: { forbidden_role: k('draftRefused'), already_decided: 'inventaire:errors.already_decided', invalid_event: 'inventaire:errors.invalid_event' },
  saveErrorText: receiptRefusalText,
  canEdit: (r) => r === null || r.status === 'draft',
  status: (r) => r?.status ?? 'draft',
  steps: [
    { id: 'draft', labelKey: p('status.draft') },
    { id: 'posted', labelKey: p('receptionStatus.done') },
  ],
  extraSteps: [{ id: 'cancelled', labelKey: p('receptionStatus.cancelled') }],
  banner: (r) =>
    r.lines.some((l) => l.overQtyBase !== null && Number(l.overQtyBase) > 0)
      ? { tone: 'warning', labelKey: k('banner.over') }
      : r.needsCheck
        ? { tone: 'warning', labelKey: k('banner.needsCheck') }
        : null,
  smartButtons: receiptSmartButtons,
  notice: ({ rec }) => <><ValuationNotice rec={rec} /><AllocationNotice rec={rec} /></>,
  actions: (r) => receiptActions(r),
  gear: (r) => (r ? [
    ...(r.status === 'posted' ? [printAction, labelsAction] : []),
    ...pickingGear(r),
  ] : []),
  left: [
    {
      id: 'supplier',
      labelKey: k('fields.supplier'),
      widget: 'many2one',
      opens: 'supplier',
      source: suppliers,
      readOnly: (r) => !!r?.purchaseOrderId,
      get: (d) => d.supplier,
      set: (d, v) => ({ ...d, supplier: (v as Option | null) ?? null }),
    } satisfies RF,
    { id: 'type', labelKey: p('fields.type'), widget: 'char', get: () => i18n.t('menu.receptions', { ns: 'inventaire' }), readOnly: ro } satisfies RF,
    {
      id: 'location',
      labelKey: k('fields.location'),
      widget: 'selection',
      get: (d, r) => (r === null || r.status === 'draft' ? d.location : (r.locationId ?? DEFAULT_LOCATION)),
      set: (d, v) => ({ ...d, location: typeof v === 'string' && v ? v : DEFAULT_LOCATION }),
      // the default depot is listed once (under its own id) as soon as the receipt exists; DEFAULT_LOCATION only stands for a new one
      useOptions: (d) => useReceiptLocationOptions(d.location),
      // editable on new and draft receipts (defaults to the active default warehouse); posted/cancelled are read-only
      readOnly: (r) => r !== null && r.status !== 'draft',
    } satisfies RF,
  ],
  right: [
    { id: 'date', labelKey: p('fields.scheduled'), widget: 'date', get: (_d, r) => r?.receiptDate ?? null, readOnly: ro, hidden: (r) => r === null || r.status === 'posted' } satisfies RF,
    { id: 'doneDate', labelKey: p('fields.effective'), widget: 'date', get: (_d, r) => r?.receiptDate ?? null, readOnly: ro, hidden: (r) => r === null || r.status !== 'posted' } satisfies RF,
    { id: 'supplierRef', labelKey: k('columns.supplierRef'), widget: 'char', get: (_d, r) => r?.supplierRef ?? null, readOnly: ro, hidden: (r) => !r?.supplierRef } satisfies RF,
    { id: 'origin', labelKey: p('columns.origin'), widget: 'char', get: () => null, stub: true } satisfies RF,
  ],
  tabs: [
    { id: 'operations', labelKey: p('tabs.operations') },
    { id: 'info', labelKey: p('tabs.info'), stub: true },
    { id: 'note', labelKey: p('tabs.note'), stub: true },
  ],
  lines: {
    get: (d) => d.lines,
    set: (d, lines) => ({ ...d, lines }),
    key: (l) => l.key,
    newLine: newReceiptLine,
    stubLinks: [],
    // camera scan (Ali 2026-12-03): + 1 (or + the packaging's factor) on the item's line, else a new line in its base unit
    scan: { titleKey: 'inventaire:scan.receiptTitle', useApply: useReceiptScan },
    // W2-C: Lot and Péremption come on their own as soon as a line's item is lot-tracked
    useAutoShow: useLotColumns,
    // review S4 (lead decision): the line amounts are read with costs.view only (receipts.get sends null otherwise)
    useHiddenColumns: useAmountColumnsHidden,
    columns: [
      {
        id: 'product',
        labelKey: p('lines.product'),
        widget: 'many2one',
        wrap: true,
        source: itemSource,
        get: (l) => l.item,
        // a new item: its base unit (unitId null = base unit for receipts.draft / update)
        set: (l, v) => ({ ...l, item: (v as Option | null) ?? null, unitId: (v as Option | null)?.value === l.item?.value ? l.unitId : null }),
        useDisplay: (l) => useItemName(l.item?.value ?? null) || l.item?.label || '',
      },
      { id: 'qty', labelKey: p('lines.qty'), widget: 'number', width: 120, get: (l) => l.qty, set: (l, v) => ({ ...l, qty: String(v) }) },
      // Standalone receipt lines (no PO line) carry a valuation amount so Valider can post stock without price_required.
      { id: 'total', labelKey: p('lines.total'), widget: 'money', width: 130, get: (l) => l.lineTotalText ?? (l.lineTotalCentimes === null ? '' : moneyInput(l.lineTotalCentimes)), set: (l, v) => ({ ...l, lineTotalText: String(v) }), readOnlyFor: (l) => l.poLineId !== null },
      { id: 'vat', labelKey: p('lines.vat'), widget: 'money', width: 110, optional: 'hide', get: (l) => l.vatText ?? (l.vatCentimes === null ? '' : moneyInput(l.vatCentimes)), set: (l, v) => ({ ...l, vatText: String(v) }), readOnlyFor: (l) => l.poLineId !== null },
      // N6 / W2-C: a lot-tracked item needs its lot (and, when it has one, its expiry): shown as soon as such a line is
      // there, read-only on an item that follows no lots (the database refuses a lot there)
      { id: 'batch', labelKey: p('lines.batch'), widget: 'char', width: 130, optional: 'hide', get: (l) => l.batchNumber ?? '', set: (l, v) => ({ ...l, batchNumber: String(v) === '' ? null : String(v) }), useReadOnly: useNoLots },
      { id: 'expiry', labelKey: p('lines.expiry'), widget: 'char', width: 130, optional: 'hide', get: (l) => l.expiryText, set: (l, v) => ({ ...l, expiryText: String(v) }), useReadOnly: useNoLots },
      // read only: the unit of the line (the item's base unit for a new line)
      { id: 'unit', labelKey: p('lines.unit'), widget: 'many2one', width: 110, get: (l) => (l.unitId ? { value: l.unitId, label: '' } : null), useDisplay: (l) => useUnitCode(l.unitId) },
    ],
  },
};
