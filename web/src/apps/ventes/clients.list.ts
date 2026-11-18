// Ventes › Commandes › Clients — kanban (default) and list (catalogue V-07; card and filters as contacts.md
// K-01 / K-02). Backed by customers.list (partners.view). Archived customers are left out unless "Archivé" is
// chosen, as the reference does without a facet. Email, Vendeur, Activités and Pays are not in customers.list
// (gaps file V-07; missing fields in the V4 report). "Nouveau" is a stub: customers.create needs a photo path
// and the web has no picture field yet.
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
    { id: 'phone', labelKey: 'ventes:clients.columns.phone', widget: 'text', value: (r) => r.phone, optional: 'show', width: 150 },
    { id: 'email', labelKey: 'ventes:clients.columns.email', widget: 'text', value: () => null, optional: 'show', width: 200, stub: true },
    { id: 'salesperson', labelKey: 'ventes:clients.columns.salesperson', widget: 'text', value: () => null, optional: 'show', width: 150, stub: true },
    { id: 'activity', labelKey: 'ventes:clients.columns.activity', widget: 'text', value: () => null, optional: 'show', width: 63, stub: true },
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
    searchFields: [
      { id: 'name', labelKey: 'ventes:clients.search.name' },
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
  createStub: true,
});

export const CLIENTS_KANBAN = defineKanban({
  list: CLIENTS_LIST,
  title: (r) => r.name,
  subtitle: (r) => (r.city ? i18n.t('clients.kanbanSub', { ns: 'ventes', city: r.city }) : ''),
  picture: (r) => (r.isCompany ? 'company' : 'person'),
});
