// Achats › Demande de prix / Bon de commande — record (catalogue A-03, A-04) on purchase_orders.get (A3c: buyer,
// receipt / billing status, receipts, bills, per line item name and received / billed base quantities).
// Writes: purchase_orders.create / update (purchases.manage), .send = "Confirmer la commande" (draft -> sent,
// numbered; no e-mail), .cancel, .close = "Verrouiller" (no unlock: closed and cancelled are final, audit A-8).
// Each write carries a clientEventId by the money rule (money.tsx): made once, kept after a failure whose
// outcome is unknown, renewed only after a refusal certain to have written nothing; invalid_event is never
// renewed (reload and check). Amounts are typed as the supplier's quote prints them (line total TTC and its
// VAT, as bills): the web never multiplies or sums; totals are the database's.
import {
  itemsList,
  purchaseOrdersCancel,
  purchaseOrdersClose,
  purchaseOrdersCreate,
  purchaseOrdersGet,
  purchaseOrdersSend,
  purchaseOrdersUpdate,
  type OpOutput,
} from '@erp/contract';
import type { ApiClient } from '../../api/client';
import { useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { moneyInput, parseMoney, parseQty, qtyInput } from '../../views/form/parse';
import type { FieldDef, FormAction, FormDef, Many2OneSource, Option, SmartButton } from '../../views/form/types';
import { MoneyEvent, refusalOf } from '../comptabilite/money';
import { withEvent } from './events';
import { suppliers } from '../comptabilite/fournisseurs';
import { useUnitOptions } from '../ventes/devis.form';
import type { LabelKey } from '../registry';
import { BILLING_STATUS, poNumber, RECEIPT_STATUS } from './commandes.list';
import { ReceiveDialog } from './receptions';

export type PurchaseOrder = NonNullable<OpOutput<typeof purchaseOrdersGet>>;
const k = (s: string) => `achats:form.${s}` as LabelKey;
const NO_ID = '00000000-0000-4000-8000-000000000000';
const MANAGE = ['purchases.manage'] as const;

export interface PoLineDraft {
  key: string;
  item: Option | null;
  qty: string;
  unitId: string | null;
  /** Line total TTC and its VAT, typed as printed (bills rule). */
  total: string;
  vat: string;
  /** The database's base quantities of a saved line (read only). */
  received: string | null;
  billed: string | null;
}

export interface PoDraft {
  /** Made when a new order opens: keys its purchase_orders.create event id (one order per new form). */
  seed: string;
  supplier: Option | null;
  expectedDate: string | null;
  lines: PoLineDraft[];
}

let seq = 0;
const newKey = () => `po-new-${++seq}`;

export function poDraft(rec: PurchaseOrder | null, seed: () => string = () => crypto.randomUUID()): PoDraft {
  if (!rec) return { seed: seed(), supplier: null, expectedDate: null, lines: [] };
  return {
    seed: rec.id,
    supplier: { value: rec.supplierId, label: rec.supplierName },
    expectedDate: rec.expectedDate,
    lines: rec.lines.map((l) => ({
      key: l.poLineId,
      item: { value: l.itemId, label: l.itemName },
      qty: qtyInput(l.qty),
      unitId: l.unitId,
      total: moneyInput(l.lineTotalCentimes),
      vat: moneyInput(l.vatCentimes),
      received: l.receivedQty,
      billed: l.billedQty,
    })),
  };
}

/** The lines as purchase_orders.create / update take them (validated first: every figure parses). */
export function poLinesInput(lines: PoLineDraft[]) {
  return lines.map((l) => ({ itemId: l.item!.value, unitId: l.unitId!, qty: parseQty(l.qty)!, lineTotalCentimes: parseMoney(l.total)!, vatCentimes: parseMoney(l.vat)! }));
}

export function validatePo(d: PoDraft): Record<string, 'required' | 'invalidNumber' | 'invalidAmount' | 'noLines'> {
  const e: Record<string, 'required' | 'invalidNumber' | 'invalidAmount' | 'noLines'> = {};
  if (!d.supplier) e.supplier = 'required';
  if (d.lines.length === 0) e.lines = 'noLines';
  else if (d.lines.some((l) => !l.item || !l.unitId)) e.lines = 'required';
  else if (d.lines.some((l) => { const q = parseQty(l.qty); return q === null || q <= 0; })) e.lines = 'invalidNumber';
  else if (d.lines.some((l) => { const t = parseMoney(l.total); const v = parseMoney(l.vat); return t === null || v === null || t < 0 || v < 0 || v > t; })) e.lines = 'invalidAmount';
  return e;
}

// ---- event ids (money rule) -------------------------------------------------------------------------

const createEvents = new Map<string, MoneyEvent>();
/** One purchase_orders.create event per new form (its seed): a retry after a network failure never makes a second order. */
export function createEvent(seed: string): MoneyEvent {
  let e = createEvents.get(seed);
  if (!e) createEvents.set(seed, (e = new MoneyEvent()));
  return e;
}

export async function savePo(client: ApiClient, d: PoDraft, rec: PurchaseOrder | null): Promise<string> {
  const lines = poLinesInput(d.lines);
  if (!rec) {
    const event = createEvent(d.seed);
    try {
      return (await client.callOp(purchaseOrdersCreate, { clientEventId: event.current, supplierId: d.supplier!.value, lines, expectedDate: d.expectedDate })).id;
    } catch (e) {
      event.afterFailure(refusalOf(e));
      throw e;
    }
  }
  const content = JSON.stringify({ lines, expectedDate: d.expectedDate });
  await withEvent(`update:${rec.id}:${content}`, (clientEventId) => client.callOp(purchaseOrdersUpdate, { clientEventId, purchaseOrderId: rec.id, lines, expectedDate: d.expectedDate }));
  return rec.id;
}

// ---- choices ------------------------------------------------------------------------------------------

/** The catalogue's active items; typing narrows by code or name. */
const items: Many2OneSource = {
  useOptions(text) {
    const q = useOp(itemsList, {});
    const t = text.trim().toLowerCase();
    const all = (q.data ?? []).filter((i) => i.active);
    const hits = t ? all.filter((i) => i.name.toLowerCase().includes(t) || i.code.toLowerCase().includes(t)) : all;
    return { options: hits.slice(0, 8).map((i) => ({ value: i.id, label: i.name })), loading: q.isPending };
  },
};

// ---- states, buttons, smart buttons -------------------------------------------------------------------

/** Statusbar step of an order (A-03: Demande de prix › Envoyé › Bon de commande; Verrouillé / Annulé added). */
export function poStep(r: PurchaseOrder | null): string {
  if (!r || r.status === 'draft') return 'draft';
  return r.status === 'sent' ? 'purchase' : r.status === 'closed' ? 'done' : 'cancel';
}

const act = (id: string, extra: Partial<FormAction<PurchaseOrder>> = {}): FormAction<PurchaseOrder> => ({ id, labelKey: k(`actions.${id}`), ...extra });

export const sendAction = (primary: boolean) =>
  act('confirm', {
    primary,
    needs: MANAGE,
    reloadOnDecided: true,
    doneKey: k('confirmed'),
    errorKeys: { empty_document: k('errors.empty_document'), invalid_event: k('errors.invalid_event') },
    run: (c, r) => withEvent(`send:${r.id}`, (clientEventId) => c.callOp(purchaseOrdersSend, { clientEventId, purchaseOrderId: r.id })),
  });

export const cancelAction = act('cancel', {
  needs: MANAGE,
  reloadOn: ['invalid_transition', 'already_decided'],
  confirm: { titleKey: k('cancelConfirm.title'), bodyKey: k('cancelConfirm.body'), values: (r) => ({ number: poNumber(r), supplier: r.supplierName }), confirmKey: k('cancelConfirm.confirm'), backKey: k('cancelConfirm.back') },
  errorKeys: { invalid_event: k('errors.invalid_event') },
  doneKey: k('cancelled'),
  run: (c, r) => withEvent(`cancel:${r.id}`, (clientEventId) => c.callOp(purchaseOrdersCancel, { clientEventId, purchaseOrderId: r.id })),
});

export const closeAction = act('lock', {
  needs: MANAGE,
  reloadOn: ['invalid_transition'],
  confirm: { titleKey: k('lockConfirm.title'), bodyKey: k('lockConfirm.body'), confirmKey: k('lockConfirm.confirm'), backKey: k('cancelConfirm.back') },
  doneKey: k('locked'),
  run: (c, r) => c.callOp(purchaseOrdersClose, { purchaseOrderId: r.id }),
});

export const receiveAction = (primary: boolean) => act('receive', { primary, needs: ['purchases.draft'], dialog: ReceiveDialog });

/** Buttons per state as catalogued (A-03), with what our database has. */
export function poActions(r: PurchaseOrder | null): FormAction<PurchaseOrder>[] {
  const stub = (id: string, primary = false) => act(id, { stub: true, primary });
  if (!r) return [stub('email', true), stub('printRfq', true), stub('confirm'), stub('cancel')];
  switch (r.status) {
    case 'draft':
      return [stub('email', true), stub('printRfq', true), sendAction(false), cancelAction];
    case 'sent': {
      const toReceive = r.receiptStatus !== 'full';
      const toBill = r.billingStatus === 'to_bill';
      return [
        ...(toReceive ? [receiveAction(true)] : []),
        stub('emailPo'),
        // "Créer une facture": the bill is made in Comptabilité (no PO -> bill link on bills.propose, gaps A-03)
        stub('createBill', toBill),
        cancelAction,
        closeAction,
      ];
    }
    case 'closed':
      return [stub('createBill', r.billingStatus === 'to_bill')];
    default:
      return [];
  }
}

/** Reçu N (receipts of the order) and Factures fournisseurs N (bills through its receipt lines). */
export function poSmartButtons(r: PurchaseOrder): SmartButton[] {
  const live = r.receipts.filter((x) => x.status !== 'cancelled');
  const firstReceipt = live.find((x) => x.status === 'draft') ?? live[0] ?? r.receipts[0];
  const out: SmartButton[] = [];
  if (r.status !== 'draft' || r.receipts.length > 0)
    out.push({ id: 'receipts', labelKey: k('smart.receipts'), count: live.length, icon: 'truck', ...(firstReceipt ? { to: `/a/achats/receptions/${firstReceipt.id}` } : { inert: true }) });
  if (r.bills.length > 0) out.push({ id: 'bills', labelKey: k('smart.bills'), count: r.bills.length, icon: 'invoice', fit: true, to: `/a/comptabilite/factures-fournisseurs/${r.bills[0]!.id}` });
  return out;
}

const statusText = (map: Record<string, { labelKey: LabelKey }>, v: string) => i18n.t((map[v]?.labelKey ?? k('none')) as 'achats:form.none');

const stubField = (id: string): FieldDef<PoDraft, PurchaseOrder> => ({ id, labelKey: k(`fields.${id}`), widget: 'char', get: () => null, stub: true });

export const PO_FORM: FormDef<PurchaseOrder, PoDraft, PoLineDraft> = {
  key: 'achats.po.form',
  editNeeds: MANAGE,
  useRecord(id) {
    const q = useOp(purchaseOrdersGet, { purchaseOrderId: id ?? NO_ID }, { enabled: id !== null });
    return { data: q.data, isPending: q.isPending, error: q.error, refetch: () => void q.refetch() };
  },
  recordId: (r) => r.id,
  chatter: (r) => ({ recordType: 'purchase_order', recordId: r.id }),
  titleLabelKey: (r) => (r === null || r.status === 'draft' ? k('subtitle.rfq') : k('subtitle.po')),
  titleStar: true,
  title: (r) => (r ? poNumber(r) : null),
  toDraft: (r) => poDraft(r),
  validate: (d) => validatePo(d),
  save: savePo,
  saveErrorKeys: { invalid_transition: k('errors.notDraft'), invalid_event: k('errors.invalid_event') },
  canEdit: (r) => r === null || r.status === 'draft',
  status: poStep,
  steps: [
    { id: 'draft', labelKey: k('steps.draft') },
    { id: 'sentRfq', labelKey: k('steps.sentRfq') },
    { id: 'purchase', labelKey: k('steps.purchase') },
  ],
  extraSteps: [
    { id: 'done', labelKey: k('steps.done') },
    { id: 'cancel', labelKey: k('steps.cancel') },
  ],
  sheetBadge: (r) => (r.status === 'closed' ? { labelKey: k('steps.done'), icon: 'lock' } : null),
  actions: (r) => poActions(r),
  smartButtons: poSmartButtons,
  gear(r) {
    if (!r) return [];
    // Imprimer: no purchase_order / rfq PDF kind on the server yet (audit V9-6)
    return ['print', 'duplicate', 'delete', 'share'].map((id) => act(`gear.${id}`, { stub: true }));
  },
  left: [
    {
      id: 'supplier',
      labelKey: k('fields.supplier'),
      widget: 'many2one',
      required: true,
      placeholderKey: k('fields.supplierPlaceholder'),
      get: (d) => d.supplier,
      set: (d, v) => ({ ...d, supplier: (v as Option | null) ?? null }),
      // purchase_orders.update has no supplier: it is chosen once
      readOnly: (r) => r !== null,
      source: suppliers,
    },
    stubField('supplierRef'),
  ],
  right: [
    { id: 'orderDate', labelKey: k('fields.orderDate'), widget: 'date', get: (_d, r) => r?.orderDate ?? null, hidden: (r) => r === null || r.status === 'draft' },
    { id: 'expectedDate', labelKey: k('fields.expectedDate'), widget: 'date', get: (d) => d.expectedDate, set: (d, v) => ({ ...d, expectedDate: (v as string | null) ?? null }) },
    stubField('deliverTo'),
  ],
  tabs: [
    { id: 'lines', labelKey: k('tabs.lines') },
    {
      id: 'other',
      labelKey: k('tabs.other'),
      left: [
        { id: 'buyer', labelKey: k('fields.buyer'), widget: 'char', get: (_d, r) => r?.createdByName ?? r?.buyerName ?? null, readOnly: () => true },
        stubField('origin'),
        stubField('incoterm'),
      ],
      right: [
        { id: 'receiptStatus', labelKey: k('fields.receiptStatus'), widget: 'char', get: (_d, r) => (r && r.status !== 'draft' ? statusText(RECEIPT_STATUS, r.receiptStatus) : null), readOnly: () => true },
        { id: 'billingStatus', labelKey: k('fields.billingStatus'), widget: 'char', get: (_d, r) => (r ? statusText(BILLING_STATUS, r.billingStatus) : null), readOnly: () => true },
        stubField('paymentTerms'),
        stubField('fiscalPosition'),
      ],
    },
  ],
  lines: {
    get: (d) => d.lines,
    set: (d, lines) => ({ ...d, lines }),
    key: (l) => l.key,
    newLine: () => ({ key: newKey(), item: null, qty: '1', unitId: null, total: '', vat: '', received: null, billed: null }),
    stubLinks: ['views:form.addSection', 'views:form.addNote', 'views:form.catalog'],
    columns: [
      { id: 'product', labelKey: k('line.product'), widget: 'many2one', width: 220, get: (l) => l.item, set: (l, v) => ({ ...l, item: (v as Option | null) ?? null }), source: items, useDisplay: (l) => l.item?.label ?? '' },
      { id: 'qty', labelKey: k('line.qty'), widget: 'number', width: 94, get: (l) => l.qty, set: (l, v) => ({ ...l, qty: String(v) }) },
      { id: 'received', labelKey: k('line.received'), widget: 'number', width: 80, get: (l) => (l.received === null ? '' : qtyInput(l.received)) },
      { id: 'billed', labelKey: k('line.billed'), widget: 'number', width: 80, get: (l) => (l.billed === null ? '' : qtyInput(l.billed)) },
      { id: 'unit', labelKey: k('line.unit'), widget: 'selection', width: 80, get: (l) => l.unitId, set: (l, v) => ({ ...l, unitId: (v as string | null) ?? null }), useOptions: useUnitOptions },
      { id: 'vat', labelKey: k('line.vat'), widget: 'money', width: 110, get: (l) => l.vat, set: (l, v) => ({ ...l, vat: String(v) }) },
      { id: 'total', labelKey: k('line.total'), widget: 'money', width: 120, get: (l) => l.total, set: (l, v) => ({ ...l, total: String(v) }) },
    ],
  },
  totals: (r) =>
    r
      ? [
          { labelKey: k('totals.ht'), centimes: r.htCentimes },
          { labelKey: k('totals.vat'), centimes: r.vatCentimes },
          { labelKey: k('totals.ttc'), centimes: r.totalCentimes, big: true },
        ]
      : [],
};
