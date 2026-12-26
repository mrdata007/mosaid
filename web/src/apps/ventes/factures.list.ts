// Ventes › Factures clients (V5: where an invoice's breadcrumb leads; not in the Ventes menu, as Odoo keeps
// invoices in Comptabilité C-10). invoices.list: number (FA-… once posted, "Brouillon" before), client, dates,
// totals from the server, the payment pill (null without payments.view: nothing drawn, never "Non payées"),
// the status pill. The full C-10 screen (optional columns, kanban, Comptabilité menus) is the W3 step.
// N2: "Nouveau" (sales.manage) opens the "Nouvelle facture" dialog (factures.new.tsx): a free-form draft.
// 1568: a facture d'acompte carries the "Facture d'acompte" tag (invoices.list isDeposit); other rows show nothing there.
import { customersGet, invoicesList } from '@erp/contract';
import { useTranslation } from 'react-i18next';
import { useOp } from '../../api/query';
import { usePermissions } from '../../shell/context';
import { i18n } from '../../i18n';
import { defineList, type BadgeTone } from '../../views/list/types';
import type { Status } from '../../mosaid/Shape';
import type { LabelKey } from '../registry';
import { showStubs } from '../../views/replica';
import { FacturesTabs } from './status-tabs';
import { NewInvoiceDialog } from './factures.new';
import { DEPOSIT_TAG } from './deposit-tag';
import { invoiceColumns } from './invoice-columns';
import type { ColumnDef } from '../../views/list/types';
import type { OpOutput } from '@erp/contract';
import './factures.css';

const f = (s: string) => `ventes:factures.${s}` as LabelKey;
type Badge = { tone: BadgeTone; s: Status; labelKey: LabelKey };

export const INVOICE_STATE: Record<string, Badge> = {
  draft: { tone: 'neutral', s: 'draft', labelKey: f('status.draft') },
  posted: { tone: 'success', s: 'ok', labelKey: f('status.posted') },
  opening: { tone: 'neutral', s: 'info', labelKey: f('status.opening') },
  cancelled: { tone: 'neutral', s: 'danger', labelKey: f('status.cancelled') },
};


/** Paiement pill (C-10: Non payées danger, Partiellement réglé / En paiement warning-info, Payé success). */
export const PAYMENT_STATE: Record<string, Badge> = {
  not_paid: { tone: 'danger', s: 'danger', labelKey: f('paymentState.not_paid') },
  partial: { tone: 'warning', s: 'info', labelKey: f('paymentState.partial') },
  in_payment: { tone: 'info', s: 'info', labelKey: f('paymentState.in_payment') },
  paid: { tone: 'success', s: 'ok', labelKey: f('paymentState.paid') },
  credited: { tone: 'neutral', s: 'ok', labelKey: f('paymentState.credited') },
};

function useInvoiceCustomerLabel(value: string) {
  const { t } = useTranslation('views');
  const granted = usePermissions();
  const input = customersGet.input.safeParse({ customerId: value });
  const enabled = input.success && granted.has('partners.view');
  const customer = useOp(customersGet, { customerId: value }, { enabled });
  const field = i18n.t('factures.search.customer', { ns: 'ventes' });
  return enabled && customer.data?.name ? t('search.facetField', { field, text: customer.data.name }) : field;
}

/** The list asks for totals.openingCentimes (opt-in: a tab on an older bundle keeps the old totals shape). */
const OPENING_INPUT = { withOpening: true } as const;
const withOpening = () => OPENING_INPUT;

// The live table of customer invoices, shared with Comptabilité (UI audit round 2, H7): its columns, this app's
// initials and "Nouveau". The replica build keeps the Ventes table (same order as the reference).
type InvoiceRow = OpOutput<typeof invoicesList>['rows'][number];
const sharedColumns = invoiceColumns('invoices').map((c): ColumnDef<InvoiceRow> => {
  if (c.id === 'customer') return { ...c, widget: 'avatar', priority: 1 };
  if (c.id !== 'type') return c;
  // the deposit tag shows itself where there is one, not from the columns menu
  const { optional: _optional, ...type } = c;
  return { ...type, hideEmpty: true };
});

