// GW1 — Ventes › Configuration › Unités de mesure: "Conditionnements" (I-88 / I-55 in our terms: one row
// per item packaging = unit conversion: Produit · Conditionnement · Contient · Unité · Ventes · Achats ·
// Codes-barres) and "Codes-barres d'emballage" (I-90: Produit · Code-barres · Unité). Both read the whole
// small set (packagings.list / barcodes.list, every member) and cut it in the page. Written from the
// product form (items.save, whole lists): a row opens nothing here.
import { barcodesList, packagingsList, type OpOutput } from '@erp/contract';
import { defineLocalList, localPage, type ColumnDef } from '../../../views/list/types';
import type { SearchDef } from '../../../views/search/model';
import { i18n } from '../../../i18n';
import { factorText, packagingName } from './packaging';
import { unitLabel } from '../../../i18n/seed-label';

type PackRow = OpOutput<typeof packagingsList>[number];
type CodeRow = OpOutput<typeof barcodesList>[number];
type Key = ColumnDef<never>['labelKey'];
const k = (path: string): Key => `ventes:wholesale.lists.${path}` as Key;
const yes = (b: boolean) => (b ? i18n.t('wholesale.lists.yes', { ns: 'ventes' }) : '');

const PACK_SEARCH: SearchDef = { filters: [], groupBys: [], searchFields: [{ id: 'item', labelKey: k('columns.item') }], defaultFilters: [], maxGroupBys: 1 };

export const CONDITIONNEMENTS_LIST = defineLocalList({
  op: packagingsList,
  key: 'ventes.wholesale.packagings',
  rowId: (r: PackRow) => `${r.itemId}:${r.unitId}`,
  columns: [
    { id: 'item', labelKey: k('columns.item'), widget: 'text', value: (r: PackRow) => r.itemName, sort: 'item', grow: true },
    { id: 'packaging', labelKey: k('columns.packaging'), widget: 'text', value: (r: PackRow) => packagingName(r), sort: 'packaging', width: 220 },
    { id: 'factor', labelKey: k('columns.factor'), widget: 'text', tabular: true, value: (r: PackRow) => factorText(r.factorToBase), width: 102 },
    { id: 'unit', labelKey: k('columns.unit'), widget: 'text', value: (r: PackRow) => unitLabel(r.unitCode), width: 120 },
    { id: 'forSale', labelKey: k('columns.forSale'), widget: 'text', value: (r: PackRow) => yes(r.forSale), width: 80 },
    { id: 'forPurchase', labelKey: k('columns.forPurchase'), widget: 'text', value: (r: PackRow) => yes(r.forPurchase), width: 80 },
    { id: 'barcodes', labelKey: k('columns.barcodes'), widget: 'text', tabular: true, value: (r: PackRow) => r.barcodes.join(', '), width: 200 },
  ],
  page: (all, query) => localPage(all, query, { search: { item: (r) => `${r.itemName} ${r.itemCode}` }, sort: { item: (r) => r.itemName, packaging: (r) => packagingName(r) } }),
  search: PACK_SEARCH,
  sortFields: ['item', 'packaging'],
  defaultSort: { field: 'item', dir: 'asc' },
  pageSize: 80,
  selectionActions: [],
  actionMenu: [],
  createStub: false,
  noCreate: true,
  rowOpens: false,
  minRows: 4,
  emptyHelp: { titleKey: 'ventes:listEmpty.packagingsTitle', bodyKeys: ['ventes:listEmpty.packagingsHelp'] },
});

const CODE_SEARCH: SearchDef = {
  filters: [],
  groupBys: [],
  searchFields: [
    { id: 'item', labelKey: k('columns.item') },
    { id: 'code', labelKey: k('columns.code') },
  ],
  defaultFilters: [],
  maxGroupBys: 1,
};

/** I-90: Produit · Code-barres · Unité ("-> Codes-barres" of a product opens it searched on the product). */
export const CODES_BARRES_LIST = defineLocalList({
  op: barcodesList,
  key: 'ventes.wholesale.barcodes',
  phoneOrder: ['item', 'unit', 'code'],
  rowId: (r: CodeRow) => r.code,
  columns: [
    { id: 'item', labelKey: k('columns.item'), widget: 'text', value: (r: CodeRow) => r.itemName, sort: 'item', width: 403 },
    { id: 'code', labelKey: k('columns.code'), widget: 'text', tabular: true, value: (r: CodeRow) => r.code, sort: 'code', width: 403 },
    { id: 'unit', labelKey: k('columns.unit'), widget: 'text', value: (r: CodeRow) => unitLabel(r.unitCode), grow: true },
  ],
  page: (all, query) => localPage(all, query, { search: { item: (r) => `${r.itemName} ${r.itemCode}`, code: (r) => r.code }, sort: { item: (r) => r.itemName, code: (r) => r.code } }),
  search: CODE_SEARCH,
  sortFields: ['item', 'code'],
  defaultSort: { field: 'item', dir: 'asc' },
  pageSize: 80,
  selectionActions: [],
  actionMenu: [],
  createStub: false,
  noCreate: true,
  rowOpens: false,
  minRows: 4,
  emptyHelp: { titleKey: k('empty.barcodesTitle'), bodyKeys: [k('empty.barcodesHelp')] },
});
