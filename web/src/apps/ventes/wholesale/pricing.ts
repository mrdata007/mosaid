// Wholesale GW2: how a quote line takes the server's price proposal (prices.for_line, one call for the
// changed lines) and gives back what quotes.create / update take. The proposal is the database's (one
// function); the web never invents a price. The only figure made here is the net of a list price and a
// Rem.% the person typed, with the database's own rounding (0089 app._net_of: round(list x (10000 - d) /
// 10000), half away from zero, in whole centimes), so the line sends what the server will re-check; the
// server judges the net against its own proposal and the person's limit (discount_over_limit).
import { pricesForLine, type OpOutput, type SalesPriceSource } from '@erp/contract';
import type { ApiClient } from '../../../api/client';
import { moneyInput, parseMoney, parseQty } from '../../../views/form/parse';

export type Proposal = OpOutput<typeof pricesForLine>['lines'][number];
export const proposalPriceSource = (p: Proposal): SalesPriceSource => p.source === 'rule' ? 'rule' : 'catalog';

/** What a line remembers of the last proposal it was given (for the orange mark and the over-limit text). */
export interface LineProposal {
  /** The proposed net (null = no proposal: the person types the price). */
  netCentimes: number | null;
  vatModeSkipped: boolean;
}

/** The pricing part of a quote line draft (devis.form LineDraft carries these). */
export interface PricedLine {
  item: { value: string } | null;
  qty: string;
  unitId: string | null;
  /** Prix unitaire as typed: the list price when the line has a Rem.%, else the net. */
  price: string;
  /** Rem.% as typed ("10" or "12,5"); '' = none. */
  discount: string;
  priceRuleId: string | null;
  /** The (customer, item, unit, quantity) the line was last priced for; null = never. */
  pricedKey: string | null;
  priceSource: SalesPriceSource;
  /** A discount was entered before the first proposal supplied a list price. */
  needsListPrice: boolean;
  proposal: LineProposal | null;
}

/** round(list x (10000 - bp) / 10000), half away from zero, exact (BigInt: list x 10000 passes 2^53). */
export function netOf(listCentimes: number, discountBp: number | null): number {
  if (!discountBp) return listCentimes;
  const n = BigInt(listCentimes) * BigInt(10000 - discountBp);
  const q = n / 10000n;
  const r = n % 10000n;
  return Number(r * 2n >= 10000n ? q + 1n : q);
}

/**
 * GA-09 (0716): a sales line's amount, the database's one rule (app._line_amounts with a list price and a
 * discount): round(qty x list x (10000 - bp) / 10000) when the line has a Rem.% and a list price, else
 * round(qty x unit price). One rounding at the end, half away from zero, exact (BigInt; qty has at most 3
 * decimals as numeric(14,3)). The amount is HT or TTC as the document; the VAT split is not made here.
 * Fixtures and any live total shown before saving must call this and nothing else.
 */
export function lineAmountOf(qty: number | string, unitPriceCentimes: number, listPriceCentimes?: number | null, discountBp?: number | null): number {
  const [whole, frac = ''] = (typeof qty === 'number' ? qty.toFixed(3) : qty.trim()).split('.');
  const milli = BigInt(whole! + frac.padEnd(3, '0').slice(0, 3));
  const discounted = !!discountBp && listPriceCentimes !== null && listPriceCentimes !== undefined;
  const n = discounted ? milli * BigInt(listPriceCentimes) * BigInt(10000 - discountBp) : milli * BigInt(unitPriceCentimes) * 10000n;
  const d = 1000n * 10000n;
  const q = n / d;
  return Number((n % d) * 2n >= d ? q + 1n : q);
}

/** Round num / den half away from zero (non-negative BigInt). */
function roundDivHalfAway(num: bigint, den: bigint): number {
  const q = num / den;
  const r = num % den;
  return Number(r * 2n >= den ? q + 1n : q);
}

