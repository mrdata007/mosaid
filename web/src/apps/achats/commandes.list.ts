// Achats › Commandes › Demandes de prix (catalogue A-01) and Bons de commande (A-02) on purchase_orders.list
// (A3c: buyer, receipt / billing status, HT from the database). Kanban, pivot, graph and calendar on the same
// search (purchase_orders.aggregate / .calendar; the aggregate leaves cancelled orders out when no status is
// chosen). The KPI header (purchase_orders.kpis) sits on the RFQ list and kanban only, as the reference.
// Our database has one order step: draft = "Demande de prix", sent = "Bon de commande" (numbered when
// confirmed), closed = "Verrouillé", cancelled = "Annulé". A3d (0099): the printed number (BCF-YYYY-NNNN) is the
// database's displayNumber, the activity clock its activityState, the KPI tiles its waiting / late filters.
import { purchaseOrdersAggregate, purchaseOrdersCalendar, purchaseOrdersList, type OpOutput } from '@erp/contract';
import { i18n } from '../../i18n';
import type { Status } from '../../mosaid/Shape';
import type { ActivityViewDef, AggregateViewDef, CalendarViewDef } from '../../views/analysis/types';
import { defineKanban } from '../../views/kanban/types';
import { defineList, type BadgeTone, type ColumnDef, type ListViewDef } from '../../views/list/types';
import { formatDateValue } from '../../views/list/widgets';
import type { SearchDef } from '../../views/search/model';
import type { LabelKey } from '../registry';
import { PoKpis } from './kpis';
import { showStubs } from '../../views/replica';

type Badge = { tone: BadgeTone; s: Status; labelKey: LabelKey };
export type PoRow = OpOutput<typeof purchaseOrdersList>['rows'][number];
const k = (s: string) => `achats:${s}` as LabelKey;

/** Statut pill (A-01: Demande de prix info, Bon de commande success; Verrouillé, Annulé grey). */
export const PO_STATUS: Record<string, Badge> = {
  draft: { tone: 'info', s: 'draft', labelKey: k('status.draft') },
  sent: { tone: 'success', s: 'ok', labelKey: k('status.sent') },
  closed: { tone: 'neutral', s: 'ok', labelKey: k('status.closed') },
  cancelled: { tone: 'neutral', s: 'danger', labelKey: k('status.cancelled') },
};

/** Statut de la réception / de facturation (A-02: Rien à facturer grey; À facturer info; Entièrement facturé success). */
export const RECEIPT_STATUS: Record<string, Badge> = {
  nothing: { tone: 'neutral', s: 'draft', labelKey: k('receiptStatus.nothing') },
  not_required: { tone: 'neutral', s: 'draft', labelKey: k('receiptStatus.notRequired') },
  partial: { tone: 'warning', s: 'warn', labelKey: k('receiptStatus.partial') },
  full: { tone: 'success', s: 'ok', labelKey: k('receiptStatus.full') },
};
export const BILLING_STATUS: Record<string, Badge> = {
  nothing_to_bill: { tone: 'neutral', s: 'draft', labelKey: k('billingStatus.nothing_to_bill') },
  to_bill: { tone: 'info', s: 'info', labelKey: k('billingStatus.to_bill') },
  fully_billed: { tone: 'success', s: 'ok', labelKey: k('billingStatus.fully_billed') },
};

/** The order's printed number as the database builds it ("BCF-2026-0012"); a draft has none ("Brouillon"). */
export function poNumber(r: { displayNumber: string | null }): string {
  return r.displayNumber ?? i18n.t('draftNumber', { ns: 'achats' });
}

const draftRow = (r: PoRow) => r.status === 'draft';
const sentRfq: Badge = { tone: 'info', s: 'info', labelKey: k('form.steps.sentRfq') };
const poBadge = (r: PoRow) => r.status === 'draft' && r.rfqSentAt ? sentRfq : PO_STATUS[r.status];

const filters = {
  mine: { id: 'mine', labelKey: k('filters.mine'), group: 1 },
  draft: { id: 'draft', labelKey: k('filters.draft'), group: 2 },
  sent: { id: 'sent', labelKey: k('filters.sent'), group: 2 },
  closed: { id: 'closed', labelKey: k('filters.closed'), group: 2 },
  cancelled: { id: 'cancelled', labelKey: k('filters.cancelled'), group: 2 },
  toReceive: { id: 'to_receive', labelKey: k('filters.toReceive'), group: 3 },
  toBill: { id: 'to_bill', labelKey: k('filters.toBill'), group: 3 },
  // the KPI tiles' filters (A3d: the SQL of purchase_orders.kpis, word for word)
  toSend: { id: 'to_send', labelKey: k('kpis.toSend'), group: 4 },
  waiting: { id: 'waiting', labelKey: k('filters.waiting'), group: 4 },
  late: { id: 'late', labelKey: k('filters.late'), group: 4 },
};

