// W4-4 Paiements occasionnels: the pure helpers of the screen (no React). Every amount the screen keeps is the server's;
// the preview before "Préparer" uses the contract's golden arithmetic (occasionalWithholding), the same rule as the
// database, and says the server computes the real one.
import { occasionalWithholding } from '@erp/contract';
import { ApiFailure } from '../../api/errors';
import { normalizeDigits } from '../../views/form/parse';

/** The refusals the screen says in words (paie:occ.errors.*); anything else is "other" (or "network"). */
export const OCC_REFUSALS = [
  'parameter_missing', 'parameter_invalid', 'rate_unverified', 'invalid_date', 'duplicate_id_number', 'occasional_cheque_unsupported', 'already_decided',
  'invalid_transition', 'period_locked', 'year_closed', 'reason_required', 'rule_missing', 'forbidden_role', 'not_found',
  'invalid_input', 'invalid_event', 'pin_required',
] as const;
export type OccRefusal = (typeof OCC_REFUSALS)[number] | 'network' | 'other';

export function occRefusalOf(e: unknown): OccRefusal {
  if (!(e instanceof ApiFailure)) return 'other';
  if (e.code === 'network' || e.status >= 500) return 'network';
  return (OCC_REFUSALS as readonly string[]).includes(e.code) ? (e.code as OccRefusal) : 'other';
}

/**
 * Today in Casablanca, as a form's first value only (the server refuses a date after its own today: invalid_date).
 */
export function casablancaToday(now = new Date()): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Casablanca', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
}

/** The year of a ?y= parameter, else the Casablanca year of today. */
export function yearOf(param: string | null, now = new Date()): number {
  const y = Number(param);
  return Number.isInteger(y) && y >= 2000 && y <= 2100 ? y : Number(casablancaToday(now).slice(0, 4));
}

/** The day whose legal rate the list shows: today in the current year, else the year's last day. */
export function rateDayOf(year: number, now = new Date()): string {
  const today = casablancaToday(now);
  return Number(today.slice(0, 4)) === year ? today : `${year}-12-31`;
}

/** CIN as the server keeps it ("ab 123456" -> "AB123456"); null when it cannot be one. */
export function cinOf(text: string): string | null {
  const s = normalizeDigits(text).replace(/[\s.-]/g, '').toUpperCase();
  return /^[A-Z]{1,2}[0-9]{3,8}$/.test(s) ? s : null;
}

/** The preview of a gross at a rate, or null when the gross is not a payable amount (1 centime .. 1 000 000 DH). */
export function previewOf(grossCentimes: number | null, rateBp: number | null): { withholdingCentimes: number; netCentimes: number } | null {
  if (grossCentimes === null || rateBp === null || grossCentimes < 1 || grossCentimes > 100_000_000) return null;
  return occasionalWithholding(grossCentimes, rateBp);
}

/** The sentence citing the law: from 2027 the rate also comes from the transitional art. 247-XXXXVIII. */
export function occasionalRateKey(year: number): 'occ.rate' | 'occ.rate2027' {
  return year >= 2027 ? 'occ.rate2027' : 'occ.rate';
}

/** "30 %" / "30,5 %" from basis points. */
export function ratePercent(bp: number): string {
  return `${String(bp / 100).replace('.', ',')} %`;
}

/** The file name the server gave (Content-Disposition), only a Mosaid one. */
export function fileNameOf(disposition: string | null): string | null {
  return /filename="(mosaid-[\w.-]+\.(?:csv|pdf))"/.exec(disposition ?? '')?.[1] ?? null;
}
