// Ventes › Produits — record (catalogue V-11: label "Nom du produit", star, name, picture box, the "Peut être
// vendu / acheté / note de frais" row, five tabs, smart buttons + Plus menu, Réapprovisionner / Imprimer les
// étiquettes, chatter). Our product = a stock item.
// Read: items.get only (catalog fields, unit, quantity, stock value and movement counts).
// Write: items.save (catalog.edit), only the changed keys: name, internal reference (code), unit, minimum,
// batch tracking, invoice policy (0077, "Politique de facturation": Quantités commandées / livrées, where
// V-11 draws it with contextual help). New items use the server's default photo and optional generated code.
// Prices follow permissions: "Coût" only with costs.view (and a value only with stock_value.view, the
// server's rule). Everything Odoo shows that the database lacks (type, purchase unit, sale
// price, taxes, category, barcode, tags, the Attributs / Vente / Comptabilité tabs, the smart buttons) is a
// stub: drawn inert in the replica build, absent in the pilot build (gaps file V-10-produits.gaps.md).
import { itemsGet, itemsSave, type OpOutput } from '@erp/contract';
import { useOp } from '../../api/query';
import { i18n } from '../../i18n';
import type { FieldDef, FormAction, FormDef, Option, SmartButton } from '../../views/form/types';
import { formatQty } from '../../views/list/widgets';
import { useUnitOptions } from './devis.form';
import { purchasePicker } from '../PurchaseQuickCreate';
import { photoUrl } from './produits.values';
import { ProductSalePanel } from './wholesale/ProductSalePanel';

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
  valueCentimes: number | null;
  /** Server unit cost (costs.view AND stock_value.view), else null. */
  unitCostCentimes: number | null;
  movesIn: number | null;
  movesOut: number | null;
}

export interface ProductDraft {
  name: string;
  code: string;
  unit: Option | null;
  minQty: string;
  tracksBatches: boolean;
  invoicePolicy: 'order' | 'delivery';
}

function toDraft(rec: Product | null): ProductDraft {
  return {
    name: rec?.name ?? '',
    code: rec?.code ?? '',
    unit: rec ? { value: rec.baseUnitId, label: rec.unitCode } : null,
    minQty: rec?.minQtyBase === null || rec?.minQtyBase === undefined ? '' : String(Number(rec.minQtyBase)),
    tracksBatches: rec?.tracksBatches ?? false,
    // a new item starts on "Quantités commandées" (the database's default, as Odoo)
    invoicePolicy: rec?.invoicePolicy ?? 'order',
  };
}

const QTY = /^\d{1,11}([.,]\d{1,3})?$/;
const qtyOf = (s: string): number | null => (s.trim() === '' ? null : Number(s.trim().replace(',', '.')));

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
  return out;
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
  active: row.active,
  qtyBase: row.qtyBase,
  salePriceCentimes: row.salePriceCentimes,
  saleVatRateBp: row.saleVatRateBp,
  invoicePolicy: row.invoicePolicy,
  unitCode: row.unitCode,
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

