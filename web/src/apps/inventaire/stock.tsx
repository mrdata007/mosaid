// Inventaire › Analyse and Produits on the stock reads (every member but the shop phone; values with
// stock_value.view, else null and the column is not drawn):
//   Stock (I-40)                     stock.items: one row per item, quantity in every location, unit cost / value
//   Emplacements (I-41)              stock.on_hand: one row per item x location (x batch); a site store is listed
//                                    only when the server's row rule lets the person see that site
//   Historique des déplacements (I-42) stock.moves (stock.view_movements): the ledger, outgoing in red
//   Réassort (I-22)                  stock.reorder: items whose usable stock is under their minimum
//   Produits (I-30 / I-31)           the Ventes product screens; the form's smart buttons Disponible and
//                                    Entrée / Sortie come from items.get and open the lists above filtered on it
// Odoo's Virtuellement disponible / Entrant / Sortant / Quantité réservée, the row buttons (Historique, Réassort,
// Prévisions), the pencil "Ajustement de stock", the left search panel (Entrepôts / Catégorie) are stubs: no
// forecast, reservation or count op (gaps I-00).
import { itemsGet, stockItems, stockMoves, stockOnHand, stockReorder, type OpOutput } from '@erp/contract';
import { useOp } from '../../api/query';
import { i18n } from '../../i18n';
import type { FormDef, SmartButton } from '../../views/form/types';
import { defineList, defineLocalList, localPage } from '../../views/list/types';
import { useAction } from '../../shell/ActionPage';
import { usePermissions } from '../../shell/context';
import type { LabelKey } from '../registry';
import { PRODUIT_FORM, useProduct, type Product, type ProductDraft } from '../ventes/produits.form';
import { ReorderOrderDialog } from './reassort.dialog';
import { PICKING_STATE } from './receptions';

const k = (s: string) => `inventaire:stock.${s}` as LabelKey;
const o = (s: string) => `inventaire:onHand.${s}` as LabelKey;
const h = (s: string) => `inventaire:moves.${s}` as LabelKey;
type ItemRow = OpOutput<typeof stockItems>['rows'][number];
type LevelRow = OpOutput<typeof stockOnHand>['rows'][number];
type MoveRow = OpOutput<typeof stockMoves>['rows'][number];
type ReorderRow = OpOutput<typeof stockReorder>[number];

/** A list filtered on one item: the search facet "Produit: <code>" (the op's item search matches code or name). */
export const itemSearch = (code: string) => `q=${encodeURIComponent(`item:${code}`)}`;

/**
 * 0170 (Ali 2026-11-19): a site person (site codes, no sites.view_all; the server's app.stock_site_scoped
 * from the same codes) reads the stores of its own sites and the depot only, so its totals and "under the
 * minimum" count those stores only: the lists say so. Owner and office roles: no label.
 */
export function isStockSiteScoped(granted: ReadonlySet<string>): boolean {
  return !granted.has('sites.view_all') && (granted.has('sites.view') || granted.has('site_requests.draft') || granted.has('attendance.draft'));
}

export function SiteScopeBanner() {
  const granted = usePermissions();
  const scoped = isStockSiteScoped(granted);
  const quantitiesOnly = useAction().actionId === 'stock' && !granted.has('stock_value.view');
  if (!scoped && !quantitiesOnly) return null;
  return (
    <p className="o-form-banner o-stock-site-scope" role="status" data-tone="info">
      {[scoped && i18n.t('stock.siteScoped', { ns: 'inventaire' }), quantitiesOnly && i18n.t('stock.quantitiesOnly', { ns: 'inventaire' })].filter(Boolean).join(' ')}
    </p>
  );
}

// ---- Analyse › Stock (I-40) ----------------------------------------------------------------------------

