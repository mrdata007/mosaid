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
import { deliveriesGet, Id, meCompany, receiptsGet, stockItems, stockMoves, stockOnHand, stockReorder, type OpOutput } from '@erp/contract';
import { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router';
import { useOp } from '../../api/query';
import { i18n } from '../../i18n';
import type { FormDef, SmartButton } from '../../views/form/types';
import { codeGroups } from '../../views/list/group-label';
import { defineList, defineLocalList, localPage } from '../../views/list/types';
import { useAction } from '../../shell/ActionPage';
import { useLabel, usePermissions } from '../../shell/context';
import { useOpenable } from '../links';
import { BarcodeScanButton } from '../../views/scan/BarcodeScanner';
import { iso } from '../../views/scan/bidi';
import { serializeViewState } from '../../views/url-state';
import type { LabelKey } from '../registry';
import { PRODUIT_FORM, type Product, type ProductDraft } from '../ventes/produits.form';
import { stockSettingsAction } from './lots';
import { missingQty, ReorderOrderDialog } from './reassort.dialog';
import { PICKING_STATE } from './receptions';
import { StockRowExpand } from './stock-by-store';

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
  const isStock = useAction().actionId === 'stock';
  const company = useOp(meCompany, {}, { enabled: isStock });
  const open = useOpenable();
  const scoped = isStockSiteScoped(granted);
  const quantitiesOnly = isStock && !granted.has('stock_value.view');
  const ttcWarning = isStock && company.data?.isOwner === true && company.data.costBasis === 'ttc' && company.data.costBasisStatus.vatOnSales;
  const settingsPath = ttcWarning ? open('/a/comptabilite/parametres') : null;
  if (!scoped && !quantitiesOnly && !ttcWarning) return null;
  return (
    <>
      {(scoped || quantitiesOnly) && (
        <p className="o-form-banner o-stock-site-scope" role="status" data-tone="info">
          {[scoped && i18n.t('stock.siteScoped', { ns: 'inventaire' }), quantitiesOnly && i18n.t('stock.quantitiesOnly', { ns: 'inventaire' })].filter(Boolean).join(' ')}
        </p>
      )}
      {ttcWarning && (
        <p className="o-form-banner o-stock-ttc-notice" role="status" data-tone="warning">
          <span>{i18n.t('stock.ttcWithVat', { ns: 'inventaire' })}</span>
          {settingsPath && (
            <Link className="o-link" to={settingsPath}>
              {i18n.t('stock.ttcWithVatLink', { ns: 'inventaire' })}
            </Link>
          )}
        </p>
      )}
    </>
  );
}

/**
 * Analyse › Stock: "Scanner" (Ali 2026-12-03). A scanned code fills the search (name, reference or barcode, the
 * list's first field; the "En stock" chip removed so an item at 0 is found too) and opens the item. Unknown code:
 * said on the scanner sheet (and "Associer à un article" with catalog.edit).
 */
export function StockScan() {
  const a = useAction();
  const label = useLabel();
  const navigate = useNavigate();
  return (
    <div className="o-stock-scan">
      <BarcodeScanButton
        title={label('inventaire:scan.stockTitle')}
        closeOnHit
        quietWithoutCamera
        apply={(hit) => {
          const state = { ...a.state, search: [{ field: 'all', text: hit.code }], filters: [], page: 1 };
          const base = `/a/${a.app.id}/${a.actionId}`;
          a.setState(state, { replace: true });
          void navigate(`${base}/${encodeURIComponent(hit.itemId)}`, { state: { from: `${base}?${serializeViewState(state)}` } });
          return { tone: 'ok', text: i18n.t('scan.stockFound', { ns: 'inventaire', item: iso(hit.itemName) }) };
        }}
      />
    </div>
  );
}

function StockBanner() {
  return (
    <>
      <SiteScopeBanner />
      <StockScan />
    </>
  );
}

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

/**
 * UI polish E1: the status chip of a stock row, from figures stock.items already sends (no new rule): "Rupture" when
 * the usable quantity is 0 or less, else "Bas" when the server lists the item under its reorder minimum (belowMin).
 * "Réservé" is not drawn: stock.items sends no reserved quantity.
 */
export function stockChip(r: { usableQtyBase: string; belowMin: boolean }): { tone: 'danger' | 'warning'; s: 'danger' | 'warn'; labelKey: LabelKey } | null {
  if (Number(r.usableQtyBase) <= 0) return { tone: 'danger', s: 'danger', labelKey: k('chip.out') };
  if (r.belowMin) return { tone: 'warning', s: 'warn', labelKey: k('chip.low') };
  return null;
}

