// Ventes › Commandes › Commandes — list (catalogue V-05 "Bons de commandes"). Backed by orders.list (S1,
// invoiceStatus and activityState from the database). Vendeur and the date filter are not in the database
// (gaps file V-05). "Nouveau" opens a new quote: an order is born from a quote (quotes.confirm), as in the
// reference where Nouveau on this list starts a quotation.
import { ordersList } from '@erp/contract';
import type { LabelKey } from '../registry';
import type { Status } from '../../mosaid/Shape';
import { defineList, type BadgeTone } from '../../views/list/types';
import { OrdersInvoiceDialog } from './factures.dialog';
import { showStubs } from '../../views/replica';

/** No `s` = a plain grey tag without a shape (never the draft's dashed document). */
type Badge = { tone: BadgeTone; s?: Status; labelKey: LabelKey };

/** "Statut de la facture" pill (V-05: À facturer #17a2b8 = info, Entièrement facturé #28a745 = success). */
export const INVOICE_STATUS: Record<string, Badge> = {
  to_invoice: { tone: 'info', s: 'info', labelKey: 'ventes:commandes.invoiceStatus.to_invoice' },
  fully_invoiced: { tone: 'success', s: 'ok', labelKey: 'ventes:commandes.invoiceStatus.fully_invoiced' },
  nothing_to_invoice: { tone: 'neutral', labelKey: 'ventes:commandes.invoiceStatus.nothing_to_invoice' },
};

/** The order's own status (open = "Bon de commande", closed = locked, cancelled grey as on quotes). */
export const ORDER_STATUS: Record<string, Badge> = {
  open: { tone: 'success', s: 'ok', labelKey: 'ventes:commandes.status.open' },
  closed: { tone: 'success', s: 'ok', labelKey: 'ventes:commandes.status.closed' },
  cancelled: { tone: 'neutral', s: 'danger', labelKey: 'ventes:commandes.status.cancelled' },
};

const invoiceBadge = (r: { invoiceStatus: string; status: string }): Badge =>
  r.status === 'cancelled' ? ORDER_STATUS.cancelled! : (INVOICE_STATUS[r.invoiceStatus] ?? INVOICE_STATUS.nothing_to_invoice!);

export const COMMANDES_LIST = defineList({
  op: ordersList,
  key: 'ventes.commandes.list',
  phoneCards: true,
  rowId: (r) => r.id,
  recordPreview: (r) => ({ id: r.id, name: r.customerName, number: r.displayNumber, status: r.status }),
  columns: [
    { id: 'number', labelKey: 'ventes:commandes.columns.number', widget: 'text', value: (r) => r.displayNumber, sort: 'number', strong: true, width: 110 }, // BC-2026-0211 (as the Devis list, W10c)
    { id: 'orderDate', labelKey: 'ventes:commandes.columns.orderDate', widget: 'date', value: (r) => r.orderDate, sort: 'date', optional: 'show', width: 160 },
    { id: 'customer', labelKey: 'ventes:commandes.columns.customer', widget: 'avatar', value: (r) => r.customerName, sort: 'customer', grow: true },
    { id: 'activity', labelKey: 'ventes:commandes.columns.activity', widget: 'activity', value: (r) => r.activityState, optional: 'show', width: 116 },
    { id: 'ht', labelKey: 'ventes:commandes.columns.ht', widget: 'money', value: (r) => r.htCentimes, optional: 'hide', groupSum: 'htCentimes', width: 122 },
    { id: 'toInvoice', labelKey: 'ventes:commandes.columns.toInvoice', widget: 'money', value: (r) => r.toInvoiceHtCentimes, optional: 'hide', width: 122 },
    { id: 'total', labelKey: 'ventes:commandes.columns.total', widget: 'money', value: (r) => r.ttcCentimes, sort: 'total', optional: 'show', groupSum: 'ttcCentimes', emphasis: true, info: (r) => r.invoiceStatus === 'to_invoice', width: 122 }, // V-05: totals of orders to invoice in the text-info colour
    {
      id: 'invoiceStatus',
      labelKey: 'ventes:commandes.columns.invoiceStatus',
      widget: 'badge',
      value: (r) => r.invoiceStatus,
      badge: invoiceBadge,
      optional: 'show',
      width: showStubs() ? 139 : 170,
    },
    {
      id: 'status',
      labelKey: 'ventes:commandes.columns.status',
      widget: 'badge',
      value: (r) => r.status,
      badge: (r) => ORDER_STATUS[r.status] ?? ORDER_STATUS.open!,
      sort: 'status',
      optional: 'hide',
      width: 131,
    },
  ],
  search: {
    filters: [
      { id: 'mine', labelKey: 'ventes:commandes.filters.mine', group: 1 },
      { id: 'to_invoice', labelKey: 'ventes:commandes.filters.toInvoice', group: 2 },
    ],
    groupBys: [
      { id: 'customer', labelKey: 'ventes:commandes.groupBy.customer' },
      { id: 'status', labelKey: 'ventes:commandes.groupBy.status' },
    ],
    searchFields: [
      { id: 'customer', labelKey: 'ventes:commandes.search.customer' },
      { id: 'number', labelKey: 'ventes:commandes.search.number' },
    ],
    // V-05: no default facet
    defaultFilters: [],
    maxGroupBys: 1,
  },
  sortFields: ['date', 'number', 'customer', 'total', 'status'],
  defaultSort: { field: 'date', dir: 'desc' },
  pageSize: 80,
  // V5: one draft per chosen order (one clientEventId per order, kept for the whole loop)
  selectionActions: [{ id: 'createInvoices', labelKey: 'ventes:commandes.actions.createInvoices', stub: false, dialog: OrdersInvoiceDialog, needs: ['sales.manage'] }],
  actionMenu: [{ id: 'cancel', labelKey: 'ventes:commandes.actions.cancel', stub: true }],
  createStub: false,
  createNeeds: ['sales.manage'],
  newPath: '/a/ventes/devis/new',
});
