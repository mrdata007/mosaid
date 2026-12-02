// CNSS e-BDS (1120): the pure helpers of the Déclaration CNSS screen (no React). The file rules themselves are the
// contract's (parsePreetabli, planBds): the screen runs the same function as the server's download.
import { CNSS_PREETABLI_MAX_BYTES, cnssPeriod, parsePreetabli, preetabliTextOf, type PreetabliParse } from '@erp/contract';
import { ApiFailure } from '../../api/errors';
import { casablancaToday } from './occasional-logic';

/** The refusals of the two ops and the download, said in words (paie:cnss.errors.*); anything else: other / network. */
export const CNSS_REFUSALS = [
  'cnss_preetabli_invalid', 'cnss_preetabli_other_month', 'cnss_preetabli_other_affiliate', 'cnss_company_number_missing',
  'cnss_bds_refused', 'forbidden_role', 'invalid_input', 'invalid_event', 'not_found', 'too_large',
] as const;
export type CnssRefusal = (typeof CNSS_REFUSALS)[number] | 'network' | 'other';

export function cnssRefusalOf(e: unknown): CnssRefusal {
  if (!(e instanceof ApiFailure)) return 'other';
  if (e.code === 'network' || e.status >= 500) return 'network';
  return (CNSS_REFUSALS as readonly string[]).includes(e.code) ? (e.code as CnssRefusal) : 'other';
}

export interface YearMonth {
  year: number;
  month: number;
}

/** The month of ?m=YYYY-MM, else the month before today in Casablanca (a month is declared once it is over). */
export function cnssMonthOf(param: string | null, now = new Date()): YearMonth {
  const m = /^(\d{4})-(\d{2})$/.exec(param ?? '');
  if (m) {
    const year = Number(m[1]);
    const month = Number(m[2]);
    if (year >= 2000 && year <= 2100 && month >= 1 && month <= 12) return { year, month };
  }
  const today = casablancaToday(now);
  const y = Number(today.slice(0, 4));
  const mo = Number(today.slice(5, 7));
  return mo === 1 ? { year: y - 1, month: 12 } : { year: y, month: mo - 1 };
}

export const cnssMonthParam = (ym: YearMonth): string => `${ym.year}-${String(ym.month).padStart(2, '0')}`;

export function shiftMonth(ym: YearMonth, by: -1 | 1): YearMonth {
  const i = ym.year * 12 + (ym.month - 1) + by;
  return { year: Math.floor(i / 12), month: (i % 12) + 1 };
}

/** A file the server would refuse by its size alone (checked before reading it on the phone). */
export function preetabliTooLarge(file: Blob): boolean {
  return file.size > CNSS_PREETABLI_MAX_BYTES;
}

/** The file chosen on the phone, read byte for byte (a UTF-8 BOM dropped, latin1), then checked like the server will. */
export async function readPreetabli(file: Blob): Promise<PreetabliParse> {
  return parsePreetabli(preetabliTextOf(new Uint8Array(await file.arrayBuffer())));
}

/** A parsed préétabli of another month than the one on screen: said before anything is sent. */
export function preetabliMonthOk(parse: PreetabliParse, ym: YearMonth): boolean {
  return parse.ok && parse.value.period === cnssPeriod(ym.year, ym.month);
}

/** The file name the server gave (Content-Disposition): only a BDS name, DS_<7 digits>_<AAAAMM>.txt. */
export function bdsFileNameOf(disposition: string | null): string | null {
  return /filename="(DS_[0-9]{7}_[0-9]{6}\.txt)"/.exec(disposition ?? '')?.[1] ?? null;
}

/** "20261210" -> "2026-12-10" (null when it is not a date). */
export function isoOfCnssDate(d: string): string | null {
  const m = /^(\d{4})(\d{2})(\d{2})$/.exec(d);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : null;
}
