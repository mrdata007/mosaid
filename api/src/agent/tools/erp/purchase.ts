import { itemsList, meCompany, mePermissions, suppliersGet, unitsList, vatRates } from '@erp/contract';
import { ToolStop, type Lang, type Prepared, type ReadOp } from './shared.js';

type PurchaseLine = {
  item: string;
  quantity: number;
  unitPriceCentimes: number;
  vatRateBp: number;
  pricesIncludeVat: boolean;
};

// Display catalogue identifiers verbatim or decline. Transliteration could make
// two distinct catalogue codes indistinguishable to the approver.
function checkDisplay(value: string) {
  if (/\p{Nd}/u.test(value.replace(/[0-9]/g, ''))) throw new ToolStop('invalid_input');
}

const key = (value: string) => value.trim().normalize('NFC').toLowerCase();
const requiredPermission = 'purchases.manage';

// 0099 tg_po_line_amounts calls 0028 app._line_amounts once per priced line.
// Quantities are whole base units. VAT is rounded before summing the order.
function lineAmounts(line: PurchaseLine) {
  const basis = BigInt(line.quantity) * BigInt(line.unitPriceCentimes);
  const rate = BigInt(line.vatRateBp);
  const divisor = line.pricesIncludeVat ? 10000n + rate : 10000n;
  const vat = (basis * rate + divisor / 2n) / divisor;
  return { ht: line.pricesIncludeVat ? basis - vat : basis, vat };
}

export async function preparePurchase(
  read: ReadOp, lang: Lang, input: { supplierId: string; lines: PurchaseLine[] },
): Promise<Prepared> {
  const t = (fr: string, ar: string) => lang === 'ar' ? ar : fr;
  if (!input.lines.length || input.lines.length > 6) throw new ToolStop('invalid_input');
  const permissions = await read(mePermissions, {});
  if (![requiredPermission, 'purchases.view', 'partners.view', 'purchase_prices.view'].every(p => permissions.includes(p)))
    throw new ToolStop('denied');
  const supplier = await read(suppliersGet, { supplierId: input.supplierId });
  if (!supplier?.active || supplier.id !== input.supplierId) throw new ToolStop('supplier_not_found');
  checkDisplay(supplier.name);
  const { pricesIncludeVat } = await read(meCompany, {});
  const items = await read(itemsList, {});
  const units = await read(unitsList, {});
  const rates = await read(vatRates, {});
  const seen = new Set<string>();
  const diff: Prepared['preview']['diff'] = [];
  let ht = 0n;
  let vat = 0n;
  const lines = input.lines.map((line, i) => {
    const { quantity, unitPriceCentimes, vatRateBp } = line;
    if (!Number.isSafeInteger(quantity) || quantity <= 0 || quantity > 999999) throw new ToolStop('quantity');
    if (!Number.isSafeInteger(unitPriceCentimes) || unitPriceCentimes <= 0 || unitPriceCentimes > 1_000_000_000_000)
      throw new ToolStop('price_required');
    if (typeof line.pricesIncludeVat !== 'boolean' || line.pricesIncludeVat !== pricesIncludeVat)
      throw new ToolStop('prices_mode_changed');
    if (!Number.isSafeInteger(vatRateBp) || vatRateBp < 0 || vatRateBp > 10000 ||
        !rates.some(rate => rate.active && rate.rateBp === vatRateBp)) throw new ToolStop('invalid_rate');

    const text = key(line.item);
    const matches = items.filter(item => item.active && (key(item.code) === text || key(item.name) === text));
    if (matches.length > 1) throw new ToolStop('ambiguous_item');
    const item = matches[0];
    if (!text || !item || item.itemType !== 'stockable') throw new ToolStop('item_not_found');
    if (seen.has(item.id)) throw new ToolStop('ambiguous_item');
    seen.add(item.id);
    const unit = units.find(u => u.id === item.baseUnitId);
    if (!unit?.code.trim()) throw new ToolStop('item_not_found');

    for (const value of [item.code, item.name, unit.code]) checkDisplay(value);
    const amounts = lineAmounts(line);
    ht += amounts.ht;
    vat += amounts.vat;
    const mode = pricesIncludeVat ? t('TTC', 'شامل الضريبة') : t('HT', 'دون الضريبة');
    const after = item.code + ' · ' + item.name + ' × ' + quantity + ' ' + unit.code + ' · ' +
      unitPriceCentimes + t(' centimes ', ' سنتيم ') + mode + t(' · TVA ', ' · ضريبة ') + vatRateBp / 100 + ' %';
    if (after.length > 200) throw new ToolStop('preview_too_large');
    diff.push({ field: 'line_' + (i + 1), label: t('Ligne ', 'البند ') + (i + 1), before: null, after });
    return { itemId: item.id, unitId: unit.id, qty: quantity, unitPriceCentimes, vatRateBp };
  });
  if (ht + vat > BigInt(Number.MAX_SAFE_INTEGER)) throw new ToolStop('invalid_amount');
  return {
    requiredPermission,
    payload: { supplierId: supplier.id, lines, expectedDate: null, supplierRef: null },
    preview: {
      title: t('Préparer une commande fournisseur', 'إعداد طلب شراء من المورد'),
      summary: [supplier.name, t('Brouillon uniquement, sans numéro ni envoi au fournisseur.',
        'مسودة فقط، دون ترقيم أو إرسال إلى المورد.')],
      diff,
      amounts: [
        { label: t('Total HT', 'المجموع دون الضريبة'), centimes: Number(ht), currency: 'MAD' },
        { label: t('TVA', 'الضريبة على القيمة المضافة'), centimes: Number(vat), currency: 'MAD' },
        { label: t('Total TTC', 'المجموع شامل الضريبة'), centimes: Number(ht + vat), currency: 'MAD' },
      ],
      records: [{ type: 'purchase_order', id: null, change: 'create', route: '/a/achats/bons',
        label: t('Commande fournisseur en brouillon', 'مسودة طلب شراء') }],
      needsPin: false, reversible: true,
    },
  };
}
