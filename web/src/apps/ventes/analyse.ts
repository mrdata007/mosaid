// Ventes › Analyse (catalogue V-13 … V-16, plan Block 2 V7). Graph and pivot on orders.aggregate: sums made
// by the database (sales orders; 0058: no status filter = cancelled left out), filters / search as orders.list,
// period from the "Date de la commande" filter (default "365 derniers jours", as the reference's facet).
// What no op gives yet is a stub (replica build only, never a number): quotes in the analysis ("Devis"),
// "Entièrement facturé", per-line measures (quantities, HT facturé, discount, weight, volume), salesperson /
// product / team / country / sector / category / variant group-bys, the list of order lines (V-13 list),
// and the whole of V-15 (produits: no per-line aggregate). V-14 (par vendeurs) is live since 0166 (orders.aggregate
// dimension salesperson = the order's Vendeur), and so is the Vendeur group-by.
// The ops they need are listed in web/replica-spec/V-13-analyse-ventes.gaps.md.
import { ordersAggregate } from '@erp/contract';
import { i18n } from '../../i18n';
import type { AggregateViewDef, MeasureDef } from '../../views/analysis/types';
import { dateOptions, type SearchDef } from '../../views/search/model';
import type { LabelKey } from '../registry';
import { ORDER_STATUS } from './commandes.list';

const monthName = (d: Date) => new Intl.DateTimeFormat(i18n.language === 'ar' ? 'ar-MA' : 'fr-MA', { month: 'long' }).format(d);

/** The search of every Analyse action (V-13 Filtres / Regrouper par, in the reference's order). */
export function analyseSearch(today: Date, defaults: { orders: boolean }): SearchDef {
  return {
    filters: [
      { id: 'quotes', labelKey: 'ventes:analyse.filters.quotes', group: 1, stub: true },
      { id: 'orders', labelKey: 'ventes:analyse.filters.orders', group: 1 },
      {
        id: 'date',
        labelKey: 'ventes:analyse.filters.date',
        group: 2,
        single: true,
        options: [
          {
            id: '365d',
            get label() {
              return i18n.t('analyse.filters.last365', { ns: 'ventes' });
            },
          },
          ...dateOptions(today, monthName, (n) => i18n.t('search.quarter', { ns: 'views', n })),
        ],
      },
      { id: 'to_invoice', labelKey: 'ventes:analyse.filters.toInvoice', group: 3 },
      { id: 'fully_invoiced', labelKey: 'ventes:analyse.filters.fullyInvoiced', group: 3, stub: true },
    ],
    groupBys: [
      { id: 'salesperson', labelKey: 'ventes:analyse.groupBy.salesperson' },
      { id: 'team', labelKey: 'ventes:analyse.groupBy.team', stub: true },
      { id: 'customer', labelKey: 'ventes:analyse.groupBy.customer' },
      { id: 'country', labelKey: 'ventes:analyse.groupBy.country', stub: true },
      { id: 'sector', labelKey: 'ventes:analyse.groupBy.sector', stub: true },
      { id: 'product', labelKey: 'ventes:analyse.groupBy.product', stub: true },
      { id: 'variant', labelKey: 'ventes:analyse.groupBy.variant', stub: true },
      { id: 'category', labelKey: 'ventes:analyse.groupBy.category', stub: true },
      { id: 'status', labelKey: 'ventes:analyse.groupBy.status' },
      { id: 'month', labelKey: 'ventes:analyse.groupBy.date' },
    ],
    // a long tag ("Date de la commande : 365 derniers jours") takes its own row (controlpanel.css)
    wrapFacets: true,
    searchFields: [
      { id: 'customer', labelKey: 'ventes:commandes.search.customer' },
      { id: 'number', labelKey: 'ventes:commandes.search.number' },
    ],
    // V-13 / V-15: "Bons de commandes" + "Date de la commande : 365 derniers jours"; V-14 / V-16: the date only
    defaultFilters: [...(defaults.orders ? ['orders'] : []), 'date:365d'],
    maxGroupBys: 1,
  };
}

const m = (key: string): LabelKey => `ventes:analyse.measures.${key}` as LabelKey;
const stub = (key: string): MeasureDef => ({ id: null, labelKey: m(key), stub: true });

