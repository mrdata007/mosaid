// Ventes › Produits — record (catalogue V-11: label "Nom du produit", star, name, picture box, the "Peut être
// vendu / acheté / note de frais" row, five tabs, smart buttons + Plus menu, Réapprovisionner / Imprimer les
// étiquettes, chatter). Our product = a stock item.
// Read: items.get only (catalog fields, unit, quantity, stock value and movement counts).
// Write: items.save (catalog.edit), only the changed keys: name, internal reference (code), unit, minimum,
// batch tracking, invoice policy (0077, "Politique de facturation": Quantités commandées / livrées, where
// V-11 draws it with contextual help). New items use the server's default photo and optional generated code.
// EPI-001 (trade swarm 2026-11-26): Prix de vente + Taxes à la vente (sale_prices.view; the quote lines take
// this price, app.set_item_sale_price, typed in the company's current HT / TTC mode), Coût (seen with
// costs.view, changed with costs.edit: the catalogue cost, the stock's average cost said under it),
// Type de produit and Catégorie (catalog.edit) are edited here; only the changed keys are sent.
// Everything Odoo shows that the database lacks (purchase unit, barcode, tags, the Attributs /
// Comptabilité tabs, the smart buttons) is a stub: drawn inert in the replica build, absent in the pilot
// build (gaps file V-10-produits.gaps.md).
import { itemsGet, itemsSave, meCompany, type OpInput, type OpOutput } from '@erp/contract';
import { useMemo } from 'react';
import { useOp } from '../../api/query';
import { i18n } from '../../i18n';
import type { FieldDef, FormAction, FormDef, Option, SmartButton } from '../../views/form/types';
import { formatQty } from '../../views/list/widgets';
import { moneyInput, parseMoney, normalizeNumberText } from '../../views/form/parse';
import { formatMoney } from '../../i18n/format';
import { formatUnitOptionLabel, useSalesVatOptions, useUnitOptions } from './devis.form';
import { isRetiredRate } from './vat2026';
import { purchasePicker } from '../PurchaseQuickCreate';
import { photoUrl } from './produits.values';
import { ProductSalePanel } from './wholesale/ProductSalePanel';
import { ProductStockByStorePanel } from '../inventaire/stock-by-store';
import { isStockSiteScoped } from '../inventaire/site-scope';
import { usePermissions } from '../../shell/context';
import { unitLabel } from '../../i18n/seed-label';

type Got = NonNullable<OpOutput<typeof itemsGet>>;

/** The catalogue fields of one item (what items.list also gives, for the lists). */
interface Item {
  id: string;
  code: string;
  name: string;
  photoPath: string;
  baseUnitId: string;
  /** Catalogue cost (an import or items.save), costs.view only, else null. */
  costCentimes?: number | null;
  category?: string | null;
  itemType?: 'stockable' | 'service' | 'consumable' | null;
  minQtyBase: string | null;
  tracksBatches: boolean;
  active: boolean;
  qtyBase: string | null;
  salePriceCentimes: number | null;
  saleVatRateBp: number | null;
  invoicePolicy: 'order' | 'delivery';
}

export interface Product extends Item {
  /** From items.get: the unit's code, the quantity in every location, the stock value (null without stock_value.view). */
  unitCode: string;
  /** 1606: some stock does not fit tracksBatches. */
  batchMismatch?: boolean;
  /** BTP-006: the stock outside the scrap place (Rebut), what "En stock" shows; qtyBase keeps every location. */
  usableQtyBase: string | null;
  valueCentimes: number | null;
  /** Server unit cost (costs.view AND stock_value.view), else null. */
  unitCostCentimes: number | null;
  movesIn: number | null;
  movesOut: number | null;
}

export type ItemType = 'stockable' | 'service' | 'consumable';

export interface ProductDraft {
  name: string;
  code: string;
  unit: Option | null;
  minQty: string;
  tracksBatches: boolean;
  invoicePolicy: 'order' | 'delivery';
  /** EPI-001: sale price as typed ("12,50"; empty = none) and its VAT rate in basis points ('' = none). */
  salePrice: string;
  saleVat: string;
  /** EPI-001: catalogue cost as typed (costs.edit). */
  cost: string;
  itemType: ItemType | '';
  category: string;
}

