// Ventes › Commandes › Commandes — record (catalogue V-03 "Bon de commande", V-03-invoiced, V-03-cancelled).
// Backed by orders.get: the order, its lines with ordered / delivered / invoiced quantities, its delivery
// notes and invoices (smart buttons). An order's lines are written once by the database (no update), so
// the form is read-only. No order op writes yet: invoicing from an order is V5 (À facturer, not_live /
// check_required dialogs), cancelling / locking an order and its PDF have no op (gaps file V-05).
import { ordersGet, type OpOutput } from '@erp/contract';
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
      // a service line has no delivered quantity (null): the cell stays empty
      delivered: l.deliveredQty === null ? '' : formatNumber2(Number(l.deliveredQty)),
      invoiced: formatNumber2(Number(l.invoicedQty)),
      unitId: l.unitId,
      price: formatNumber2(l.unitPriceCentimes / 100),
      vatRateBp: String(l.vatRateBp),
      ht: l.htCentimes,
    })),
  };
}

/** Odoo's sale order states as the statusbar shows them; open and closed (locked) orders are both "Bon de commande". */
const stepOf = (r: Order | null): string => (r?.status === 'cancelled' ? 'cancelled' : 'sale');

const a = (id: string, extra: Partial<FormAction<Order>> = {}): FormAction<Order> => ({ id, labelKey: `ventes:commandeForm.actions.${id}` as FormAction<Order>['labelKey'], ...extra });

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
  extraSteps: [{ id: 'cancelled', labelKey: 'ventes:commandeForm.steps.cancelled' }],
  // Buttons per state as catalogued: to invoice (V-03) = Créer une facture primary; nothing / fully invoiced
  // (V-03-invoiced) = all grey; cancelled (V-03-cancelled) = PRO FORMA, Aperçu. Every one is a stub today:
  // invoicing from an order is V5, e-mail needs Ali's OK, and the order has no PDF / cancel op (gaps).
  actions(r) {
    if (!r) return [];
    if (r.status === 'cancelled') return [a('proforma', { stub: true }), a('preview', { stub: true })];
    const toInvoice = r.invoiceStatus === 'to_invoice';
    return [
      ...(toInvoice ? [a('invoice', { primary: true, stub: true }), a('proforma', { stub: true })] : []),
      a('email', { stub: true }),
      a('preview', { stub: true }),
      a('cancel', { stub: true }),
    ];
  },
  gear(r) {
    if (!r) return [];
    const stub = (id: string): FormAction<Order> => ({ id, labelKey: `ventes:commandeForm.gear.${id}` as FormAction<Order>['labelKey'], stub: true });
    return [stub('print'), stub('duplicate'), stub('delete'), stub('share')];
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
