// GW3 — the rep's phone screens (M-V-40 Mes clients / Ma commande), pure part. A rep (sales.own) sees his own
// customers' colour and open balance, never an exposure amount or a cost; he drafts quotes priced by the
// server (prices.for_line) and submits them to the office (rep.quote_submit: no number, the office sends and
// confirms). Every price is the server's proposal; the only figure made here is the net of the list price and
// a Rem.% the rep typed, with the database's rounding (netOf), so the line sends what the server re-checks.
import type { OpInput, OpOutput, repCustomers, repQuoteGet, repQuoteUpdate, repQuotes, SalesPriceSource } from '@erp/contract';
import { parseQty } from '../../../views/form/parse';
import { netOf, NO_LIMIT_BP, parsePercentBp, percentInput, proposalPriceSource, type Proposal } from './pricing';

export type RepCustomer = OpOutput<typeof repCustomers>[number];
export type RepQuoteRow = OpOutput<typeof repQuotes>[number];

/** One line of the rep's draft. */
export interface RepLine {
  key: string;
  itemId: string | null;
  saved?: NonNullable<OpOutput<typeof repQuoteGet>>['lines'][number];
  name: string;
  /** null = the item's base unit (the server answers it). */
  unitId: string | null;
  /** As typed ("3", "2,5"). */
  qty: string;
  /** Rem.% as typed; '' = none. Filled from the proposal until the rep types one. */
  discount: string;
  /** The rep supplied the discount; its list price comes from the current unit and quantity. */
  manualDiscount: boolean;
}

/** Customers matching the typed text (name, city, zone, any case); all when empty. */
export function filterCustomers(rows: readonly RepCustomer[], text: string): RepCustomer[] {
  const s = text.trim().toLocaleLowerCase('fr');
  if (!s) return [...rows];
  return rows.filter((r) => [r.name, r.city, r.zoneName].some((v) => v?.toLocaleLowerCase('fr').includes(s)));
}

/** +1 / −1 on the quantity (never under 1 with the buttons; the field takes any positive figure). */
export function stepQty(qty: string, by: 1 | -1): string {
  const n = parseQty(qty) ?? 0;
  const next = Math.max(1, Math.floor(n) + by);
  return String(next);
}

export function sameRepBasis(line: RepLine): boolean {
  return !!line.saved && line.unitId === line.saved.unitId && parseQty(line.qty) === Number(line.saved.qty);
}

/** A saved manual price is per unit; only automatic pricing follows quantity breaks. */
function priceBasis(l: RepLine, p: Proposal | undefined) {
  const saved = l.saved;
  if (saved && (l.itemId === null || sameRepBasis(l) || (saved.priceSource === 'manual' && saved.unitId === l.unitId))) {
    return { list: saved.listPriceCentimes ?? saved.unitPriceCentimes, bp: saved.discountBp, net: saved.unitPriceCentimes,
      vatRateBp: saved.vatRateBp, priceRuleId: saved.priceRuleId ?? null, priceSource: saved.priceSource ?? 'catalog' };
  }
  if (!p || p.priceCentimes === null) return null;
  return { list: p.listPriceCentimes ?? p.priceCentimes, bp: p.discountBp, net: p.priceCentimes,
    vatRateBp: p.vatRateBp ?? 0, priceRuleId: p.priceRuleId, priceSource: proposalPriceSource(p) };
}

export function lineFigures(l: RepLine, p: Proposal | undefined): { list: number; bp: number | null; net: number; vatRateBp: number; priceRuleId: string | null; priceSource: SalesPriceSource } | null {
  const basis = priceBasis(l, p);
  if (!basis || !l.manualDiscount) return basis;
  const bp = parsePercentBp(l.discount);
  if (bp === 'invalid') return null;
  return { ...basis, bp, net: netOf(basis.list, bp), priceSource: 'manual', priceRuleId: null };
}

/** The Rem.% shown on a line: the rep's, else the proposal's. */
export const discountShown = (l: RepLine, p: Proposal | undefined): string => (l.manualDiscount ? l.discount : percentInput(lineFigures(l, p)?.bp));

/**
 * The rep's limit (prices.for_line maxDiscountBp, the G2 rule): a net under the proposed net by more than the
 * limit is refused by the server (discount_over_limit). Said before sending; the server still judges.
 */
export function overLimit(net: number, proposedNet: number | null, maxBp: number): boolean {
  if (proposedNet === null || maxBp >= NO_LIMIT_BP) return false;
  return net * 10000 < proposedNet * (10000 - maxBp);
}

type LineInput = OpInput<typeof repQuoteUpdate>['lines'][number];

/**
 * rep.quote_create / update lines; null when a line has no price or a bad quantity / Rem.%. The figures are those on the screen.
 * `held` (an update) = the lines the server holds: a line goes without its price only when it is there with that same price, and
 * one the draft no longer holds is written again as a new one.
 */
export function repLinesInput(lines: readonly RepLine[], proposals: ReadonlyMap<string, Proposal>, held?: readonly NonNullable<RepLine['saved']>[]): LineInput[] | null {
  const out: LineInput[] = [];
  for (const l of lines) {
    const qty = parseQty(l.qty);
    if (qty === null || qty <= 0) return null;
    if (l.manualDiscount && parsePercentBp(l.discount) === 'invalid') return null;
    const f = lineFigures(l, proposals.get(l.key));
    if (!f) return null;
    const id = l.saved?.quoteLineId;
    const base = id ? held?.find((x) => x.quoteLineId === id) : undefined;
    const fields = {
      ...(held && (!l.saved || id) ? { quoteLineId: base ? id : null } : {}),
      ...(l.itemId ? { itemId: l.itemId } : {}),
      ...(l.saved ? { description: l.name } : {}),
      ...(l.unitId ? { unitId: l.unitId } : {}),
      qty,
      vatRateBp: f.vatRateBp,
    };
    if (base && f.priceSource === (base.priceSource ?? 'catalog') && f.net === base.unitPriceCentimes && f.bp === base.discountBp
      && f.priceRuleId === (base.priceRuleId ?? null) && f.list === (base.listPriceCentimes ?? base.unitPriceCentimes)
      && (f.priceSource === 'manual' || (l.unitId === base.unitId && qty === Number(base.qty)))) {
      out.push(fields);
      continue;
    }
    out.push({
      ...fields,
      unitPriceCentimes: f.net,
      listPriceCentimes: f.bp === null && f.priceSource !== 'manual' ? null : f.list,
      discountBp: f.bp,
      priceRuleId: f.priceRuleId,
      priceSource: f.priceSource,
    });
  }
  return out;
}

/** The same content is the same write: a resend after a lost answer reuses its clientEventId (replay-safe). */
export function contentKey(kind: string, target: string, lines: readonly LineInput[] | null): string {
  return JSON.stringify([kind, target, lines]);
}

/** The words of a quote's state for the rep. */
export function repQuoteState(q: Pick<RepQuoteRow, 'status' | 'submittedAt'>): 'draft' | 'submitted' | 'sent' | 'confirmed' | 'closed' {
  if (q.status === 'draft') return q.submittedAt ? 'submitted' : 'draft';
  if (q.status === 'sent') return 'sent';
  if (q.status === 'accepted') return 'confirmed';
  return 'closed';
}

/** The rep may still change it: his own draft, not yet submitted. */
export const repCanEdit = (q: { status: string; source: string; submittedAt: string | null }): boolean => q.status === 'draft' && q.source === 'rep' && q.submittedAt === null;

/** The phone's own clock, kept as given by the server (deviceAt). */
export const deviceNow = (): string => new Date().toISOString();