/** A new product's VAT: 20 % (the standard Moroccan rate), sent only with a price or when changed. */
export const NEW_PRODUCT_VAT = '2000';

export function toDraft(rec: Product | null): ProductDraft {
  return {
    name: rec?.name ?? '',
    code: rec?.code ?? '',
    unit: rec ? { value: rec.baseUnitId, label: unitLabel(rec.unitCode) } : null,
    minQty: rec?.minQtyBase === null || rec?.minQtyBase === undefined ? '' : String(Number(rec.minQtyBase)),
    tracksBatches: rec?.tracksBatches ?? false,
    // a new item starts on "Quantités commandées" (the database's default, as Odoo)
    invoicePolicy: rec?.invoicePolicy ?? 'order',
    salePrice: rec?.salePriceCentimes == null ? '' : moneyInput(rec.salePriceCentimes),
    saleVat: rec ? (rec.saleVatRateBp == null ? '' : String(rec.saleVatRateBp)) : NEW_PRODUCT_VAT,
    cost: rec?.costCentimes == null ? '' : moneyInput(rec.costCentimes),
    itemType: rec ? (rec.itemType ?? '') : 'stockable',
    category: rec?.category ?? '',
  };
}

const QTY = /^\d{1,11}([.,]\d{1,3})?$/;
const qtyOf = (s: string): number | null => (s.trim() === '' ? null : Number(normalizeNumberText(s).replace(',', '.')));

const moneyOf = (s: string): number | null => (s.trim() === '' ? null : parseMoney(s.trim()));

type SaveInput = OpInput<typeof itemsSave>;
type CatalogKeys = Pick<SaveInput, 'salePriceCentimes' | 'saleVatRateBp' | 'defaultSaleVatRateBp' | 'costCentimes' | 'itemType' | 'category'>;

/**
 * EPI-001: the price / cost / type / category keys of items.save that changed against `before`.
 * A price is always sent with its rate (the database needs both); a cleared price deletes it; a rate
 * changed without a price becomes the item's default sale rate. A cost is never cleared (the catalogue
 * keeps the last one; validate refuses an emptied cost).
 */
export function catalogChanges(d: ProductDraft, before: ProductDraft): CatalogKeys {
  const out: CatalogKeys = {};
  const price = moneyOf(d.salePrice);
  const priceChanged = price !== moneyOf(before.salePrice);
  const vatChanged = d.saleVat !== before.saleVat;
  if (price !== null && (priceChanged || vatChanged)) {
    out.salePriceCentimes = price;
    out.saleVatRateBp = Number(d.saleVat);
  } else if (price === null && priceChanged) {
    out.salePriceCentimes = null;
  } else if (price === null && vatChanged && d.saleVat !== '') {
    out.defaultSaleVatRateBp = Number(d.saleVat);
  }
  const cost = moneyOf(d.cost);
  if (cost !== null && cost !== moneyOf(before.cost)) out.costCentimes = cost;
  if (d.itemType !== before.itemType && d.itemType !== '') out.itemType = d.itemType;
  if (d.category.trim() !== before.category.trim()) out.category = d.category.trim() === '' ? null : d.category.trim();
  return out;
}

/** items.save input: the id and only the keys that changed (an absent key = unchanged). */
export function changedFields(d: ProductDraft, rec: Product) {
  const before = toDraft(rec);
  const out: { id: string; name?: string; code?: string; baseUnitId?: string; minQtyBase?: number | null; tracksBatches?: boolean; invoicePolicy?: 'order' | 'delivery' } = { id: rec.id };
  if (d.name.trim() !== before.name) out.name = d.name.trim();
  if (d.code.trim() !== before.code) out.code = d.code.trim();
  if (d.unit && d.unit.value !== rec.baseUnitId) out.baseUnitId = d.unit.value;
  if (qtyOf(d.minQty) !== qtyOf(before.minQty)) out.minQtyBase = qtyOf(d.minQty);
  if (d.tracksBatches !== before.tracksBatches) out.tracksBatches = d.tracksBatches;
  if (d.invoicePolicy !== before.invoicePolicy) out.invoicePolicy = d.invoicePolicy;
  return { ...out, ...catalogChanges(d, before) };
}