export const FACTURES_LIST = defineList({
  op: invoicesList,
  key: showStubs() ? 'ventes.factures.list' : 'compta.invoices.list',
  // as Comptabilité's list: the summary bar shows the opening balances apart, so Total HT and Total TTC cover the same invoices
  useInput: withOpening,
  phoneOrder: ['customer', 'total', 'dueDate', 'payment', 'number', 'type', 'status', 'invoiceDate', 'open'],
  phoneCompact: true,
  totalsOnly: 'posted',
  phoneCards: true,
  banner: FacturesTabs,
  rowId: (r) => r.id,
  // as the list's own columns: an opening balance keeps its reference and is never a "Brouillon"; the payment state beside it
  recordPreview: (r) => ({
    id: r.id, name: r.customerName, status: r.kind === 'opening' ? 'opening' : r.status,
    number: r.displayNumber ?? r.openingRef ?? (r.kind === 'opening' ? i18n.t('factures.opening', { ns: 'ventes' }) : null),
    badge: r.paymentState === null ? null : (PAYMENT_STATE[r.paymentState] ?? null),
  }),
  columns: showStubs() ? [
    { id: 'number', labelKey: f('columns.number'), widget: 'text', value: (r) => r.displayNumber ?? r.openingRef ?? (r.kind === 'opening' ? i18n.t('factures.opening', { ns: 'ventes' }) : i18n.t('factureForm.draftTitle', { ns: 'ventes' })), sort: 'number', strong: true, width: 110 },
    // 1568: Facture d'acompte tag (empty for an ordinary invoice)
    { id: 'type', labelKey: f('columns.type'), widget: 'badge', value: (r) => (r.isDeposit ? 'deposit' : null), badge: (r) => (r.isDeposit ? DEPOSIT_TAG : null), width: 150, hideEmpty: true },
    { id: 'customer', labelKey: f('columns.customer'), widget: 'avatar', value: (r) => r.customerName, sort: 'customer', grow: true, priority: 1 },
    { id: 'invoiceDate', labelKey: f('columns.invoiceDate'), widget: 'date', value: (r) => r.invoiceDate, sort: 'date', width: 150 },
    { id: 'dueDate', labelKey: f('columns.dueDate'), widget: 'date', value: (r) => r.dueDate, sort: 'due', optional: 'show', width: 150 },
    // BTP-007: an opening has one amount (VAT not split): no HT cell, out of the HT sum, in the Total sum
    { id: 'ht', labelKey: f('columns.ht'), widget: 'money', value: (r) => (r.kind === 'opening' ? null : r.htCentimes), optional: 'hide', groupSum: 'htCentimes', width: 122 },
    { id: 'total', labelKey: f('columns.total'), widget: 'money', value: (r) => r.ttcCentimes, sort: 'total', groupSum: 'ttcCentimes', emphasis: true, width: 122 },
    { id: 'payment', labelKey: f('columns.payment'), widget: 'badge', value: (r) => r.paymentState, badge: (r) => (r.paymentState === null ? null : (PAYMENT_STATE[r.paymentState] ?? null)), optional: 'show', width: 150 },
    { id: 'status', labelKey: f('columns.status'), widget: 'badge', value: (r) => (r.kind === 'opening' ? 'opening' : r.status), badge: (r) => (r.kind === 'opening' ? INVOICE_STATE.opening : INVOICE_STATE[r.status]) ?? null, sort: 'status', width: 131 },
  ] : sharedColumns,
  search: {
    filters: [
      { id: 'mine', labelKey: f('filters.mine'), group: 1 },
      { id: 'draft', labelKey: f('filters.draft'), group: 2 },
      { id: 'posted', labelKey: f('filters.posted'), group: 2 },
      { id: 'unpaid', labelKey: f('filters.unpaid'), group: 3 },
      { id: 'overdue', labelKey: f('filters.overdue'), group: 3 },
      // live build only: the replica filter menu stays as the reference
      ...(showStubs() ? [] : [{ id: 'paid', labelKey: f('filters.paid'), group: 3 }, { id: 'cancelled', labelKey: 'compta:factures.filters.cancelled' as const, group: 2 }]),
    ],
    groupBys: [
      { id: 'customer', labelKey: f('groupBy.customer') },
      { id: 'status', labelKey: f('groupBy.status') },
    ],
    searchFields: [
      { id: 'customer', labelKey: f('search.customer') },
      { id: 'number', labelKey: f('search.number') },
      { id: 'customerId', labelKey: f('search.customerId'), useFacetLabel: useInvoiceCustomerLabel },
    ],
    defaultFilters: [],
    // invoices only (credit notes are the Comptabilité step)
    implicitFilters: [{ id: 'invoices', unless: [] }],
    maxGroupBys: 1,
  },
  sortFields: ['date', 'due', 'number', 'customer', 'total', 'status'],
  defaultSort: { field: 'date', dir: 'desc' },
  pageSize: 80,
  selectionActions: [],
  actionMenu: [],
  createStub: false,
  createDialog: NewInvoiceDialog,
  createNeeds: ['sales.manage'],
  // opening unpaid invoices (Excel import, plan T4)
  ...(showStubs() ? {} : { importTarget: 'customer_open_items' as const }),
});