export const STOCK_LIST = defineList({
  op: stockItems,
  key: 'inventaire.stock.list',
  rowId: (r: ItemRow) => r.id,
  columns: [
    { id: 'product', labelKey: k('columns.product'), widget: 'text', value: (r) => `[${r.code}] ${r.name}`, sort: 'name', grow: true },
    { id: 'unitCost', labelKey: k('columns.unitCost'), widget: 'money', value: (r) => r.unitCostCentimes, width: 120, needs: ['stock_value.view', 'costs.view'] },
    { id: 'value', labelKey: k('columns.value'), widget: 'money', value: (r) => r.valueCentimes, sort: 'value', width: 120, needs: ['stock_value.view'] },
    { id: 'qty', labelKey: k('columns.onHand'), widget: 'number', value: (r) => r.qtyBase, sort: 'qty', width: 110, danger: (r) => r.belowMin },
    { id: 'adjust', labelKey: k('columns.adjust'), widget: 'text', value: () => null, width: 40, stub: true },
    { id: 'usable', labelKey: k('columns.usable'), widget: 'number', value: (r) => r.usableQtyBase, width: 120, optional: 'hide' },
    { id: 'virtual', labelKey: k('columns.virtual'), widget: 'number', value: () => null, width: 150, stub: true },
    { id: 'incoming', labelKey: k('columns.incoming'), widget: 'number', value: () => null, width: 90, stub: true },
    { id: 'outgoing', labelKey: k('columns.outgoing'), widget: 'number', value: () => null, width: 90, stub: true },
    { id: 'unit', labelKey: k('columns.unit'), widget: 'text', value: (r) => r.unitCode, width: 80 },
    { id: 'min', labelKey: k('columns.min'), widget: 'number', value: (r) => r.minQtyBase, optional: 'hide', width: 110 },
  ],
  search: {
    filters: [
      { id: 'in_stock', labelKey: k('filters.inStock'), group: 1 },
      { id: 'below_min', labelKey: k('filters.belowMin'), group: 1 },
      { id: 'tracks_batches', labelKey: k('filters.batches'), group: 2 },
      { id: 'archived', labelKey: k('filters.archived'), group: 3 },
      { id: 'negative_forecast', labelKey: k('filters.negativeForecast'), group: 1, stub: true },
    ],
    groupBys: [
      { id: 'unit', labelKey: k('columns.unit') },
      { id: 'category', labelKey: k('groupBy.category'), stub: true },
    ],
    searchFields: [
      { id: 'name', labelKey: k('columns.product') },
      { id: 'code', labelKey: k('search.code') },
    ],
    defaultFilters: [],
    implicitFilters: [{ id: 'active', unless: ['archived'] }],
    maxGroupBys: 1,
  },
  sortFields: ['code', 'name', 'qty', 'value'],
  defaultSort: { field: 'code', dir: 'asc' },
  pageSize: 80,
  selectionActions: [],
  actionMenu: [],
  // a new product is made in Ventes / Achats (items.save needs a photo on create)
  createStub: true,
  importTarget: 'stock_opening',
  banner: SiteScopeBanner,
});

// ---- Analyse › Emplacements (I-41) ---------------------------------------------------------------------

export const LOCATION_KIND_KEY: Record<LevelRow['locationKind'], LabelKey> = {
  warehouse: 'inventaire:locationKind.warehouse',
  vehicle: 'inventaire:locationKind.vehicle',
  damaged: 'inventaire:locationKind.damaged',
  site: 'inventaire:locationKind.site',
};

export const EMPLACEMENTS_LIST = defineList({
  op: stockOnHand,
  key: 'inventaire.onhand.list',
  rowId: (r: LevelRow) => `${r.itemId}|${r.locationId}|${r.batchId ?? ''}`,
  columns: [
    { id: 'location', labelKey: o('columns.location'), widget: 'text', value: (r) => r.locationName, sort: 'location', width: 180 },
    { id: 'product', labelKey: o('columns.product'), widget: 'text', value: (r) => `[${r.itemCode}] ${r.itemName}`, sort: 'item', grow: true },
    { id: 'batch', labelKey: o('columns.batch'), widget: 'text', value: (r) => r.batchNumber, optional: 'hide', width: 120 },
    { id: 'expiry', labelKey: o('columns.expiry'), widget: 'date', value: (r) => r.expiryDate, sort: 'expiry', optional: 'hide', width: 120 },
    { id: 'qty', labelKey: o('columns.qty'), widget: 'number', value: (r) => r.qtyBase, sort: 'qty', width: 161 },
    { id: 'adjust', labelKey: k('columns.adjust'), widget: 'text', value: () => null, width: 40, stub: true },
    { id: 'reserved', labelKey: o('columns.reserved'), widget: 'number', value: () => null, width: 160, stub: true },
    { id: 'unit', labelKey: o('columns.unit'), widget: 'text', value: (r) => r.unitCode, width: 70 },
  ],
  search: {
    filters: [
      { id: 'warehouse', labelKey: 'inventaire:locationKind.warehouse', group: 1 },
      { id: 'vehicle', labelKey: 'inventaire:locationKind.vehicle', group: 1 },
      { id: 'site', labelKey: 'inventaire:locationKind.site', group: 1 },
      { id: 'damaged', labelKey: 'inventaire:locationKind.damaged', group: 1 },
      { id: 'in_stock', labelKey: o('filters.inStock'), group: 2 },
    ],
    groupBys: [
      { id: 'location', labelKey: o('columns.location') },
      { id: 'item', labelKey: o('columns.product') },
    ],
    searchFields: [
      { id: 'item', labelKey: o('columns.product') },
      { id: 'location', labelKey: o('columns.location') },
      { id: 'batch', labelKey: o('columns.batch') },
    ],
    defaultFilters: ['in_stock'],
    maxGroupBys: 1,
  },
  sortFields: ['item', 'location', 'qty', 'expiry'],
  defaultSort: { field: 'location', dir: 'asc' },
  pageSize: 80,
  selectionActions: [],
  actionMenu: [],
  createStub: true,
  rowOpens: false,
});

