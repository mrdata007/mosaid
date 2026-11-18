// Ventes › Commandes › Commandes — pivot, graph and activity views ("same views as V-01", catalogue V-05).
// Fed by orders.aggregate (filters mine / to_invoice, the list's text search, sums by the database) and the
// person's activities on sales orders. No calendar: there is no orders.calendar op (gaps file V-05).
import { ordersAggregate } from '@erp/contract';
import type { ActivityViewDef, AggregateViewDef } from '../../views/analysis/types';
import type { LabelKey } from '../registry';
import { COMMANDES_LIST, ORDER_STATUS } from './commandes.list';

const statusLabel = (dim: string, key: string | null): LabelKey | null => (dim === 'status' && key !== null && key in ORDER_STATUS ? ORDER_STATUS[key]!.labelKey : null);

/** Every filter of the list's search is one of the op's filters. */
const OP_FILTERS = ['mine', 'to_invoice'] as const;

const aggregate = (defaultRows: string): AggregateViewDef => ({
  search: COMMANDES_LIST.search,
  prefsKey: COMMANDES_LIST.key,
  op: ordersAggregate,
  opFilters: OP_FILTERS,
  dimensions: [
    { id: 'customer', labelKey: 'ventes:commandes.analysis.dimensions.customer' },
    { id: 'status', labelKey: 'ventes:commandes.analysis.dimensions.status' },
    { id: 'month', labelKey: 'ventes:commandes.analysis.dimensions.month' },
    { id: 'year', labelKey: 'ventes:commandes.analysis.dimensions.year' },
  ],
  groupByDimension: { customer: 'customer', status: 'status' },
  measures: [
    { id: 'htCentimes', labelKey: 'ventes:devis.analysis.measures.ht' },
    { id: 'vatCentimes', labelKey: 'ventes:devis.analysis.measures.vat' },
    { id: 'ttcCentimes', labelKey: 'ventes:devis.analysis.measures.ttc' },
    { id: 'count', labelKey: 'ventes:devis.analysis.measures.count' },
  ],
  defaultMeasure: 'ttcCentimes',
  defaultRows,
  valueLabelKey: statusLabel,
});

export const COMMANDES_PIVOT = aggregate('month');
export const COMMANDES_GRAPH = aggregate('customer');

export const COMMANDES_ACTIVITY: ActivityViewDef = {
  search: COMMANDES_LIST.search,
  prefsKey: COMMANDES_LIST.key,
  recordType: 'sales_order',
};
