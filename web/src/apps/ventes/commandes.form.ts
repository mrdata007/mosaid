// Ventes › Commandes › Commandes — record (catalogue V-03 "Bon de commande", V-03-invoiced, V-03-cancelled).
// Backed by orders.get: the order, its lines with ordered / delivered / invoiced quantities, its delivery
// notes and invoices (smart buttons). An order's lines are written once by the database (no update), so
// the form is read-only. Live buttons: Aperçu (PDF kind order), Annuler (orders.cancel, asks first) and the
// lock as Odoo 17 (plan 4b verdict, 0059): "Verrouiller" (orders.lock) after Annuler on an open, unlocked
// order when the company setting "Verrouiller les ventes confirmées" is on; "Déverrouiller" (orders.unlock)
// in that place on a locked order, with Annuler gone (the database refuses a cancel while locked). Neither
// asks first (no dialog, as Odoo). All three writes need sales.manage (a shop phone never has it), take no
// PIN, and a refusal because the order already moved (invalid_transition) reloads it without an error box.
// A locked order stays "Bon de commande" and shows the grey "Verrouillé" pill. "Clôturer" left the screen
// (orders.close stays in the contract; it comes back with the delivery screens as "Solder le reliquat").
// N1: "Créer une livraison" (sales.manage) opens a dialog of what is left to deliver and makes a DRAFT delivery note
// (stock moves only when it is validated in Inventaire). V5: "Créer une facture" (sales.manage) opens the Créer les factures dialog; "Factures 1" opens the invoice.
// E-mail needs Ali's OK; PRO FORMA later (gaps file V-05).
// 1568 Facture d'acompte: "Créer une facture" also shows on an open order (locked too) with nothing to invoice yet (a
// deposit is asked before delivery); the order shows its deposit invoices, the deposit still to deduct, and a
// warning once closed or fully invoiced with a deposit left over (factures.deposit.tsx).
import { CustomerAddress } from './customer-address';
import { OrderCreditAlert } from './wholesale/CreditAlert';
import { CopyToQuoteDialog } from './order-copy';
import { OrderDeposits } from './factures.deposit';
import { createElement } from 'react';
import { OrderProFormaDialog, OrderSendDialog } from './sales-mail-dialog';
import { showStubs } from '../../views/replica';
import { shareRecord } from '../../views/form/share-record';
import { packagingCellOf } from './wholesale/lines';
import { percentText } from './wholesale/pricing';
import { ordersCancel, ordersGet, ordersLock, ordersUnlock, type OpOutput } from '@erp/contract';
import { useOp } from '../../api/query';
import { formatNumber2 } from '../../i18n/format';
import type { FormAction, FormDef, Option, SmartButton } from '../../views/form/types';
import { INVOICE_STATUS } from './commandes.list';
import { useCustomerBlock, useItemName, usePriceBasisLabel, useUnitOptions, useVatOptions } from './devis.form';
import { OrderInvoiceDialog } from './factures.dialog';
import { CreateDeliveryDialog } from './livraison.dialog';
import { canDeliver } from './livraison.logic';
import { DELIVERY_PATH, INVOICE_PATH, listWith, NEEDS, QUOTE_PATH, recordPath } from './links';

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
  /** GW2 (V-47): Rem.% kept on the line ("10,00"), '' = none; price is then the list price. */
  discount: string;
  vatRateBp: string;
  ht: number;
}

export interface OrderDraft {
  pricesIncludeVat?: boolean;
  customer: Option | null;
  lines: OrderLine[];
}

function toDraft(rec: Order | null): OrderDraft {
  if (!rec) return { customer: null, lines: [] };
  return {
    pricesIncludeVat: rec.pricesIncludeVat,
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
      // GW2: a line kept with its list price and Rem.% shows them (as the quote), else its net
      price: formatNumber2((l.discountBp !== null && l.discountBp !== undefined && l.listPriceCentimes !== null && l.listPriceCentimes !== undefined ? l.listPriceCentimes : l.unitPriceCentimes) / 100),
      discount: l.discountBp !== null && l.discountBp !== undefined && l.listPriceCentimes !== null && l.listPriceCentimes !== undefined ? percentText(l.discountBp) : '',
      vatRateBp: String(l.vatRateBp),
      ht: l.htCentimes,
    })),
  };
}

