// Ventes › Commandes › Commandes — record (catalogue V-03 "Bon de commande", V-03-invoiced, V-03-cancelled).
// Backed by orders.get: the order, its lines with ordered / delivered / invoiced quantities, its delivery
// notes and invoices (smart buttons). An order's lines are written once by the database (no update), so
// the form is read-only. Live buttons (verdict V4 Brief B + addendum): Aperçu (PDF kind order), Annuler
// (orders.cancel) and the gear's "Clôturer" (orders.close: no more deliveries, what was delivered stays
// invoiceable; never "Verrouiller"). Both writes need sales.manage, ask first naming the order and the
// customer, take no PIN (they move no money or stock, the database refuses a cancel once goods left or an
// invoice exists), and a refusal because the order already moved (invalid_transition) reloads it.
// Invoicing from an order is V5; e-mail needs Ali's OK; PRO FORMA later (gaps file V-05).
import { ordersCancel, ordersClose, ordersGet, type OpOutput } from '@erp/contract';
import { useOp } from '../../api/query';
import { formatNumber2 } from '../../i18n/format';
import type { FormAction, FormDef, Option } from '../../views/form/types';
import { useCustomerBlock, useItemName, useUnitOptions, useVatOptions } from './devis.form';

export type Order = NonNullable<OpOutput<typeof ordersGet>>;

export interface OrderLine {
  key: string;
  item: Option | null;
  description: string;
  qty: string;
  delivered: string;
  invoiced: string;
  unitId: string | null;
  price: string;
  vatRateBp: string;
  ht: number;
}

export interface OrderDraft {
  customer: Option | null;
  lines: OrderLine[];
}

function toDraft(rec: Order | null): OrderDraft {
  if (!rec) return { customer: null, lines: [] };
  return {
    customer: { value: rec.customerId, label: rec.customerName },
    lines: rec.lines.map((l) => ({
      key: `${rec.id}-${l.position}`,
      item: l.itemId ? { value: l.itemId, label: '' } : null,
      description: l.description,
      // read-only: shown as the reference prints them (1,00 · 308 333,33), never parsed back
      qty: formatNumber2(Number(l.qty)),
      // Livré / Facturé in the line's unit, as the server gives them (…LineQty); the web never converts.
      // A service line has no delivered quantity (null): the cell stays empty.
      delivered: l.deliveredLineQty === null ? '' : formatNumber2(Number(l.deliveredLineQty)),
      invoiced: formatNumber2(Number(l.invoicedLineQty)),
      unitId: l.unitId,
      price: formatNumber2(l.unitPriceCentimes / 100),
      vatRateBp: String(l.vatRateBp),
      ht: l.htCentimes,
    })),
  };
}

/** The statusbar step: open = "Bon de commande"; closed = our "Clôturée" step after it; cancelled = "Annulé". */
const stepOf = (r: Order | null): string => (r?.status === 'cancelled' ? 'cancelled' : r?.status === 'closed' ? 'closed' : 'sale');

const a = (id: string, extra: Partial<FormAction<Order>> = {}): FormAction<Order> => ({ id, labelKey: `ventes:commandeForm.actions.${id}` as FormAction<Order>['labelKey'], ...extra });

const MANAGE = ['sales.manage'] as const;
const named = (r: Order) => ({ number: r.displayNumber, customer: r.customerName });

/** Annuler (open orders only): orders.cancel; the order keeps its BC number. */
export const cancelAction: FormAction<Order> = a('cancel', {
  needs: MANAGE,
  confirm: {
    titleKey: 'ventes:commandeForm.cancelConfirm.title',
    bodyKey: 'ventes:commandeForm.cancelConfirm.body',
    confirmKey: 'ventes:commandeForm.cancelConfirm.confirm',
    backKey: 'ventes:commandeForm.confirmBack',
    values: named,
  },
  reloadOn: ['invalid_transition'],
  errorKeys: { document_linked: 'ventes:commandeForm.documentLinked' },
  run: (c, r) => c.callOp(ordersCancel, { orderId: r.id }),
});