function search(kind: 'rfq' | 'po'): SearchDef {
  return {
    filters:
      kind === 'rfq'
        ? [filters.mine, filters.draft, filters.sent, filters.closed, filters.cancelled, filters.toReceive, filters.toBill, filters.toSend, filters.waiting, filters.late]
        : [{ ...filters.mine, labelKey: k('filters.mineOrders') }, filters.toReceive, filters.toBill],
    groupBys: [
      { id: 'supplier', labelKey: k('groupBy.supplier') },
      { id: 'status', labelKey: k('groupBy.status') },
    ],
    searchFields: [
      { id: 'supplier', labelKey: k('search.supplier') },
      { id: 'number', labelKey: k('search.number') },
    ],
    // A-01: no default facet (every order, every state); A-02: confirmed orders (sent + closed) without a facet
    defaultFilters: [],
    ...(kind === 'po' ? { implicitFilters: [{ id: 'sent', unless: [] }, { id: 'closed', unless: [] }] } : {}),
    maxGroupBys: 1,
  };
}

const statusCol: ColumnDef<PoRow> = {
  id: 'status',
  labelKey: k('columns.status'),
  widget: 'badge',
  singleLineBadge: true,
  value: (r) => r.status,
  badge: (r) => poBadge(r) ?? null,
  sort: 'status',
  optional: 'show',
  width: 152,
};
const billingCol = (optional: 'show' | 'hide'): ColumnDef<PoRow> => ({
  id: 'billingStatus',
  labelKey: k('columns.billingStatus'),
  widget: 'badge',
  value: (r) => r.billingStatus,
  badge: (r) => BILLING_STATUS[r.billingStatus] ?? null,
  optional,
  singleLineBadge: !showStubs(),
  width: 152,
});

/** Activités: the clock of the worst planned activity (A3d activityState). */
const activityCol: ColumnDef<PoRow> = { id: 'activity', labelKey: k('columns.activity'), widget: 'activity', value: (r) => r.activityState, optional: 'show', width: 63 };

function poList(kind: 'rfq' | 'po'): ListViewDef<typeof purchaseOrdersList> {
  const rfq = kind === 'rfq';
  const columns: ColumnDef<PoRow>[] = [
    { id: 'number', labelKey: k('columns.number'), widget: 'text', value: poNumber, sort: 'number', strong: true, width: 110, info: draftRow },
    ...(rfq ? [] : [{ id: 'orderDate', labelKey: k('columns.confirmDate'), phoneLabelKey: k('columns.phoneConfirmation'), widget: 'date', value: (r: PoRow) => r.orderDate, sort: 'date', width: 156 } satisfies ColumnDef<PoRow>]),
    { id: 'supplier', labelKey: k('columns.supplier'), widget: 'text', value: (r) => r.supplierName, sort: 'supplier', grow: true, strong: true, info: draftRow },
    { id: 'buyer', labelKey: k('columns.buyer'), widget: 'avatar', value: (r) => r.buyerName, optional: 'show', width: 120 },
    ...(rfq ? [{ id: 'orderDate', labelKey: k('columns.orderDate'), phoneLabelKey: k('columns.phoneDeadline'), widget: 'date', value: (r: PoRow) => r.orderDate, sort: 'date', optional: 'show', width: 175, info: draftRow } satisfies ColumnDef<PoRow>] : []),
    activityCol,
    { id: 'ht', labelKey: k('columns.ht'), widget: 'money', value: (r) => r.htCentimes, optional: 'hide', groupSum: 'htCentimes', width: 122, info: draftRow },
    { id: 'total', labelKey: k('columns.total'), widget: 'money', value: (r) => r.totalCentimes, sort: 'total', groupSum: 'ttcCentimes', emphasis: true, optional: 'show', width: 122, info: draftRow },
    { id: 'receiptStatus', labelKey: k('columns.receiptStatus'), widget: 'badge', value: (r) => r.receiptStatus, badge: (r) => (r.status === 'draft' ? null : (RECEIPT_STATUS[r.receiptStatus] ?? null)), optional: 'hide', width: 152 },
    ...(rfq ? [statusCol, billingCol('hide')] : [billingCol('show'), { id: 'expectedDate', labelKey: k('columns.expectedDate'), phoneLabel: true, widget: 'date', value: (r: PoRow) => r.expectedDate, optional: 'show', width: 146 } satisfies ColumnDef<PoRow>, { ...statusCol, optional: 'hide' as const }]),
  ];
  return defineList({
    op: purchaseOrdersList,
    key: `achats.${kind}.list`,
    phoneCards: true,
    ...(rfq ? { bureauList: { partner: 'supplier', amount: 'total' } } : {}),
    rowId: (r) => r.id,
    recordPreview: (r) => ({ id: r.id, name: r.supplierName, number: r.displayNumber, status: r.status }),
    columns,
    search: search(kind),
    sortFields: ['date', 'number', 'supplier', 'total', 'status'],
    defaultSort: { field: 'date', dir: 'desc' },
    pageSize: 80,
    // A-01 selection: Créer des factures / Imprimer (no PO -> bill link in the database: stubs)
    selectionActions: [{ id: 'createBills', labelKey: k('actions.createBills'), stub: true }],
    actionMenu: [
      { id: 'accrual', labelKey: k('actions.accrual'), stub: true },
      { id: 'createBillsMenu', labelKey: k('actions.createBillsMenu'), stub: true },
    ],
    createStub: false,
    createNeeds: ['purchases.manage'],
    // "Nouveau" on Bons de commande starts a request for quotation, as in the reference
    ...(rfq
      ? { banner: PoKpis, emptyActions: true, emptyHelp: { titleKey: k('emptyRequest.title'), bodyKeys: [k('emptyRequest.help')] } }
      : { newPath: '/a/achats/demandes/new' }),
  });
}

