// Achats › receipts of a purchase order (A-03 "Recevoir les produits", smart button "Reçu N"; the Inventaire
// receipt screen is a later step, so a plain receipt list / form lives here). Ops: purchase_orders.remaining
// (what is left per order line), receipts.draft (purchases.draft; the database replays the same clientEventId),
// receipts.update (purchases.manage), receipts.post / receipts.cancel (purchases.post, PIN: stock moves).
// A partial receipt = smaller quantities than what is left; the order stays "À recevoir" for the rest.
// Event ids follow the money rule (money.tsx): one per dialog / receipt, kept after a failure of unknown outcome,
// renewed only after a refusal that wrote nothing; invalid_event never renewed.
import { purchaseOrdersGet, purchaseOrdersRemaining, receiptsCancel, receiptsDraft, receiptsGet, receiptsList, receiptsPost, receiptsUpdate, itemsList, type OpOutput } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { ApiFailure } from '../../api/errors';
import { useApiClient, useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { useLabel, usePermissions } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { parseQty, qtyInput } from '../../views/form/parse';
import type { FormAction, FormDef } from '../../views/form/types';
import { defineList, type BadgeTone } from '../../views/list/types';
import { Loading, ErrorState, useToast } from '../../views/states/states';
import type { Status } from '../../mosaid/Shape';
import { MoneyEvent, refusalOf, type Refusal } from '../comptabilite/money';
import { grants } from '../permissions';
import type { LabelKey } from '../registry';
import type { PurchaseOrder } from './commandes.form';
import { withEvent } from './events';
import { poNumber } from './commandes.list';

const k = (s: string) => `achats:receipts.${s}` as LabelKey;
export type Receipt = NonNullable<OpOutput<typeof receiptsGet>>;
type Badge = { tone: BadgeTone; s: Status; labelKey: LabelKey };

export const RECEIPT_STATE: Record<string, Badge> = {
  draft: { tone: 'info', s: 'draft', labelKey: k('status.draft') },
  posted: { tone: 'success', s: 'ok', labelKey: k('status.posted') },
  cancelled: { tone: 'neutral', s: 'danger', labelKey: k('status.cancelled') },
};

/** Codes a receipt write says in plain words (beyond the money refusals). */
const RECEIPT_CODES = ['insufficient_stock', 'document_linked', 'already_decided', 'invalid_event', 'no_default_location', 'price_required'] as const;
function refusalText(e: unknown, r: Refusal): string {
  const code = e instanceof ApiFailure ? e.code : '';
  if ((RECEIPT_CODES as readonly string[]).includes(code)) return i18n.t(`receipts.errors.${code}` as 'receipts.errors.insufficient_stock', { ns: 'achats' });
  return i18n.t(`money.refusal.${r}` as 'money.refusal.other', { ns: 'compta' });
}

// ---- "Recevoir les produits" ---------------------------------------------------------------------

export interface ReceiveLine {
  poLineId: string;
  itemId: string;
  itemName: string;
  remaining: string;
  qty: string;
}

/** The receipt lines sent: only lines with a quantity above 0 (base unit: unitId null), each on its order line. */
export function receiveInput(lines: ReceiveLine[]): { itemId: string; unitId: null; qty: number; poLineId: string; description: null; batchNumber: null; expiryDate: null }[] | null {
  const out = [];
  for (const l of lines) {
    if (!l.qty.trim()) continue;
    const q = parseQty(l.qty);
    if (q === null || q < 0) return null;
    if (q > 0) out.push({ itemId: l.itemId, unitId: null, qty: q, poLineId: l.poLineId, description: null, batchNumber: null, expiryDate: null });
  }
  return out;
}

export function ReceiveDialog({ rec, onClose }: { rec: PurchaseOrder; onClose: () => void }) {
  const remaining = useOp(purchaseOrdersRemaining, { purchaseOrderId: rec.id });
  if (remaining.isPending)
    return (
      <Dialog title={i18n.t('receipts.receive.title', { ns: 'achats' })} onClose={onClose} buttons={[]}>
        <Loading rows={3} />
      </Dialog>
    );
  if (remaining.isError)
    return (
      <Dialog title={i18n.t('receipts.receive.title', { ns: 'achats' })} onClose={onClose} buttons={[]}>
        <ErrorState error={remaining.error} onRetry={() => void remaining.refetch()} />
      </Dialog>
    );
  const names = new Map(rec.lines.map((l) => [l.poLineId, l.itemName]));
  const lines = (remaining.data ?? [])
    .filter((l) => Number(l.remainingQtyBase) > 0)
    .map((l) => ({ poLineId: l.poLineId, itemId: l.itemId, itemName: names.get(l.poLineId) ?? '', remaining: l.remainingQtyBase, qty: qtyInput(l.remainingQtyBase) }));
  return <ReceiveForm rec={rec} initial={lines} onClose={onClose} />;
}

function ReceiveForm({ rec, initial, onClose }: { rec: PurchaseOrder; initial: ReceiveLine[]; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const granted = usePermissions();
  const queryClient = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const ids = useId();
  const mayPost = grants(granted, ['purchases.post']);
  const [lines, setLines] = useState(initial);
  const [draftEvent] = useState(() => new MoneyEvent());
  const [postEvent] = useState(() => new MoneyEvent());
  const [receiptId, setReceiptId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const [message, setMessage] = useState<string | null>(null);
  const [blocked, setBlocked] = useState(false);

  async function submit(post: boolean) {
    const input = receiveInput(lines);
    if (input === null) return setMessage(label(k('receive.invalidQty')));
    if (input.length === 0) return setMessage(label(k('receive.nothing')));
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setMessage(null);
    let id = receiptId;
    try {
      if (id === null) {
        try {
          id = (await client.callOp(receiptsDraft, { clientEventId: draftEvent.current, supplierId: rec.supplierId, purchaseOrderId: rec.id, photoPath: null, lines: input })).id;
          setReceiptId(id);
        } catch (e) {
          const r = refusalOf(e);
          draftEvent.afterFailure(r);
          if (r === 'invalid_event') setBlocked(true);
          setMessage(refusalText(e, r));
          return;
        }
      }
      if (post) {
        try {
          await client.callOp(receiptsPost, { clientEventId: postEvent.current, receiptId: id });
        } catch (e) {
          const r = refusalOf(e);
          postEvent.afterFailure(r);
          await queryClient.invalidateQueries();
          // the draft receipt exists: say so, it can be validated from its own screen
          setMessage(`${refusalText(e, r)} ${label(k('receive.keptDraft'))}`);
          return;
        }
      }
      await queryClient.invalidateQueries();
      toast.success(label(post ? k('receive.posted') : k('receive.drafted')));
      onClose();
      if (!post) navigate(`/a/achats/receptions/${id}`);
    } finally {
      sending.current = false;
      setBusy(false);
    }
  }

  return (
    <Dialog
      title={label(k('receive.title'))}
      onClose={onClose}
      buttons={[
        ...(mayPost && lines.length > 0 ? [{ label: label(k('receive.post')), primary: true, disabled: busy || blocked, onClick: () => void submit(true) }] : []),
        ...(lines.length > 0 && receiptId === null ? [{ label: label(k('receive.draft')), primary: !mayPost, disabled: busy || blocked, onClick: () => void submit(false) }] : []),
        ...(receiptId !== null ? [{ label: label(k('receive.open')), onClick: () => { onClose(); navigate(`/a/achats/receptions/${receiptId}`); } }] : []),
        { label: label(k('receive.cancel')), onClick: onClose },
      ]}
    >
      <p className="o-dialog__text">{i18n.t('receipts.receive.intro', { ns: 'achats', number: poNumber(rec), supplier: rec.supplierName })}</p>
      {lines.length === 0 ? (
        <p className="o-dialog__text">{label(k('receive.allReceived'))}</p>
      ) : (
        <table className="o-po-receive">
          <thead>
            <tr>
              <th>{label(k('receive.item'))}</th>
              <th className="o-po-receive__num">{label(k('receive.left'))}</th>
              <th className="o-po-receive__num">{label(k('receive.qty'))}</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={l.poLineId}>
                <td>{l.itemName}</td>
                <td className="o-po-receive__num">{qtyInput(l.remaining)}</td>
                <td className="o-po-receive__num">
                  <input
                    id={`${ids}-${i}`}
                    className="o-field__input"
                    inputMode="decimal"
                    aria-label={`${label(k('receive.qty'))} ${l.itemName}`}
                    value={l.qty}
                    disabled={busy || receiptId !== null}
                    onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, qty: e.target.value } : x)))}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {message && (
        <p className="o-money__refusal" role="alert">
          {message}
        </p>
      )}
    </Dialog>
  );
}