/** Mesures in the reference's order (V-13); live ones are the op's columns. */
export const ANALYSE_MEASURES: MeasureDef[] = [
  stub('lines'),
  stub('discount'),
  { id: 'toInvoiceHtCentimes', labelKey: m('toInvoiceHt') },
  stub('invoicedHt'),
  stub('weight'),
  stub('qtyToInvoice'),
  stub('qtyToDeliver'),
  stub('qtyOrdered'),
  stub('qtyInvoiced'),
  stub('qtyDelivered'),
  stub('discountPct'),
  { id: 'ttcCentimes', labelKey: m('total') },
  { id: 'htCentimes', labelKey: m('ht') },
  stub('volume'),
  { id: 'count', labelKey: m('count') },
];

const statusLabel = (dim: string, key: string | null): LabelKey | null => (dim === 'status' && key !== null && key in ORDER_STATUS ? ORDER_STATUS[key]!.labelKey : null);

export function analyseView(o: { key: string; search: SearchDef; rows: string; graph?: AggregateViewDef['graph']; stub?: true }): AggregateViewDef {
  return {
    search: o.search,
    prefsKey: o.key,
    op: ordersAggregate,
    opFilters: ['to_invoice'],
    // "Bons de commandes" = every order but the cancelled ones (the same rows as no status filter, 0058)
    filterMap: { orders: ['open', 'closed'] },
    periodFilter: 'date',
    dimensions: [
      { id: 'customer', labelKey: 'ventes:commandes.analysis.dimensions.customer' },
      { id: 'salesperson', labelKey: 'ventes:commandes.analysis.dimensions.salesperson' },
      { id: 'status', labelKey: 'ventes:commandes.analysis.dimensions.status' },
      { id: 'month', labelKey: 'ventes:commandes.analysis.dimensions.month' },
      { id: 'year', labelKey: 'ventes:commandes.analysis.dimensions.year' },
    ],
    groupByDimension: { customer: 'customer', salesperson: 'salesperson', status: 'status', month: 'month' },
    measures: ANALYSE_MEASURES,
    defaultMeasure: 'htCentimes',
    defaultRows: o.rows,
    valueLabelKey: statusLabel,
    ...(o.graph ? { graph: o.graph } : {}),
    ...(o.stub ? { stub: o.stub } : {}),
  };
}

const today = new Date();
const withOrders = analyseSearch(today, { orders: true });
const dateOnly = analyseSearch(today, { orders: false });

// V-13: line chart by order date (the op's finest date step is the month), pivot rows by month
export const ANALYSE_VENTES_GRAPH = analyseView({ key: 'ventes.analyse.ventes', search: withOrders, rows: 'month', graph: { mode: 'line' } });
export const ANALYSE_VENTES_PIVOT = analyseView({ key: 'ventes.analyse.ventes', search: withOrders, rows: 'month' });
// V-14: bars per salesperson, sorted descending (0166 orders.aggregate dimension salesperson)
export const ANALYSE_VENDEURS_GRAPH = analyseView({ key: 'ventes.analyse.vendeurs', search: dateOnly, rows: 'salesperson', graph: { order: 'desc' } });
export const ANALYSE_VENDEURS_PIVOT = analyseView({ key: 'ventes.analyse.vendeurs', search: dateOnly, rows: 'salesperson' });
// V-15: pie per product — no per-line aggregate yet: stub
export const ANALYSE_PRODUITS_GRAPH = analyseView({ key: 'ventes.analyse.produits', search: withOrders, rows: 'customer', graph: { mode: 'pie' }, stub: true });
export const ANALYSE_PRODUITS_PIVOT = analyseView({ key: 'ventes.analyse.produits', search: withOrders, rows: 'customer', stub: true });
// V-16: bars per customer, sorted descending (the "Client" group-by facet comes from the action's initialQuery)
export const ANALYSE_CLIENTS_GRAPH = analyseView({ key: 'ventes.analyse.clients', search: dateOnly, rows: 'customer', graph: { order: 'desc' } });
export const ANALYSE_CLIENTS_PIVOT = analyseView({ key: 'ventes.analyse.clients', search: dateOnly, rows: 'customer' });
