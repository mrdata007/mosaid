// Achats › receipts of a purchase order (A-03 "Recevoir les produits", smart button "Reçu N"; the Inventaire
// receipt screen is a later step, so a plain receipt list / form lives here). Ops: purchase_orders.remaining
// (what is left per order line), receipts.draft (purchases.draft; the database replays the same clientEventId),
// receipts.update (purchases.manage), receipts.post / receipts.cancel (purchases.post, PIN: stock moves).
// A partial receipt = smaller quantities than what is left; the order stays "À recevoir" for the rest.
// Event ids follow the money rule (money.tsx): one per dialog / receipt, kept after a failure of unknown outcome,
// renewed only after a refusal that wrote nothing; invalid_event never renewed.
// W2-C (EPI-003, BTP-004, BTP UX-006): the dialog asks the destination store (default warehouse; another one needs
// purchases.manage, receipts.update) and, for a lot-tracked item, its lot and expiry; the receipt screen is the
// Inventaire one (store, Lot / Péremption shown for lot-tracked lines). A refusal names the line, never "facture".
import { purchaseOrdersGet, purchaseOrdersRemaining, receiptsCancel, receiptsDraft, receiptsList, receiptsPost, receiptsUpdate, type OpOutput } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { ApiFailure } from '../../api/errors';
import { useApiClient, useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { useLabel, usePermissions } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { parseDateText, parseStockQty, qtyInput } from '../../views/form/parse';
import type { FormAction, FormDef } from '../../views/form/types';
import { RECEPTION_FORM as INV_RECEPTION_FORM, receiptPostAction, valuationBadge, valuationFilter, type Receipt as InvReceipt, type ReceiptDraft as InvReceiptDraft, type ReceiptLineDraft as InvReceiptLineDraft } from '../inventaire/receptions';
import { allocationAction } from '../inventaire/picking-actions';
import { checkedReceiptPost, expiredLotConfirm, hasExpiredLot, OverReceiptRefusal, receiptRefusalText, useReceivingLocations, useTrackedItems, type OverLine } from '../inventaire/receipt-lots';
import { OverReceiptQuestion, overReceiptDialog } from '../inventaire/over-receipt';
import type { ApiClient } from '../../api/client';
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
const lk = (s: string) => `inventaire:receiptLots.${s}` as LabelKey;
export type Receipt = InvReceipt;
type Badge = { tone: BadgeTone; s: Status; labelKey: LabelKey };

export const RECEIPT_STATE: Record<string, Badge> = {
  draft: { tone: 'info', s: 'draft', labelKey: k('status.draft') },
  posted: { tone: 'success', s: 'ok', labelKey: k('status.posted') },
  cancelled: { tone: 'neutral', s: 'danger', labelKey: k('status.cancelled') },
};

/** Codes a receipt write says in plain words (beyond the money refusals). */
const RECEIPT_CODES = ['insufficient_stock', 'document_linked', 'already_decided', 'invalid_event', 'no_default_location', 'price_required', 'over_receipt_unconfirmed'] as const;
function refusalText(e: unknown, r: Refusal): string {
  // W2-C: a receipt says which line lacks its lot (never the bill's "facture" sentence)
  const own = receiptRefusalText(e);
  if (own) return own;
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
  /** 0732: the order line's ordered quantity and what posted receipts already brought (base units), for the over-receipt question. */
  ordered?: string;
  received?: string;
  qty: string;
  /** W2-C: a lot-tracked item: its lot and expiry as typed (jj/mm/aaaa). */
  lot?: string;
  expiryText?: string;
}

/** The receipt lines sent: only lines with a quantity above 0 (base unit: unitId null), each on its order line, with its lot. */
export function receiveInput(lines: ReceiveLine[]): { itemId: string; unitId: null; qty: number; poLineId: string; description: null; batchNumber: string | null; expiryDate: string | null }[] | null {
  const out = [];
  for (const l of lines) {
    if (!l.qty.trim()) continue;
    const q = parseStockQty(l.qty);
    if (q === null || q < 0) return null;
    const expiry = parseDateText(l.expiryText ?? '');
    if (q > 0) out.push({ itemId: l.itemId, unitId: null, qty: q, poLineId: l.poLineId, description: null, batchNumber: l.lot?.trim() || null, expiryDate: expiry === 'invalid' ? null : expiry });
  }
  return out;
}

/** "999" - "60.000" -> "939" (3 decimals at most, as the database keeps quantities). */
const minus = (a: number, b: number) => String(Math.round((a - b) * 1000) / 1000);

/**
 * 0732 (GA-03): the lines typed above what is still open on their order line (base units), as the question names them;
 * [] = nothing to ask.
 */
export function receiveOverLines(lines: ReceiveLine[]): OverLine[] {
  const out: OverLine[] = [];
  for (const l of lines) {
    const q = parseStockQty(l.qty);
    const left = Number(l.remaining);
    if (q === null || !Number.isFinite(left) || q <= left) continue;
    out.push({ n: 0, name: l.itemName, ordered: l.ordered ?? null, received: l.received ?? null, qty: String(q), over: minus(q, Math.max(left, 0)) });
  }
  return out;
}

/**
 * W2-C: what the dialog says before sending: the lot-tracked items received without a lot, then the expiries that are
 * not a date (by product name); null = nothing to say.
 */
export function receiveLotProblem(lines: ReceiveLine[], tracked: ReadonlySet<string>): string | null {
  const received = lines.filter((l) => (parseStockQty(l.qty) ?? 0) > 0);
  const noLot = received.filter((l) => tracked.has(l.itemId) && !l.lot?.trim());
  if (noLot.length > 0) return i18n.t('receiptLots.lotsMissing', { ns: 'inventaire', names: noLot.map((l) => l.itemName).join(', ') });
  const badDate = received.filter((l) => parseDateText(l.expiryText ?? '') === 'invalid');
  if (badDate.length > 0) return i18n.t('receiptLots.badExpiry', { ns: 'inventaire', names: badDate.map((l) => l.itemName).join(', ') });
  return null;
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
  const outstanding = (remaining.data ?? []).filter(l => Number(l.remainingQtyBase) > 0);
  const lines = outstanding
    .map(l => ({ ...l, available: l.availableQtyBase ?? l.remainingQtyBase }))
    .filter(l => Number(l.available) > 0)
    .map(l => ({ poLineId: l.poLineId, itemId: l.itemId, itemName: names.get(l.poLineId) ?? '', remaining: l.available,
      ordered: l.orderedQtyBase, received: l.receivedQtyBase, qty: qtyInput(l.available) }));
  return <ReceiveForm rec={rec} initial={lines} allAllocated={outstanding.length > 0 && lines.length === 0} onClose={onClose} />;
}

function ReceiveForm({ rec, initial, allAllocated, onClose }: { rec: PurchaseOrder; initial: ReceiveLine[]; allAllocated: boolean; onClose: () => void }) {
  const label = useLabel();
  const client = useApiClient();
  const granted = usePermissions();
  const queryClient = useQueryClient();
  const toast = useToast();
  const navigate = useNavigate();
  const ids = useId();
  const mayPost = grants(granted, ['purchases.post']);
  // W2-C: another store than the default one is set with receipts.update (purchases.manage)
  const mayChooseStore = grants(granted, ['purchases.manage']);
  const tracked = useTrackedItems();
  const stores = useReceivingLocations();
  const [store, setStore] = useState<string | null>(null);
  const target = store ?? stores.defaultId;
  const hasLots = initial.some((l) => tracked.has(l.itemId));
  const [lines, setLines] = useState(initial);
  const [draftEvent] = useState(() => new MoneyEvent());
  const [postEvent] = useState(() => new MoneyEvent());
  const [receiptId, setReceiptId] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  const [message, setMessage] = useState<string | null>(null);
  const [blocked, setBlocked] = useState(false);
  const [expiredAsked, setExpiredAsked] = useState(false);
  // 0732 (GA-03): the over-receipt question, shown in place of this dialog while asked; stale = asked again with fresh figures
  const [asking, setAsking] = useState<{ lines: OverLine[]; stale: boolean } | null>(null);
  const storeApplied = useRef(false);
  const draftContent = useRef<string | null>(null);

  /** `yes` = "Recevoir quand même" was clicked: receipts.post carries confirmOver. */
  async function submit(post: boolean, yes = false) {
    const input = receiveInput(lines);
    if (input === null) return setMessage(label(k('receive.invalidQty')));
    if (input.length === 0) return setMessage(label(k('receive.nothing')));
    // a draft may wait for its lots; Valider needs them (said by product, before anything is sent); a badly typed
    // expiry is never dropped silently, even for a draft (review nit)
    const lotProblem = receiveLotProblem(lines, tracked);
    const badExpiry = receiveLotProblem(lines, new Set());
    if (badExpiry) return setMessage(badExpiry);
    if (post && lotProblem) return setMessage(lotProblem);
    // STK-02: an already expired lot: said once, the second Valider receives it anyway
    const expired = hasExpiredLot(null, { lines: lines.filter((l) => (parseStockQty(l.qty) ?? 0) > 0).map((l) => ({ expiryText: l.expiryText ?? '' })) });
    if (post && expired && !expiredAsked) {
      setExpiredAsked(true);
      return setMessage(label(lk('expiredAgain')));
    }
    // 0732: more than what is left on an order line is asked first; nothing is sent before the answer
    const over = post && !yes ? receiveOverLines(lines) : [];
    if (over.length > 0) {
      setMessage(null);
      return setAsking({ lines: over, stale: false });
    }
    if (sending.current) return;
    sending.current = true;
    setBusy(true);
    setMessage(null);
    let id = receiptId;
    try {
      if (id === null) {
        try {
          draftContent.current ??= JSON.stringify(input);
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
      // review B2: the store chosen (not the default one) is set on the draft before anything else; a failure keeps
      // the draft, says so, and the next click sets it again (never validated into the default store by mistake)
      // Creation replays by event id. An edited retry must explicitly reconcile
      // the returned draft before the server may post any movement.
      const content = JSON.stringify(input);
      if (draftContent.current !== content) {
        const receipt = id;
        if (!mayChooseStore) {
          setMessage(label(k('receive.keptDraft')));
          return;
        }
        try {
          const replacement = input.map(l => ({ ...l, lineTotalCentimes: null, vatCentimes: null }));
          await withEvent(`receipt-lines:${receipt}:${content}`, clientEventId =>
            client.callOp(receiptsUpdate, { clientEventId, receiptId: receipt, header: {}, lines: replacement }));
          draftContent.current = content;
        } catch (e) {
          setMessage(`${refusalText(e, refusalOf(e))} ${label(k('receive.keptDraft'))}`);
          return;
        }
      }
      if (mayChooseStore && store !== null && store !== stores.defaultId && !storeApplied.current) {
        const receipt = id;
        try {
          await withEvent(`receipt-store:${receipt}:${store}`, (clientEventId) => client.callOp(receiptsUpdate, { clientEventId, receiptId: receipt, header: { locationId: store }, lines: null }));
          storeApplied.current = true;
        } catch (e) {
          await queryClient.invalidateQueries();
          setMessage(`${refusalText(e, refusalOf(e))} ${label(lk('storeNotSet'))}`);
          return;
        }
      }
      if (post) {
        try {
          const receipt = id;
          await checkedReceiptPost(client, receipt, (confirmOver) => client.callOp(receiptsPost, { clientEventId: postEvent.current, receiptId: receipt, confirmOver }), yes);
        } catch (e) {
          const r = refusalOf(e);
          postEvent.afterFailure(r);
          await queryClient.invalidateQueries();
          // 0732: beyond the order by the server's figures (a receipt posted meanwhile): asked again with fresh numbers
          if (e instanceof OverReceiptRefusal) {
            const fresh = await freshLines(client, rec.id, lines);
            setLines(fresh);
            const again = receiveOverLines(fresh);
            setAsking({ lines: again.length > 0 ? again : [...e.lines], stale: true });
            return;
          }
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

  if (asking)
    return (
      <OverReceiptQuestion
        lines={asking.lines}
        stale={asking.stale}
        busy={busy}
        onFix={() => {
          setAsking(null);
          // asked again after the draft was made: its quantities are corrected on the receipt's own screen
          if (receiptId !== null) setMessage(label(k('receive.keptDraft')));
        }}
        onConfirm={() => {
          setAsking(null);
          void submit(true, true);
        }}
      />
    );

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
      {lines.length > 0 && (
        <div className="o-field">
          <label className="o-field__label" htmlFor={`${ids}-store`}>
            {label(lk('location'))}
          </label>
          <div className="o-field__value">
            {mayChooseStore ? (
              <select id={`${ids}-store`} className="o-field__input" value={target ?? ''} disabled={busy || receiptId !== null} onChange={(e) => setStore(e.target.value || null)}>
                {target === null && <option value="" />}
                {stores.options.map((o) => (
                  <option key={o.value} value={o.value}>
                    {o.label}
                  </option>
                ))}
              </select>
            ) : (
              <span id={`${ids}-store`} className="o-field__text">
                {stores.options.find((o) => o.value === stores.defaultId)?.label ?? ''}
              </span>
            )}
          </div>
        </div>
      )}
      {lines.length === 0 ? (
        <p className="o-dialog__text">{label(k(allAllocated ? 'receive.allAllocated' : 'receive.allReceived'))}</p>
      ) : (
        <div className="o-po-receive__scroll mo-tfit">
        <table className="o-po-receive mo-tstack" role="table">
          <thead role="rowgroup">
            <tr role="row">
              <th role="columnheader">{label(k('receive.item'))}</th>
              <th role="columnheader" className="o-po-receive__num">{label(k('receive.left'))}</th>
              <th role="columnheader" className="o-po-receive__num">{label(k('receive.qty'))}</th>
              {hasLots && <th role="columnheader">{label(lk('lot'))}</th>}
              {hasLots && <th role="columnheader">{label(lk('expiry'))}</th>}
            </tr>
          </thead>
          <tbody role="rowgroup">
            {lines.map((l, i) => (
              <tr role="row" key={l.poLineId}>
                <td role="cell">{l.itemName}</td>
                <td role="cell" className="o-po-receive__num" data-label={label(k('receive.left'))}>{qtyInput(l.remaining)}</td>
                <td role="cell" className="o-po-receive__num" data-label={label(k('receive.qty'))}>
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
                {hasLots && (
                  <td role="cell" data-label={label(lk('lot'))}>
                    {tracked.has(l.itemId) && (
                      <input
                        className="o-field__input"
                        aria-label={`${label(lk('lot'))} ${l.itemName}`}
                        value={l.lot ?? ''}
                        maxLength={60}
                        disabled={busy || receiptId !== null}
                        onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, lot: e.target.value } : x)))}
                      />
                    )}
                  </td>
                )}
                {hasLots && (
                  <td role="cell" data-label={label(lk('expiry'))}>
                    {tracked.has(l.itemId) && (
                      <input
                        className="o-field__input"
                        dir="ltr"
                        placeholder={label(lk('datePlaceholder'))}
                        aria-label={`${label(lk('expiry'))} ${l.itemName}`}
                        value={l.expiryText ?? ''}
                        disabled={busy || receiptId !== null}
                        onChange={(e) => setLines(lines.map((x, j) => (j === i ? { ...x, expiryText: e.target.value } : x)))}
                      />
                    )}
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      )}
      {message && (
        <p className="o-money__refusal" role="alert">
          {message}
        </p>
      )}
    </Dialog>
  );
}

/** The dialog's lines with the order's fresh figures (purchase_orders.remaining); the typed quantities are kept. */
async function freshLines(client: ApiClient, purchaseOrderId: string, lines: ReceiveLine[]): Promise<ReceiveLine[]> {
  const rows = await client.callOp(purchaseOrdersRemaining, { purchaseOrderId }).catch(() => null);
  if (!rows) return lines;
  const by = new Map(rows.map((r) => [r.poLineId, r]));
  return lines.map((l) => {
    const r = by.get(l.poLineId);
    return r ? { ...l, remaining: r.availableQtyBase ?? r.remainingQtyBase, ordered: r.orderedQtyBase, received: r.receivedQtyBase } : l;
  });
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
    { id: 'status', labelKey: k('columns.status'), widget: 'badge', value: (r) => r.status, badge: (r) => r.valuation ? valuationBadge : RECEIPT_STATE[r.status] ?? null, sort: 'status', width: 210 },
  ],
  search: {
    filters: [
      { id: 'draft', labelKey: k('status.draft'), group: 1 },
      { id: 'posted', labelKey: k('status.posted'), group: 1 },
      { id: 'cancelled', labelKey: k('status.cancelled'), group: 1 },
      { id: 'needs_check', labelKey: k('filters.needsCheck'), group: 2 },
      valuationFilter,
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

export type ReceiptLineDraft = InvReceiptLineDraft;
export type ReceiptDraft = InvReceiptDraft;

const ITEM_NONE = '00000000-0000-4000-8000-000000000000';

const ra = (id: string, extra: Partial<FormAction<Receipt>> = {}): FormAction<Receipt> => ({ id, labelKey: k(`actions.${id}`), ...extra });

const POST_ERRORS = {
  invalid_event: k('errors.invalid_event'),
  empty_document: k('errors.empty_document'),
  no_default_location: k('errors.no_default_location'),
  price_required: k('errors.price_required'),
  over_receipt_unconfirmed: k('errors.over_receipt_unconfirmed'),
} as const satisfies FormAction<Receipt>['errorKeys'];

/** receipts.post of the sheet; `yes` = the person's yes to an over-receipt (0732 confirmOver). One event per receipt. */
const postReceipt = (c: ApiClient, r: Receipt, yes: boolean) =>
  checkedReceiptPost(c, r.id, (confirmOver) => withEvent(`receipt-post:${r.id}`, (clientEventId) => c.callOp(receiptsPost, { clientEventId, receiptId: r.id, confirmOver })), yes);

/** 0732 (GA-03): "Recevoir quand même", the over-receipt question's second button: the same Valider with the yes. */
export const postOverAction: FormAction<Receipt> = {
  id: 'postOver',
  labelKey: lk('overConfirm'),
  needs: ['purchases.post'],
  reloadOnDecided: true,
  doneKey: k('receive.posted'),
  errorKeys: POST_ERRORS,
  errorText: receiptRefusalText,
  run: (c, r) => postReceipt(c, r, true),
};

export const postReceiptAction = ra('post', {
  primary: true,
  needs: ['purchases.post'],
  reloadOnDecided: true,
  doneKey: k('receive.posted'),
  errorKeys: POST_ERRORS,
  // W2-C: the line without its lot (or the missing supplier) is named before anything is sent
  errorText: receiptRefusalText,
  ...expiredLotConfirm<Receipt>(),
  // 0732 (GA-03): a line beyond its order is asked (Corriger / Recevoir quand même), never sent silently
  errorDialogs: { over_receipt_unconfirmed: overReceiptDialog(postOverAction) },
  run: (c, r) => postReceipt(c, r, false),
});
// destructive: under Actions, never the page's big button (a validated receipt has no other one)
const cancelReceiptAction = ra('cancel', { destructive: true, needs: ['purchases.post'], dialog: CancelReceiptDialog });

export function receiptActions(r: Receipt | null): FormAction<Receipt>[] {
  if (!r) return [];
  if (r.status === 'draft') return [r.allocationReleased ? allocationAction(r) : receiptPostAction(r, postReceiptAction), cancelReceiptAction];
  if (r.status === 'posted') return [cancelReceiptAction];
  return [];
}

/**
 * The receipt of an order, opened from Achats ("Ouvrir la réception", "Reçu N"): the Inventaire receipt screen (store,
 * lines with Lot / Péremption shown for lot-tracked items, line amounts) with the Achats buttons, breadcrumb and title.
 * A receipt starts from its order: no new one here.
 */
export const RECEPTION_FORM: FormDef<Receipt, ReceiptDraft, ReceiptLineDraft> = {
  ...INV_RECEPTION_FORM,
  key: 'achats.receipt.form',
  editNeeds: ['purchases.manage'],
  createStub: true,
  titleStar: false,
  titleLabelKey: k('subtitle'),
  title: (r) => (r ? receiptNumber(r) : null),
  canEdit: (r) => r !== null && r.status === 'draft',
  steps: [
    { id: 'draft', labelKey: k('status.draft') },
    { id: 'posted', labelKey: k('status.posted') },
  ],
  extraSteps: [{ id: 'cancelled', labelKey: k('status.cancelled') }],
  smartButtons: (r) => (r.purchaseOrderId ? [{ id: 'po', labelKey: k('smart.po'), count: null, icon: 'sales', fit: true, to: `/a/achats/bons/${r.purchaseOrderId}` }] : []),
  actions: (r) => receiptActions(r),
  gear: r => r?.status === 'draft' && r.purchaseOrderId && !r.allocationReleased && r.lines.some(l => l.poLineId)
    ? [allocationAction(r)] : [],
  tabs: [{ id: 'lines', labelKey: k('tabs.lines') }],
};
