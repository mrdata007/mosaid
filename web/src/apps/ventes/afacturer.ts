// Ventes › À facturer (V5).
// - Commandes à facturer (catalogue V-08): orders.list with the to_invoice filter always sent and never shown
//   as a facet (the reference's action domain), no Nouveau, the same columns as V-05; views in the
//   reference's order List · Calendar · Graphique · Tableau croisé dynamique · Kanban (Activity = stub).
//   Selection "Créer des factures" opens the V5 dialog; a row opens the order (its "Créer une facture").
// - Bons de livraison à facturer (Mosaid, no reference screen): deliveries.list filter to_invoice (posted
//   notes not on a live invoice yet); selection "Créer une facture" = one draft from the chosen notes
//   (invoices.create_from_deliveries; one customer, the database checks it). A row opens the note (the
//   Inventaire delivery form, screens.ts).
// - Commandes faisant l'objet d'une vente incitative (V-09): no upsell rule in the database, so the list is
//   always empty: the header and the reference's help box (verdict A3 V5-15).
import { i18n } from '../../i18n';
import { formatMoney } from '../../i18n/format';
import { deliveriesList } from '@erp/contract';
import type { AggregateViewDef, CalendarViewDef } from '../../views/analysis/types';
import { defineKanban } from '../../views/kanban/types';
import { defineEmptyList, defineList, type ColumnDef } from '../../views/list/types';
import type { SearchDef } from '../../views/search/model';
import type { LabelKey } from '../registry';
import { COMMANDES_CALENDAR, COMMANDES_GRAPH, COMMANDES_PIVOT } from './commandes.analysis';
import { COMMANDES_KANBAN } from './commandes.kanban';
import { COMMANDES_LIST } from './commandes.list';
import { DeliveriesInvoiceDialog, OrdersInvoiceDialog } from './factures.dialog';

const TO_INVOICE = [{ id: 'to_invoice', unless: [] }];

/** V-08 search: Filtres = Mes commandes; Regrouper par Client / Statut (as V-05); À facturer implicit. */
const A_FACTURER_SEARCH: SearchDef = {
  ...COMMANDES_LIST.search,
  filters: COMMANDES_LIST.search.filters.filter((f) => f.id !== 'to_invoice'),
  implicitFilters: TO_INVOICE,
};

export const A_FACTURER_LIST = defineList({
  ...COMMANDES_LIST,
  key: 'ventes.aFacturer.list',
  search: A_FACTURER_SEARCH,
  selectionSummary: rows => {
    if (rows.some(r => r.toInvoiceHtCentimes == null)) return '';
    const subtotal = rows.reduce((sum, r) => sum + (r.toInvoiceHtCentimes ?? 0), 0);
    return Number.isSafeInteger(subtotal) ? i18n.t('selectedNet', { ns: 'ventes', amount: formatMoney(subtotal) }) : '';
  },
  noCreate: true,
  newPath: undefined,
  // nothing to invoice is good news: say what lands here
  emptyHelp: { titleKey: 'ventes:aFacturer.empty.title', bodyKeys: ['ventes:aFacturer.empty.help'] },
  selectionActions: [{ id: 'createInvoices', labelKey: 'ventes:commandes.actions.createInvoices', stub: false, dialog: OrdersInvoiceDialog, needs: ['sales.manage'] }],
});

export const A_FACTURER_KANBAN = defineKanban({ ...COMMANDES_KANBAN, list: A_FACTURER_LIST });
const withSearch = (d: AggregateViewDef): AggregateViewDef => ({ ...d, search: A_FACTURER_SEARCH, prefsKey: A_FACTURER_LIST.key });
export const A_FACTURER_PIVOT = withSearch(COMMANDES_PIVOT);
export const A_FACTURER_GRAPH = withSearch(COMMANDES_GRAPH);
export const A_FACTURER_CALENDAR: CalendarViewDef<Parameters<typeof COMMANDES_CALENDAR.rowId>[0]> = { ...COMMANDES_CALENDAR, search: A_FACTURER_SEARCH, prefsKey: A_FACTURER_LIST.key };