export const DEMANDES_LIST = poList('rfq');
export const BONS_LIST = poList('po');

function poKanban(list: ListViewDef<typeof purchaseOrdersList>) {
  return defineKanban({
    list,
    title: (r) => r.supplierName,
    amount: (r) => r.totalCentimes,
    subtitle: (r) => [poNumber(r), r.orderDate ? formatDateValue(r.orderDate) : ''].filter(Boolean).join(' '),
    activity: (r) => r.activityState,
    badge: (r) => poBadge(r) ?? PO_STATUS.draft!,
    groupLabelKey: (g, key) => (g === 'status' && key !== null && key in PO_STATUS ? PO_STATUS[key]!.labelKey : null),
  });
}
export const DEMANDES_KANBAN = poKanban(DEMANDES_LIST);
export const BONS_KANBAN = poKanban(BONS_LIST);

const OP_FILTERS = ['mine', 'draft', 'sent', 'closed', 'cancelled', 'to_receive', 'to_bill', 'to_send', 'waiting', 'late'] as const;
const statusLabel = (dim: string, key: string | null): LabelKey | null => (dim === 'status' && key !== null && key in PO_STATUS ? PO_STATUS[key]!.labelKey : null);

/** A-01 Mesures (Montant hors taxes · Taxes · Total · Nombre); quantities and bill counts are not money measures here. */
export const PO_MEASURES: AggregateViewDef['measures'] = [
  { id: 'htCentimes', labelKey: k('measures.ht') },
  { id: null, labelKey: k('measures.billCount'), stub: true },
  { id: null, labelKey: k('measures.rate'), stub: true },
  { id: 'vatCentimes', labelKey: k('measures.vat') },
  { id: 'ttcCentimes', labelKey: k('measures.total') },
  { id: 'count', labelKey: k('measures.count') },
];
export const PO_DIMENSIONS = [
  { id: 'supplier', labelKey: k('dimensions.supplier') },
  { id: 'status', labelKey: k('dimensions.status') },
  { id: 'month', labelKey: k('dimensions.month') },
  { id: 'year', labelKey: k('dimensions.year') },
  { id: 'item', labelKey: k('dimensions.item') },
];

function aggregate(list: ListViewDef<typeof purchaseOrdersList>): AggregateViewDef {
  return {
    search: list.search,
    prefsKey: list.key,
    op: purchaseOrdersAggregate,
    opFilters: OP_FILTERS,
    dimensions: PO_DIMENSIONS,
    groupByDimension: { supplier: 'supplier', status: 'status' },
    measures: PO_MEASURES,
    defaultMeasure: 'ttcCentimes',
    // A-01 pivot rows = Fournisseur, graph x = Fournisseur
    defaultRows: 'supplier',
    valueLabelKey: statusLabel,
  };
}

export const DEMANDES_PIVOT = aggregate(DEMANDES_LIST);
export const DEMANDES_GRAPH = DEMANDES_PIVOT;
export const BONS_PIVOT = aggregate(BONS_LIST);
export const BONS_GRAPH = BONS_PIVOT;

type CalRow = OpOutput<typeof purchaseOrdersCalendar>['rows'][number];
function calendar(list: ListViewDef<typeof purchaseOrdersList>): CalendarViewDef<CalRow> {
  return {
    search: list.search,
    prefsKey: list.key,
    op: purchaseOrdersCalendar,
    opFilters: OP_FILTERS,
    maxDays: 92,
    rows: (answer) => answer as OpOutput<typeof purchaseOrdersCalendar>,
    rowId: (r) => r.id,
    date: (r) => r.date,
    label: (r) => i18n.t('calendarLabel', { ns: 'achats', supplier: r.supplierName, number: poNumber(r) }),
    tone: (r) => PO_STATUS[r.status]?.tone ?? 'neutral',
    status: (r) => PO_STATUS[r.status] ?? PO_STATUS.draft!,
  };
}
export const DEMANDES_CALENDAR = calendar(DEMANDES_LIST);
export const BONS_CALENDAR = calendar(BONS_LIST);

export const DEMANDES_ACTIVITY: ActivityViewDef = { search: DEMANDES_LIST.search, prefsKey: DEMANDES_LIST.key, recordType: 'purchase_order' };
export const BONS_ACTIVITY: ActivityViewDef = { search: BONS_LIST.search, prefsKey: BONS_LIST.key, recordType: 'purchase_order' };