const fromGet = (row: Got): Product => ({
  id: row.id,
  code: row.code,
  name: row.name,
  photoPath: row.photoPath,
  baseUnitId: row.unitId,
  costCentimes: row.costCentimes ?? null,
  category: row.category ?? null,
  itemType: row.itemType ?? null,
  minQtyBase: row.minQtyBase,
  tracksBatches: row.tracksBatches,
  ...(row.batchMismatch ? { batchMismatch: true } : {}),
  active: row.active,
  qtyBase: row.qtyBase,
  salePriceCentimes: row.salePriceCentimes,
  saleVatRateBp: row.saleVatRateBp,
  invoicePolicy: row.invoicePolicy,
  unitCode: row.unitCode,
  usableQtyBase: row.usableQtyBase,
  valueCentimes: row.valueCentimes,
  unitCostCentimes: row.unitCostCentimes,
  movesIn: row.movesIn,
  movesOut: row.movesOut,
});

/**
 * One item = one items.get call (BUG-005: the page used to download the whole items.list, 12 000 rows on a real
 * catalogue, to find one item). items.get carries the catalogue fields too (cost, category, type).
 */
export function useProduct(id: string | null) {
  const q = useOp(itemsGet, { itemId: id ?? '00000000-0000-4000-8000-000000000000' }, { enabled: id !== null });
  const data: Product | null | undefined = q.data === undefined ? undefined : q.data === null ? null : fromGet(q.data);
  return {
    data,
    isPending: q.isPending,
    error: q.error,
    refetch: () => void q.refetch(),
  };
}

const unitSource = purchasePicker('unit', {
  useOptions(text: string) {
    const options = useUnitOptions();
    const t = text.trim().toLowerCase();
    return { options: t ? options.filter((o) => o.label.toLowerCase().includes(t)) : options, loading: false };
  },
});

type F = FieldDef<ProductDraft, Product>;
type Key = F['labelKey'];
const f = (id: string): Key => `ventes:produitForm.fields.${id}` as Key;

/** A field the database does not have: drawn inert, replica build only, never a value. */
const stub = (id: string, widget: F['widget'] = 'char'): F => ({ id, labelKey: f(id), widget, get: () => null, stub: true });

const EDIT = ['catalog.edit'] as const;

const policyOptions = (): Option[] => [
  { value: 'order', label: i18n.t('produitForm.policy.order', { ns: 'ventes' }) },
  { value: 'delivery', label: i18n.t('produitForm.policy.delivery', { ns: 'ventes' }) },
];

const typeOptions = (): Option[] =>
  (['stockable', 'consumable', 'service'] as const).map((t) => ({ value: t, label: i18n.t(`produitForm.types.${t}`, { ns: 'ventes' }) }));

/** The rate pickers hide retired rates (VAT 2026); an item's own saved rate stays listed so it still reads. */
function withCurrent(options: Option[], current: string): Option[] {
  if (current === '' || options.some((o) => o.value === current)) return options;
  const rate = i18n.t('devisForm.vatRate', { ns: 'ventes', rate: String(Number(current) / 100).replace('.', ',') });
  return [...options, { value: current, label: isRetiredRate(current, null) ? `${rate} (${i18n.t('produitForm.retired', { ns: 'ventes' })})` : rate }];
}

/** "Prix hors taxes (HT)" / "toutes taxes comprises (TTC)": the company's price mode, as quotes read it. */
function usePriceModeHint(): string | null {
  const q = useOp(meCompany, {});
  if (!q.data) return null;
  return i18n.t(q.data.pricesIncludeVat ? 'produitForm.priceTtc' : 'produitForm.priceHt', { ns: 'ventes' });
}

function hasStockMovements(rec: Product | null): boolean {
  return !!rec && (Number(rec.qtyBase) !== 0 || (rec.movesIn ?? 0) > 0 || (rec.movesOut ?? 0) > 0);
}

/**
 * 1606: batch tracking is fixed while a store holds the product (qtyBase counts every location, the scrap place too), but open
 * when some of that stock does not fit the setting: changing it is how that part is moved out.
 */