/**
 * GA-13: live line HT / VAT / TTC before saving, matching 0716 app._line_amounts (lineAmountOf + half-away-from-zero
 * VAT split). Returns null when quantity, unit price, discount or VAT rate is missing or invalid.
 */
export function liveLineAmounts(
  l: Pick<PricedLine, 'qty' | 'price' | 'discount' | 'priceRuleId'> & { vatRateBp: string | null },
  pricesIncludeVat: boolean,
): { ht: number; vat: number; ttc: number } | null {
  const qty = parseQty(l.qty);
  if (qty === null || qty <= 0) return null;
  const m = lineMoney(l);
  if (!m || m.net < 0) return null;
  if (l.vatRateBp === null || l.vatRateBp === '') return null;
  const bp = Number(l.vatRateBp);
  if (!Number.isInteger(bp) || bp < 0 || bp > 10000) return null;
  const base = lineAmountOf(qty, m.net, m.listPriceCentimes, m.discountBp);
  if (pricesIncludeVat) {
    const ttc = base;
    const vat = roundDivHalfAway(BigInt(ttc) * BigInt(bp), BigInt(10000 + bp));
    return { ht: ttc - vat, vat, ttc };
  }
  const ht = base;
  const vat = roundDivHalfAway(BigInt(ht) * BigInt(bp), 10000n);
  return { ht, vat, ttc: ht + vat };
}

/** GA-13: live quote HT / VAT / TTC totals across all computable lines; null when no line has a price yet. */
export function liveQuoteTotals(
  lines: readonly (Pick<PricedLine, 'qty' | 'price' | 'discount' | 'priceRuleId'> & { vatRateBp: string | null; saved?: { ht: number; vat?: number; ttc?: number } | null })[],
  pricesIncludeVat: boolean,
): { ht: number; vat: number; ttc: number } | null {
  let ht = 0;
  let vat = 0;
  let ttc = 0;
  let count = 0;
  for (const l of lines) {
    if (l.saved && l.saved.vat !== undefined && l.saved.ttc !== undefined) {
      ht += l.saved.ht;
      vat += l.saved.vat;
      ttc += l.saved.ttc;
      count++;
      continue;
    }
    const a = liveLineAmounts(l, pricesIncludeVat);
    if (!a) continue;
    ht += a.ht;
    vat += a.vat;
    ttc += a.ttc;
    count++;
  }
  return count > 0 ? { ht, vat, ttc } : null;
}

/** "10" / "12,5" / "12.25" -> basis points (1000 = 10 %); '' -> null; anything else (or > 100 %) -> 'invalid'. */
export function parsePercentBp(text: string): number | null | 'invalid' {
  const s = text.replace(/[\s  %]/g, '').replace(',', '.');
  if (s === '') return null;
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(s)) return 'invalid';
  const [i, f = ''] = s.split('.');
  const bp = Number(i) * 100 + Number(f.padEnd(2, '0'));
  return bp > 10000 ? 'invalid' : bp;
}

/** 1000 -> "10", 1250 -> "12,5", null / 0 -> ''. */
export function percentInput(bp: number | null | undefined): string {
  if (!bp) return '';
  const i = Math.floor(bp / 100);
  const f = String(bp % 100).padStart(2, '0').replace(/0+$/, '');
  return f ? `${i},${f}` : String(i);
}

/** "10,00" as the reference prints Rem.% (V-47), for read-only cells and texts. */
export function percentText(bp: number | null | undefined): string {
  if (bp === null || bp === undefined) return '';
  const i = Math.floor(bp / 100);
  return `${i},${String(bp % 100).padStart(2, '0')}`;
}

/** The key a proposal is valid for: a change of any part asks the server again. null = not priceable yet. */
export function pricingKey(customerId: string | null, l: Pick<PricedLine, 'item' | 'unitId' | 'qty'>): string | null {
  const qty = parseQty(l.qty);
  if (!l.item || qty === null || qty <= 0) return null;
  return `${customerId ?? '-'}|${l.item.value}|${l.unitId ?? '-'}|${qty}`;
}

