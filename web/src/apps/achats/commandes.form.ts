// Achats › Demande de prix / Bon de commande — record (catalogue A-03, A-04) on purchase_orders.get (A3c: buyer,
// receipt / billing status, receipts, bills, per line item name and received / billed base quantities).
// Writes: purchase_orders.create / update (purchases.manage), .send = "Confirmer la commande" (draft -> sent,
// numbered; no e-mail), .cancel, .close = "Verrouiller" (no unlock: closed and cancelled are final, audit A-8),
// .set_supplier_ref (a sent order's Référence fournisseur), bills.propose with purchaseOrderId ("Créer une
// facture", facture.tsx). Each write carries a clientEventId by the money rule (money.tsx): made once, kept after
// a failure whose outcome is unknown, renewed only after a refusal certain to have written nothing; invalid_event
// is never renewed (reload and check).
// Lines as Odoo (A3d, 0099): unit price x quantity, unit, VAT rate. The web sends the price and the rate only:
// HT / VAT / TTC per line and the totals are the database's (app._line_amounts), shown once saved — never
// multiplied or summed here. An older line typed as printed (priceSource 'typed_total': its TTC / VAT, no unit
// price) is shown read only with a note and sent back as it is.
import { PurchaseSendDialog } from './purchase-mail-dialog';
import { RequestDetails } from './request-details';
import { RECEIPT_DRAFT_NEEDS } from '../permissions';
import {
  purchaseOrdersCancel,
  purchaseOrdersClose,
  purchaseOrdersCreate,
  purchaseOrdersGet,
  purchaseOrdersSend,
  purchaseOrdersUpdate,
  type OpOutput,
} from '@erp/contract';
import type { ApiClient } from '../../api/client';
import { expectedOf, found, saveDraft } from '../../api/draft-revision';
import { useOp } from '../../api/query';
import { i18n } from '../../i18n';
import { shareRecord } from '../../views/form/share-record';
import { moneyInput, parseMoney, parseStockQty, qtyInput } from '../../views/form/parse';
import type { FieldDef, FormAction, FormDef, Many2OneSource, Option, SmartButton } from '../../views/form/types';
import { MoneyEvent, refusalOf } from '../comptabilite/money';
import { purchasePicker } from '../PurchaseQuickCreate';
import { itemPickSource } from '../items-pick';
import { withEvent } from './events';
import { suppliers } from '../comptabilite/fournisseurs';
import { usePriceBasisLabel, useSalesVatLineOptions, useSalesVatOptions, useUnitOptions } from '../ventes/devis.form';
import { BILL_PATH, listWith, NEEDS, recordPath } from '../ventes/links';
import type { LabelKey } from '../registry';
import { BILLING_STATUS, poNumber, RECEIPT_STATUS } from './commandes.list';
import { CreateBillDialog, SupplierRefDialog } from './facture';
import { ReceiveDialog } from './receptions';

export type PurchaseOrder = NonNullable<OpOutput<typeof purchaseOrdersGet>>;
const k = (s: string) => `achats:form.${s}` as LabelKey;
const NO_ID = '00000000-0000-4000-8000-000000000000';
const MANAGE = ['purchases.manage'] as const;
/** The default rate of a new line (the company list's standard rate; the person picks another in Taxes). */
const DEFAULT_RATE = '2000';

export interface PoLineDraft {
  service?: { label: string; unit: string | null };
  key: string;
  item: Option | null;
  qty: string;
  unitId: string | null;
  /** Unit price as typed (HT, or TTC when the order's prices include VAT). */
  price: string;
  /** VAT rate in basis points, as the Taxes choice holds it ('2000' = 20 %). */
  vatRateBp: string | null;
  /**
   * An older line typed as printed (priceSource 'typed_total'): its stored TTC / VAT, sent back unchanged.
   * null = a priced line.
   */
  typed: { lineTotalCentimes: number; vatCentimes: number } | null;
  /** The database's HT of the saved line ("Sous-total"); dropped as soon as the line is edited. */
  savedHt: number | null;
  /** The database's base quantities of a saved line (read only). */
  received: string | null;
  billed: string | null;
  /** 0732 (GA-03): received beyond the order (base units, the database's overQtyBase); null = a new line. */
  over: string | null;
}

export interface PoDraft {
  pricesIncludeVat?: boolean;
  /** Made when a new order opens: keys its purchase_orders.create event id (one order per new form). */
  seed: string;
  supplier: Option | null;
  supplierRef: string;
  expectedDate: string | null;
  lines: PoLineDraft[];
}

