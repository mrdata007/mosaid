// Inventaire › Retours fournisseurs (L3, docs/specs/2026-11-25/L3-stock.md part B; supplier_returns.*, database 0592).
// A return is born on a POSTED receipt: "Retourner au fournisseur" on the receipt, or Nouveau on this list (pick the
// receipt first). The dialog lists the receipt's item lines with Reçu / Déjà retourné / Maximum (the server's
// supplier_returns.remaining: posted returns and confirmed credit notes), the lot (the receipt line's by default; a
// lot-tracked item may take another lot, the FEFO suggestion first) and the quantity; "Créer le retour" =
// supplier_returns.create (one clientEventId per dialog), then the draft opens.
// Draft: lines edited in place (supplier_returns.update), Valider = supplier_returns.post (purchases.post, NO PIN:
// the same right as posting a receipt), Annuler = supplier_returns.cancel (a reason; a posted return goes back into
// stock, refused once a confirmed credit note is linked). Refusals in plain words (over_returned,
// insufficient_stock: pick another lot, document_linked).
import { showStubs } from '../../views/replica';
import { locationLabel } from './location-label';
import {
  batchesSuggest,
  locationsList,
  receiptsList,
  supplierReturnsCancel,
  supplierReturnsCreate,
  supplierReturnsGet,
  supplierReturnsList,
  supplierReturnsPost,
  supplierReturnsRemaining,
  supplierReturnsUpdate,
  type OpOutput,
} from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import type { ApiClient } from '../../api/client';
import { useApiClient, useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { useLabel } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { dateText, parseQty, qtyInput } from '../../views/form/parse';
import type { FieldDef, FormAction, FormDef, Option, SmartButton } from '../../views/form/types';
import { defineList } from '../../views/list/types';
import { useToast } from '../../views/states/states';
import type { LabelKey } from '../registry';
import { StockEvent, stockRefusal, withStockEvent } from './events';
import { PICKING_STATE, refusalText, type Receipt } from './receptions';
import { unitLabel } from '../../i18n/seed-label';

const k = (s: string) => `inventaire:supplierReturns.${s}` as LabelKey;

/** A supplier return comes back on a reception voucher, not on a delivery note. */
const supplierReturnText = (e: unknown) => (stockRefusal(e) === 'over_returned' ? i18n.t('errors.over_returned_receipt', { ns: 'inventaire' }) : refusalText(e));
const p = (s: string) => `inventaire:picking.${s}` as LabelKey;
const NO_ID = '00000000-0000-4000-8000-000000000000';

type ReturnRow = OpOutput<typeof supplierReturnsList>['rows'][number];
type Remaining = NonNullable<OpOutput<typeof supplierReturnsRemaining>>[number];
export type SupplierReturn = NonNullable<OpOutput<typeof supplierReturnsGet>> & { remaining: Remaining[] | null };

export const supplierReturnNumber = (r: { displayNumber: string | null }) => r.displayNumber ?? i18n.t('picking.status.draft', { ns: 'inventaire' });

// ---- pure rules (unit-tested) -------------------------------------------------------------------------

export interface SrLineDraft {
  receiptLineId: string;
  itemName: string;
  itemId: string;
  unitCode: string;
  tracksBatches: boolean;
  /** The receipt line's own lot (the default). */
  receiptBatchId: string | null;
  receiptBatchNumber: string | null;
  received: string;
  returned: string;
  /** received - returned (posted returns and credit notes), as the server says; '' on a posted / cancelled return (not shown). */
  max: string;
  qty: string;
  batchId: string | null;
}

/** One draft line per item line of the receipt, with what this return already takes on it. */
export function srLines(remaining: readonly Remaining[], own: readonly { receiptLineId: string; qtyBase: string; batchId: string | null }[] = []): SrLineDraft[] {
  return remaining.map((r) => {
    const mine = own.find((o) => o.receiptLineId === r.receiptLineId);
    return {
      receiptLineId: r.receiptLineId,
      itemName: r.itemName,
      itemId: r.itemId,
      unitCode: r.unitCode,
      tracksBatches: r.tracksBatches,
      receiptBatchId: r.batchId,
      receiptBatchNumber: r.batchNumber,
      received: r.receivedQtyBase,
      returned: r.returnedQtyBase,
      max: r.remainingQtyBase,
      qty: mine ? qtyInput(mine.qtyBase) : '',
      batchId: mine ? mine.batchId : r.batchId,
    };
  });
}

/** Typed lines -> the op's lines (empty / 0 = not returned), or why they cannot go. Quantities compared in thousandths. */
export function srLinesInput(lines: readonly SrLineDraft[]): { lines: { receiptLineId: string; qtyBase: number; batchId?: string | null }[] } | { error: 'noLines' | 'badQty' | 'overMax' } {
  const out: { receiptLineId: string; qtyBase: number; batchId?: string | null }[] = [];
  for (const l of lines) {
    if (l.qty.trim() === '') continue;
    const q = parseQty(l.qty);
    if (q === null || q < 0 || Math.round(q * 1000) / 1000 !== q) return { error: 'badQty' };
    if (q === 0) continue;
    if (Math.round(q * 1000) > Math.round(Number(l.max) * 1000)) return { error: 'overMax' };
    out.push({ receiptLineId: l.receiptLineId, qtyBase: q, ...(l.batchId !== l.receiptBatchId ? { batchId: l.batchId } : {}) });
  }
  return out.length ? { lines: out } : { error: 'noLines' };
}

/** The Lot column is drawn when a line follows lots, or came in with one (an item that stopped following them). */
export const hasLot = (l: Pick<SrLineDraft, 'tracksBatches' | 'receiptBatchId'>) => l.tracksBatches || l.receiptBatchId !== null;

// ---- list ------------------------------------------------------------------------------------------------

export const RETOURS_FOURNISSEURS_LIST = defineList({
  op: supplierReturnsList,
  key: 'inventaire.retours-fournisseurs.list',
  phoneOrder: ['supplier', 'reference', 'date', 'status', 'receipt', 'location'],
  phoneCompact: true,
  rowId: (r: ReturnRow) => r.id,
  columns: [
    { id: 'reference', labelKey: k('columns.number'), widget: 'text', value: supplierReturnNumber, sort: 'number', strong: true, width: 140 },
    { id: 'supplier', labelKey: k('columns.supplier'), widget: 'text', value: (r) => r.supplierName, sort: 'supplier', grow: true },
    { id: 'receipt', labelKey: k('columns.receipt'), widget: 'text', value: (r) => r.receiptDisplayNumber, width: 140 },
    { id: 'location', labelKey: k('columns.location'), widget: 'text', value: (r) => locationLabel(r.locationName), width: 150, optional: 'show' },
    { id: 'date', labelKey: k('columns.date'), widget: 'date', value: (r) => r.returnDate, sort: 'date', width: 120 },
    { id: 'status', labelKey: k('columns.status'), widget: 'badge', value: (r) => r.status, badge: (r) => PICKING_STATE[r.status] ?? null, sort: 'status', width: showStubs() ? 100 : 130 },
  ],
  search: {
    filters: [
      { id: 'draft', labelKey: 'inventaire:filterSets.returnDraft', group: 1 },
      { id: 'posted', labelKey: 'inventaire:filterSets.returnDone', group: 1 },
      { id: 'cancelled', labelKey: 'inventaire:filterSets.returnCancelled', group: 1 },
    ],
    groupBys: [
      { id: 'supplier', labelKey: k('columns.supplier') },
      { id: 'status', labelKey: k('columns.status') },
    ],
    searchFields: [
      { id: 'supplier', labelKey: k('search.supplier') },
      { id: 'number', labelKey: k('search.number') },
      { id: 'receipt', labelKey: k('search.receipt') },
    ],
    defaultFilters: [],
    maxGroupBys: 1,
  },
  sortFields: ['date', 'number', 'supplier', 'status'],
  defaultSort: { field: 'date', dir: 'desc' },
  pageSize: 80,
  selectionActions: [],
  actionMenu: [],
  createStub: false,
  createNeeds: ['purchases.post'],
  createDialog: NewSupplierReturnDialog,
  createLabel: 'inventaire:chooseReceipt',
  emptyActions: true,
  emptyHelp: { titleKey: 'inventaire:listEmpty.supplierReturnsTitle', bodyKeys: ['inventaire:listEmpty.supplierReturnsHelp'] },
  groupLabel: (by, key, label) => (by === 'status' && key && PICKING_STATE[key] ? i18n.t(PICKING_STATE[key].labelKey.replace('inventaire:', '') as 'picking.status.draft', { ns: 'inventaire' }) : label),
});

/** Customer returns keep being born on a delivery note: the Retours list says so (no Nouveau there). */
export function CustomerReturnsHint() {
  const label = useLabel();
  return (
    <p className="o-form-banner o-returns-hint" data-tone="info" role="note">
      {label(k('customerHint'))} <Link to="/a/inventaire/livraisons?f=posted">{label('inventaire:postedDeliveries')}</Link>
    </p>
  );
}

// ---- the dialog: pick a receipt (Nouveau), then its lines ------------------------------------------------

/** Nouveau: the posted receipts, then the same dialog as "Retourner au fournisseur". */
function NewSupplierReturnDialog({ onClose }: { onClose: () => void }) {
  const label = useLabel();
  const fid = useId();
  const [receiptId, setReceiptId] = useState('');
  const q = useOp(receiptsList, { filters: ['posted'], groupBy: null, search: null, sort: { field: 'date', dir: 'desc' }, offset: 0, limit: 80, groupKey: null, purchaseOrderId: null });
  if (receiptId) return <SupplierReturnDialog receiptId={receiptId} defaultLocationId={null} onClose={onClose} />;
  return (
    <Dialog title={label(k('title'))} onClose={onClose} buttons={[{ label: label(k('cancel.back')), onClick: onClose }]}>
      <p className="o-dialog__text">{label(k('pickReceipt'))}</p>
      <div className="o-field">
        <label className="o-field__label" htmlFor={`${fid}-receipt`}>{label(k('fields.receipt'))}</label>
        <div className="o-field__value">
          <select id={`${fid}-receipt`} className="o-field__input" value={receiptId} onChange={(e) => setReceiptId(e.target.value)}>
            <option value="" />
            {(q.data?.rows ?? []).map((r) => (
              <option key={r.id} value={r.id}>
                {[r.displayNumber, r.supplierName, r.receiptDate ? dateText(r.receiptDate) : null].filter(Boolean).join(' · ')}
              </option>
            ))}
          </select>
        </div>
      </div>
    </Dialog>
  );
}

/** "Retourner au fournisseur" on a posted receipt. */
export function ReceiptReturnDialog({ rec, onClose }: { rec: Receipt; onClose: () => void }) {
  return <SupplierReturnDialog receiptId={rec.id} defaultLocationId={rec.locationId} onClose={onClose} />;
}

const createEvents = new Map<string, StockEvent>();
function srCreateEvent(seed: string): StockEvent {
  let e = createEvents.get(seed);
  if (!e) createEvents.set(seed, (e = new StockEvent()));
  return e;
}

/** Active places goods may leave from (never a site store: refused by the server). */
function useReturnLocations(): Option[] {
  const q = useOp(locationsList, {});
  return (q.data ?? []).filter((l) => l.active && l.kind !== 'site').map((l) => ({ value: l.id, label: locationLabel(l.name, l.isDefault) }));
}

function SupplierReturnDialog({ receiptId, defaultLocationId, onClose }: { receiptId: string; defaultLocationId: string | null; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const fid = useId();
  const remaining = useOp(supplierReturnsRemaining, { receiptId });
  const locations = useReturnLocations();
  const [seed] = useState(() => crypto.randomUUID());
  const [typed, setTyped] = useState<Record<string, { qty: string; batchId: string | null }>>({});
  const [locationId, setLocationId] = useState<string | null>(defaultLocationId);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const lines = srLines(remaining.data ?? []).map((l) => ({ ...l, ...typed[l.receiptLineId] }));

  async function submit() {
    if (busy) return;
    const input = srLinesInput(lines);
    if ('error' in input) return setMessage(label(input.error === 'badQty' ? k('noLines') : k(input.error)));
    setBusy(true);
    setMessage(null);
    const event = srCreateEvent(seed);
    try {
      const { returnId } = await client.callOp(supplierReturnsCreate, { clientEventId: event.current, receiptId, locationId, lines: input.lines, note: note.trim() === '' ? null : note.trim() });
      createEvents.delete(seed);
      await queryClient.invalidateQueries();
      onClose();
      navigate(`/a/inventaire/retours-fournisseurs/${returnId}`);
    } catch (e) {
      event.afterFailure(stockRefusal(e));
      setMessage(supplierReturnText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={label(k('actions.fromReceipt'))}
      onClose={onClose}
      buttons={[
        { label: label('inventaire:returns.dialog.save' as LabelKey), primary: true, disabled: busy || remaining.isPending, onClick: () => void submit() },
        { label: label(k('cancel.back')), onClick: onClose },
      ]}
    >
      <div className="o-br-head">
        <div className="o-field">
          <label className="o-field__label" htmlFor={`${fid}-loc`}>{label(k('fields.location'))}</label>
          <div className="o-field__value">
            <select id={`${fid}-loc`} className="o-field__input" value={locationId ?? ''} onChange={(e) => setLocationId(e.target.value || null)}>
              {locations.map((o) => (
                <option key={o.value} value={o.value}>{o.label}</option>
              ))}
            </select>
          </div>
        </div>
      </div>
      <div className="o-br-lines mo-tfit">
        <SrLinesTable
          lines={lines}
          locationId={locationId ?? defaultLocationId}
          editable
          onChange={(id, x) => setTyped((all) => ({ ...all, [id]: { qty: all[id]?.qty ?? '', batchId: all[id]?.batchId ?? lines.find((l) => l.receiptLineId === id)?.batchId ?? null, ...x } }))}
        />
      </div>
      <div className="o-field">
        <label className="o-field__label" htmlFor={`${fid}-note`}>{label(k('fields.note'))}</label>
        <div className="o-field__value">
          <textarea id={`${fid}-note`} className="o-field__input" value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
        </div>
      </div>
      {message && <p className="o-inv-refusal" role="alert">{message}</p>}
    </Dialog>
  );
}

/** The lot choices of one line: its receipt lot, then the FEFO suggestion at the place for the quantity typed. */
function useLotOptions(l: SrLineDraft, locationId: string | null): Option[] {
  const qty = parseQty(l.qty);
  const on = l.tracksBatches && locationId !== null && qty !== null && qty > 0;
  const q = useOp(batchesSuggest, { itemId: l.itemId, locationId: locationId ?? NO_ID, qtyBase: on && qty ? qty : 1 }, { enabled: on });
  const out: Option[] = [];
  if (l.receiptBatchId) out.push({ value: l.receiptBatchId, label: `${l.receiptBatchNumber ?? ''} · ${i18n.t('supplierReturns.receiptLot', { ns: 'inventaire' })}` });
  for (const [i, b] of (q.data ?? []).entries()) {
    if (b.batchId === l.receiptBatchId) continue;
    out.push({ value: b.batchId, label: [b.batchNumber, b.expiryDate ? dateText(b.expiryDate) : null, qtyInput(b.qtyBase), i === 0 ? i18n.t('supplierReturns.suggested', { ns: 'inventaire' }) : null].filter(Boolean).join(' · ') });
  }
  if (l.batchId && !out.some((o) => o.value === l.batchId)) out.push({ value: l.batchId, label: l.batchId.slice(0, 8) });
  return out;
}

function SrLinesTable({ lines, locationId, editable, onChange }: { lines: SrLineDraft[]; locationId: string | null; editable: boolean; onChange: (receiptLineId: string, x: Partial<Pick<SrLineDraft, 'qty' | 'batchId'>>) => void }) {
  const label = useLabel();
  const lots = lines.some(hasLot);
  return (
    <table className="o-list o-lines__table o-sr-lines mo-tstack" role="table">
      <thead role="rowgroup">
        <tr role="row">
          <th role="columnheader">{label(k('lines.product'))}</th>
          {lots && <th role="columnheader">{label(k('lines.lot'))}</th>}
          <th role="columnheader" data-num>{label(k('lines.received'))}</th>
          <th role="columnheader" data-num>{label(k('lines.returned'))}</th>
          <th role="columnheader" data-num>{label(k('lines.max'))}</th>
          <th role="columnheader" data-num>{label(k('lines.qty'))}</th>
          <th role="columnheader">{label(k('lines.unit'))}</th>
        </tr>
      </thead>
      <tbody role="rowgroup">
        {lines.map((l, i) => (
          <SrLineRow key={l.receiptLineId} line={l} row={i + 1} locationId={locationId} withLot={lots} editable={editable} onChange={(x) => onChange(l.receiptLineId, x)} />
        ))}
      </tbody>
    </table>
  );
}

function SrLineRow({ line, row, locationId, withLot, editable, onChange }: { line: SrLineDraft; row: number; locationId: string | null; withLot: boolean; editable: boolean; onChange: (x: Partial<Pick<SrLineDraft, 'qty' | 'batchId'>>) => void }) {
  const label = useLabel();
  const lots = useLotOptions(line, locationId);
  return (
    <tr role="row" className="o-lines__row">
      <td role="cell" data-wrap="">{line.itemName}</td>
      {withLot && <td role="cell" data-label={label(k('lines.lot'))}>
        {line.tracksBatches && editable ? (
          <select className="o-field__input" aria-label={`${label(k('lines.lot'))} ${row}`} value={line.batchId ?? ''} onChange={(e) => onChange({ batchId: e.target.value || null })}>
            {lots.map((o) => (
              <option key={o.value} value={o.value}>{o.label}</option>
            ))}
          </select>
        ) : (
          (lots.find((o) => o.value === line.batchId)?.label ?? line.receiptBatchNumber ?? '')
        )}
      </td>}
      <td role="cell" data-num data-label={label(k('lines.received'))}>{qtyInput(line.received)}</td>
      <td role="cell" data-num data-label={label(k('lines.returned'))}>{qtyInput(line.returned)}</td>
      <td role="cell" data-num data-label={label(k('lines.max'))}>{qtyInput(line.max)}</td>
      <td role="cell" data-num data-label={label(k('lines.qty'))}>
        {editable ? (
          <input className="o-field__input" inputMode="decimal" aria-label={`${label(k('lines.qty'))} ${row}`} value={line.qty} onChange={(e) => onChange({ qty: e.target.value })} />
        ) : (
          line.qty
        )}
      </td>
      <td role="cell" data-label={label(k('lines.unit'))}>{unitLabel(line.unitCode)}</td>
    </tr>
  );
}

// ---- the form ----------------------------------------------------------------------------------------------

export interface SrDraft {
  locationId: string;
  note: string;
  lines: SrLineDraft[];
}

export function srDraft(r: SupplierReturn | null): SrDraft {
  if (!r) return { locationId: '', note: '', lines: [] };
  const own = r.lines.map((l) => ({ receiptLineId: l.receiptLineId, qtyBase: l.qtyBase, batchId: l.batchId }));
  const lines = r.status === 'draft' && r.remaining
    ? srLines(r.remaining, own)
    : r.lines.map((l) => ({ receiptLineId: l.receiptLineId, itemName: l.itemName, itemId: l.itemId, unitCode: l.unitCode, tracksBatches: l.batchId !== null, receiptBatchId: l.batchId, receiptBatchNumber: l.batchNumber, received: '', returned: '', max: '', qty: qtyInput(l.qtyBase), batchId: l.batchId }));
  return { locationId: r.locationId, note: r.note ?? '', lines };
}

export async function saveSupplierReturn(client: ApiClient, d: SrDraft, rec: SupplierReturn | null): Promise<string> {
  const input = srLinesInput(d.lines);
  if (!rec || 'error' in input) throw new Error('a supplier return is created from its receipt');
  await client.callOp(supplierReturnsUpdate, { returnId: rec.id, locationId: d.locationId || null, lines: input.lines, note: d.note.trim() === '' ? null : d.note.trim() });
  return rec.id;
}

const SR_ERRORS = {
  over_returned: 'inventaire:errors.over_returned_receipt',
  insufficient_stock: 'inventaire:errors.insufficient_stock',
  batch_required: 'inventaire:errors.batch_required',
  document_linked: 'inventaire:errors.document_linked',
  invalid_transition: 'inventaire:errors.invalid_transition',
  invalid_movement: 'inventaire:errors.invalid_movement',
  invalid_event: 'inventaire:errors.invalid_event',
  not_found: 'inventaire:errors.not_found',
} as const satisfies FormAction<SupplierReturn>['errorKeys'];

function CancelSupplierReturnDialog({ rec, onClose }: { rec: SupplierReturn; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const toast = useToast();
  const fid = useId();
  const [reason, setReason] = useState('');
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function run() {
    if (busy || reason.trim() === '') return;
    setBusy(true);
    try {
      await withStockEvent(`sr-cancel:${rec.id}:${reason.trim()}`, (clientEventId) => client.callOp(supplierReturnsCancel, { clientEventId, returnId: rec.id, reason: reason.trim() }));
      await queryClient.invalidateQueries();
      toast.success(label(k('cancelled')));
      onClose();
    } catch (e) {
      setMessage(supplierReturnText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      title={label(k('cancel.title'))}
      onClose={onClose}
      buttons={[
        { label: label(k('cancel.confirm')), destructive: true, disabled: busy || reason.trim() === '', onClick: () => void run() },
        { label: label(k('cancel.back')), onClick: onClose },
      ]}
    >
      <p className="o-dialog__text">{label(k('cancel.body'))}</p>
      <div className="o-field">
        <label className="o-field__label" htmlFor={`${fid}-reason`}>{label(k('cancel.reason'))}</label>
        <div className="o-field__value">
          <input id={`${fid}-reason`} className="o-field__input" maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />
        </div>
      </div>
      {message && <p className="o-inv-refusal" role="alert">{message}</p>}
    </Dialog>
  );
}

export const validateSupplierReturnAction: FormAction<SupplierReturn> = {
  id: 'validate',
  labelKey: k('actions.validate'),
  primary: true,
  needs: ['purchases.post'],
  reloadOnDecided: true,
  doneKey: k('posted'),
  errorKeys: SR_ERRORS,
  run: (c, r) => withStockEvent(`sr-post:${r.id}`, (clientEventId) => c.callOp(supplierReturnsPost, { clientEventId, returnId: r.id })),
};
const cancelSupplierReturnAction: FormAction<SupplierReturn> = { id: 'cancel', labelKey: k('actions.cancel'), destructive: true, needs: ['purchases.post'], dialog: CancelSupplierReturnDialog };

export function supplierReturnActions(r: SupplierReturn | null): FormAction<SupplierReturn>[] {
  if (!r) return [];
  if (r.status === 'draft') return [validateSupplierReturnAction, cancelSupplierReturnAction];
  if (r.status === 'posted' && !r.creditNoteLinked) return [cancelSupplierReturnAction];
  return [];
}

function srSmartButtons(r: SupplierReturn): SmartButton[] {
  return [{ id: 'receipt', labelKey: k('smart.receipt'), count: null, icon: 'truck', fit: true, to: `/a/inventaire/receptions/${r.receiptId}`, needs: ['purchases.view'] }];
}

type SF = FieldDef<SrDraft, SupplierReturn>;
const ro = () => true;

export const RETOUR_FOURNISSEUR_FORM: FormDef<SupplierReturn, SrDraft, SrLineDraft> = {
  key: 'inventaire.supplier-return.form',
  // born on its receipt (the dialog): no /new
  createStub: true,
  editNeeds: ['purchases.post'],
  useRecord(rid) {
    const q = useOp(supplierReturnsGet, { returnId: rid ?? NO_ID }, { enabled: rid !== null });
    const receiptId = q.data?.status === 'draft' ? q.data.receiptId : null;
    const left = useOp(supplierReturnsRemaining, { receiptId: receiptId ?? NO_ID }, { enabled: receiptId !== null });
    const data = q.data ? { ...q.data, remaining: receiptId ? (left.data ?? null) : null } : q.data;
    return {
      data,
      isPending: q.isPending || (receiptId !== null && left.isPending),
      error: q.error ?? (receiptId !== null ? left.error : null),
      refetch: () => {
        void q.refetch();
        if (receiptId) void left.refetch();
      },
    };
  },
  recordId: (r) => r.id,
  title: (r) => (r ? supplierReturnNumber(r) : null),
  toDraft: srDraft,
  validate: (d): Record<string, 'invalidNumber' | 'noLines'> => {
    const input = srLinesInput(d.lines);
    return 'error' in input ? { lines: input.error === 'badQty' ? 'invalidNumber' : 'noLines' } : {};
  },
  save: saveSupplierReturn,
  saveErrorKeys: SR_ERRORS,
  canEdit: (r) => r !== null && r.status === 'draft',
  status: (r) => r?.status ?? 'draft',
  steps: [
    { id: 'draft', labelKey: p('status.draft') },
    { id: 'posted', labelKey: p('status.done') },
  ],
  extraSteps: [{ id: 'cancelled', labelKey: p('status.cancelled') }],
  smartButtons: srSmartButtons,
  actions: (r) => supplierReturnActions(r),
  left: [
    { id: 'supplier', labelKey: k('fields.supplier'), widget: 'many2one', get: (_d, r) => (r ? ({ value: r.supplierId, label: r.supplierName } satisfies Option) : null), readOnly: ro } satisfies SF,
    { id: 'receipt', labelKey: k('fields.receipt'), widget: 'char', get: (_d, r) => r?.receiptDisplayNumber ?? null, readOnly: ro } satisfies SF,
  ],
  right: [
    { id: 'date', labelKey: k('fields.date'), widget: 'date', get: (_d, r) => r?.returnDate ?? null, readOnly: ro } satisfies SF,
    { id: 'location', labelKey: k('fields.location'), widget: 'selection', get: (d) => d.locationId, set: (d, v) => ({ ...d, locationId: (v as string | null) ?? '' }), useOptions: () => useReturnLocations() } satisfies SF,
  ],
  tabs: [
    { id: 'operations', labelKey: p('tabs.operations') },
    { id: 'note', labelKey: p('tabs.note'), left: [{ id: 'note', labelKey: k('fields.note'), widget: 'text', get: (d) => d.note, set: (d, v) => ({ ...d, note: String(v ?? '') }) } satisfies SF], right: [] },
  ],
  lines: {
    get: (d) => d.lines,
    set: (d, lines) => ({ ...d, lines }),
    key: (l) => l.receiptLineId,
    newLine: () => ({ receiptLineId: '', itemName: '', itemId: '', unitCode: '', tracksBatches: false, receiptBatchId: null, receiptBatchNumber: null, received: '0', returned: '0', max: '0', qty: '', batchId: null }),
    fixed: true,
    stubLinks: [],
    // STK-08: a posted / cancelled return has no Reçu / Déjà retourné / Maximum (sent empty) and says "Retourné"
    // Lot only when a line has one: the product's name takes the room
    useHiddenColumns: (lines) => [
      ...(lines.length > 0 && lines.every((l) => l.received === '') ? ['received', 'returned', 'max', 'qty'] : ['qtyDone']),
      ...(lines.some(hasLot) ? [] : ['lot']),
    ],
    columns: [
      { id: 'product', labelKey: k('lines.product'), widget: 'char', wrap: true, get: (l) => l.itemName, readOnlyFor: () => true },
      { id: 'lot', labelKey: k('lines.lot'), widget: 'selection', width: 140, get: (l) => l.batchId, set: (l, v) => ({ ...l, batchId: (v as string | null) ?? l.receiptBatchId }), useLineOptions: (l) => (hasLot(l) ? [{ value: l.batchId ?? '', label: l.receiptBatchNumber ?? '' }] : []), readOnlyFor: (l) => !l.tracksBatches },
      { id: 'received', labelKey: k('lines.received'), widget: 'number', width: 90, get: (l) => (l.received ? qtyInput(l.received) : ''), readOnlyFor: () => true },
      { id: 'returned', labelKey: k('lines.returned'), widget: 'number', width: 110, get: (l) => (l.returned ? qtyInput(l.returned) : ''), readOnlyFor: () => true },
      { id: 'max', labelKey: k('lines.max'), widget: 'number', width: 90, get: (l) => (l.max ? qtyInput(l.max) : ''), readOnlyFor: () => true },
      { id: 'qty', labelKey: k('lines.qty'), widget: 'number', width: 110, get: (l) => l.qty, set: (l, v) => ({ ...l, qty: String(v) }) },
      { id: 'qtyDone', labelKey: k('lines.qtyDone'), widget: 'number', width: 110, get: (l) => l.qty, readOnlyFor: () => true },
      { id: 'unit', labelKey: k('lines.unit'), widget: 'char', width: 80, get: (l) => unitLabel(l.unitCode), readOnlyFor: () => true },
    ],
  },
};
