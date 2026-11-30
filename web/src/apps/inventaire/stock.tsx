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
import { stockItems, stockMoves, stockOnHand, type OpOutput } from '@erp/contract';
import { i18n } from '../../i18n';
import type { FormDef, SmartButton } from '../../views/form/types';
import { defineList } from '../../views/list/types';
import type { LabelKey } from '../registry';
import { PRODUIT_FORM, type Product, type ProductDraft } from '../ventes/produits.form';
import { stockSettingsAction } from './lots';
import { PICKING_STATE } from './receptions';
import { SiteScopeBanner } from './site-scope-banner';
import { StockRowExpand } from './stock-by-store';

export { SiteScopeBanner, isStockSiteScoped } from './site-scope-banner';
export { REASSORT_LIST } from './reassort.screen';

const k = (s: string) => `inventaire:stock.${s}` as LabelKey;
const o = (s: string) => `inventaire:onHand.${s}` as LabelKey;
const h = (s: string) => `inventaire:moves.${s}` as LabelKey;
type ItemRow = OpOutput<typeof stockItems>['rows'][number];
type LevelRow = OpOutput<typeof stockOnHand>['rows'][number];
type MoveRow = OpOutput<typeof stockMoves>['rows'][number];

/** A list filtered on one item: the search facet "Produit: <code>" (the op's item search matches code or name). */
export const itemSearch = (code: string) => `q=${encodeURIComponent(`item:${code}`)}`;

// ---- Analyse › Stock (I-40) ----------------------------------------------------------------------------

/** What lies in the scrap place (Rebut): all stock minus the usable stock, in thousandths (exact), as a Decimal. */
export function damagedQty(r: { qtyBase: string; usableQtyBase: string }): string {
  const milli = Math.round(Number(r.qtyBase) * 1000) - Math.round(Number(r.usableQtyBase) * 1000);
  return (milli / 1000).toFixed(3);
}

/**
 * The value of the usable stock: the item's value (CMUP pool, the server's) times usable / all, to the centime.
 * Without scrap it is the server's value itself; null stays null (no stock_value.view).
 */
export function availableValue(r: { qtyBase: string; usableQtyBase: string; valueCentimes: number | null }): number | null {
  if (r.valueCentimes === null) return null;
  const all = Math.round(Number(r.qtyBase) * 1000);
  const usable = Math.round(Number(r.usableQtyBase) * 1000);
  if (all <= 0 || usable >= all) return r.valueCentimes;
  return Math.round((r.valueCentimes * usable) / all);
}

export const STOCK_LIST = defineList({
  op: stockItems,
  key: 'inventaire.stock.list',
  rowId: (r: ItemRow) => r.id,
  columns: [
    { id: 'product', labelKey: k('columns.product'), widget: 'text', value: (r) => `[${r.code}] ${r.name}`, sort: 'name', grow: true },
    { id: 'unitCost', labelKey: k('columns.unitCost'), widget: 'money', value: (r) => r.unitCostCentimes, width: 120, needs: ['stock_value.view', 'costs.view'] },
    // BUG-003 (retest 2026-11-26): Disponible and its value leave out the scrap place (Rebut, kind damaged)
    { id: 'value', labelKey: k('columns.value'), widget: 'money', value: (r) => availableValue(r), sort: 'value', width: 120, needs: ['stock_value.view'] },
    { id: 'qty', labelKey: k('columns.onHand'), widget: 'number', value: (r) => r.usableQtyBase, sort: 'qty', width: 110, danger: (r) => r.belowMin },
    { id: 'adjust', labelKey: k('columns.adjust'), widget: 'text', value: () => null, width: 40, stub: true },
    { id: 'damaged', labelKey: k('columns.damaged'), widget: 'number', value: (r) => damagedQty(r), width: 110, optional: 'show' },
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
    // GA-06: Enter searches the first field: name, internal reference or barcode (accents ignored, the server's 'all')
    searchFields: [
      { id: 'all', labelKey: k('search.all') },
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
  // L3 (spec D): Nouveau opens the product form, for a person who may create products (catalog.edit); else no button
  createStub: false,
  createNeeds: ['catalog.edit'],
  newPath: '/a/inventaire/produits/new',
  importTarget: 'stock_opening',
  banner: SiteScopeBanner,
  rowExpand: { labelKey: k('perStore.expand'), render: StockRowExpand },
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
export function movePath(r: Pick<MoveRow, 'type' | 'transferId' | 'receiptId' | 'reason' | 'destructionId'>): string | null {
  if (r.destructionId) return `/a/inventaire/rebut/${encodeURIComponent(r.destructionId)}`;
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
    { id: 'type', labelKey: h('columns.type'), widget: 'text', value: (r) => r.destructionId ? i18n.t('stockDestruction.destruction', { ns: 'inventaire' }) : i18n.t(`moveType.${r.type}` as 'moveType.receipt', { ns: 'inventaire' }), sort: 'type', width: 150 },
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

// ---- Produits: the Ventes product form with the stock smart buttons (I-31) ------------------------------

export type StockProduct = Product;

/**
 * I-31 smart buttons: Disponible (the quantity in every location, opens Emplacements on this item) and Entrée /
 * Sortie (ledger rows in / out, stock.view_movements; null = not allowed: no button). Prévisions is a stub.
 */
export function stockSmartButtons(r: StockProduct): SmartButton[] {
  const q = itemSearch(r.code);
  return [
    // BTP-006: the usable quantity (the scrap place, Rebut, left out)
    { id: 'onHand', labelKey: 'inventaire:product.smart.onHand', count: Number(r.usableQtyBase ?? r.qtyBase), icon: 'document', to: `/a/inventaire/emplacements?${q}` },
    { id: 'forecast', labelKey: 'inventaire:product.smart.forecast', count: null, icon: 'inout', stub: true },
    ...(r.movesIn !== null ? [{ id: 'in', labelKey: 'inventaire:product.smart.in' as LabelKey, count: r.movesIn, icon: 'swap' as const, to: `/a/inventaire/historique?${q}&f=incoming` }] : []),
    ...(r.movesOut !== null ? [{ id: 'out', labelKey: 'inventaire:product.smart.out' as LabelKey, count: r.movesOut, icon: 'swap' as const, to: `/a/inventaire/historique?${q}&f=outgoing` }] : []),
  ];
}

export const INV_PRODUIT_FORM: FormDef<StockProduct, ProductDraft> = {
  ...PRODUIT_FORM,
  key: 'inventaire.produits.form',
  smartButtons: stockSmartButtons,
  // L3: the stock keeper's narrow settings (minimum, lot tracking) in the gear menu (stock.post or catalog.edit)
  gear: (r) => [...(PRODUIT_FORM.gear?.(r) ?? []), ...(r ? [stockSettingsAction<StockProduct>()] : [])],
};

/** The same form opened from Analyse › Stock: its Nouveau goes to the product form (catalog.edit). */
export const INV_STOCK_PRODUIT_FORM: FormDef<StockProduct, ProductDraft> = { ...INV_PRODUIT_FORM, newPath: '/a/inventaire/produits/new' };
