// Inventaire › Livraisons (catalogue inventaire.md I-15 list = I-10, I-11 delivery form) on the delivery notes
// (deliveries.list / get, sales.view). States: draft "Brouillon", posted "Fait" (stock out), cancelled "Annulé".
// Writes: Valider = deliveries.post, Annuler = deliveries.cancel with a reason (sales.post, PIN). Neither takes a
// clientEventId: the state stops a replay (a second post answers already_decided: the screen reloads and shows
// the note as it now is). Imprimer = the server's BL PDF (route kind delivery_note). Nouveau is a replica stub
// (a note is made from its order: Ventes › Commandes › Créer une livraison). A note's lines are read
// only (no deliveries.update op). Columns without data in deliveries.list (De, Vers) are stubs.
// Audit L5 (0220): Document d'origine = the note's order and Facture = its live invoice(s), each a link only when the
// person may open the target screen (apps/record-links.ts: the target app's and action's codes).
// GW5: Fait = Retourner (sales.manage) opens the bon de retour dialog (retours.tsx); the lines show "Retourné" (the
// server's posted returns) and the smart button "Retours" leads to the note's bons de retour. A note with a posted
// return cannot be cancelled (document_linked, said in plain words by the cancel dialog).
import { showStubs } from '../../views/replica';
import { deliveriesCancel, deliveriesGet, deliveriesList, deliveriesPost, deliveriesSetLocation, type OpOutput } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { useApiClient, useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { useLabel } from '../../shell/context';
import { Dialog } from '../../views/dialog/Dialog';
import { parseQty, qtyInput } from '../../views/form/parse';
import { BarcodeScanButton, type ScanApplied } from '../../views/scan/BarcodeScanner';
import { pickScan } from '../../views/scan/lines';
import { qtyText, type ScanHit } from '../../views/scan/resolve';
import { iso } from '../../views/scan/bidi';
import type { FieldDef, FormAction, FormDef, Option, SmartButton } from '../../views/form/types';
import { defineKanban } from '../../views/kanban/types';
import { defineList, type CellLink } from '../../views/list/types';
import { useToast } from '../../views/states/states';
import type { RecordKind } from '../record-links';
import type { LabelKey } from '../registry';
import { DeliveryHoldNotice } from '../ventes/wholesale/CreditHold';
import { DeliveryInvoiceDialog } from '../ventes/factures.dialog';
import { stockCode } from './events';
import { PICKING_STATE, refusalText, useItemName, useLocationOptions, useUnitCode } from './receptions';
import { StockPrint } from './stock-print';
import { noteReturnsButton, ReturnDialog } from './retours';
import { deliveryStoreHintText, useDeliveryStores } from './stock-by-store';
import { ShortStockDetail } from './short-stock';
import { allocationAction, AllocationNotice, DeliveryDetails, pickingGear, releaseSelected } from './picking-actions';
import { unitLabel } from '../../i18n/seed-label';

const k = (s: string) => `inventaire:deliveries.${s}` as LabelKey;
const p = (s: string) => `inventaire:picking.${s}` as LabelKey;
export type Delivery = NonNullable<OpOutput<typeof deliveriesGet>>;
type DeliveryRow = OpOutput<typeof deliveriesList>['rows'][number];
const NO_ID = '00000000-0000-4000-8000-000000000000';

/** The database's printed number (BL-YYYY-NNNN, 0056); "Brouillon" before posting. */
export const deliveryNumber = (r: { displayNumber: string | null }) => r.displayNumber ?? i18n.t('picking.status.draft', { ns: 'inventaire' });

type NoteInvoice = DeliveryRow['invoices'][number];
/** A live invoice of the note (0220): its printed number, "Facture brouillon" before posting. */
export const noteInvoiceText = (v: NoteInvoice) => v.displayNumber ?? i18n.t('deliveries.invoiceDraft', { ns: 'inventaire' });
/** The note's order (Document d'origine): its printed number (BC-YYYY-NNNN), "Commande" if the server sent none. */
const orderText = (r: { salesOrderDisplayNumber: string | null }) => r.salesOrderDisplayNumber ?? i18n.t('deliveries.smart.order', { ns: 'inventaire' });

const link = (kind: RecordKind, id: string, text: string): CellLink => ({ kind, id, text });
export const noteOriginLinks = (r: DeliveryRow): CellLink[] => (r.salesOrderId ? [link('sales_order', r.salesOrderId, orderText(r))] : []);
export const noteInvoiceLinks = (r: DeliveryRow): CellLink[] => r.invoices.map((v) => link('invoice', v.id, noteInvoiceText(v)));

export const LIVRAISONS_LIST = defineList({
  op: deliveriesList,
  key: 'inventaire.livraisons.list',
  phoneOrder: ['contact', 'reference', 'date', 'status', 'origin', 'invoice'],
  phoneCompact: true,
  rowId: (r: DeliveryRow) => r.id,
  columns: [
    { id: 'priority', labelKey: p('columns.priority'), widget: 'star', value: () => null, width: 31, stub: true },
    { id: 'reference', labelKey: p('columns.reference'), widget: 'text', value: deliveryNumber, sort: 'number', strong: true, width: 124 },
    { id: 'from', labelKey: p('columns.from'), widget: 'text', value: () => null, width: 90, stub: true },
    { id: 'to', labelKey: p('columns.to'), widget: 'text', value: () => null, width: 165, stub: true },
    { id: 'contact', labelKey: p('columns.contact'), widget: 'text', value: (r) => r.customerName, sort: 'customer', grow: true },
    { id: 'date', labelKey: p('columns.scheduled'), widget: 'date', value: (r) => r.deliveryDate, sort: 'date', width: 137 },
    { id: 'origin', labelKey: p('columns.origin'), widget: 'text', value: (r) => (r.salesOrderId ? orderText(r) : null), links: noteOriginLinks, width: 187 },
    { id: 'invoice', labelKey: k('columns.invoice'), widget: 'text', value: (r) => r.invoices.map(noteInvoiceText).join(', ') || null, links: noteInvoiceLinks, width: 140, optional: 'show' },
    { id: 'status', labelKey: p('columns.status'), widget: 'badge', value: (r) => r.status, badge: (r) => PICKING_STATE[r.status] ?? null, sort: 'status', width: showStubs() ? 100 : 130 },
  ],
  search: {
    filters: [
      { id: 'mine', labelKey: p('filters.mine'), group: 1 },
      { id: 'draft', labelKey: 'inventaire:filterSets.receiptDraft', group: 2 },
      { id: 'posted', labelKey: 'inventaire:filterSets.receiptDone', group: 2 },
      { id: 'cancelled', labelKey: 'inventaire:filterSets.receiptCancelled', group: 2 },
      { id: 'to_invoice', labelKey: k('filters.toInvoice'), group: 3 },
      { id: 'late', labelKey: p('filters.late'), group: 4, stub: true },
      { id: 'backorders', labelKey: p('filters.backorders'), group: 5, stub: true },
    ],
    groupBys: [
      { id: 'status', labelKey: p('columns.status') },
      { id: 'customer', labelKey: p('columns.contact') },
      { id: 'origin', labelKey: p('columns.origin'), stub: true },
    ],
    searchFields: [
      { id: 'number', labelKey: p('columns.reference') },
      { id: 'customer', labelKey: p('columns.contact') },
    ],
    defaultFilters: [],
    maxGroupBys: 1,
  },
  sortFields: ['date', 'number', 'customer', 'status'],
  defaultSort: { field: 'date', dir: 'desc' },
  pageSize: 80,
  selectionActions: [
    releaseSelected('delivery'),
    { id: 'checkAvailability', labelKey: p('actions.checkAvailability'), stub: true },
    { id: 'print', labelKey: p('actions.print'), stub: true },
  ],
  actionMenu: [],
  // a note is made from its order (Créer une livraison): Nouveau drawn in the replica build only
  createStub: true,
});

export const LIVRAISONS_KANBAN = defineKanban({
  list: LIVRAISONS_LIST,
  title: (r) => deliveryNumber(r),
  subtitle: (r) => [r.customerName, r.deliveryDate.split('-').reverse().join('/')].join(' · '),
  badge: (r) => PICKING_STATE[r.status]!,
});

// ---- Annuler (reason required, PIN) ------------------------------------------------------------------

export function CancelDeliveryDialog({ rec, onClose }: { rec: Delivery; onClose: () => void }) {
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
      await client.callOp(deliveriesCancel, { deliveryNoteId: rec.id, reason: reason.trim() });
      await queryClient.invalidateQueries();
      toast.success(label(p('cancel.done')));
      onClose();
    } catch (e) {
      setMessage(refusalText(e));
      if (stockCode(e) === 'already_decided') await queryClient.invalidateQueries();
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
          <textarea id={fid} className="o-field__input" value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} />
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

const da = (id: string, extra: Partial<FormAction<Delivery>> = {}): FormAction<Delivery> => ({ id, labelKey: p(`actions.${id}`), ...extra });

export const validateDeliveryAction = da('validate', {
  primary: true,
  needs: ['sales.post'],
  reloadOnDecided: true,
  doneKey: k('posted'),
  // FW2 (MOS-UX-015): which product, how many asked, how many in that store; the way out is another store (the
  // "Entrepôt" field of the draft) or a stock count
  errorDialogs: { insufficient_stock: { titleKey: 'inventaire:shortStock.title', bodyKey: 'inventaire:shortStock.body', detail: ShortStockDetail, closeKey: 'inventaire:shortStock.change' } },
  errorKeys: { insufficient_stock: 'inventaire:errors.insufficient_stock', over_delivered: 'inventaire:errors.over_delivered', empty_document: 'inventaire:errors.empty_document' },
  run: (c, r) => c.callOp(deliveriesPost, { deliveryNoteId: r.id }),
});
const cancelAction = da('cancel', { destructive: true, needs: ['sales.post'], dialog: CancelDeliveryDialog });
const printAction = da('print', { pdf: 'delivery_note' });
/** GW5: the bon de retour dialog (a draft BR; Valider with the PIN is on the BR form). */
export const returnDeliveryAction = da('return', { needs: ['sales.manage'], dialog: ReturnDialog });

/** Buttons by state (I-11 delivery): Brouillon = Valider · Annuler; Fait = Créer une facture (when not invoiced yet) · Imprimer (BL PDF) · Retourner · Annuler; Annulé = none. */
export function deliveryActions(r: Delivery | null): FormAction<Delivery>[] {
  if (!r) return [];
  if (r.status === 'draft') return [r.allocationReleased ? allocationAction(r) : validateDeliveryAction, cancelAction];
  // N2: a posted note not yet on a live invoice is invoiced from here (the draft opens; posting stays in Comptabilité)
  const invoice: FormAction<Delivery>[] = r.toInvoice ? [{ id: 'invoice', labelKey: 'ventes:commandeForm.actions.invoice' as LabelKey, primary: true, needs: ['sales.manage'], dialog: DeliveryInvoiceDialog }] : [];
  if (r.status === 'posted') return [...invoice, printAction, returnDeliveryAction, cancelAction];
  return [];
}

export function deliverySmartButtons(r: Delivery): SmartButton[] {
  const returns = noteReturnsButton(r);
  return [
    ...(r.displayNumber !== null ? [{ id: 'detailed', labelKey: p('smart.detailed'), count: null, icon: 'document' as const,
      to: `/a/inventaire/historique?delivery=${r.id}` }] : []),
    ...(r.salesOrderId ? [{ id: 'order', labelKey: k('smart.order'), count: null, icon: 'sales' as const, fit: true, to: `/a/ventes/commandes/${r.salesOrderId}` }] : []),
    ...(returns ? [returns] : []),
  ];
}

export interface DeliveryLine {
  key: string;
  itemId: string;
  description: string;
  qty: string;
  unitId: string;
  /** GW5: taken back by posted bons de retour (the server's figure). */
  returned: string;
  /** 1604: listed on the note only: no store has to hold it. */
  isService?: boolean | undefined;
}
export interface DeliveryDraft {
  locationId: string;
  lines: DeliveryLine[];
}
type DF = FieldDef<DeliveryDraft, Delivery>;
const ro = () => true;

/** The lines the store has to hold: not the services a note may list (1604). */
const goodsOf = <L extends { isService?: boolean | undefined }>(lines: readonly L[]): L[] => lines.filter((l) => !l.isService);

function useDeliveryLocationOptions(d: DeliveryDraft): Option[] {
  const all = useLocationOptions();
  const stores = useDeliveryStores(goodsOf(d.lines).map((l) => l.itemId), d.locationId || null);
  return stores.options.length > 0 ? stores.options : all;
}

function useDeliveryLocationHint(d: DeliveryDraft, r: Delivery | null): string | null {
  const stores = useDeliveryStores(r?.status === 'draft' ? goodsOf(d.lines).map((l) => l.itemId) : [], d.locationId || null);
  if (!r || r.status !== 'draft') return null;
  return deliveryStoreHintText(
    stores.byLocation,
    d.locationId || r.locationId,
    goodsOf(r.lines).map((l) => ({ itemId: l.itemId, qtyBase: Number(l.qtyBase ?? l.qty) })),
  );
}

/**
 * Préparation scannée: while the note is a draft, each scan ticks its line (in the line's unit: 1 carton on a carton
 * line, 12 pieces for a carton of 12 on a piece line). Kept on this phone only (no write exists for a note's lines);
 * "trop" in red when more is scanned than the line holds; an item not on the note is said plainly.
 */
export function DeliveryPicking({ draft, editable }: { draft: DeliveryDraft; editable: boolean; onChange: (d: DeliveryDraft) => void }) {
  const label = useLabel();
  const [picked, setPicked] = useState<Record<string, number>>({});
  // what a scan reads: the lines on screen and the ticks so far (two quick scans add up before React draws again)
  const latest = useRef({ picked, lines: draft.lines });
  useLayoutEffect(() => {
    latest.current = { ...latest.current, lines: draft.lines };
  });
  if (!editable || draft.lines.length === 0) return null;
  const apply = (hit: ScanHit, qty: number): ScanApplied => {
    const { lines, picked: now } = latest.current;
    const r = pickScan(lines, now, hit, qty);
    if (!r) {
      const onNote = lines.some((l) => l.itemId === hit.itemId);
      return { tone: 'warn', text: i18n.t(onNote ? 'scan.pickUnit' : 'scan.pickNotOnNote', { ns: 'inventaire', item: iso(hit.itemName), unit: iso(unitLabel(hit.unitCode)) }) };
    }
    const next = { ...now, [r.key]: r.picked };
    latest.current = { ...latest.current, picked: next };
    setPicked(next);
    const line = lines.find((l) => l.key === r.key)!;
    const unit = unitLabel(line.unitId === hit.unitId ? hit.unitCode : hit.baseUnitCode);
    const words = { ns: 'inventaire' as const, item: iso(hit.itemName), amount: iso(`${qtyText(r.picked)} / ${qtyText(r.wanted)} ${unit}`) };
    if (r.picked > r.wanted) return { tone: 'warn', text: i18n.t('scan.pickOver', words) };
    return { tone: 'ok', text: i18n.t(r.picked === r.wanted ? 'scan.pickDone' : 'scan.pickProgress', words) };
  };
  const scanned = draft.lines.filter((l) => picked[l.key] !== undefined);
  const done = draft.lines.filter((l) => (picked[l.key] ?? 0) === (parseQty(l.qty) ?? 0)).length;
  return (
    <div className="o-scan-pick">
      <BarcodeScanButton title={label('inventaire:scan.deliveryTitle')} qtyToggle apply={apply} />
      {scanned.length > 0 && (
        <section aria-label={label('inventaire:scan.pickTitle')}>
          <p className="o-count__muted">{label('inventaire:scan.pickTitle')}</p>
          <p role="status">{i18n.t('scan.pickSummary', { ns: 'inventaire', done, total: draft.lines.length })}</p>
          <ul className="o-scan-pick__list">
            {draft.lines.map((l) => (
              <PickRow key={l.key} line={l} picked={picked[l.key] ?? 0} />
            ))}
          </ul>
          <button
            type="button"
            className="o-btn o-btn--link"
            onClick={() => {
              latest.current = { ...latest.current, picked: {} };
              setPicked({});
            }}
          >
            {label('inventaire:scan.pickReset')}
          </button>
        </section>
      )}
    </div>
  );
}

function PickRow({ line, picked }: { line: DeliveryLine; picked: number }) {
  const name = useItemName(line.itemId) || line.description;
  const unit = useUnitCode(line.unitId);
  const wanted = parseQty(line.qty) ?? 0;
  const amount = [qtyText(picked), '/', qtyText(wanted), unit].join(' ');
  return (
    <li data-done={picked === wanted ? '' : undefined} data-over={picked > wanted ? '' : undefined}>
      <span>{name}</span>
      <bdi dir="ltr">{amount}</bdi>
    </li>
  );
}

export const LIVRAISON_FORM: FormDef<Delivery, DeliveryDraft, DeliveryLine> = {
  key: 'inventaire.delivery.form',
  createStub: true,
  // 0186: a draft note of a customer on manual credit hold: the red strip (Valider is refused, 409 credit_hold)
  notice: ({ rec }) => <><DeliveryHoldNotice rec={rec} /><AllocationNotice rec={rec} /><DeliveryDetails rec={rec} /></>,
  editNeeds: [['sales.manage', 'sales.post']],
  useRecord(rid) {
    const q = useOp(deliveriesGet, { deliveryNoteId: rid ?? NO_ID }, { enabled: rid !== null });
    return { data: q.data, isPending: q.isPending, error: q.error, refetch: () => void q.refetch() };
  },
  recordId: (r) => r.id,
  chatter: (r) => ({ recordType: 'delivery_note', recordId: r.id }),
  titleStar: true,
  title: (r) => (r ? deliveryNumber(r) : null),
  // the lines as the database has them (read only); location is editable while draft (0745, W3-D)
  toDraft: (r) => ({
    locationId: r?.locationId ?? '',
    lines: (r?.lines ?? []).map((l) => ({ key: `${r!.id}-${l.position}`, itemId: l.itemId, description: l.description, qty: qtyInput(l.qty), unitId: l.unitId, returned: qtyInput(l.returnedQty), isService: l.isService })),
  }),
  validate(d, r) {
    const errors: Record<string, 'required'> = {};
    if (r?.status === 'draft' && !d.locationId) errors.location = 'required';
    return errors;
  },
  async save(c, d, r) {
    if (r && r.status === 'draft' && d.locationId && d.locationId !== r.locationId) {
      await c.callOp(deliveriesSetLocation, { deliveryNoteId: r.id, locationId: d.locationId });
    }
    return r!.id;
  },
  saveErrorKeys: {
    invalid_movement: 'inventaire:errors.invalid_movement',
    already_decided: 'inventaire:errors.already_decided',
    not_found: 'inventaire:errors.not_found',
    no_default_location: 'inventaire:errors.no_default_location',
  },
  canEdit: (r) => r !== null && r.status === 'draft',
  status: (r) => r?.status ?? 'draft',
  steps: [
    { id: 'draft', labelKey: p('status.draft') },
    { id: 'waiting', labelKey: p('status.waiting') },
    { id: 'posted', labelKey: p('status.done') },
  ],
  extraSteps: [{ id: 'cancelled', labelKey: p('status.cancelled') }],
  smartButtons: deliverySmartButtons,
  actions: (r) => deliveryActions(r),
  gear: (r) => (r ? [
    ...(r.status === 'posted' ? [da('printLabels', { dialog: (props) => <StockPrint {...props} reference={deliveryNumber(props.rec)} labels /> })] : []),
    ...pickingGear(r),
  ] : []),
  left: [
    { id: 'customer', labelKey: k('fields.customer'), widget: 'many2one', opens: 'customer', get: (_d, r) => (r ? ({ value: r.customerId, label: r.customerName } satisfies Option) : null), readOnly: ro } satisfies DF,
    { id: 'type', labelKey: p('fields.type'), widget: 'char', get: () => i18n.t('menu.livraisons', { ns: 'inventaire' }), readOnly: ro } satisfies DF,
    {
      id: 'location',
      labelKey: k('fields.location'),
      widget: 'selection',
      get: (d, r) => (r?.status === 'draft' ? d.locationId : r?.locationId ?? null),
      set: (d, v) => ({ ...d, locationId: String(v ?? '') }),
      useOptions: useDeliveryLocationOptions,
      hintAlways: true, useHint: useDeliveryLocationHint,
      readOnly: (r) => r?.status !== 'draft',
    } satisfies DF,
  ],
  right: [
    { id: 'date', labelKey: p('fields.scheduled'), widget: 'date', get: (_d, r) => r?.deliveryDate ?? null, readOnly: ro, hidden: (r) => r?.status === 'posted' } satisfies DF,
    { id: 'doneDate', labelKey: p('fields.effective'), widget: 'date', get: (_d, r) => r?.deliveryDate ?? null, readOnly: ro, hidden: (r) => r?.status !== 'posted' } satisfies DF,
    // audit L5: the order and the live invoice open their screens (a link only when the person may open it)
    { id: 'origin', labelKey: p('columns.origin'), widget: 'many2one', opens: 'sales_order', get: (_d, r) => (r?.salesOrderId ? ({ value: r.salesOrderId, label: orderText(r) } satisfies Option) : null), readOnly: ro, hidden: (r) => !r?.salesOrderId } satisfies DF,
    // 0220: a note is invoiced whole by one invoice (invoices.create_from_deliveries refuses a note already on a live
    // one), so there is one at most; should there ever be more, the link opens the oldest and the label names them all.
    { id: 'invoice', labelKey: k('fields.invoice'), widget: 'many2one', opens: 'invoice', get: (_d, r) => (r && r.invoices[0] ? ({ value: r.invoices[0].id, label: r.invoices.map(noteInvoiceText).join(', ') } satisfies Option) : null), readOnly: ro, hidden: (r) => !r?.invoices.length } satisfies DF,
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
    newLine: () => ({ key: '', itemId: '', description: '', qty: '', unitId: '', returned: '' }),
    // F19: the note's lines are the database's: `save` only sends the store, so no trash and no add link
    fixed: true,
    stubLinks: [],
    // camera scan (Ali 2026-12-03): a picking check on this phone (the note's lines are read only: nothing is saved)
    extra: DeliveryPicking,
    columns: [
      { id: 'product', labelKey: p('lines.product'), widget: 'many2one', get: (l) => ({ value: l.itemId, label: l.description }), useDisplay: (l) => useItemName(l.itemId) || l.description },
      { id: 'qty', labelKey: p('lines.qty'), widget: 'number', width: 120, get: (l) => l.qty },
      { id: 'unit', labelKey: p('lines.unit'), widget: 'many2one', width: 110, get: (l) => ({ value: l.unitId, label: '' }), useDisplay: (l) => useUnitCode(l.unitId) },
      // GW5: what posted bons de retour took back (0 when none)
      { id: 'returned', labelKey: k('lines.returned'), widget: 'number', width: 110, get: (l) => l.returned },
    ],
  },
};
