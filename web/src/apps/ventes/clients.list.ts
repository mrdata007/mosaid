// Ventes › Commandes › Clients — kanban (default) and list (catalogue V-07; card and filters as contacts.md
// K-01 / K-02). Backed by customers.list (partners.view): the row carries its activity clock (activityState)
// and two counters (salesCount / invoiceCount, null without sales.view: the counter is not drawn). Archived
// customers are left out unless "Archivé" is chosen, as the reference does without a facet. Email, Vendeur and
// Pays are not in customers.list (gaps file V-07). "Nouveau" is live: customers.create without a picture
// (verdict V4 §6; no photos of people).
import { customersList } from '@erp/contract';
import { i18n } from '../../i18n';
import { defineKanban } from '../../views/kanban/types';
import { defineList } from '../../views/list/types';

export const CLIENTS_LIST = defineList({
  op: customersList,
  key: 'ventes.clients.list',
  rowId: (r) => r.id,
  columns: [
    { id: 'name', labelKey: 'ventes:clients.columns.name', widget: 'text', value: (r) => r.name, sort: 'name', grow: true },
    { id: 'phone', labelKey: 'ventes:clients.columns.phone', widget: 'phone', value: (r) => r.phone, optional: 'show', width: 150 },
    { id: 'email', labelKey: 'ventes:clients.columns.email', widget: 'text', value: () => null, optional: 'show', width: 200, stub: true },
    { id: 'salesperson', labelKey: 'ventes:clients.columns.salesperson', widget: 'text', value: () => null, optional: 'show', width: 150, stub: true },
    { id: 'activity', labelKey: 'ventes:clients.columns.activity', widget: 'activity', value: (r) => r.activityState, optional: 'show', width: 63 },
    { id: 'city', labelKey: 'ventes:clients.columns.city', widget: 'text', value: (r) => r.city, sort: 'city', optional: 'show', width: 150 },
    { id: 'country', labelKey: 'ventes:clients.columns.country', widget: 'text', value: () => null, optional: 'show', width: 110, stub: true },
  ],
  search: {
    // K-01 / V-07: Particuliers · Sociétés | (Factures clients · Factures fournisseurs: our list holds customers only) | Archivé
    filters: [
      { id: 'individuals', labelKey: 'ventes:clients.filters.individuals', group: 1 },
      { id: 'companies', labelKey: 'ventes:clients.filters.companies', group: 1 },
      { id: 'archived', labelKey: 'ventes:clients.filters.archived', group: 3 },
    ],
    implicitFilters: [{ id: 'active', unless: ['archived'] }],
    groupBys: [{ id: 'city', labelKey: 'ventes:clients.groupBy.city' }],
    // GA-06: Enter searches the first field: name, phone, ICE or city (accents ignored, the server's 'all')
    searchFields: [
      { id: 'all', labelKey: 'ventes:clients.search.all' },
      { id: 'name', labelKey: 'ventes:clients.search.name' },
      { id: 'phone', labelKey: 'ventes:clients.search.phone' },
      { id: 'city', labelKey: 'ventes:clients.search.city' },
      { id: 'ice', labelKey: 'ventes:clients.search.ice' },
    ],
    defaultFilters: [],
    maxGroupBys: 1,
  },
  sortFields: ['name', 'city', 'created'],
  defaultSort: { field: 'name', dir: 'asc' },
  pageSize: 80,
  selectionActions: [],
  actionMenu: [],
  createStub: false,
  createNeeds: ['partners.edit'],
  importTarget: 'customers',
  emptyActions: true,
});

export const CLIENTS_KANBAN = defineKanban({
  list: CLIENTS_LIST,
  title: (r) => r.name,
  subtitle: (r) => (r.city ? i18n.t('clients.kanbanSub', { ns: 'ventes', city: r.city }) : ''),
  picture: (r) => (r.isCompany ? 'company' : 'person'),
  initials: true,
  activity: (r) => r.activityState,
  // GA-11: grouped by city, the cities come folded (one request, no 300 cards at once)
  foldedGroups: true,
  // K-01 card counters ($ Ventes, invoices); null = the caller may not see sales: not drawn
  counters: (r) => [
    ...(r.salesCount !== null && r.salesCount > 0 ? [{ id: 'sales', icon: 'sales' as const, labelKey: 'ventes:clients.counters.sales' as const, count: r.salesCount, text: i18n.t('clients.counted.sales', { ns: 'ventes', count: r.salesCount }) }] : []),
    ...(r.invoiceCount !== null && r.invoiceCount > 0 ? [{ id: 'invoices', icon: 'invoice' as const, labelKey: 'ventes:clients.counters.invoices' as const, count: r.invoiceCount, text: i18n.t('clients.counted.invoices', { ns: 'ventes', count: r.invoiceCount }) }] : []),
  ],
});