// ---- Analyse › Historique des déplacements (I-42) ------------------------------------------------------

/**
 * Where a ledger row opens (pure, L10): its transfer (Interne, or Rebut for a scrap: the to_damaged leg or a leg with
 * the scrap's reason), else the receipt it traces back to, else nothing. The list follows it only when the person may
 * open the target (receipts need purchases.view).
 */
export function movePath(r: Pick<MoveRow, 'type' | 'transferId' | 'receiptId' | 'reason'>): string | null {
  if (r.transferId) return `/a/inventaire/${r.type === 'to_damaged' || r.reason !== null ? 'rebut' : 'interne'}/${encodeURIComponent(r.transferId)}`;
  if (r.receiptId) return `/a/inventaire/receptions/${encodeURIComponent(r.receiptId)}`;
  return null;
}

export const MOVES_LIST = defineList({
  op: stockMoves,
  key: 'inventaire.moves.list',
  rowId: (r: MoveRow) => r.id,
  columns: [
    { id: 'date', labelKey: h('columns.date'), widget: 'date', value: (r) => r.occurredAt, sort: 'date', width: 146 },
    { id: 'type', labelKey: h('columns.type'), widget: 'text', value: (r) => i18n.t(`moveType.${r.type}` as 'moveType.receipt', { ns: 'inventaire' }), sort: 'type', width: 150 },
    { id: 'product', labelKey: h('columns.product'), widget: 'text', value: (r) => `[${r.itemCode}] ${r.itemName}`, sort: 'item', grow: true },
    { id: 'location', labelKey: h('columns.location'), widget: 'text', value: (r) => r.locationName, width: 160 },
    { id: 'qty', labelKey: h('columns.qty'), widget: 'number', value: (r) => r.qtyBase, sort: 'qty', width: 92, danger: (r) => Number(r.qtyBase) < 0 },
    { id: 'unit', labelKey: h('columns.unit'), widget: 'text', value: (r) => r.unitCode, width: 70 },
    { id: 'value', labelKey: h('columns.value'), widget: 'money', value: (r) => r.valueCentimes, optional: 'hide', width: 120, needs: ['stock_value.view'] },
    { id: 'reason', labelKey: h('columns.reason'), widget: 'text', value: (r) => r.reason, optional: 'hide', width: 180 },
    { id: 'status', labelKey: 'inventaire:picking.columns.status', widget: 'badge', value: () => 'posted', badge: () => PICKING_STATE.posted!, width: 70 },
  ],
  search: {
    filters: [
      { id: 'receipts', labelKey: h('filters.receipts'), group: 1 },
      { id: 'deliveries', labelKey: h('filters.deliveries'), group: 1 },
      { id: 'transfers', labelKey: h('filters.transfers'), group: 1 },
      { id: 'production', labelKey: h('filters.production'), group: 1 },
      { id: 'corrections', labelKey: h('filters.corrections'), group: 1 },
      { id: 'incoming', labelKey: h('filters.incoming'), group: 2 },
      { id: 'outgoing', labelKey: h('filters.outgoing'), group: 3 },
    ],
    groupBys: [
      { id: 'item', labelKey: h('columns.product') },
      { id: 'location', labelKey: h('columns.location') },
      { id: 'type', labelKey: h('columns.type') },
    ],
    searchFields: [
      { id: 'item', labelKey: h('columns.product') },
      { id: 'location', labelKey: h('columns.location') },
      { id: 'batch', labelKey: o('columns.batch') },
      { id: 'reason', labelKey: h('columns.reason') },
    ],
    defaultFilters: [],
    maxGroupBys: 1,
  },
  sortFields: ['date', 'item', 'qty', 'type'],
  defaultSort: { field: 'date', dir: 'desc' },
  pageSize: 80,
  selectionActions: [],
  actionMenu: [],
  noCreate: true,
  createStub: true,
  // no movement form (reversals of manual movements: gaps): a row opens its transfer / scrap or its receipt (L10)
  rowPath: movePath,
});

