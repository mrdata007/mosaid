// Narrow screen entry for Inventaire > Réassort (loaded without pulling in product forms or stock screens).
import '../../i18n/ns/inventaire';
import '../../i18n/ns/views';
import { stockReorder, type OpOutput } from '@erp/contract';
import { createElement, lazy, Suspense } from 'react';
import { defineLocalList, localPage, type SelectionDialogProps } from '../../views/list/types';
import type { AppScreens, LabelKey } from '../registry';
import { missingQty } from './reassort.math';
import { SiteScopeBanner } from './site-scope-banner';

type ReorderRow = OpOutput<typeof stockReorder>[number];
const k = (s: string) => `inventaire:stock.${s}` as LabelKey;
const o = (s: string) => `inventaire:onHand.${s}` as LabelKey;

const LazyReorderOrderDialog = lazy(() => import('./reassort.dialog').then((m) => ({ default: m.ReorderOrderDialog })));

function ReorderOrderDialogLazy(props: SelectionDialogProps) {
  return createElement(Suspense, { fallback: null }, createElement(LazyReorderOrderDialog, props));
}

export const REASSORT_LIST = defineLocalList<typeof stockReorder, ReorderRow>({
  op: stockReorder,
  key: 'inventaire.reassort.list',
  emptyHelp: {
    titleKey: 'inventaire:reorder.emptyTitle',
    bodyKeys: ['inventaire:reorder.emptyHelp'],
    link: { to: '/a/inventaire/stock', labelKey: 'inventaire:reorder.openStock' },
  },
  rowId: (r: ReorderRow) => r.itemId,
  columns: [
    { id: 'product', labelKey: k('columns.product'), widget: 'text', value: (r: ReorderRow) => `[${r.code}] ${r.name}`, sort: 'name', grow: true },
    { id: 'location', labelKey: o('columns.location'), widget: 'text', value: () => null, width: 150, stub: true },
    { id: 'onHand', labelKey: k('columns.usable'), widget: 'number', value: (r: ReorderRow) => r.qtyBase, sort: 'qty', width: 120 },
    { id: 'onOrder', labelKey: k('columns.onOrder'), widget: 'number', value: (r: ReorderRow) => r.onOrderQtyBase ?? '0.000', sort: 'onOrder', width: 120 },
    { id: 'forecast', labelKey: k('columns.forecast'), widget: 'number', value: () => null, width: 110, stub: true },
    { id: 'min', labelKey: k('columns.min'), widget: 'number', value: (r: ReorderRow) => r.minQtyBase, width: 120 },
    { id: 'toOrder', labelKey: k('columns.toOrder'), widget: 'number', value: (r: ReorderRow) => r.suggestedQtyBase ?? missingQty(r).toFixed(3), sort: 'toOrder', width: 120 },
    { id: 'max', labelKey: k('columns.max'), widget: 'number', value: () => null, width: 120, stub: true },
    { id: 'unit', labelKey: k('columns.unit'), widget: 'text', value: (r: ReorderRow) => r.unitCode, width: 80 },
  ],
  page: (all, query) =>
    localPage(all, query, {
      search: { name: (r) => `${r.code} ${r.name}` },
      sort: {
        name: (r) => r.name,
        qty: (r) => Number(r.qtyBase),
        onOrder: (r) => Number(r.onOrderQtyBase ?? 0),
        toOrder: (r) => missingQty(r),
      },
    }),
  search: {
    filters: [{ id: 'manual', labelKey: k('filters.manual'), group: 1, stub: true }],
    groupBys: [],
    searchFields: [{ id: 'name', labelKey: k('columns.product') }],
    defaultFilters: [],
    maxGroupBys: 1,
  },
  sortFields: ['name', 'qty', 'onOrder', 'toOrder'],
  defaultSort: { field: 'name', dir: 'asc' },
  pageSize: 80,
  // N5: opens a new Demande de prix already filled in (reassort.dialog.tsx); the buyer types the prices and saves
  selectionActions: [{ id: 'orderOnce', labelKey: k('actions.orderOnce'), stub: false, dialog: ReorderOrderDialogLazy, needs: ['purchases.manage'] }],
  actionMenu: [],
  noCreate: true,
  createStub: true,
  banner: SiteScopeBanner,
});

export const REASSORT_SCREEN: AppScreens = {
  reassort: { list: REASSORT_LIST },
};