let seq = 0;
const newKey = () => `po-new-${++seq}`;

export function poDraft(rec: PurchaseOrder | null, seed: () => string = () => crypto.randomUUID()): PoDraft {
  if (!rec) return { seed: seed(), supplier: null, supplierRef: '', expectedDate: null, lines: [] };
  return {
    pricesIncludeVat: rec.pricesIncludeVat,
    seed: rec.id,
    supplier: { value: rec.supplierId, label: rec.supplierName },
    supplierRef: rec.supplierRef ?? '',
    expectedDate: rec.expectedDate,
    lines: rec.lines.map((l) => ({
      key: l.poLineId,
      item: l.itemId ? { value: l.itemId, label: l.itemName } : null,
      ...(l.itemId ? {} : { service: { label: l.itemName, unit: l.serviceUnit ?? null } }),
      qty: qtyInput(l.qty),
      unitId: l.unitId,
      price: l.unitPriceCentimes === null ? '' : moneyInput(l.unitPriceCentimes),
      vatRateBp: l.vatRateBp === null ? null : String(l.vatRateBp),
      typed: l.priceSource === 'typed_total' ? { lineTotalCentimes: l.lineTotalCentimes, vatCentimes: l.vatCentimes } : null,
      savedHt: l.htCentimes,
      received: l.receivedQty,
      billed: l.billedQty,
      over: l.overQtyBase,
    })),
  };
}

/**
 * The lines as purchase_orders.create / update take them (validated first: every figure parses). A priced line
 * = unit price + rate (PoLinePriced); an older typed line goes back as stored (PoLineTyped, deprecated).
 */
export function poLinesInput(lines: PoLineDraft[]) {
  return lines.map((l) => {
    if (l.service && !l.item) return { serviceLabel: l.service.label, serviceUnit: l.service.unit, qty: parseStockQty(l.qty)!, unitPriceCentimes: parseMoney(l.price)!, vatRateBp: Number(l.vatRateBp) };
    const base = { itemId: l.item!.value, unitId: l.unitId!, qty: parseStockQty(l.qty)! };
    return l.typed ? { ...base, ...l.typed } : { ...base, unitPriceCentimes: parseMoney(l.price)!, vatRateBp: Number(l.vatRateBp) };
  });
}

/** 0732 (GA-03): "Reçu en trop +939" for a line received beyond its order, else null. */
export function overText(l: Pick<PoLineDraft, 'over'>): string | null {
  return l.over !== null && Number(l.over) > 0 ? i18n.t('form.line.over', { ns: 'achats', qty: qtyInput(l.over) }) : null;
}
/** The Reçu cell: the received quantity, and the excess beside it when the line went beyond its order. */
export function receivedText(l: Pick<PoLineDraft, 'received' | 'over'>): string {
  const got = l.received === null ? '' : qtyInput(l.received);
  const over = overText(l);
  return over ? `${got} · ${over}` : got;
}

/** What the reorder list hands to a new order (navigation state `{ prefill }`): the supplier and one line per item to buy. */
export interface PoPrefill {
  supplier: { id: string; name: string };
  lines: { itemId: string; name: string; unitId: string; qty: string }[];
}

const isText = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max;

/** The prefill of a new order from the navigation state, or null when it is not what the reorder list writes (every field is checked). */
export function parsePoPrefill(state: unknown): PoPrefill | null {
  const raw = state && typeof state === 'object' ? (state as { prefill?: unknown }).prefill : null;
  if (typeof raw !== 'string' || raw.length === 0 || raw.length > 20_000) return null;
  try {
    const v = JSON.parse(raw) as { supplier?: { id?: unknown; name?: unknown }; lines?: unknown };
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    if (!v.supplier || !isText(v.supplier.id, 40) || !uuid.test(v.supplier.id) || !isText(v.supplier.name, 200) || !Array.isArray(v.lines) || v.lines.length === 0 || v.lines.length > 50) return null;
    const lines: PoPrefill['lines'] = [];
    for (const l of v.lines as Record<string, unknown>[]) {
      if (!isText(l.itemId, 40) || !uuid.test(l.itemId) || !isText(l.unitId, 40) || !uuid.test(l.unitId) || !isText(l.name, 200) || !isText(l.qty, 20)) return null;
      const q = parseStockQty(l.qty);
      if (q === null || q <= 0) return null;
      lines.push({ itemId: l.itemId, name: l.name, unitId: l.unitId, qty: l.qty });
    }
    return { supplier: { id: v.supplier.id, name: v.supplier.name }, lines };
  } catch {
    return null;
  }
}

