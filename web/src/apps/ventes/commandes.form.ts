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
// V5: "Créer une facture" (sales.manage) opens the Créer les factures dialog; "Factures 1" opens the invoice.
// E-mail needs Ali's OK; PRO FORMA later (gaps file V-05).
import { OrderCreditAlert } from './wholesale/CreditAlert';
import { packagingCellOf } from './wholesale/lines';
import { percentText } from './wholesale/pricing';
import { ordersCancel, ordersGet, ordersLock, ordersUnlock, type OpOutput } from '@erp/contract';
import { useOp } from '../../api/query';
import { formatNumber2 } from '../../i18n/format';
import type { FormAction, FormDef, Option } from '../../views/form/types';
import { useCustomerBlock, useItemName, useUnitOptions, useVatOptions } from './devis.form';
import { INVOICE_PATH, OrderInvoiceDialog } from './factures.dialog';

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

export const COMMANDE_FORM: FormDef<Order, OrderDraft, OrderLine> = {
  key: 'ventes.commandes.form',
  usesCompany: true,
  // GW2c (V-46): the credit alert while the order is open (its own amount excluded from the open orders)
  notice: OrderCreditAlert,
  sheetBadge: (r) => (r.locked ? { labelKey: 'ventes:commandeForm.locked', icon: 'lock' } : null),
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
  // Aperçu (every state), Annuler (open, unlocked), Verrouiller / Déverrouiller after it (Odoo 17 header).
  // With the setting off (the default and the reference account) an unlocked order shows no lock button,
  // so the form equals the catalogued V-03. Live since V5: Créer une facture. Stubs: e-mail (Ali's OK), PRO FORMA (later);
  // "Mettre en devis" never becomes live (a cancelled order keeps its number; a new deal = a new quote).
  actions(r, ctx) {
    if (!r) return [];
    // V9: Aperçu = the order as the customer would see it (in the app only); e-mail = stub, composer preview
    // in the replica build only (no e-mail is sent)
    const preview = a('preview', { opens: 'preview' });
    if (r.status === 'cancelled') return [a('proforma', { stub: true }), preview, a('toQuote', { stub: true })];
    const toInvoice = r.invoiceStatus === 'to_invoice';
    return [
      ...(toInvoice ? [a('invoice', { primary: true, needs: MANAGE, dialog: OrderInvoiceDialog }), a('proforma', { stub: true })] : []),
      a('email', { stub: true, opens: 'email' }),
      preview,
      ...(r.status !== 'open' ? [] : r.locked ? [unlockAction] : [cancelAction, ...(ctx.company?.lockConfirmedOrders ? [lockAction] : [])]),
    ];
  },
  // Gear: the catalogued entries (V-03-gear), stubs in the replica build only.
  gear(r) {
    if (!r) return [];
    const stub = (id: string): FormAction<Order> => ({ id, labelKey: `ventes:commandeForm.gear.${id}` as FormAction<Order>['labelKey'], stub: true });
    // V9: Imprimer = the server's order PDF ("Bon de commande"; ANNULÉ on a cancelled order)
    return [{ id: 'print', labelKey: 'ventes:commandeForm.gear.print', pdf: 'order' }, stub('duplicate'), stub('delete'), stub('share')];
  },
  // V-03 / V-03-invoiced: "Livraison N" and "Factures N", shown once there is one. No screen to open yet
  // (delivery notes: Inventaire; invoices: V5), so they are drawn without a target.
  smartButtons(r) {
    return [
      ...(r.deliveries.length > 0 ? [{ id: 'deliveries', labelKey: 'ventes:commandeForm.smart.deliveries' as const, count: r.deliveries.length, icon: 'truck' as const, inert: true }] : []),
      // V5: one invoice opens it; several stay inert until the invoice list can filter on an order
      ...(r.invoices.length > 0
        ? [{ id: 'invoices', labelKey: 'ventes:commandeForm.smart.invoices' as const, count: r.invoices.length, icon: 'invoice' as const, ...(r.invoices.length === 1 ? { to: `${INVOICE_PATH}/${encodeURIComponent(r.invoices[0]!.id)}` } : { inert: true }) }]
        : []),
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
      { id: 'product', labelKey: 'ventes:commandeForm.line.product', widget: 'many2one', width: 126, get: (l) => l.item, useDisplay: (l) => useItemName(l.item?.value ?? null) || l.item?.label || '' },
      { id: 'description', labelKey: 'ventes:commandeForm.line.description', widget: 'char', get: (l) => l.description },
      { id: 'qty', labelKey: 'ventes:commandeForm.line.qty', widget: 'number', width: 94, get: (l) => l.qty },
      { id: 'delivered', labelKey: 'ventes:commandeForm.line.delivered', widget: 'number', width: 94, get: (l) => l.delivered },
      { id: 'invoiced', labelKey: 'ventes:commandeForm.line.invoiced', widget: 'number', width: 94, get: (l) => l.invoiced },
      { id: 'unit', labelKey: 'ventes:commandeForm.line.unit', widget: 'selection', width: 53, get: (l) => l.unitId, useOptions: useUnitOptions },
      // I-103 / I-104 (optional, hidden): the line's unit when it is a packaging, and its quantity
      { id: 'packagingQty', labelKey: 'ventes:wholesale.line.packagingQty', widget: 'number', width: 103, optional: 'hide', get: () => '', useDisplay: packagingCellOf('qty') },
      { id: 'packaging', labelKey: 'ventes:wholesale.line.packaging', widget: 'char', width: 140, optional: 'hide', get: () => '', useDisplay: packagingCellOf('name') },
      { id: 'price', labelKey: 'ventes:commandeForm.line.price', widget: 'money', width: 99, get: (l) => l.price },
      // V-48: Rem.% (optional, hidden on the order: shown from the menu)
      { id: 'discount', labelKey: 'ventes:wholesale.line.discount', widget: 'number', width: 80, optional: 'hide', get: (l) => l.discount },
      { id: 'vat', labelKey: 'ventes:commandeForm.line.vat', widget: 'selection', width: 126, get: (l) => l.vatRateBp, useOptions: useVatOptions },
      { id: 'ht', labelKey: 'ventes:commandeForm.line.ht', widget: 'amount', width: 106, get: (l) => l.ht },
    ],
  },
  preview: {
    pdf: 'order',
    docKey: 'ventes:commandeForm.preview.doc',
    number: (r) => r.displayNumber,
    mark: (r) => (r.status === 'cancelled' ? 'cancelled' : null),
    customer: (r) => r.customerName,
    dates: (r) => [{ labelKey: 'ventes:commandeForm.orderDate', date: r.orderDate }],
    lines: (r) => r.lines.map((l) => ({ key: String(l.position), description: l.description, qty: l.qty, unitPriceCentimes: l.unitPriceCentimes, vatRateBp: l.vatRateBp, htCentimes: l.htCentimes })),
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