// ---- Bons de livraison à facturer -------------------------------------------------------------

const d = (s: string) => `ventes:aFacturer.deliveries.${s}` as LabelKey;
const DELIVERY_STATUS = {
  draft: { tone: 'neutral', s: 'draft', labelKey: d('status.draft') },
  posted: { tone: 'success', s: 'ok', labelKey: d('status.posted') },
  cancelled: { tone: 'neutral', s: 'danger', labelKey: d('status.cancelled') },
} as const;

export const LIVRAISONS_A_FACTURER_LIST = defineList({
  op: deliveriesList,
  key: 'ventes.aFacturer.deliveries',
  phoneOrder: ['number', 'status', 'toInvoice', 'date', 'customer'],
  rowId: (r) => r.id,
  columns: [
    { id: 'number', labelKey: d('columns.number'), widget: 'text', value: (r) => r.displayNumber, sort: 'number', strong: true, width: 110 },
    { id: 'date', labelKey: d('columns.date'), widget: 'date', value: (r) => r.deliveryDate, sort: 'date', width: 160 },
    { id: 'customer', labelKey: d('columns.customer'), widget: 'text', value: (r) => r.customerName, sort: 'customer', grow: true },
    { id: 'status', labelKey: d('columns.status'), widget: 'badge', value: (r) => r.status, badge: (r) => DELIVERY_STATUS[r.status], width: 131 },
    { id: 'toInvoice', labelKey: 'ventes:deliveryTodo', widget: 'text', value: r => r.toInvoice ? i18n.t('deliveryTodo', { ns: 'ventes' }) : '—', width: 138 },
  ],
  search: {
    filters: [{ id: 'mine', labelKey: d('filters.mine'), group: 1 }],
    groupBys: [{ id: 'customer', labelKey: d('groupBy.customer') }],
    searchFields: [
      { id: 'customer', labelKey: d('search.customer') },
      { id: 'number', labelKey: d('search.number') },
    ],
    defaultFilters: [],
    implicitFilters: TO_INVOICE,
    maxGroupBys: 1,
  },
  sortFields: ['date', 'number', 'customer', 'status'],
  defaultSort: { field: 'date', dir: 'desc' },
  pageSize: 80,
  selectionActions: [{ id: 'createInvoice', labelKey: d('actions.createInvoice'), stub: false, dialog: DeliveriesInvoiceDialog, needs: ['sales.manage'] }],
  actionMenu: [],
  createStub: false,
  noCreate: true,
  emptyHelp: { titleKey: d('empty.title'), bodyKeys: [d('empty.help')] },
  // L5: a row opens the delivery note (Inventaire's form, here under Ventes: sales.view as deliveries.get)
});

// ---- V-09 Ventes incitatives ------------------------------------------------------------------

const col = (id: string, extra: Partial<ColumnDef<never>> = {}): ColumnDef<never> => ({
  id,
  labelKey: `ventes:commandes.columns.${id}` as LabelKey,
  widget: 'text',
  value: () => null,
  ...extra,
});

export const VENTES_INCITATIVES_LIST = defineEmptyList({
  key: 'ventes.ventesIncitatives',
  columns: [col('number', { width: 110 }), col('orderDate', { width: 160 }), col('customer', { grow: true }), col('activity', { width: 63 }), col('total', { width: 122 }), col('invoiceStatus', { width: 139 })],
  search: { filters: [], groupBys: [], searchFields: [], defaultFilters: [], maxGroupBys: 1 },
  sortFields: [],
  defaultSort: { field: 'date', dir: 'desc' },
  selectionActions: [],
  noCreate: true,
  emptyHelp: { titleKey: 'ventes:aFacturer.incitatives.title', bodyKeys: ['ventes:aFacturer.incitatives.p1', 'ventes:aFacturer.incitatives.p2'], exampleKey: 'ventes:aFacturer.incitatives.p2' },
});
