// Ventes › Commandes › Devis — list (catalogue V-01). Backed by quotes.list (S1). Columns the database
// does not have (Vendeur) are left out (gap list in replica-spec later); Activités = the row's activityState.
import { quotesList } from '@erp/contract';
import { i18n } from '../../i18n';
import type { LabelKey } from '../registry';
import type { Status } from '../../mosaid/Shape';
import { listNumber } from './display-number';
import { DevisTabs } from './status-tabs';
import { defineList, type BadgeTone } from '../../views/list/types';

// tone = the reference pill (ventes.md V-01: Devis info, Bon de commande success, Annulé neutral; Devis envoyé
// = the reference's primary decoration, not yet seen by the cataloguer); Refusé is grey like Annulé (W10c
// ruling); Expiré uses the measured warning fill (W-D4b §1).
export const DEVIS_STATUS: Record<string, { tone: BadgeTone; s: Status; labelKey: LabelKey }> = {
  draft: { tone: 'info', s: 'draft', labelKey: 'ventes:devis.status.draft' },
  sent: { tone: 'primary', s: 'info', labelKey: 'ventes:devis.status.sent' },
  accepted: { tone: 'success', s: 'ok', labelKey: 'ventes:devis.status.accepted' },
  refused: { tone: 'neutral', s: 'danger', labelKey: 'ventes:devis.status.refused' },
  expired: { tone: 'warning', s: 'warn', labelKey: 'ventes:devis.status.expired' },
  cancelled: { tone: 'neutral', s: 'danger', labelKey: 'ventes:devis.status.cancelled' },
};

export const DEVIS_LIST = defineList({
  op: quotesList,
  key: 'ventes.devis.list',
  phoneCards: true,
  bureauList: { partner: 'customer', amount: 'total' },
  banner: DevisTabs,
  emptyActions: true,
  emptyHelp: { titleKey: 'ventes:devis.emptyTitle', bodyKeys: ['ventes:devis.emptyHelp'] },
  rowId: (r) => r.id,
  recordPreview: (r) => ({ id: r.id, name: r.customerName, number: r.displayNumber, status: r.status }),
  columns: [
    { id: 'number', labelKey: 'ventes:devis.columns.number', widget: 'text', value: listNumber, sort: 'number', strong: true, phoneWidth: 103, width: 110 }, // reference 73 fits S00974; DV-2026-0211 needs 110 (W10c, gaps)
    { id: 'createdAt', labelKey: 'ventes:devis.columns.createdAt', widget: 'date', value: (r) => r.createdAt, optional: 'show', width: 136, narrowHide: true },
    { id: 'quoteDate', labelKey: 'ventes:devis.columns.quoteDate', widget: 'date', value: (r) => r.quoteDate, sort: 'date', optional: 'hide', width: 110 },
    { id: 'customer', labelKey: 'ventes:devis.columns.customer', widget: 'avatar', monogram: true, value: (r) => r.customerName, sort: 'customer', grow: true },
    { id: 'activity', labelKey: 'ventes:devis.columns.activity', widget: 'activity', value: (r) => r.activityState, optional: 'show', width: 116, narrowHide: true },
    { id: 'ht', labelKey: 'ventes:devis.columns.ht', widget: 'money', value: (r) => r.htCentimes, optional: 'hide', groupSum: 'htCentimes', width: 122 },
    { id: 'vat', labelKey: 'ventes:devis.columns.vat', widget: 'money', value: (r) => r.vatCentimes, optional: 'hide', width: 122 },
    { id: 'total', labelKey: 'ventes:devis.columns.total', widget: 'money', value: (r) => r.ttcCentimes, sort: 'total', optional: 'show', groupSum: 'ttcCentimes', emphasis: true, phoneWidth: 90, info: (r) => r.status === 'accepted', width: 122 },
    {
      id: 'status',
      labelKey: 'ventes:devis.columns.status',
      widget: 'badge',
      value: (r) => r.status,
      // Keep the label together when the table measures its column, including beside the filters.
      badge: (r) => r.status === 'accepted'
        ? { ...DEVIS_STATUS.accepted!, text: i18n.t('devis.status.accepted', { ns: 'ventes' }).replaceAll(' ', '\u00a0') }
        : DEVIS_STATUS[r.status] ?? { tone: 'neutral', s: 'draft', labelKey: 'ventes:devis.status.draft' },
      sort: 'status',
      optional: 'show',
      // Ali 2026-11-30: 131 cut "Bon de commande" (the pill with its shape is about 140 wide): the whole label
      width: 160, phoneWidth: 102,
    },
    { id: 'validUntil', labelKey: 'ventes:devis.columns.validUntil', widget: 'date', value: (r) => r.validUntil, optional: 'hide', width: 110 },
  ],
  search: {
    filters: [
      { id: 'mine', labelKey: 'ventes:devis.filters.mine', group: 1 },
      { id: 'draft', labelKey: 'ventes:devis.filters.draft', group: 2 },
      { id: 'sent', labelKey: 'ventes:devis.filters.sent', group: 2 },
      { id: 'accepted', labelKey: 'ventes:devis.filters.accepted', group: 2 },
      { id: 'refused', labelKey: 'ventes:devis.filters.refused', group: 2 },
      { id: 'expired', labelKey: 'ventes:devis.filters.expired', group: 2 },
    ],
    groupBys: [
      { id: 'customer', labelKey: 'ventes:devis.groupBy.customer' },
      { id: 'status', labelKey: 'ventes:devis.groupBy.status' },
    ],
    searchFields: [
      { id: 'customer', labelKey: 'ventes:devis.search.customer' },
      { id: 'number', labelKey: 'ventes:devis.search.number' },
    ],
    defaultFilters: ['mine'],
    maxGroupBys: 1,
  },
  sortFields: ['date', 'number', 'customer', 'total', 'status'],
  defaultSort: { field: 'date', dir: 'desc' },
  pageSize: 80,
  selectionActions: [{ id: 'createInvoices', labelKey: 'ventes:devis.actions.createInvoices', stub: true }],
  actionMenu: [
    { id: 'accrual', labelKey: 'ventes:devis.actions.accrual', stub: true },
    { id: 'cancel', labelKey: 'ventes:devis.actions.cancel', stub: true },
    { id: 'createInvoicesMenu', labelKey: 'ventes:devis.actions.createInvoicesMenu', stub: true },
    { id: 'markSent', labelKey: 'ventes:devis.actions.markSent', stub: true },
  ],
  createStub: false,
  printPdf: 'quote',
  createNeeds: ['sales.manage'],
});