function hasStockMovements(rec: Product | null): boolean {
  return !!rec && (Number(rec.qtyBase) !== 0 || (rec.movesIn ?? 0) > 0 || (rec.movesOut ?? 0) > 0);
}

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
    useHint: (d) => i18n.t(`produitForm.policyHelp.${d.invoicePolicy}`, { ns: 'ventes' }),
    hintStyle: 'note',
  } satisfies F,
  unit: { id: 'unit', labelKey: f('unit'), widget: 'many2one', required: true, source: unitSource, readOnly: hasStockMovements, useHint: (_d, r) => hasStockMovements(r) ? i18n.t('produitForm.unitLocked', { ns: 'ventes' }) : null, get: (d) => d.unit, set: (d, v) => ({ ...d, unit: (v as Option | null) ?? null }) } satisfies F,
  // GW1 (I-93): the sale price "par Unité(s)", read-only (items.list sends it with sale_prices.view only)
  salePrice: {
    id: 'salePrice',
    labelKey: f('salePrice'),
    widget: 'money',
    needs: ['sale_prices.view'],
    get: (_d, r) => (r ? r.salePriceCentimes : null),
    suffix: (_d, r) => (r?.unitCode && r.salePriceCentimes !== null ? i18n.t('produitForm.costPer', { ns: 'ventes', unit: r.unitCode }) : null),
  } satisfies F,
  // read-only: the server's unit cost (CMUP), only with costs.view AND stock_value.view
  cost: {
    id: 'cost',
    labelKey: f('cost'),
    widget: 'money',
    needs: ['costs.view'],
    // the server's unit cost (CMUP) once stock exists; before that, the catalogue cost (an import's "Coût")
    get: (_d, r) => (r ? (r.unitCostCentimes ?? r.costCentimes ?? null) : null),
    suffix: (_d, r) => (r?.unitCode ? i18n.t('produitForm.costPer', { ns: 'ventes', unit: r.unitCode }) : null),
  } satisfies F,
  // BUG-002: read-only facts of the catalogue (an import fills them)
  type: {
    id: 'type',
    labelKey: f('type'),
    widget: 'char',
    get: (_d, r) => (r?.itemType ? i18n.t(`produitForm.types.${r.itemType}`, { ns: 'ventes' }) : ''),
  } satisfies F,
  category: { id: 'category', labelKey: f('category'), widget: 'char', get: (_d, r) => r?.category ?? '' } satisfies F,
  code: { id: 'code', labelKey: f('code'), widget: 'char', get: (d) => d.code, set: (d, v) => ({ ...d, code: String(v) }) } satisfies F,
  onHand: { id: 'onHand', labelKey: f('onHand'), widget: 'char', get: (_d, r) => (r && r.qtyBase != null ? `${formatQty(r.qtyBase)} ${r.unitCode}` : '') } satisfies F,
  minQty: { id: 'minQty', labelKey: f('minQty'), widget: 'char', get: (d) => d.minQty, set: (d, v) => ({ ...d, minQty: String(v) }) } satisfies F,
  tracksBatches: { id: 'tracksBatches', labelKey: f('tracksBatches'), widget: 'boolean', get: (d) => d.tracksBatches, set: (d, v) => ({ ...d, tracksBatches: v === true }) } satisfies F,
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
  validate(d, rec) {
    const e: Record<string, 'required' | 'invalidNumber'> = {};
    if (!d.name.trim()) e.name = 'required';
    if (rec && !d.code.trim()) e.code = 'required';
    if (!d.unit) e.unit = 'required';
    if (d.minQty.trim() !== '' && !QTY.test(d.minQty.trim())) e.minQty = 'invalidNumber';
    return e;
  },
  async save(client, d, rec) {
    if (!rec) {
      const created = await client.callOp(itemsSave, {
        name: d.name.trim(), baseUnitId: d.unit!.value, ...(d.code.trim() ? { code: d.code.trim() } : {}),
        minQtyBase: qtyOf(d.minQty), tracksBatches: d.tracksBatches, invoicePolicy: d.invoicePolicy,
      });
      return created.id;
    }
    const input = changedFields(d, rec);
    if (Object.keys(input).length > 1) await client.callOp(itemsSave, input);
    return rec.id;
  },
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
      right: [fields.salePrice, stub('saleTaxes', 'tags'), fields.cost, fields.category, fields.code, stub('barcode'), stub('tags', 'tags')],
    },
    { id: 'variants', labelKey: 'ventes:produitForm.tabs.variants', stub: true },
    // GW1 (I-94 .. I-98): Conditionnements (the item's unit conversions) + "-> Codes-barres", its barcodes, its weight
    { id: 'sale', labelKey: 'ventes:produitForm.tabs.sale', panel: ProductSalePanel },
    // ours: quantity in stock (every location), the minimum (reorder list), batch tracking (FEFO)
    { id: 'inventory', labelKey: 'ventes:produitForm.tabs.inventory', left: [fields.onHand, fields.minQty, fields.tracksBatches], right: [] },
    { id: 'accounting', labelKey: 'ventes:produitForm.tabs.accounting', stub: true },
  ],
};