// ---- Opérations › Réassort (I-22) -----------------------------------------------------------------------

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
    { id: 'forecast', labelKey: k('columns.forecast'), widget: 'number', value: () => null, width: 110, stub: true },
    { id: 'min', labelKey: k('columns.min'), widget: 'number', value: (r: ReorderRow) => r.minQtyBase, width: 120 },
    { id: 'max', labelKey: k('columns.max'), widget: 'number', value: () => null, width: 120, stub: true },
    { id: 'unit', labelKey: k('columns.unit'), widget: 'text', value: (r: ReorderRow) => r.unitCode, width: 80 },
  ],
  page: (all, query) => localPage(all, query, { search: { name: (r) => `${r.code} ${r.name}` }, sort: { name: (r) => r.name, qty: (r) => Number(r.qtyBase) } }),
  search: {
    filters: [{ id: 'manual', labelKey: k('filters.manual'), group: 1, stub: true }],
    groupBys: [],
    searchFields: [{ id: 'name', labelKey: k('columns.product') }],
    defaultFilters: [],
    maxGroupBys: 1,
  },
  sortFields: ['name', 'qty'],
  defaultSort: { field: 'name', dir: 'asc' },
  pageSize: 80,
  // N5: opens a new Demande de prix already filled in (reassort.dialog.tsx); the buyer types the prices and saves
  selectionActions: [{ id: 'orderOnce', labelKey: k('actions.orderOnce'), stub: false, dialog: ReorderOrderDialog, needs: ['purchases.manage'] }],
  actionMenu: [],
  noCreate: true,
  createStub: true,
  banner: SiteScopeBanner,
});

// ---- Produits: the Ventes product form with the stock smart buttons (I-31) ------------------------------

export type StockProduct = Product & { movesIn: number | null; movesOut: number | null };

/** The product (Ventes useProduct) joined with items.get's counts. */
function useStockProduct(id: string | null) {
  const base = useProduct(id);
  const counts = useOp(itemsGet, { itemId: id ?? '00000000-0000-4000-8000-000000000000' }, { enabled: id !== null });
  const data: StockProduct | null | undefined =
    base.data === undefined || counts.isPending ? undefined : base.data === null ? null : { ...base.data, movesIn: counts.data?.movesIn ?? null, movesOut: counts.data?.movesOut ?? null };
  return {
    data,
    isPending: base.isPending || counts.isPending,
    error: base.error ?? counts.error,
    refetch: () => {
      base.refetch();
      void counts.refetch();
    },
  };
}

/**
 * I-31 smart buttons: Disponible (the quantity in every location, opens Emplacements on this item) and Entrée /
 * Sortie (ledger rows in / out, stock.view_movements; null = not allowed: no button). Prévisions is a stub.
 */
export function stockSmartButtons(r: StockProduct): SmartButton[] {
  const q = itemSearch(r.code);
  return [
    { id: 'onHand', labelKey: 'inventaire:product.smart.onHand', count: Number(r.qtyBase), icon: 'document', to: `/a/inventaire/emplacements?${q}` },
    { id: 'forecast', labelKey: 'inventaire:product.smart.forecast', count: null, icon: 'inout', stub: true },
    ...(r.movesIn !== null ? [{ id: 'in', labelKey: 'inventaire:product.smart.in' as LabelKey, count: r.movesIn, icon: 'swap' as const, to: `/a/inventaire/historique?${q}&f=incoming` }] : []),
    ...(r.movesOut !== null ? [{ id: 'out', labelKey: 'inventaire:product.smart.out' as LabelKey, count: r.movesOut, icon: 'swap' as const, to: `/a/inventaire/historique?${q}&f=outgoing` }] : []),
  ];
}

export const INV_PRODUIT_FORM: FormDef<StockProduct, ProductDraft> = {
  ...(PRODUIT_FORM as unknown as FormDef<StockProduct, ProductDraft>),
  key: 'inventaire.produits.form',
  useRecord: useStockProduct,
  smartButtons: stockSmartButtons,
};