/** A new order started from the reorder list: the supplier and the items with the quantities to buy; the prices are typed by the buyer. */
export function poFromPrefill(base: PoDraft, p: PoPrefill): PoDraft {
  return {
    ...base,
    supplier: { value: p.supplier.id, label: p.supplier.name },
    lines: p.lines.map((l) => ({ key: newKey(), item: { value: l.itemId, label: l.name }, qty: l.qty, unitId: l.unitId, price: '', vatRateBp: DEFAULT_RATE, typed: null, savedHt: null, received: null, billed: null, over: null })),
  };
}

export function validatePo(d: PoDraft): Record<string, 'required' | 'invalidNumber' | 'invalidAmount' | 'noLines' | 'chooseProduct'> {
  const e: Record<string, 'required' | 'invalidNumber' | 'invalidAmount' | 'noLines' | 'chooseProduct'> = {};
  if (!d.supplier) e.supplier = 'required';
  const priced = d.lines.filter((l) => !l.typed);
  if (d.lines.length === 0) e.lines = 'noLines';
  else if (d.lines.some((l) => !l.service && !l.item)) e.lines = 'chooseProduct';
  else if (d.lines.some((l) => !l.service && !l.unitId) || priced.some((l) => l.vatRateBp === null || l.price.trim() === '')) e.lines = 'required';
  else if (d.lines.some((l) => { const q = parseStockQty(l.qty); return q === null || q <= 0; })) e.lines = 'invalidNumber';
  else if (priced.some((l) => { const p = parseMoney(l.price); return p === null || p < 0; })) e.lines = 'invalidAmount';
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
  const supplierRef = d.supplierRef.trim() || null;
  if (!rec) {
    const event = createEvent(d.seed);
    try {
      const id = (await client.callOp(purchaseOrdersCreate, { clientEventId: event.current, supplierId: d.supplier!.value, lines, expectedDate: d.expectedDate, supplierRef })).id;
      if (createEvents.get(d.seed) === event) createEvents.delete(d.seed);
      return id;
    } catch (e) {
      event.afterFailure(refusalOf(e));
      throw e;
    }
  }
  await saveDraft(rec, async () => found(await client.callOp(purchaseOrdersGet, { purchaseOrderId: rec.id, withRevision: true })),
    () => ({ purchaseOrderId: rec.id, lines, expectedDate: d.expectedDate, supplierRef }), (input) => client.callOp(purchaseOrdersUpdate, input));
  return rec.id;
}

// ---- choices ------------------------------------------------------------------------------------------

/** GA-04: the catalogue's active items, asked from the server as typed (items.pick: code or name, accents ignored). */
const items: Many2OneSource = purchasePicker('item', itemPickSource({ option: (h) => ({ value: h.id, label: h.name, baseUnitId: h.baseUnitId }) }));

// ---- states, buttons, smart buttons -------------------------------------------------------------------

/** Statusbar step of an order (A-03: Demande de prix › Envoyé › Bon de commande; Verrouillé / Annulé added). */
export function poStep(r: PurchaseOrder | null): string {
  if (!r || r.status === 'draft') return r?.rfqSentAt ? 'sentRfq' : 'draft';
  return r.status === 'sent' ? 'purchase' : r.status === 'closed' ? 'done' : 'cancel';
}

const act = (id: string, extra: Partial<FormAction<PurchaseOrder>> = {}): FormAction<PurchaseOrder> => ({ id, labelKey: k(`actions.${id}`), ...extra });

export const sendAction = (primary: boolean) =>
  act('confirm', {
    primary,
    keepOnPhone: true,
    needs: MANAGE,
    reloadOnDecided: true,
    doneKey: k('confirmed'),
    errorKeys: { empty_document: k('errors.empty_document'), invalid_event: k('errors.invalid_event'), vat_rate_retired: k('errors.vat_rate_retired') },
    run: (c, r) => withEvent(`send:${r.id}`, (clientEventId) => c.callOp(purchaseOrdersSend, { clientEventId, purchaseOrderId: r.id, ...expectedOf(r) })),
  });

