import { customersGet, itemsList, meCompany, ordersGet, pricesForLine } from '@erp/contract';
import { ToolStop, type Command, type Lang, type Prepared, type ReadOp } from './shared.js';

type Line = {
  qty: number;
  unitPriceCentimes: number;
  vatRateBp: number;
  listPriceCentimes?: number | null;
  discountBp?: number | null;
};

const key = (s: string) => s.trim().normalize('NFC').toLowerCase();

// Same integer rules as web/src/apps/ventes/wholesale/pricing.ts (lineAmountOf,
// documentTotalsOf) and 0717/0735. Only the totals are displayed, so there is
// no need to allocate each rate's rounding remainder back onto its lines.
function totals(lines: Line[], inclusive: boolean) {
  const round = (n: bigint, d: bigint) => (n + d / 2n) / d;
  const byRate = new Map<number, bigint>();
  for (const l of lines) {
    const milli = BigInt(l.qty.toFixed(3).replace('.', ''));
    const basis = l.discountBp && l.listPriceCentimes != null
      ? BigInt(l.listPriceCentimes) * BigInt(10000 - l.discountBp)
      : BigInt(l.unitPriceCentimes) * 10000n;
    const amount = round(milli * basis, 10000000n);
    byRate.set(l.vatRateBp, (byRate.get(l.vatRateBp) ?? 0n) + amount);
  }
  let base = 0n;
  let vat = 0n;
  for (const [rate, amount] of byRate) {
    base += amount;
    vat += round(amount * BigInt(rate), inclusive ? BigInt(10000 + rate) : 10000n);
  }
  const ht = inclusive ? base - vat : base;
  const ttc = ht + vat;
  if (ttc > BigInt(Number.MAX_SAFE_INTEGER)) throw new ToolStop('invalid_value');
  return { ht: Number(ht), vat: Number(vat), ttc: Number(ttc) };
}

export async function prepareLines(
  read: ReadOp, lang: Lang, command: Command<'createQuote'> | Command<'draftInvoice'>,
): Promise<Prepared> {
  const t = (fr: string, ar: string) => lang === 'ar' ? ar : fr;
  const quote = command.kind === 'createQuote';
  function prepare(payload: Record<string, unknown>, summary: string[], inclusive: boolean, lines: Line[], labels: string[]): Prepared {
    if (lines.length > 40) throw new ToolStop('preview_too_large');
    const { ht, vat, ttc } = totals(lines, inclusive);
    const title = quote ? t('Créer un devis en brouillon', 'إنشاء مسودة عرض أثمان')
      : t('Créer une facture en brouillon', 'إنشاء مسودة فاتورة');
    const unit = inclusive ? t('TTC', 'شامل الضريبة') : t('HT', 'دون الضريبة');
    const diff = lines.map((l, i) => ({
      field: 'line_' + (i + 1), label: t('Ligne ', 'البند ') + (i + 1), before: null,
      after: labels[i]!.slice(0, 120) + ' × ' + l.qty + ' · ' + l.unitPriceCentimes + t(' centimes ', ' سنتيم ') + unit,
    }));
    return {
      requiredPermission: 'sales.manage',
      payload,
      preview: {
        title, summary, diff,
        amounts: [
          { label: t('Total HT', 'المجموع دون الضريبة'), centimes: ht, currency: 'MAD' },
          { label: t('TVA', 'الضريبة على القيمة المضافة'), centimes: vat, currency: 'MAD' },
          { label: t('Total TTC', 'المجموع شامل الضريبة'), centimes: ttc, currency: 'MAD' },
        ],
        records: [{
          type: quote ? 'quote' : 'invoice', id: null, change: 'create',
          label: quote ? t('Devis en brouillon', 'مسودة عرض الأثمان') : t('Facture en brouillon', 'مسودة الفاتورة'),
          route: quote ? '/a/ventes/devis' : '/a/comptabilite/factures',
        }],
        needsPin: false, reversible: true,
      },
    };
  }

  if (command.kind === 'createQuote') {
    const { customerId } = command.input;
    const customer = await read(customersGet, { customerId });
    if (!customer?.active || customer.id !== customerId) throw new ToolStop('customer_not_found');
    const { pricesIncludeVat } = await read(meCompany, {});
    const items = await read(itemsList, {});
    const labels: string[] = [];
    const requested = command.input.lines.map(({ item, quantity }) => {
      const name = key(item);
      const matches = items.filter(i => i.active && (key(i.code) === name || key(i.name) === name));
      if (matches.length > 1) throw new ToolStop('ambiguous_item');
      const match = matches[0];
      if (!match) throw new ToolStop('item_not_found');
      labels.push(match.code + ' · ' + match.name);
      return { itemId: match.id, unitId: match.baseUnitId, qty: quantity };
    });
    if (new Set(requested.map(line => line.itemId)).size !== requested.length) throw new ToolStop('ambiguous_item');
    const prices = await read(pricesForLine, { customerId, pricesIncludeVat, lines: requested });
    if (prices.lines.length !== requested.length) throw new ToolStop('price_required');
    const lines = requested.map((line, index) => {
      const p = prices.lines[index];
      if (!p || p.itemId !== line.itemId || p.unitId !== line.unitId || Number(p.qty) !== line.qty ||
          (command.input.catalogueOnly && p.source !== 'item') || p.vatModeSkipped || p.priceCentimes == null || p.vatRateBp == null || !p.source) {
        throw new ToolStop('price_required');
      }
      return {
        ...line, unitPriceCentimes: p.priceCentimes, vatRateBp: p.vatRateBp,
        priceSource: p.source === 'rule' ? 'rule' : 'catalog',
        listPriceCentimes: p.listPriceCentimes, discountBp: p.discountBp, priceRuleId: p.priceRuleId,
      };
    });
    return prepare({ customerId, lines, expectedPricesIncludeVat: pricesIncludeVat },
      command.input.catalogueOnly ? [customer.name, t('Prix du catalogue', 'ثمن الدليل')] : [customer.name],
      pricesIncludeVat, lines, labels);
  }

  const { orderId } = command.input;
  const order = await read(ordersGet, { orderId });
  if (!order || order.id !== orderId) throw new ToolStop('not_found');
  if (order.status === 'cancelled') throw new ToolStop('invalid_transition');
  if (order.pricesIncludeVat === undefined) throw new ToolStop('prices_mode_changed');
  // Line units, after the server has accounted for live drafts, credits and deliveries.
  const pending = order.lines.filter(l => Number(l.toInvoiceLineQty) > 0);
  if (!pending.length) {
    throw new ToolStop(order.lines.some(l => Number(l.invoicedLineQty) > 0) ? 'over_invoiced' : 'delivery_required');
  }
  const lines = pending.map(l => ({
    salesOrderLineId: l.orderLineId, ...(l.itemId ? { itemId: l.itemId } : {}),
    ...(l.unitId ? { unitId: l.unitId } : {}), ...(l.description ? { description: l.description } : {}),
    qty: Number(l.toInvoiceLineQty), unitPriceCentimes: l.unitPriceCentimes, vatRateBp: l.vatRateBp,
  }));
  // 0717 copies order discounts on matching price and unit. These are preview
  // inputs only, never extra fields on the strict invoices.create schema.
  return prepare({
    customerId: order.customerId, salesOrderId: orderId, lines, expectedPricesIncludeVat: order.pricesIncludeVat,
  }, [order.customerName, order.displayNumber], order.pricesIncludeVat,
  pending.map(l => ({ ...l, qty: Number(l.toInvoiceLineQty) })), pending.map(l => l.description));
}