/** Gear "Clôturer" (open orders only): orders.close, one way. */
export const closeAction: FormAction<Order> = {
  id: 'close',
  labelKey: 'ventes:commandeForm.gear.close',
  needs: MANAGE,
  confirm: {
    titleKey: 'ventes:commandeForm.closeConfirm.title',
    bodyKey: 'ventes:commandeForm.closeConfirm.body',
    confirmKey: 'ventes:commandeForm.closeConfirm.confirm',
    backKey: 'ventes:commandeForm.confirmBack',
    values: named,
  },
  reloadOn: ['invalid_transition'],
  run: (c, r) => c.callOp(ordersClose, { orderId: r.id }),
};

export const COMMANDE_FORM: FormDef<Order, OrderDraft, OrderLine> = {
  key: 'ventes.commandes.form',
  // V-03: "Nouveau" on an order starts a new quotation
  newPath: '/a/ventes/devis/new',
  useRecord(id) {
    const q = useOp(ordersGet, { orderId: id ?? '00000000-0000-4000-8000-000000000000' }, { enabled: id !== null });
    return { data: q.data, isPending: q.isPending, error: q.error, refetch: () => void q.refetch() };
  },
  recordId: (r) => r.id,
  chatter: (r) => ({ recordType: 'sales_order', recordId: r.id }),
  title: (r) => r?.displayNumber ?? null,
  toDraft,
  validate: () => ({}),
  // never called: the form is read-only (canEdit false), the database writes an order's lines once
  save: () => Promise.reject(new Error('orders are read-only')),
  canEdit: () => false,
  status: stepOf,
  steps: [
    { id: 'draft', labelKey: 'ventes:commandeForm.steps.draft' },
    { id: 'sent', labelKey: 'ventes:commandeForm.steps.sent' },
    { id: 'sale', labelKey: 'ventes:commandeForm.steps.sale' },
  ],
  extraSteps: [
    { id: 'closed', labelKey: 'ventes:commandeForm.steps.closed' },
    { id: 'cancelled', labelKey: 'ventes:commandeForm.steps.cancelled' },
  ],
  // Buttons per state as catalogued: to invoice (V-03) = Créer une facture primary; nothing / fully invoiced
  // (V-03-invoiced) = all grey; cancelled (V-03-cancelled) = PRO FORMA, Aperçu, Mettre en devis. Live:
  // Aperçu (every state) and Annuler (open only). Stubs: invoicing (V5), e-mail (Ali's OK), PRO FORMA
  // (later); "Mettre en devis" never becomes live (a cancelled order keeps its number; a new deal = a new quote).
  actions(r) {
    if (!r) return [];
    const preview = a('preview', { pdf: 'order' });
    if (r.status === 'cancelled') return [a('proforma', { stub: true }), preview, a('toQuote', { stub: true })];
    const toInvoice = r.invoiceStatus === 'to_invoice';
    return [
      ...(toInvoice ? [a('invoice', { primary: true, stub: true }), a('proforma', { stub: true })] : []),
      a('email', { stub: true }),
      preview,
      ...(r.status === 'open' ? [cancelAction] : []),
    ];
  },
  // Gear: "Clôturer" sits where the reference has "Verrouiller" (wanted difference, gaps V-05).
  gear(r) {
    if (!r) return [];
    const stub = (id: string): FormAction<Order> => ({ id, labelKey: `ventes:commandeForm.gear.${id}` as FormAction<Order>['labelKey'], stub: true });
    return [stub('print'), stub('duplicate'), stub('delete'), ...(r.status === 'open' ? [closeAction] : []), stub('share')];
  },
  // V-03 / V-03-invoiced: "Livraison N" and "Factures N", shown once there is one. No screen to open yet
  // (delivery notes: Inventaire; invoices: V5), so they are drawn without a target.
  smartButtons(r) {
    return [
      ...(r.deliveries.length > 0 ? [{ id: 'deliveries', labelKey: 'ventes:commandeForm.smart.deliveries' as const, count: r.deliveries.length, icon: 'truck' as const, inert: true }] : []),
      ...(r.invoices.length > 0 ? [{ id: 'invoices', labelKey: 'ventes:commandeForm.smart.invoices' as const, count: r.invoices.length, icon: 'invoice' as const, inert: true }] : []),
    ];
  },
  left: [
    {
      id: 'customer',
      labelKey: 'ventes:commandeForm.customer',
      widget: 'many2one',
      get: (d) => d.customer,
      readOnly: () => true,
      useHint: (d) => useCustomerBlock(d.customer),
    },
    { id: 'billingAddress', labelKey: 'ventes:commandeForm.billingAddress', widget: 'many2one', get: () => null, stub: true },
    { id: 'deliveryAddress', labelKey: 'ventes:commandeForm.deliveryAddress', widget: 'many2one', get: () => null, stub: true },
  ],
  right: [
    { id: 'orderDate', labelKey: 'ventes:commandeForm.orderDate', widget: 'date', get: (_d, r) => r?.orderDate ?? null, readOnly: () => true },
    { id: 'paymentTerms', labelKey: 'ventes:commandeForm.paymentTerms', widget: 'many2one', get: () => null, stub: true },
  ],
  tabs: [
    { id: 'lines', labelKey: 'ventes:commandeForm.tabLines' },
    { id: 'other', labelKey: 'ventes:commandeForm.tabOther', stub: true },
  ],
  lines: {
    get: (d) => d.lines,
    set: (d, lines) => ({ ...d, lines }),
    key: (l) => l.key,
    newLine: () => ({ key: 'none', item: null, description: '', qty: '', delivered: '', invoiced: '', unitId: null, price: '', vatRateBp: '', ht: 0 }),
    stubLinks: [],
    // widths as measured (V-03 §5)
    columns: [
      { id: 'product', labelKey: 'ventes:commandeForm.line.product', widget: 'many2one', width: 126, get: (l) => l.item, useDisplay: (l) => useItemName(l.item?.value ?? null) || l.item?.label || '' },
      { id: 'description', labelKey: 'ventes:commandeForm.line.description', widget: 'char', get: (l) => l.description },
      { id: 'qty', labelKey: 'ventes:commandeForm.line.qty', widget: 'number', width: 94, get: (l) => l.qty },
      { id: 'delivered', labelKey: 'ventes:commandeForm.line.delivered', widget: 'number', width: 94, get: (l) => l.delivered },
      { id: 'invoiced', labelKey: 'ventes:commandeForm.line.invoiced', widget: 'number', width: 94, get: (l) => l.invoiced },
      { id: 'unit', labelKey: 'ventes:commandeForm.line.unit', widget: 'selection', width: 53, get: (l) => l.unitId, useOptions: useUnitOptions },
      { id: 'price', labelKey: 'ventes:commandeForm.line.price', widget: 'money', width: 99, get: (l) => l.price },
      { id: 'vat', labelKey: 'ventes:commandeForm.line.vat', widget: 'selection', width: 126, get: (l) => l.vatRateBp, useOptions: useVatOptions },
      { id: 'ht', labelKey: 'ventes:commandeForm.line.ht', widget: 'amount', width: 106, get: (l) => l.ht },
    ],
  },
  totals: (r) =>
    r
      ? [
          { labelKey: 'ventes:commandeForm.totals.ht', centimes: r.htCentimes },
          { labelKey: 'ventes:commandeForm.totals.vat', centimes: r.vatCentimes },
          { labelKey: 'ventes:commandeForm.totals.ttc', centimes: r.ttcCentimes, big: true },
        ]
      : [],
};