const batchFixed = (rec: Product | null): boolean => !rec?.batchMismatch && Number(rec?.qtyBase ?? 0) !== 0;
const useBatchHint = (rec: Product | null): string | null => {
  const scoped = isStockSiteScoped(usePermissions());
  const why = rec?.batchMismatch ? i18n.t('stockSettings.mismatch', { ns: 'inventaire' }) : batchFixed(rec) ? i18n.t('stockSettings.hasStock', { ns: 'inventaire' }) : null;
  // A person limited to his sites reads his own stores only: what holds the box may be elsewhere, so it is said.
  return [why, rec && scoped && i18n.t('stockSettings.otherSites', { ns: 'inventaire' })].filter(Boolean).join(' ') || null;
};

const fields = {
  invoicePolicy: {
    id: 'invoicePolicy',
    labelKey: f('invoicePolicy'),
    widget: 'selection',
    required: true,
    useOptions: policyOptions,
    get: (d) => d.invoicePolicy,
    set: (d, v) => ({ ...d, invoicePolicy: v === 'delivery' ? 'delivery' : 'order' }),
    // V-11: "Vous pouvez les facturer avant qu'ils ne soient livrés." under the field, italic grey
    // 1604: a service is never delivered: whatever the policy, it is invoiced as soon as the order exists
    useHint: (d) => i18n.t(`produitForm.policyHelp.${d.itemType === 'service' ? 'service' : d.invoicePolicy}`, { ns: 'ventes' }),
    hintStyle: 'note',
  } satisfies F,
  unit: { id: 'unit', labelKey: f('unit'), widget: 'many2one', required: true, source: unitSource, readOnly: hasStockMovements, hintAlways: true, useHint: (_d, r) => hasStockMovements(r) ? i18n.t('produitForm.unitLocked', { ns: 'ventes' }) : null, get: (d) => d.unit, set: (d, v) => ({ ...d, unit: (v as Option | null) ?? null }) } satisfies F,
  // EPI-001: the sale price "par Unité(s)" in the company's HT / TTC mode (sale_prices.view; what quote lines take)
  salePrice: {
    id: 'salePrice',
    labelKey: f('salePrice'),
    widget: 'money',
    needs: ['sale_prices.view'],
    get: (d) => d.salePrice,
    set: (d, v) => ({ ...d, salePrice: String(v) }),
    suffix: (_d, r) => (r?.unitCode ? i18n.t('produitForm.costPer', { ns: 'ventes', unit: unitLabel(r.unitCode) }) : null),
    hintAlways: true,
    useHint: () => usePriceModeHint(),
    hintStyle: 'note',
  } satisfies F,
  saleVat: {
    id: 'saleTaxes',
    labelKey: f('saleTaxes'),
    widget: 'selection',
    needs: ['sale_prices.view'],
    useOptions: (d) => withCurrent(useSalesVatOptions(), d.saleVat),
    // review nit: a saved rate retired since 2026 (7 % / 14 %) is said; a price change then needs 0, 10 or 20 %
    hintAlways: true, // a warning or the record's data: stays written under the field (not behind the "i")
    useHint: (d) => (isRetiredRate(d.saleVat, null) ? i18n.t('produitForm.vatRetired', { ns: 'ventes' }) : null),
    get: (d) => d.saleVat,
    set: (d, v) => ({ ...d, saleVat: typeof v === 'string' ? v : '' }),
  } satisfies F,
  // Coût: seen with costs.view, changed with costs.edit (the catalogue cost); the stock's average cost (CMUP,
  // costs.view AND stock_value.view) is said under it once stock exists
  cost: {
    id: 'cost',
    labelKey: f('cost'),
    widget: 'money',
    needs: ['costs.view'],
    editNeeds: ['costs.edit'],
    get: (d) => d.cost,
    set: (d, v) => ({ ...d, cost: String(v) }),
    suffix: (_d, r) => (r?.unitCode ? i18n.t('produitForm.costPer', { ns: 'ventes', unit: unitLabel(r.unitCode) }) : null),
    hintAlways: true, // a warning or the record's data: stays written under the field (not behind the "i")
    useHint: (_d, r) => (r?.unitCostCentimes != null ? i18n.t('produitForm.averageCost', { ns: 'ventes', amount: formatMoney(r.unitCostCentimes) }) : null),
  } satisfies F,
  type: {
    id: 'type',
    labelKey: f('type'),
    widget: 'selection',
    useOptions: typeOptions,
    get: (d) => d.itemType,
    set: (d, v) => ({ ...d, itemType: v === 'stockable' || v === 'service' || v === 'consumable' ? v : '' }),
  } satisfies F,
  category: { id: 'category', labelKey: f('category'), widget: 'char', get: (d) => d.category, set: (d, v) => ({ ...d, category: String(v) }) } satisfies F,
  code: { id: 'code', labelKey: f('code'), widget: 'char', get: (d) => d.code, set: (d, v) => ({ ...d, code: String(v) }) } satisfies F,
  // BTP-006: "En stock" leaves out the scrap place (Rebut): scrapped goods are not sellable
  onHand: { id: 'onHand', labelKey: f('onHand'), widget: 'char', get: (_d, r) => { const q = r ? (r.usableQtyBase ?? r.qtyBase) : null; return r && q != null ? `${formatQty(q)} ${unitLabel(r.unitCode, q)}` : ''; } } satisfies F,
  minQty: { id: 'minQty', labelKey: f('minQty'), widget: 'char', get: (d) => d.minQty, set: (d, v) => ({ ...d, minQty: String(v) }) } satisfies F,
  tracksBatches: { id: 'tracksBatches', labelKey: f('tracksBatches'), widget: 'boolean', readOnly: batchFixed, hintAlways: true, useHint: (_d, r) => useBatchHint(r), get: (d) => d.tracksBatches, set: (d, v) => ({ ...d, tracksBatches: v === true }) } satisfies F,
};