export const cancelAction = act('cancel', {
  destructive: true,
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
  confirm: { titleKey: k('lockConfirm.title'), bodyKey: k('lockConfirm.body'), confirmKey: k('lockConfirm.confirm'), backKey: k('cancelConfirm.back'), danger: true },
  doneKey: k('locked'),
  run: (c, r) => c.callOp(purchaseOrdersClose, { purchaseOrderId: r.id }),
});

export const receiveAction = (primary: boolean) => act('receive', { primary, needs: RECEIPT_DRAFT_NEEDS, dialog: ReceiveDialog });
/** "Créer une facture" (A3d): bills.propose on the order's received, not yet billed quantities. */
export const createBillAction = (primary: boolean) => act('createBill', { primary, needs: ['purchases.draft'], dialog: CreateBillDialog });
/** "Imprimer des demandes de prix" = the server's rfq PDF (quantities and dates, no prices). */
const printRfqAction = (primary: boolean) => act('printRfq', { primary, pdf: 'rfq' });
/** Aperçu: the order as the supplier would read it (in the app only), the server's purchase_order PDF from there. */
const previewAction = act('preview', { opens: 'preview' });

/** Buttons per state as catalogued (A-03), with what our database has. */
export function poActions(r: PurchaseOrder | null): FormAction<PurchaseOrder>[] {
  const stub = (id: string, primary = false) => act(id, { stub: true, primary });
  if (!r) return [stub('email', true), stub('printRfq', true), stub('confirm'), stub('cancel')];
  switch (r.status) {
    case 'draft':
      return [act('email', { primary: true, needs: MANAGE, dialog: PurchaseSendDialog }), printRfqAction(true), sendAction(false), previewAction, cancelAction];
    case 'sent': {
      const toReceive = r.receiptStatus !== 'full' && r.lines.some(l => l.itemId !== null);
      const toBill = r.billingStatus === 'to_bill';
      return [
        ...(toReceive ? [receiveAction(true)] : []),
        act('emailPo', { needs: MANAGE, dialog: PurchaseSendDialog }),
        // as Odoo: offered while something received is not billed yet
        ...(toBill ? [createBillAction(!toReceive)] : []),
        previewAction,
        cancelAction,
        closeAction,
      ];
    }
    case 'closed':
      return [...(r.billingStatus === 'to_bill' ? [createBillAction(true)] : []), previewAction];
    default:
      return [previewAction];
  }
}

/**
 * Reçu N (receipts of the order, not cancelled) and Factures fournisseurs N (bills through its receipt lines).
 * One receipt opens it; several open the receipts list filtered on the order (receipts.list purchaseOrderId).
 */
export function poSmartButtons(r: PurchaseOrder): SmartButton[] {
  const live = r.receipts.filter((x) => x.status !== 'cancelled');
  const only = live.length === 1 ? live[0]! : live.length === 0 && r.receipts.length === 1 ? r.receipts[0]! : null;
  const target = only ? `/a/achats/receptions/${only.id}` : r.receipts.length > 1 ? `/a/achats/receptions?po=${encodeURIComponent(r.id)}` : null;
  const out: SmartButton[] = [];
  if (r.status !== 'draft' || r.receipts.length > 0) out.push({ id: 'receipts', labelKey: k('smart.receipts'), count: live.length, icon: 'truck', ...(target ? { to: target } : { inert: true }) });
  // L4: one bill opens it; several open the supplier's bills (bills.list cannot filter on an order)
  if (r.bills.length > 0) {
    const to = r.bills.length === 1 ? recordPath(BILL_PATH, r.bills[0]!.id) : listWith(BILL_PATH, 'supplier', r.supplierName);
    out.push({ id: 'bills', labelKey: k('smart.bills'), count: r.bills.length, icon: 'invoice', fit: true, to, needs: NEEDS.purchases });
  }
  return out;
}

const statusText = (map: Record<string, { labelKey: LabelKey }>, v: string) => i18n.t((map[v]?.labelKey ?? k('none')) as 'achats:form.none');

const stubField = (id: string): FieldDef<PoDraft, PurchaseOrder> => ({ id, labelKey: k(`fields.${id}`), widget: 'char', get: () => null, stub: true });

/** Description of a line: the item's name; an older typed line says it is kept as printed (read only). */
export function lineDescription(l: PoLineDraft): string {
  const name = l.item?.label ?? l.service?.label ?? '';
  return l.typed ? `${name} — ${i18n.t('form.line.typedNote', { ns: 'achats' })}` : name;
}