export const STOCK_LIST = defineList({
  op: stockItems,
  key: 'inventaire.stock.list',
  phoneOrder: ['product', 'qty', 'damaged', 'unitCost', 'value', 'chip'],
  phoneCompact: true,
  rowId: (r: ItemRow) => r.id,
  columns: [
    { id: 'product', labelKey: k('columns.product'), widget: 'text', value: (r) => `[${r.code}] ${r.name}`, sort: 'name', grow: true },
    { id: 'unitCost', labelKey: k('columns.unitCost'), widget: 'money', value: (r) => r.unitCostCentimes, width: 120, needs: ['stock_value.view', 'costs.view'] },
    // BUG-003 (retest 2026-11-26): Disponible and its value leave out the scrap place (Rebut, kind damaged)
    { id: 'value', labelKey: k('columns.value'), widget: 'money', value: (r) => availableValue(r), sort: 'value', width: 120, needs: ['stock_value.view'] },
    { id: 'qty', labelKey: k('columns.onHand'), widget: 'number', value: (r) => r.usableQtyBase, sort: 'qty', width: 110, danger: (r) => r.belowMin, emphasis: true },
    { id: 'chip', labelKey: k('columns.status'), widget: 'badge', value: (r) => stockChip(r)?.tone ?? null, badge: (r) => stockChip(r), width: 90, liveOnly: true },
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
    // G6: the list opens on what is in stock (the filter chip can be removed to see every product)
    defaultFilters: ['in_stock'],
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
  banner: StockBanner,
  rowExpand: { labelKey: k('perStore.expand'), render: StockRowExpand },
});

/**
 * G6: Réassort › "Commander" without selecting rows first: one button over the list that opens the same dialog
 * (supplier + quantities, then a pre-filled Demande de prix) for every product that still has something to order.
 * No new write: the request is saved from the Achats form as before.
 */
export function ReorderBanner() {
  const granted = usePermissions();
  const [open, setOpen] = useState(false);
  const allowed = granted.has('purchases.manage');
  const reorder = useOp(stockReorder, {}, { enabled: allowed });
  const todo = (reorder.data ?? []).filter((r) => missingQty(r) > 0);
  if (!allowed || todo.length === 0) return null;
  return (
    <div className="o-reorder-bar" role="status">
      <span className="o-reorder-bar__count">{i18n.t('reorder.commanderCount', { ns: 'inventaire', count: todo.length })}</span>
      <button type="button" className="o-btn o-btn--primary" onClick={() => setOpen(true)}>
        {i18n.t('reorder.commander', { ns: 'inventaire' })}
      </button>
      {open && <ReorderOrderDialog ids={todo.map((r) => r.itemId)} onClose={() => setOpen(false)} />}
    </div>
  );
}

function ReassortBanner() {
  return (
    <>
      <SiteScopeBanner />
      <ReorderBanner />
    </>
  );
}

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
  phoneOrder: ['product', 'qty', 'location'],
  phoneCompact: true,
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
export function movePath(r: Pick<MoveRow, 'type' | 'transferId' | 'receiptId' | 'deliveryNoteId' | 'reason' | 'destructionId'>): string | null {
  if (r.destructionId) return `/a/inventaire/rebut/${encodeURIComponent(r.destructionId)}`;
  if (r.transferId) return `/a/inventaire/${r.type === 'to_damaged' || r.reason !== null ? 'rebut' : 'interne'}/${encodeURIComponent(r.transferId)}`;
  if (r.receiptId) return `/a/inventaire/receptions/${encodeURIComponent(r.receiptId)}`;
  if (r.deliveryNoteId) return `/a/inventaire/livraisons/${encodeURIComponent(r.deliveryNoteId)}`;
  return null;
}

const pickingKeys = ['receipt', 'delivery'] as const;

function usePickingInput() {
  const [params] = useSearchParams();
  for (const kind of pickingKeys) {
    const id = Id.safeParse(params.get(kind)).data;
    if (id) return { picking: { kind, id } };
  }
  return {};
}

function PickingBanner() {
  const { picking } = usePickingInput();
  const label = useLabel();
  const rights = usePermissions();
  const receipt = useOp(receiptsGet, { receiptId: picking?.id ?? '' },
    { enabled: picking?.kind === 'receipt' && rights.has('purchases.view') });
  const delivery = useOp(deliveriesGet, { deliveryNoteId: picking?.id ?? '' },
    { enabled: picking?.kind === 'delivery' && rights.has('sales.view') });
  if (!picking) return null;
  const incoming = picking.kind === 'receipt';
  const doc = incoming ? receipt.data : delivery.data;
  const path = incoming ? 'receptions' : 'livraisons';
  return (
    <div className="o-form-banner" data-tone="info">
      {label('inventaire:picking.smart.detailed')}
      {doc && <Link className="o-btn o-btn--link" to={`/a/inventaire/${path}/${doc.id}`}>
        {label(incoming ? 'inventaire:moveType.receipt' : 'inventaire:moveType.delivery')} <bdi>{doc.displayNumber}</bdi>
      </Link>}
      <Link className="o-btn o-btn--secondary" to="/a/inventaire/historique">{label(h('all'))}</Link>
    </div>
  );
}

export const MOVES_LIST = defineList({
  op: stockMoves,
  key: 'inventaire.moves.list',
  phoneOrder: ['product', 'qty', 'type', 'location', 'date', 'status'],
  phoneCompact: true,
  useInput: usePickingInput,
  retainParams: pickingKeys,
  banner: PickingBanner,
  rowId: (r: MoveRow) => r.id,
  columns: [
    { id: 'date', labelKey: h('columns.date'), widget: 'date', value: (r) => r.occurredAt, sort: 'date', width: 146 },
    { id: 'type', labelKey: h('columns.type'), widget: 'text', value: (r) => r.destructionId ? i18n.t('stockDestruction.destruction', { ns: 'inventaire' }) : i18n.t(`moveType.${r.type}` as 'moveType.receipt', { ns: 'inventaire' }), sort: 'type', width: 150 },
    { id: 'product', labelKey: h('columns.product'), widget: 'text', value: (r) => `[${r.itemCode}] ${r.itemName}`, sort: 'item', grow: true },
    { id: 'location', labelKey: h('columns.location'), widget: 'text', value: (r) => r.locationName, width: 160 },
    { id: 'batch', labelKey: o('columns.batch'), widget: 'text', value: (r) => r.batchNumber, width: 125, optional: 'show' },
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
  groupLabel: codeGroups({ type: 'inventaire:moveType' }),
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
  selectionActions: [{ id: 'orderOnce', labelKey: k('actions.orderOnce'), stub: false, dialog: ReorderOrderDialog, needs: ['purchases.manage'] }],
  actionMenu: [],
  noCreate: true,
  createStub: true,
  banner: ReassortBanner,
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
