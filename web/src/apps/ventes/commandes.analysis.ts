// Ventes › Commandes › Commandes — calendar, pivot, graph and activity views ("same views as V-01",
// catalogue V-05). Fed by orders.calendar (a period of at most 92 days, the list's filters and text search;
// app._order_list_match, 0057), orders.aggregate (filters mine / to_invoice, the list's text search, sums by
// the database) and the person's activities on sales orders.
import { ordersAggregate, ordersCalendar, type OpOutput } from '@erp/contract';
import { i18n } from '../../i18n';
import type { ActivityViewDef, AggregateViewDef, CalendarViewDef } from '../../views/analysis/types';
import type { LabelKey } from '../registry';
import { COMMANDES_LIST, INVOICE_STATUS, ORDER_STATUS } from './commandes.list';

const statusLabel = (dim: string, key: string | null): LabelKey | null => (dim === 'status' && key !== null && key in ORDER_STATUS ? ORDER_STATUS[key]!.labelKey : null);

/** Every filter of the list's search is one of the op's filters. */
const OP_FILTERS = ['mine', 'to_invoice'] as const;

const STATUS_FILTERS = ['open', 'closed', 'cancelled'];

/**
 * The filters sent to orders.aggregate. A cancelled order is not a sale (verdict V4 addendum A3): when the
 * person picked no status filter, the graph and pivot count open and closed orders only, as quotes leave
 * cancelled ones out since 0049. A status picked by hand (e.g. "Annulé") is sent as it is. The list and the
 * calendar keep every status. Goes away when 0058 makes it the server's default (p_hide_cancelled).
 */
export function aggregateFilters(filters: readonly string[]): string[] {
  return filters.some((f) => STATUS_FILTERS.includes(f)) ? [...filters] : [...filters, 'open', 'closed'];
}

const aggregate = (defaultRows: string): AggregateViewDef => ({
  search: COMMANDES_LIST.search,
  prefsKey: COMMANDES_LIST.key,
  op: ordersAggregate,
  opFilters: OP_FILTERS,
  sendFilters: aggregateFilters,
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

type CalRow = OpOutput<typeof ordersCalendar>['rows'][number];

/** Chip colour: cancelled grey, else the invoice status pill's (as the list's "Statut de la facture"). */
const calTone = (r: CalRow) => (r.status === 'cancelled' ? ORDER_STATUS.cancelled!.tone : (INVOICE_STATUS[r.invoiceStatus] ?? INVOICE_STATUS.nothing_to_invoice!).tone);

export const COMMANDES_CALENDAR: CalendarViewDef<CalRow> = {
  search: COMMANDES_LIST.search,
  prefsKey: COMMANDES_LIST.key,
  op: ordersCalendar,
  opFilters: OP_FILTERS,
  maxDays: 92,
  rows: (answer) => answer as OpOutput<typeof ordersCalendar>,
  rowId: (r) => r.id,
  date: (r) => r.date,
  label: (r) => i18n.t('devis.calendarLabel', { ns: 'ventes', customer: r.customerName, number: r.displayNumber }),
  tone: calTone,
};

export const COMMANDES_ACTIVITY: ActivityViewDef = {
  search: COMMANDES_LIST.search,
  prefsKey: COMMANDES_LIST.key,
  recordType: 'sales_order',
};