/** The lines the server must price (their index), for this customer. */
export function linesToPrice(customerId: string | null, lines: readonly PricedLine[]): number[] {
  const out: number[] = [];
  lines.forEach((l, i) => {
    const key = pricingKey(customerId, l);
    if (key !== null && key !== l.pricedKey) out.push(i);
  });
  return out;
}

// A save can arrive while the editor's batch is in flight. Both await the same answer.
type Prices = OpOutput<typeof pricesForLine>;
const inFlight = new WeakMap<ApiClient, Map<string, Promise<Prices>>>();

export function fetchQuotePrices(client: ApiClient, customerId: string | null, changed: readonly PricedLine[], pricesIncludeVat?: boolean): Promise<Prices> {
  const input = { customerId, date: null, pricesIncludeVat, lines: changed.map(l => ({ itemId: l.item!.value, unitId: l.unitId, qty: parseQty(l.qty)! })) };
  const key = JSON.stringify(input);
  const requests = inFlight.get(client) ?? new Map<string, Promise<Prices>>();
  const existing = requests.get(key);
  if (existing) return existing;
  inFlight.set(client, requests);
  const request = client.callOp(pricesForLine, input).finally(() => requests.delete(key));
  requests.set(key, request);
  return request;
}

/** Keep the proposal for the limit indicator. Only fill defaults the person has left to the price list. */
export function applyProposal<L extends PricedLine>(line: L, key: string, p: Proposal): L {
  const proposal: LineProposal = { netCentimes: p.priceCentimes, vatModeSkipped: p.vatModeSkipped };
  const unitId = line.unitId ?? p.unitId;
  // the key is re-made with the unit the server answered, so filling the base unit does not ask again
  const pricedKey = line.unitId ? key : key.replace(/\|-\|/, `|${p.unitId}|`);
  const priced = { ...line, unitId, pricedKey, proposal };
  const list = p.priceCentimes === null ? null : p.listPriceCentimes ?? p.priceCentimes;
  if (line.priceSource === 'manual') {
    return line.needsListPrice && list !== null
      ? { ...priced, price: moneyInput(list), needsListPrice: false }
      : priced;
  }
  return {
    ...priced,
    price: list === null ? '' : moneyInput(list),
    discount: percentInput(p.discountBp),
    priceSource: proposalPriceSource(p),
    priceRuleId: p.priceRuleId,
  };
}

/** The net the line sends (unitPriceCentimes) and its display fields; null when the price is not readable. */
export function lineMoney(l: Pick<PricedLine, 'price' | 'discount' | 'priceRuleId'>): { net: number; listPriceCentimes: number | null; discountBp: number | null; priceRuleId: string | null } | null {
  const price = parseMoney(l.price);
  const bp = parsePercentBp(l.discount);
  if (price === null || bp === 'invalid') return null;
  return { net: netOf(price, bp), listPriceCentimes: bp === null ? null : price, discountBp: bp, priceRuleId: l.priceRuleId };
}

/** Orange mark (M-): the line's net is under the server's proposal, or the list price was skipped (VAT mode). */
export function underProposal(l: PricedLine): 'under' | 'vatSkipped' | null {
  if (l.proposal?.vatModeSkipped) return 'vatSkipped';
  const m = lineMoney(l);
  if (!m || l.proposal?.netCentimes === null || l.proposal?.netCentimes === undefined) return null;
  return m.net < l.proposal.netCentimes ? 'under' : null;
}

/** The Remise button (V-49, "Sur toutes les lignes de commande" only): the % goes on every priced line. */
export function discountAllLines<L extends PricedLine>(lines: readonly L[], bp: number): L[] {
  return lines.map((l) => (parseMoney(l.price) === null ? l : { ...l, discount: percentInput(bp), priceSource: 'manual', needsListPrice: false, priceRuleId: null }));
}

/** prices.for_line's limit: 10000 = no limit (the owner). */
export const NO_LIMIT_BP = 10000;
