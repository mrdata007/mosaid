// Ventes › Produits › Produits — kanban (default) and list (catalogue V-10), and Produits › Variantes de
// produit (V-12, a list). Backed by stock.items (every member; ListQuery: active / archived, search name /
// code, group by unit, sort code / name / qty / value): our products are the stock items (the database has
// no product template / variant split, so one item = one variant; V-12 lists the same rows).
// Prices follow permissions (plan Block 2 V6; GA-12): "Prix de vente" is drawn only with sale_prices.view,
// "Coût" only with costs.view (its value comes from the item's CMUP total that the server sends only with
// stock_value.view, else null = empty cell). Product tags, forecast and favourites are stubs (replica build).
// Creating a catalogue item uses items.save with the existing catalog.edit permission.
import { stockItems } from '@erp/contract';
import { i18n } from '../../i18n';
import { defineKanban } from '../../views/kanban/types';
import { formatQty } from '../../views/list/widgets';
import { defineList, type ColumnDef, type RowOf } from '../../views/list/types';
import { listEmpty } from '../../views/states/FilterEmpty';
import { photoUrl } from './produits.values';
import { unitLabel } from '../../i18n/seed-label';

export type ProductRow = RowOf<typeof stockItems>;

const COST = ['costs.view'] as const;
const SALE_PRICE = ['sale_prices.view'] as const;

const SEARCH = {
  // V-10 filters: Interventions · Produits / Disponible dans le PdV · Peut être vendu … are not in the database
  // (gaps file); Archivé is (items.active). The reference hides archived records without a facet.
  filters: [{ id: 'archived', labelKey: 'ventes:produits.filters.archived' as const, group: 1 }],
  implicitFilters: [{ id: 'active', unless: ['archived'] }],
  groupBys: [{ id: 'unit', labelKey: 'ventes:produits.groupBy.unit' as const }],
  // GA-06: Enter searches the first field: name, internal reference or barcode (accents ignored, the server's 'all')
  searchFields: [
    { id: 'all', labelKey: 'ventes:produits.search.all' as const },
    { id: 'name', labelKey: 'ventes:produits.search.name' as const },
    { id: 'code', labelKey: 'ventes:produits.search.code' as const },
  ],
  defaultFilters: [],
  maxGroupBys: 1,
};

const star: ColumnDef<ProductRow> = { id: 'star', labelKey: 'ventes:produits.columns.star', widget: 'star', value: () => null, width: 27, stub: true };
// GA-12: id 'price' matches api/src/export/lists/inventory.ts ('stock.items' export column)
const salePrice: ColumnDef<ProductRow> = {
  id: 'price',
  labelKey: 'ventes:produits.columns.salePrice',
  widget: 'money',
  value: (r) => r.salePriceCentimes,
  width: 104,
  optional: 'show',
  needs: SALE_PRICE,
};
const cost: ColumnDef<ProductRow> = {
  id: 'cost',
  labelKey: 'ventes:produits.columns.cost',
  widget: 'money',
  value: (r) => r.unitCostCentimes,
  width: 104,
  optional: 'show',
  needs: COST,
};
/** The base unit "Unité" is counted in words ("36 unités"); any other unit is the company's own word, kept as written. */
const countedUnits = (r: ProductRow): string | null =>
  r.unitCode === 'Unité' ? i18n.t('produits.units', { ns: 'ventes', count: Number(r.usableQtyBase), qty: formatQty(r.usableQtyBase).replace(/,00$/, '') }) : null;
const onHand = (width: number): ColumnDef<ProductRow> => ({ unitText: countedUnits, id: 'onHand', labelKey: 'ventes:produits.columns.onHand', widget: 'number', value: (r) => r.usableQtyBase, sort: 'qty', width, optional: 'show' });
const forecast: ColumnDef<ProductRow> = { id: 'forecast', labelKey: 'ventes:produits.columns.forecast', widget: 'number', value: () => null, width: 80, optional: 'show', stub: true };
const unit = (width: number): ColumnDef<ProductRow> => ({ id: 'unit', labelKey: 'ventes:produits.columns.unit', widget: 'text', value: (r) => unitLabel(r.unitCode), width });