const edited = (l: PoLineDraft, patch: Partial<PoLineDraft>): PoLineDraft => ({ ...l, ...patch, savedHt: null });

export const PO_FORM: FormDef<PurchaseOrder, PoDraft, PoLineDraft> = {
  key: 'achats.po.form',
  document: {
    labelKey: k('subtitle.rfq'),
    totalLabels: {
      'achats:form.totals.ht': 'views:bureau.htCentimes',
      'achats:form.totals.vat': 'achats:measures.vat',
    },
    party: (r) => r.supplierName,
    details: RequestDetails,
    editNeeds: MANAGE,
    dates: (_r, d) => [{ labelKey: k('fields.expectedDate'), value: d.expectedDate }],
    // Confirmed orders need the full receiving and billing columns, including excess receipts.
    canReviewLines: (r) => r.status === 'draft',
  },
  usesCompany: true,
  refresh: 'document',
  editNeeds: MANAGE,
  useRecord(id) {
    const q = useOp(purchaseOrdersGet, { purchaseOrderId: id ?? NO_ID, withRevision: true }, { enabled: id !== null });
    return { data: q.data, isPending: q.isPending, error: q.error, refetch: () => void q.refetch() };
  },
  recordId: (r) => r.id,
  chatter: (r) => ({ recordType: 'purchase_order', recordId: r.id }),
  titleLabelKey: (r) => (r === null || r.status === 'draft' ? k('subtitle.rfq') : k('subtitle.po')),
  titleStar: true,
  title: (r) => (r ? poNumber(r) : null),
  toDraft: (r) => poDraft(r),
  duplicate(r, base, ctx) {
    const source = poDraft(r);
    const sameBasis = r.pricesIncludeVat === ctx.company?.pricesIncludeVat;
    return {
      ...base, supplier: source.supplier,
      lines: source.lines.map((l) => ({
        ...l, key: newKey(), received: null, over: null, billed: null, savedHt: null,
        // Old total-only entries need a new unit price and rate, never an inferred price.
        price: sameBasis && !l.typed ? l.price : '', typed: null,
      })),
    };
  },
  prefill: (state, base) => {
    const p = parsePoPrefill(state);
    return p ? poFromPrefill(base, p) : null;
  },
  validate: (d) => validatePo(d),
  save: savePo,
  saveErrorKeys: { invalid_transition: k('errors.notDraft'), invalid_event: k('errors.invalid_event'), invalid_rate: k('errors.invalid_rate'), vat_rate_retired: k('errors.vat_rate_retired'), invalid_amount: k('errors.invalid_amount') },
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
    return [
      // Imprimer › Bon de commande / Demande de prix: the server's PDFs (A3d kinds purchase_order / rfq)
      act('gear.print', { pdf: 'purchase_order' }),
      act('gear.printRfq', { pdf: 'rfq' }),
      // a sent order's reference often comes with the supplier's confirmation (a draft takes it in the field)
      ...(r.status === 'sent' ? [act('gear.supplierRef', { needs: MANAGE, dialog: SupplierRefDialog })] : []),
      act('gear.duplicate', { needs: MANAGE, opens: 'duplicate' }),
      shareRecord<PurchaseOrder>(),
      ...(r.status === 'draft' ? [act('gear.delete', {
        needs: MANAGE, destructive: true, doneKey: k('cancelled'),
        confirm: { titleKey: 'views:actionsMenu.removeDraft', bodyKey: 'views:actionsMenu.keepDraft', confirmKey: k('cancelConfirm.confirm'), backKey: k('cancelConfirm.back') },
        errorKeys: { invalid_transition: k('errors.notDraft'), invalid_event: k('errors.invalid_event') },
        run: (c, x) => withEvent(`remove:${x.id}`, (clientEventId) => c.callOp(purchaseOrdersCancel, { clientEventId, purchaseOrderId: x.id, draftOnly: true })),
      })] : []),
    ];
  },
  left: [
    {
      id: 'supplier',
      labelKey: k('fields.supplier'),
      widget: 'many2one',
      required: true,
      placeholderKey: k('fields.supplierPlaceholder'),
      opens: 'supplier',
      get: (d) => d.supplier,
      set: (d, v) => ({ ...d, supplier: (v as Option | null) ?? null }),
      // purchase_orders.update has no supplier: it is chosen once
      readOnly: (r) => r !== null,
      source: purchasePicker('supplier', suppliers),
    },
    { id: 'supplierRef', labelKey: k('fields.supplierRef'), widget: 'char', get: (d) => d.supplierRef, set: (d, v) => ({ ...d, supplierRef: String(v ?? '') }) },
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
        // HT or TTC unit prices: copied from the company when the order was made (0099)
        { id: 'pricesIncludeVat', labelKey: k('fields.pricesIncludeVat'), widget: 'char', get: (_d, r) => (r ? i18n.t(r.pricesIncludeVat ? 'form.pricesTtc' : 'form.pricesHt', { ns: 'achats' }) : null), readOnly: () => true, hidden: (r) => r === null },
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
    newLine: () => ({ key: newKey(), item: null, qty: '1', unitId: null, price: '', vatRateBp: DEFAULT_RATE, typed: null, savedHt: null, received: null, billed: null, over: null }),
    stubLinks: ['views:form.addSection', 'views:form.addNote', 'views:form.catalog'],
    // an older line typed as printed has no unit price to edit: shown as stored (it can be removed)
    lineReadOnly: (l) => l.typed !== null,
    columns: [
      { id: 'product', labelKey: k('line.product'), widget: 'many2one', width: 180, get: (l) => l.item, set: (l, v) => {
        const item = v as Option | null;
        return edited(l, { item, service: undefined, unitId: item?.baseUnitId ?? null });
      }, source: items, useDisplay: (l) => l.item?.label ?? l.service?.label ?? '' },
      { id: 'description', labelKey: k('line.description'), widget: 'char', get: lineDescription },
      { id: 'qty', labelKey: k('line.qty'), widget: 'number', positive: true, width: 90, get: (l) => l.qty, set: (l, v) => edited(l, { qty: String(v) }) },
      // 0732 (GA-03): a line received beyond its order says so: "999 · Reçu en trop +939" (orange), never a negative remainder
      { id: 'received', labelKey: k('line.received'), widget: 'number', width: 70, get: (l) => (l.received === null ? '' : qtyInput(l.received)), useDisplay: receivedText, useMark: overText },
      { id: 'billed', labelKey: k('line.billed'), widget: 'number', width: 70, get: (l) => (l.billed === null ? '' : qtyInput(l.billed)) },
      { id: 'unit', labelKey: k('line.unit'), widget: 'selection', width: 80, get: (l) => l.unitId, set: (l, v) => edited(l, { unitId: (v as string | null) ?? null }), useOptions: useUnitOptions },
      { id: 'price', labelKey: k('line.price'), widget: 'money', nonnegativePrice: true, width: 110, useHeaderSuffix: usePriceBasisLabel, get: (l) => l.price, set: (l, v) => edited(l, { price: String(v) }) },
      { id: 'vat', labelKey: k('line.taxes'), widget: 'selection', width: 110, get: (l) => l.vatRateBp, set: (l, v) => edited(l, { vatRateBp: (v as string | null) ?? null }),
        // VAT 2026: a purchase order / price request is dated today: only 0 / 10 / 20 % (a saved line keeps its rate)
        useOptions: useSalesVatOptions, useLineOptions: useSalesVatLineOptions },
      { id: 'ht', labelKey: k('line.subtotal'), widget: 'amount', width: 120, get: (l) => l.savedHt },
    ],
  },
  preview: {
    pdf: 'purchase_order',
    docKey: k('preview.doc'),
    partyKey: k('fields.supplier'),
    // a request has no number yet: the server's draft mark instead, as on its PDF
    number: (r) => r.displayNumber,
    mark: (r) => (r.status === 'draft' ? 'draft' : r.status === 'cancelled' ? 'cancelled' : null),
    customer: (r) => r.supplierName,
    partnerId: (r) => r.supplierId,
    pricesIncludeVat: (r) => r.pricesIncludeVat,
    dates: (r) => [
      { labelKey: k('fields.orderDate'), date: r.orderDate },
      { labelKey: k('fields.expectedDate'), date: r.expectedDate },
    ],
    lines: (r) => r.lines.map((l) => ({ key: l.poLineId, description: l.itemName, qty: l.qty, unitPriceCentimes: l.unitPriceCentimes, vatRateBp: l.vatRateBp, htCentimes: l.htCentimes })),
    awaitsAnswer: () => false,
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