const check = (id: string): F => ({ id, labelKey: `ventes:produitForm.checks.${id}` as Key, widget: 'boolean', get: () => null, stub: true });
const smart = (id: string, icon: SmartButton['icon'], label2?: string): SmartButton => ({
  id,
  labelKey: `ventes:produitForm.smart.${id}` as SmartButton['labelKey'],
  count: null,
  icon,
  stub: true,
  ...(label2 ? { label2Key: `ventes:produitForm.smart.${label2}` as SmartButton['labelKey'] } : {}),
});
const action = (id: string): FormAction<Product> => ({ id, labelKey: `ventes:produitForm.actions.${id}` as FormAction<Product>['labelKey'], stub: true });

export const PRODUIT_FORM: FormDef<Product, ProductDraft> = {
  key: 'ventes.produits.form',
  editNeeds: EDIT,
  useRecord: useProduct,
  recordId: (r) => r.id,
  chatter: (r) => ({ recordType: 'item', recordId: r.id }),
  title: (r) => r?.name ?? null,
  toDraft,
  useDefaults(rec) {
    const options = useUnitOptions();
    return useMemo(() => {
      if (rec !== null) return null;
      const lower = (s: string) => s.trim().toLowerCase();
      // the options carry the words on screen ("قطعة" in Arabic), not the stored code
      const named = (code: string) => options.find((o) => lower(o.label) === lower(formatUnitOptionLabel(code)));
      const piece = named('pièce') ?? named('piece');
      return piece ? { unit: piece } : null;
    }, [rec, options]);
  },
  validate(d, rec) {
    const e: Record<string, 'required' | 'invalidNumber'> = {};
    if (!d.name.trim()) e.name = 'required';
    if (rec && !d.code.trim()) e.code = 'required';
    if (!d.unit) e.unit = 'required';
    if (d.minQty.trim() !== '' && !QTY.test(normalizeNumberText(d.minQty))) e.minQty = 'invalidNumber';
    // EPI-001: a price needs its rate; amounts must read as money; a catalogue cost is changed, never emptied
    if (d.salePrice.trim() !== '' && moneyOf(d.salePrice) === null) e.salePrice = 'invalidNumber';
    else if (moneyOf(d.salePrice) !== null && d.saleVat === '') e.saleTaxes = 'required';
    else if (moneyOf(d.salePrice) !== null && isRetiredRate(d.saleVat, null)) {
      // never resend a retired rate with a changed price: a new rate is chosen first
      const before = toDraft(rec);
      if (moneyOf(d.salePrice) !== moneyOf(before.salePrice) || d.saleVat !== before.saleVat || !rec) e.saleTaxes = 'required';
    }
    if (d.cost.trim() !== '' && moneyOf(d.cost) === null) e.cost = 'invalidNumber';
    else if (d.cost.trim() === '' && rec?.costCentimes != null) e.cost = 'required';
    return e;
  },
  async save(client, d, rec) {
    if (!rec) {
      const created = await client.callOp(itemsSave, {
        name: d.name.trim(), baseUnitId: d.unit!.value, ...(d.code.trim() ? { code: d.code.trim() } : {}),
        minQtyBase: qtyOf(d.minQty), tracksBatches: d.tracksBatches, invoicePolicy: d.invoicePolicy,
        // only what was typed: a person without sale_prices.view / costs.edit never sends those keys
        ...catalogChanges(d, toDraft(null)),
        ...(d.itemType ? { itemType: d.itemType } : {}),
      });
      return created.id;
    }
    const input = changedFields(d, rec);
    if (Object.keys(input).length > 1) await client.callOp(itemsSave, input);
    return rec.id;
  },
  // invalid_event: the unit changed although stock has already moved (a movement the page did not show); every other reason
  // of that code is stopped before the save. invalid_transition: batch tracking switched while a store holds the product
  saveErrorKeys: { code_taken: 'ventes:produitForm.errors.code_taken', invalid_input: 'ventes:produitForm.errors.invalid_input', invalid_event: 'ventes:produitForm.unitLocked', invalid_transition: 'inventaire:stockSettings.hasStock', item_type_in_use: 'ventes:produitForm.errors.item_type_in_use' },
  canEdit: (r) => r === null || r.active,
  status: () => '',
  steps: [],
  extraSteps: [],
  // V-11: Réapprovisionner · Imprimer les étiquettes (no replenishment / label printing yet)
  actions: () => [action('replenish'), action('printLabels')],
  gear(r) {
    if (!r) return [];
    const archive: FormAction<Product> = r.active
      ? { id: 'archive', labelKey: 'ventes:produitForm.actions.archive', needs: EDIT, run: (c, x) => c.callOp(itemsSave, { id: x.id, active: false }) }
      : { id: 'unarchive', labelKey: 'ventes:produitForm.actions.unarchive', needs: EDIT, run: (c, x) => c.callOp(itemsSave, { id: x.id, active: true }) };
    return [archive, action('duplicate'), action('delete')];
  },
  smartButtons: () => [smart('documents', 'document'), smart('in', 'inout', 'out'), smart('bom', 'flask'), smart('putaway', 'swap')],
  smartMore: () => [smart('quality', 'document'), smart('sold', 'sales')],
  titleLabelKey: 'ventes:produitForm.nameLabel',
  titleStar: true,
  titleField: { id: 'name', labelKey: 'ventes:produitForm.name', widget: 'char', required: true, placeholderKey: 'ventes:produitForm.namePlaceholder', get: (d) => d.name, set: (d, v) => ({ ...d, name: String(v) }) },
  photo: (r) => photoUrl(r?.photoPath),
  headerChecks: [check('canSell'), check('canBuy'), check('canExpense')],
  left: [],
  right: [],
  tabs: [
    {
      id: 'general',
      labelKey: 'ventes:produitForm.tabs.general',
      left: [fields.type, fields.invoicePolicy, fields.unit, stub('purchaseUnit')],
      right: [fields.salePrice, fields.saleVat, fields.cost, fields.category, fields.code, stub('barcode'), stub('tags', 'tags')],
    },
    { id: 'variants', labelKey: 'ventes:produitForm.tabs.variants', stub: true },
    // GW1 (I-94 .. I-98): Conditionnements (the item's unit conversions) + "-> Codes-barres", its barcodes, its weight
    // a new product has no packagings yet: the tab comes once it is saved (EPI-001: it read as an empty tab)
    { id: 'sale', labelKey: 'ventes:produitForm.tabs.sale', panel: ProductSalePanel, when: (r) => r !== null },
    // ours: quantity in stock (every location), the minimum (reorder list), batch tracking (FEFO)
    { id: 'inventory', labelKey: 'ventes:produitForm.tabs.inventory', left: [fields.onHand, fields.minQty, fields.tracksBatches], right: [] },
    // W3-D (GA-07): per-store stock breakdown respecting costs.view and stock_value.view
    { id: 'stockByStore', labelKey: 'inventaire:stock.perStore.tab', panel: ProductStockByStorePanel, when: (r) => r !== null },
    { id: 'accounting', labelKey: 'ventes:produitForm.tabs.accounting', stub: true },
  ],
};