export const PRODUITS_LIST = defineList({
  op: stockItems,
  key: 'ventes.produits.list',
  // labelled phone cards: the unit is said once, with the quantity
  phoneOrder: ['name', 'code', 'onHand', 'price', 'cost'],
  rowId: (r) => r.id,
  columns: [
    star,
    { id: 'name', labelKey: 'ventes:produits.columns.name', widget: 'text', value: (r) => r.name, sort: 'name', grow: true },
    { id: 'code', labelKey: 'ventes:produits.columns.code', widget: 'text', value: (r) => r.code, sort: 'code', width: 135 },
    { id: 'tags', labelKey: 'ventes:produits.columns.tags', widget: 'text', value: () => null, width: 215, optional: 'show', stub: true },
    salePrice,
    cost,
    onHand(102),
    forecast,
    unit(63),
  ],
  search: SEARCH,
  sortFields: ['name', 'code', 'qty'],
  defaultSort: { field: 'name', dir: 'asc' },
  pageSize: 80,
  selectionActions: [],
  actionMenu: [],
  createStub: false,
  createNeeds: ['catalog.edit'],
  importTarget: 'items',
  // the kanban shows the same hint as the list (what to click) while nothing is there yet
  empty: listEmpty(['catalog.edit']),
});

export const PRODUITS_KANBAN = defineKanban({
  list: PRODUITS_LIST,
  title: (r) => r.name,
  subtitle: () => '',
  image: (r) => photoUrl(r.photoPath),
  imagePlaceholder: true,
  amount: (r) => r.salePriceCentimes,
  amountNeeds: SALE_PRICE,
  // under the price: the quantity in stock
  lines: (r) => [...(!r.photoPath && r.code ? [r.code] : []), ...(Number(r.usableQtyBase) === 0 ? [] : [i18n.t('produits.kanbanStock', { ns: 'ventes', qty: countedUnits(r) ?? `${formatQty(r.usableQtyBase)} ${unitLabel(r.unitCode, r.usableQtyBase)}` })])],
  // nothing usable left: red square + "Rupture", as the stock list's chip
  badge: (r) => (Number(r.usableQtyBase) <= 0 ? { tone: 'danger', s: 'danger', labelKey: 'ventes:stockZero' } : undefined),
});

/** V-12: Référence interne · Nom · Valeurs de la variante · Prix de vente · Coût · En stock · Prévu · Unité. */
export const VARIANTES_LIST = defineList({
  op: stockItems,
  key: 'ventes.variantes.list',
  phoneOrder: ['name', 'code', 'onHand', 'price', 'cost'],
  rowId: (r) => r.id,
  columns: [
    star,
    { id: 'code', labelKey: 'ventes:produits.columns.code', widget: 'text', value: (r) => r.code, sort: 'code', width: 132 },
    { id: 'name', labelKey: 'ventes:produits.columns.variantName', widget: 'text', value: (r) => r.name, sort: 'name', grow: true, strong: true },
    { id: 'values', labelKey: 'ventes:produits.columns.variantValues', widget: 'text', value: () => null, width: 150, optional: 'show', stub: true },
    salePrice,
    cost,
    onHand(90),
    forecast,
    unit(50),
  ],
  search: SEARCH,
  sortFields: ['code', 'name', 'qty'],
  defaultSort: { field: 'code', dir: 'asc' },
  pageSize: 80,
  selectionActions: [],
  actionMenu: [],
  createStub: false,
  createNeeds: ['catalog.edit'],
  empty: listEmpty(['catalog.edit']),
});

export const VARIANTES_KANBAN = defineKanban({ ...PRODUITS_KANBAN, list: VARIANTES_LIST });
