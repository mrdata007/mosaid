// Achats › Analyse › Achats (catalogue A-20) on purchase_orders.aggregate: sums by the database (cancelled orders
// left out when no status is chosen). Graph (default, line by month, Total hors taxes) and pivot (rows = item:
// no product category in the database). Default facets as the reference: "Bons de commande" + the current month
// of the order date (our orders have one date: the order date; "Date de confirmation" = the same day).
// Stubs (replica build only): measures the op lacks (lines, average cost, days to confirm / receive, weights,
// quantities to bill / billed, volume), group-bys Pays / Responsable / Catégorie, Comparaison.
import { purchaseOrdersAggregate } from '@erp/contract';
import { i18n } from '../../i18n';
import type { AggregateViewDef, MeasureDef } from '../../views/analysis/types';
import { dateOptions, type SearchDef } from '../../views/search/model';
import type { LabelKey } from '../registry';
import { PO_DIMENSIONS, PO_STATUS } from './commandes.list';

const k = (s: string) => `achats:analyse.${s}` as LabelKey;
const monthName = (d: Date) => new Intl.DateTimeFormat(i18n.language === 'ar' ? 'ar-MA' : 'fr-MA', { month: 'long' }).format(d);

export function analyseSearch(today: Date): SearchDef {
  const options = dateOptions(today, monthName, (n) => i18n.t('search.quarter', { ns: 'views', n }));
  return {
    filters: [
      { id: 'rfq', labelKey: k('filters.rfq'), group: 1 },
      { id: 'orders', labelKey: k('filters.orders'), group: 1 },
      { id: 'date', labelKey: k('filters.date'), group: 2, single: true, options },
    ],
    groupBys: [
      { id: 'supplier', labelKey: k('groupBy.supplier') },
      { id: 'country', labelKey: k('groupBy.country'), stub: true },
      { id: 'buyer', labelKey: k('groupBy.buyer'), stub: true },
      { id: 'item', labelKey: k('groupBy.item') },
      { id: 'category', labelKey: k('groupBy.category'), stub: true },
      { id: 'status', labelKey: k('groupBy.status') },
      { id: 'month', labelKey: k('groupBy.month') },
    ],
    searchFields: [
      { id: 'supplier', labelKey: 'achats:search.supplier' },
      { id: 'number', labelKey: 'achats:search.number' },
    ],
    defaultFilters: ['orders', `date:${options[0]!.id}`],
    maxGroupBys: 1,
    wrapFacets: true,
  };
}

const stub = (key: string): MeasureDef => ({ id: null, labelKey: k(`measures.${key}`), stub: true });

/** A-20 Mesures in the reference's order; live = the op's sums. */
export const ANALYSE_MEASURES: MeasureDef[] = [
  stub('lines'),
  stub('avgCost'),
  stub('daysToConfirm'),
  stub('daysToReceive'),
  stub('weight'),
  stub('qtyToBill'),
  stub('qtyOrdered'),
  stub('qtyBilled'),
  stub('qtyReceived'),
  { id: 'ttcCentimes', labelKey: k('measures.total') },
  { id: 'htCentimes', labelKey: k('measures.ht') },
  stub('volume'),
  { id: 'count', labelKey: k('measures.count') },
];

function view(rows: string, graph?: AggregateViewDef['graph']): AggregateViewDef {
  return {
    search: analyseSearch(new Date()),
    prefsKey: 'achats.analyse',
    op: purchaseOrdersAggregate,
    opFilters: ['mine', 'to_receive', 'to_bill'],
    // Demandes de prix = drafts; Bons de commande = sent + closed
    filterMap: { rfq: ['draft'], orders: ['sent', 'closed'] },
    periodFilter: 'date',
    dimensions: PO_DIMENSIONS,
    groupByDimension: { supplier: 'supplier', item: 'item', status: 'status', month: 'month' },
    measures: ANALYSE_MEASURES,
    defaultMeasure: 'htCentimes',
    defaultRows: rows,
    valueLabelKey: (dim, key) => (dim === 'status' && key !== null && key in PO_STATUS ? PO_STATUS[key]!.labelKey : null),
    ...(graph ? { graph } : {}),
  };
}

export const ANALYSE_GRAPH = view('month', { mode: 'line' });
export const ANALYSE_PIVOT = view('item');