/** The statusbar step: open (locked or not) = "Bon de commande"; cancelled = "Annulé"; an old closed row keeps its "Clôturée" step. */
const stepOf = (r: Order | null): string => (r?.status === 'cancelled' ? 'cancelled' : r?.status === 'closed' ? 'closed' : 'sale');

const a = (id: string, extra: Partial<FormAction<Order>> = {}): FormAction<Order> => ({ id, labelKey: `ventes:commandeForm.actions.${id}` as FormAction<Order>['labelKey'], ...extra });

const MANAGE = ['sales.manage'] as const;
const named = (r: Order) => ({ number: r.displayNumber, customer: r.customerName });

/** Annuler (open orders only): orders.cancel; the order keeps its BC number. */
export const cancelAction: FormAction<Order> = a('cancel', {
  destructive: true,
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

/** Verrouiller (open, unlocked, setting on): orders.lock, no dialog. */
export const lockAction: FormAction<Order> = a('lock', {
  needs: MANAGE,
  reloadOn: ['invalid_transition'],
  run: (c, r) => c.callOp(ordersLock, { orderId: r.id }),
});

/** Déverrouiller (locked): orders.unlock, no dialog. */
export const unlockAction: FormAction<Order> = a('unlock', {
  needs: MANAGE,
  reloadOn: ['invalid_transition'],
  run: (c, r) => c.callOp(ordersUnlock, { orderId: r.id }),
});

/**
 * V-03 / V-03-invoiced: "Livraison N" and "Factures N" once there is one, and the quote it came from (L2 / L3 /
 * L4). One record opens it; several open their list on the order's customer (deliveries.list and invoices.list
 * cannot filter on an order: the customer's list holds them all). Delivery notes are Inventaire's screen: no
 * link without its rights.
 */
export function orderSmartButtons(r: Order): SmartButton[] {
  const out: SmartButton[] = [];
  if (r.quoteId) out.push({ id: 'quote', labelKey: 'ventes:commandeForm.smart.quote', count: null, icon: 'document', fit: true, to: recordPath(QUOTE_PATH, r.quoteId), needs: NEEDS.sales });
  if (r.deliveries.length > 0) {
    const to = r.deliveries.length === 1 ? recordPath(DELIVERY_PATH, r.deliveries[0]!.id) : listWith(DELIVERY_PATH, 'customer', r.customerName);
    out.push({ id: 'deliveries', labelKey: 'ventes:commandeForm.smart.deliveries', count: r.deliveries.length, icon: 'truck', to, needs: NEEDS.deliveries });
  }
  if (r.invoices.length > 0) {
    const to = r.invoices.length === 1 ? recordPath(INVOICE_PATH, r.invoices[0]!.id) : listWith(INVOICE_PATH, 'customer', r.customerName);
    out.push({ id: 'invoices', labelKey: 'ventes:commandeForm.smart.invoices', count: r.invoices.length, icon: 'invoice', to, needs: NEEDS.sales });
  }
  return out;
}

/** Above the order: the credit alert (GW2c), then its deposits (1568). */
export function OrderNotice({ rec }: { rec: Order }) {
  return createElement('div', null, createElement(OrderCreditAlert, { rec }), createElement(OrderDeposits, { rec }));
}

export const COMMANDE_FORM: FormDef<Order, OrderDraft, OrderLine> = {
  key: 'ventes.commandes.form',
  document: {
    labelKey: 'ventes:commandeForm.heading',
    dates: (r) => [{ labelKey: 'ventes:commandeForm.orderDate', value: r.orderDate }],
    canReviewLines: (r) => !r.locked,
    party: (r) => r.customerName,
    details: CustomerAddress,
    editNeeds: MANAGE,
  },
  refresh: 'document',
  usesCompany: true,
  // nothing left to deliver or invoice: no pinned button (never a second "facture pro forma" by default)
  markedPrimaryOnly: true,
  // GW2c (V-46): the credit alert while the order is open (its own amount excluded from the open orders)
  // 1568: then the order's deposit invoices and what is left to deduct
  notice: OrderNotice,
  // cancelled says so next to the number, red square + word as the list chip (a cancelled order is never locked)
  sheetBadge: (r) =>
    r.status === 'cancelled' ? { labelKey: 'ventes:commandeForm.steps.cancelled', icon: 'danger', tone: 'neutral' }
      : r.locked ? { labelKey: 'ventes:commandeForm.locked', icon: 'lock' } : null,
  // the list's "Statut de la facture" chip, under the number (a cancelled order says Annulé above instead)
  titleChip: (r) => (r.status === 'cancelled' ? null : (INVOICE_STATUS[r.invoiceStatus] ?? null)),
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
  // Open orders support a pro forma. Numbered orders can be emailed until cancellation.
  // The replica keeps its read-only composer and never makes a mail request.
  actions(r, ctx) {
    if (!r) return [];
    // Cancelled orders remain available for preview only.
    const preview = a('preview', { opens: 'preview' });
    if (r.status === 'cancelled') return [preview];
    const toInvoice = r.invoiceStatus === 'to_invoice';
    // 1568: a deposit can be asked on an open order (locked too: it is still invoiced) not fully invoiced
    const depositable = r.status === 'open' && r.invoiceStatus !== 'fully_invoiced';
    // N1 (stock): a draft delivery note from what is left to deliver; stock moves only when the note is validated
    const deliver = r.status === 'open' && canDeliver(r) ? [a('deliver', { primary: !toInvoice, needs: MANAGE, dialog: CreateDeliveryDialog })] : [];
    return [
      ...deliver,
      ...(toInvoice || depositable ? [a('invoice', { primary: toInvoice || !deliver.length, needs: MANAGE, dialog: OrderInvoiceDialog })] : []),
      ...(r.status === 'open' ? [a('proforma', { needs: MANAGE, dialog: OrderProFormaDialog })] : []),
      showStubs() ? a('email', { stub: true, opens: 'email', needs: MANAGE }) : a('email', { needs: MANAGE, dialog: OrderSendDialog }),
      preview,
      ...(r.status !== 'open' ? [] : r.locked ? [unlockAction] : [cancelAction, ...(ctx.company?.lockConfirmedOrders ? [lockAction] : [])]),
    ];
  },
  // All sales orders are confirmed, numbered records. Only the normal guarded cancellation can retire an open one.
  gear(r) {
    if (!r) return [];
    return [
      { id: 'print', labelKey: 'ventes:commandeForm.gear.print', pdf: 'order' },
      { id: 'duplicate', labelKey: 'ventes:commandeForm.gear.duplicate', needs: MANAGE, dialog: CopyToQuoteDialog },
      shareRecord<Order>(),
    ];
  },
  smartButtons: orderSmartButtons,
  left: [
    {
      id: 'customer',
      labelKey: 'ventes:commandeForm.customer',
      widget: 'many2one',
      opens: 'customer',
      get: (d) => d.customer,
      readOnly: () => true,
      hintAlways: true, // a warning or the record's data: stays written under the field (not behind the "i")
      useHint: (d) => useCustomerBlock(d.customer),
    },
    { id: 'billingAddress', labelKey: 'ventes:commandeForm.billingAddress', widget: 'many2one', get: () => null, stub: true },
    { id: 'deliveryAddress', labelKey: 'ventes:commandeForm.deliveryAddress', widget: 'many2one', get: () => null, stub: true },
  ],
  right: [
    { id: 'orderDate', labelKey: 'ventes:commandeForm.orderDate', widget: 'date', get: (_d, r) => r?.orderDate ?? null, readOnly: () => true },
    // GW3: the order's Vendeur (0166), read-only, once the server sends it
    { id: 'salesperson', labelKey: 'ventes:reps.salesperson', widget: 'char', get: (_d, r) => r?.salespersonName ?? '', readOnly: () => true, hidden: (r) => !r?.salespersonName },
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
    newLine: () => ({ key: 'none', item: null, description: '', qty: '', delivered: '', invoiced: '', unitId: null, price: '', discount: '', vatRateBp: '', ht: 0 }),
    stubLinks: [],
    // widths as measured (V-03 §5)
    columns: [
      { id: 'product', labelKey: 'ventes:commandeForm.line.product', widget: 'many2one', width: 112, wrap: true, get: (l) => l.item, useDisplay: (l) => useItemName(l.item?.value ?? null) || l.item?.label || '' },
      { id: 'description', labelKey: 'ventes:commandeForm.line.description', widget: 'char', wrap: true, get: (l) => l.description },
      { id: 'qty', labelKey: 'ventes:commandeForm.line.qty', widget: 'number', width: 70, get: (l) => l.qty },
      { id: 'delivered', labelKey: 'ventes:commandeForm.line.delivered', widget: 'number', width: 64, get: (l) => l.delivered },
      { id: 'invoiced', labelKey: 'ventes:commandeForm.line.invoiced', widget: 'number', width: 60, get: (l) => l.invoiced },
      { id: 'unit', labelKey: 'ventes:commandeForm.line.unit', widget: 'selection', width: 62, get: (l) => l.unitId, useOptions: useUnitOptions },
      // I-103 / I-104 (optional, hidden): the line's unit when it is a packaging, and its quantity
      { id: 'packagingQty', labelKey: 'ventes:wholesale.line.packagingQty', widget: 'number', width: 103, optional: 'hide', get: () => '', useDisplay: packagingCellOf('qty') },
      { id: 'packaging', labelKey: 'ventes:wholesale.line.packaging', widget: 'char', width: 140, optional: 'hide', get: () => '', useDisplay: packagingCellOf('name') },
      { id: 'price', labelKey: 'ventes:commandeForm.line.price', widget: 'money', width: 94, useHeaderSuffix: usePriceBasisLabel, get: (l) => l.price },
      // V-48: Rem.% (optional, hidden on the order: shown from the menu, and always once a line has a discount)
      { id: 'discount', labelKey: 'ventes:wholesale.line.discount', widget: 'number', width: 68, optional: 'hide', whenSet: true, get: (l) => l.discount },
      { id: 'vat', labelKey: 'ventes:commandeForm.line.vat', widget: 'selection', width: 96, get: (l) => l.vatRateBp, useOptions: useVatOptions },
      { id: 'ht', labelKey: 'ventes:commandeForm.line.ht', widget: 'amount', width: 128, get: (l) => l.ht },
    ],
  },
  preview: {
    pdf: 'order',
    docKey: 'ventes:commandeForm.preview.doc',
    number: (r) => r.displayNumber,
    mark: (r) => (r.status === 'cancelled' ? 'cancelled' : null),
    customer: (r) => r.customerName,
    partnerId: (r) => r.customerId,
    pricesIncludeVat: (r) => r.pricesIncludeVat,
    dates: (r) => [{ labelKey: 'ventes:commandeForm.orderDate', date: r.orderDate }],
    lines: (r) =>
      r.lines.map((l) => ({
        key: String(l.position),
        description: l.description,
        qty: l.qty,
        unitPriceCentimes: l.unitPriceCentimes,
        listPriceCentimes: l.listPriceCentimes ?? null,
        discountBp: l.discountBp ?? null,
        vatRateBp: l.vatRateBp,
        htCentimes: l.htCentimes,
      })),
    awaitsAnswer: () => false,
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
