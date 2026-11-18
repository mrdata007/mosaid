// Ventes › Commandes › Devis — pivot, graph, calendar and activity views (catalogue V-01-pivot, -graph,
// -calendar, -activity). Fed by the fixed ops quotes.aggregate (filters mine + status, dimensions status /
// customer / month / year, sums by the database), quotes.calendar (a period of at most 92 days) and the
// person's activities (activities.mine). The search is the list's (devis.list.ts).
import { quotesAggregate, quotesCalendar, type OpOutput } from '@erp/contract';
import { i18n } from '../../i18n';
import type { ActivityViewDef, AggregateViewDef, CalendarViewDef } from '../../views/analysis/types';
import type { LabelKey } from '../registry';
import { DEVIS_LIST, DEVIS_STATUS } from './devis.list';
import { listNumber } from './display-number';

const statusLabel = (dim: string, key: string | null): LabelKey | null => (dim === 'status' && key !== null && key in DEVIS_STATUS ? DEVIS_STATUS[key]!.labelKey : null);

const aggregate = (defaultRows: string): AggregateViewDef => ({
  search: DEVIS_LIST.search,
  prefsKey: DEVIS_LIST.key,
  op: quotesAggregate,
  opFilters: ['mine', 'draft', 'sent', 'accepted', 'refused', 'expired'],
  dimensions: [
    { id: 'customer', labelKey: 'ventes:devis.analysis.dimensions.customer' },
    { id: 'status', labelKey: 'ventes:devis.analysis.dimensions.status' },
    { id: 'month', labelKey: 'ventes:devis.analysis.dimensions.month' },
    { id: 'year', labelKey: 'ventes:devis.analysis.dimensions.year' },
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

/** G-18: rows = Date (months), column = Total, measure = Total. */
export const DEVIS_PIVOT = aggregate('month');
/** G-19: x = Client, measure Total. */
export const DEVIS_GRAPH = aggregate('customer');

type CalRow = OpOutput<typeof quotesCalendar>['rows'][number];
const STATUS_FILTERS = ['draft', 'sent', 'accepted', 'refused', 'expired'] as const;

export const DEVIS_CALENDAR: CalendarViewDef<CalRow> = {
  search: DEVIS_LIST.search,
  prefsKey: DEVIS_LIST.key,
  op: quotesCalendar,
  maxDays: 92,
  rows: (answer) => answer as OpOutput<typeof quotesCalendar>,
  rowId: (r) => r.id,
  date: (r) => r.date,
  label: (r) => i18n.t('devis.calendarLabel', { ns: 'ventes', customer: r.customerName, number: listNumber(r) }),
  tone: (r) => DEVIS_STATUS[r.status]?.tone ?? 'neutral',
  // quotes.calendar takes no filter: the status filters are read on each row; "Mes devis" cannot be (gaps)
  rowFilters: Object.fromEntries(STATUS_FILTERS.map((s) => [s, (r: CalRow) => r.status === s])),
  filterGroup: (id) => DEVIS_LIST.search.filters.find((f) => f.id === id)?.group ?? 0,
};

export const DEVIS_ACTIVITY: ActivityViewDef = {
  search: DEVIS_LIST.search,
  prefsKey: DEVIS_LIST.key,
  recordType: 'quote',
};