// ---- Annuler une réception (reason required, PIN) -----------------------------------------------------

export function CancelReceiptDialog({ rec, onClose }: { rec: Receipt; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const queryClient = useQueryClient();
  const toast = useToast();
  const id = useId();
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  async function submit() {
    if (!reason.trim()) return setMessage(label(k('cancel.reasonRequired')));
    setBusy(true);
    setMessage(null);
    try {
      await withEvent(`receipt-cancel:${rec.id}:${reason.trim()}`, (clientEventId) => client.callOp(receiptsCancel, { clientEventId, receiptId: rec.id, reason: reason.trim() }));
      await queryClient.invalidateQueries();
      toast.success(label(k('cancel.done')));
      onClose();
    } catch (e) {
      setMessage(refusalText(e, refusalOf(e)));
      if (e instanceof ApiFailure && (e.code === 'already_decided' || e.code === 'invalid_transition')) await queryClient.invalidateQueries();
    } finally {
      setBusy(false);
    }
  }
  return (
    <Dialog
      title={label(k('cancel.title'))}
      onClose={onClose}
      buttons={[
        { label: label(k('cancel.confirm')), primary: true, disabled: busy, onClick: () => void submit() },
        { label: label(k('receive.cancel')), onClick: onClose },
      ]}
    >
      <p className="o-dialog__text">{label(rec.status === 'posted' ? k('cancel.bodyPosted') : k('cancel.bodyDraft'))}</p>
      <div className="o-field">
        <label className="o-field__label" htmlFor={id}>
          {label(k('cancel.reason'))}
        </label>
        <div className="o-field__value">
          <textarea id={id} className="o-field__input" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
        </div>
      </div>
      {message && (
        <p className="o-money__refusal" role="alert">
          {message}
        </p>
      )}
    </Dialog>
  );
}

// ---- the receipt list and form ---------------------------------------------------------------------

type ReceiptRow = OpOutput<typeof receiptsList>['rows'][number];
/** The printed number the database builds (A3d: BRF-YYYY-NNNN); a draft has none ("Brouillon"). */
export const receiptNumber = (r: { displayNumber: string | null }) => r.displayNumber ?? i18n.t('receipts.draftNumber', { ns: 'achats' });

/** `?po=<order id>` (the order's "Reçu N" with several receipts): only that order's receipts (receipts.list purchaseOrderId). */
function useOrderFilter(): { purchaseOrderId: string } | Record<string, never> {
  const [params] = useSearchParams();
  const po = params.get('po');
  return po && UUID.test(po) ? { purchaseOrderId: po } : {};
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The line over the rows while the list shows one order's receipts: which order, and the way back to all. */
export function OrderReceiptsBanner() {
  const label = useLabel();
  const filter = useOrderFilter();
  const id = 'purchaseOrderId' in filter ? filter.purchaseOrderId : null;
  const order = useOp(purchaseOrdersGet, { purchaseOrderId: id ?? ITEM_NONE }, { enabled: id !== null });
  if (id === null) return null;
  const number = order.data ? poNumber(order.data) : '…';
  return (
    <p className="o-form-banner o-po-receipts-of" role="status" data-tone="info">
      {i18n.t('receipts.ofOrder', { ns: 'achats', number })}
      <Link className="o-link" to={`/a/achats/bons/${id}`}>
        {label(k('openOrder'))}
      </Link>
      <Link className="o-link" to="/a/achats/receptions">
        {label(k('allReceipts'))}
      </Link>
    </p>
  );
}

export const RECEPTIONS_LIST = defineList({
  op: receiptsList,
  key: 'achats.receipts.list',
  rowId: (r: ReceiptRow) => r.id,
  columns: [
    { id: 'number', labelKey: k('columns.number'), widget: 'text', value: receiptNumber, sort: 'number', strong: true, width: 110 },
    { id: 'supplier', labelKey: k('columns.supplier'), widget: 'text', value: (r) => r.supplierName, sort: 'supplier', grow: true },
    { id: 'date', labelKey: k('columns.date'), widget: 'date', value: (r) => r.receiptDate, sort: 'date', width: 130 },
    { id: 'reference', labelKey: k('columns.reference'), widget: 'text', value: (r) => r.supplierRef, optional: 'show', width: 140 },
    { id: 'status', labelKey: k('columns.status'), widget: 'badge', value: (r) => r.status, badge: (r) => RECEIPT_STATE[r.status] ?? null, sort: 'status', width: 120 },
  ],
  search: {
    filters: [
      { id: 'draft', labelKey: k('status.draft'), group: 1 },
      { id: 'posted', labelKey: k('status.posted'), group: 1 },
      { id: 'cancelled', labelKey: k('status.cancelled'), group: 1 },
      { id: 'needs_check', labelKey: k('filters.needsCheck'), group: 2 },
    ],
    groupBys: [
      { id: 'supplier', labelKey: k('columns.supplier') },
      { id: 'status', labelKey: k('columns.status') },
    ],
    searchFields: [
      { id: 'supplier', labelKey: k('columns.supplier') },
      { id: 'number', labelKey: k('columns.number') },
      { id: 'reference', labelKey: k('columns.reference') },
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
  // a receipt starts from its order ("Recevoir les produits"); no free receipt here
  noCreate: true,
  useInput: useOrderFilter,
  banner: OrderReceiptsBanner,
});

export interface ReceiptLineDraft {
  key: string;
  itemId: string | null;
  description: string | null;
  unitId: string | null;
  qty: string;
  batchNumber: string | null;
  expiryDate: string | null;
  poLineId: string | null;
  lineTotalCentimes: number | null;
  vatCentimes: number | null;
}
export interface ReceiptDraft {
  lines: ReceiptLineDraft[];
}

const ITEM_NONE = '00000000-0000-4000-8000-000000000000';

function useItemName(id: string | null): string {
  const q = useOp(itemsList, {}, { enabled: id !== null });
  return q.data?.find((i) => i.id === id)?.name ?? '';
}

/** receipts.update lines: every line as it is, with the typed quantity (prices kept as the database has them). */
export function receiptLinesInput(lines: ReceiptLineDraft[]) {
  return lines.map((l) => ({
    itemId: l.itemId ?? ITEM_NONE,
    unitId: l.unitId,
    qty: parseQty(l.qty)!,
    description: l.description,
    batchNumber: l.batchNumber,
    expiryDate: l.expiryDate,
    poLineId: l.poLineId,
    lineTotalCentimes: l.lineTotalCentimes === null || l.vatCentimes === null ? null : l.lineTotalCentimes,
    vatCentimes: l.lineTotalCentimes === null || l.vatCentimes === null ? null : l.vatCentimes,
  }));
}

const ra = (id: string, extra: Partial<FormAction<Receipt>> = {}): FormAction<Receipt> => ({ id, labelKey: k(`actions.${id}`), ...extra });

export const postReceiptAction = ra('post', {
  primary: true,
  needs: ['purchases.post'],
  reloadOnDecided: true,
  doneKey: k('receive.posted'),
  errorKeys: {
    invalid_event: k('errors.invalid_event'),
    empty_document: k('errors.empty_document'),
    no_default_location: k('errors.no_default_location'),
    price_required: k('errors.price_required'),
  },
  run: (c, r) => withEvent(`receipt-post:${r.id}`, (clientEventId) => c.callOp(receiptsPost, { clientEventId, receiptId: r.id })),
});
const cancelReceiptAction = ra('cancel', { needs: ['purchases.post'], dialog: CancelReceiptDialog });

export function receiptActions(r: Receipt | null): FormAction<Receipt>[] {
  if (!r) return [];
  if (r.status === 'draft') return [postReceiptAction, cancelReceiptAction];
  if (r.status === 'posted') return [cancelReceiptAction];
  return [];
}

export const RECEPTION_FORM: FormDef<Receipt, ReceiptDraft, ReceiptLineDraft> = {
  key: 'achats.receipt.form',
  editNeeds: ['purchases.manage'],
  createStub: true,
  useRecord(id) {
    const q = useOp(receiptsGet, { receiptId: id ?? ITEM_NONE }, { enabled: id !== null });
    return { data: q.data, isPending: q.isPending, error: q.error, refetch: () => void q.refetch() };
  },
  recordId: (r) => r.id,
  chatter: (r) => ({ recordType: 'receipt', recordId: r.id }),
  titleLabelKey: k('subtitle'),
  title: (r) => (r ? receiptNumber(r) : null),
  toDraft: (r) => ({
    lines: (r?.lines ?? []).map((l) => ({
      key: `${r!.id}-${l.position}`,
      itemId: l.itemId,
      description: l.description,
      unitId: l.unitId,
      qty: l.qty === null ? '' : qtyInput(l.qty),
      batchNumber: l.batchNumber,
      expiryDate: l.expiryDate,
      poLineId: l.poLineId,
      lineTotalCentimes: l.lineTotalCentimes,
      vatCentimes: l.vatCentimes,
    })),
  }),
  validate(d) {
    const e: Record<string, 'required' | 'invalidNumber' | 'noLines'> = {};
    if (d.lines.length === 0) e.lines = 'noLines';
    else if (d.lines.some((l) => !l.itemId)) e.lines = 'required';
    else if (d.lines.some((l) => { const q = parseQty(l.qty); return q === null || q <= 0; })) e.lines = 'invalidNumber';
    return e;
  },
  async save(client, d, rec) {
    const lines = receiptLinesInput(d.lines);
    await withEvent(`receipt-update:${rec!.id}:${JSON.stringify(lines)}`, (clientEventId) => client.callOp(receiptsUpdate, { clientEventId, receiptId: rec!.id, header: {}, lines }));
    return rec!.id;
  },
  saveErrorKeys: { already_decided: k('errors.already_decided'), invalid_event: k('errors.invalid_event') },
  canEdit: (r) => r !== null && r.status === 'draft',
  status: (r) => r?.status ?? 'draft',
  steps: [
    { id: 'draft', labelKey: k('status.draft') },
    { id: 'posted', labelKey: k('status.posted') },
  ],
  extraSteps: [{ id: 'cancelled', labelKey: k('status.cancelled') }],
  banner: (r) =>
    r.lines.some((l) => l.overQtyBase !== null && Number(l.overQtyBase) > 0)
      ? { tone: 'warning', labelKey: k('banner.over') }
      : r.needsCheck
        ? { tone: 'warning', labelKey: k('banner.needsCheck') }
        : null,
  smartButtons: (r) => (r.purchaseOrderId ? [{ id: 'po', labelKey: k('smart.po'), count: null, icon: 'sales', fit: true, to: `/a/achats/bons/${r.purchaseOrderId}` }] : []),
  actions: (r) => receiptActions(r),
  left: [
    { id: 'supplier', labelKey: k('columns.supplier'), widget: 'char', get: (_d, r) => r?.supplierName ?? null, readOnly: () => true },
    { id: 'reference', labelKey: k('columns.reference'), widget: 'char', get: (_d, r) => r?.supplierRef ?? null, readOnly: () => true },
  ],
  right: [{ id: 'date', labelKey: k('columns.date'), widget: 'date', get: (_d, r) => r?.receiptDate ?? null, readOnly: () => true }],
  tabs: [{ id: 'lines', labelKey: k('tabs.lines') }],
  lines: {
    get: (d) => d.lines,
    set: (d, lines) => ({ ...d, lines }),
    key: (l) => l.key,
    // a receipt line comes from its order: none is added here
    newLine: () => ({ key: `r-new-${Date.now()}`, itemId: null, description: null, unitId: null, qty: '', batchNumber: null, expiryDate: null, poLineId: null, lineTotalCentimes: null, vatCentimes: null }),
    stubLinks: [],
    columns: [
      { id: 'product', labelKey: k('receive.item'), widget: 'many2one', get: (l) => (l.itemId ? { value: l.itemId, label: l.description ?? '' } : null), useDisplay: (l) => useItemName(l.itemId) || l.description || '' },
      { id: 'qty', labelKey: k('receive.qty'), widget: 'number', width: 120, get: (l) => l.qty, set: (l, v) => ({ ...l, qty: String(v) }) },
    ],
  },
};
