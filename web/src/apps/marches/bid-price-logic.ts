// Pure logic for W5-4 Tender bid price help (legal band bar geometry, template summary, manual result validation).
// Zero AI calls, zero side effects, zero bid price auto-fill.
import type { OpInput, OpOutput, tenderHistoryAddPublic, tendersBidPriceHelp } from '@erp/contract';
import { dateText, parseDateText, parseMoney, normalizeNumberText } from '../../views/form/parse';
import { formatNumber2, isolated } from '../../i18n/format';

export type BidPriceHelp = OpOutput<typeof tendersBidPriceHelp>;
export type BidPriceBand = NonNullable<BidPriceHelp['band']>;
export type BidPriceComparables = NonNullable<BidPriceHelp['comparables']>;
export type BidPriceComparable = BidPriceComparables['lots'][number];
export type PublicResultInput = Omit<OpInput<typeof tenderHistoryAddPublic>, 'clientEventId'>;
export type TenderNature = 'travaux' | 'fournitures' | 'services';

export interface BarScale {
  min: number;
  max: number;
  /** Returns 0..100 inline-start percentage for an amount in centimes. */
  pos: (centimes: number) => number;
}

/**
 * Computes the horizontal scale for the legal band bar.
 * Always includes visible red zones on both sides of [lowCentimes, highCentimes],
 * expanding if our bid or cost floor sits further out.
 */
export function barScale(help: BidPriceHelp): BarScale | null {
  const b = help.band;
  if (!b || b.status !== 'ok' || b.lowCentimes === null || b.highCentimes === null || b.estimateCentimes === null) {
    return null;
  }
  const span = Math.max(b.highCentimes - b.lowCentimes, Math.round(b.estimateCentimes * 0.2), 1);
  const pad = Math.round(span * 0.35);
  let min = Math.max(0, b.lowCentimes - pad);
  let max = b.highCentimes + pad;
  if (help.ourBidCentimes !== null && help.ourBidCentimes > 0) {
    if (help.ourBidCentimes < min) min = Math.max(0, Math.round(help.ourBidCentimes * 0.92));
    if (help.ourBidCentimes > max) max = Math.round(help.ourBidCentimes * 1.08);
  }
  if (help.canSeeCosts && help.costFloorCentimes !== null && help.costFloorCentimes > 0) {
    if (help.costFloorCentimes < min) min = Math.max(0, Math.round(help.costFloorCentimes * 0.92));
    if (help.costFloorCentimes > max) max = Math.round(help.costFloorCentimes * 1.08);
  }
  const total = Math.max(max - min, 1);
  const pos = (centimes: number): number => {
    const raw = ((centimes - min) / total) * 100;
    return Math.max(0, Math.min(100, Math.round(raw * 10) / 10));
  };
  return { min, max, pos };
}

export type BidZone = 'too_low' | 'safe' | 'too_high';

/** Position of our current bid against the legal safe band (null when no bid or no band). */
export function bidZone(help: BidPriceHelp): BidZone | null {
  const b = help.band;
  if (!b || b.status !== 'ok' || b.lowCentimes === null || b.highCentimes === null || help.ourBidCentimes === null) {
    return null;
  }
  if (help.ourBidCentimes < b.lowCentimes) return 'too_low';
  if (help.ourBidCentimes > b.highCentimes) return 'too_high';
  return 'safe';
}

/** Signed percentage text for LTR runs: e.g. -20 -> "−20 %", 20 -> "+20 %", 0 -> "0 %". */
export function signedPctText(pct: number): string {
  const rounded = Math.round(pct * 10) / 10 || 0;
  const abs = Math.abs(rounded);
  const num = Number.isInteger(abs) ? String(abs) : String(abs).replace('.', ',');
  const sign = rounded > 0 ? '+' : rounded < 0 ? '−' : '';
  return isolated(`${sign}${num} %`);
}

/** Unsigned percentage of estimate for LTR runs: e.g. 88.5 -> "88,5 %". */
export function ratioPctText(pct: number): string {
  const rounded = Math.round(pct * 10) / 10 || 0;
  const num = Number.isInteger(rounded) ? String(rounded) : String(rounded).replace('.', ',');
  return isolated(`${num} %`);
}

// ---- Manual public award result form (1213 tender_history.add_public) ----

export interface PublicResultDraft {
  decidedOn: string;
  nature: TenderNature;
  buyerName: string;
  object: string;
  estimate: string;
  winning: string;
  reference: string;
  place: string;
  lotNo: string;
  basis: 'ttc' | 'ht';
  note: string;
  noticeId: string | null;
}

export type PublicResultError = 'decidedOn' | 'buyerName' | 'object' | 'estimate' | 'winning' | 'lotNo';

export interface PublicResultPrefill {
  nature?: TenderNature;
  buyerName?: string;
  object?: string;
  estimateCentimes?: number | null;
  reference?: string | null;
  place?: string | null;
  lotNo?: number | null;
  noticeId?: string | null;
}

export function publicResultDraft(p?: PublicResultPrefill): PublicResultDraft {
  const est =
    p?.estimateCentimes != null && p.estimateCentimes > 0
      ? formatNumber2(p.estimateCentimes / 100)
      : '';
  return {
    decidedOn: dateText(null),
    nature: p?.nature ?? 'travaux',
    buyerName: p?.buyerName ?? '',
    object: p?.object ?? '',
    estimate: est,
    winning: '',
    reference: p?.reference ?? '',
    place: p?.place ?? '',
    lotNo: p?.lotNo != null ? String(p.lotNo) : '',
    basis: 'ttc',
    note: '',
    noticeId: p?.noticeId ?? null,
  };
}

export function publicResultInput(
  d: PublicResultDraft,
): { ok: true; input: PublicResultInput } | { ok: false; errors: PublicResultError[] } {
  const errors: PublicResultError[] = [];
  const day = parseDateText(d.decidedOn);
  if (day === null || day === 'invalid') errors.push('decidedOn');
  if (!d.buyerName.trim()) errors.push('buyerName');
  if (!d.object.trim()) errors.push('object');
  const estimate = parseMoney(d.estimate);
  if (estimate === null || estimate < 1 || estimate > 100_000_000_000_000) errors.push('estimate');
  const winning = parseMoney(d.winning);
  if (winning === null || winning < 1 || winning > 100_000_000_000_000) errors.push('winning');
  let lotNo: number | null = null;
  if (d.lotNo.trim()) {
    const n = /^\d{1,3}$/.test(normalizeNumberText(d.lotNo)) ? Number(normalizeNumberText(d.lotNo)) : NaN;
    if (!Number.isInteger(n) || n < 1 || n > 999) errors.push('lotNo');
    else lotNo = n;
  }
  if (errors.length > 0) return { ok: false, errors };
  return {
    ok: true,
    input: {
      decidedOn: day as string,
      nature: d.nature,
      buyerName: d.buyerName.trim(),
      object: d.object.trim(),
      estimateCentimes: estimate!,
      winningAmountCentimes: winning!,
      reference: d.reference.trim() || null,
      place: d.place.trim() || null,
      lotNo,
      noticeId: d.noticeId,
      amountsBasis: d.basis,
      note: d.note.trim() || null,
    },
  };
}
