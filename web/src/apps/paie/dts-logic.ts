// Payroll C11 Déclaration annuelle (état 9421): the pure helpers of the screen (no React). Every figure the screen shows
// is the server's (payroll.dts_year, payroll.ir_remittances); nothing here adds up pay.
import { DTS_MISSING_CODES, DTS_WARNING_CODES, type DtsIdentityRow, type z } from '@erp/contract';
import { ApiFailure } from '../../api/errors';
import { parseMoney } from '../../views/form/parse';

/** The refusals the screen says in words (paie:dts.errors.*); anything else is "other" (or "network"). */
export const DTS_REFUSALS = ['forbidden_role', 'not_found', 'invalid_input', 'invalid_event', 'code_taken', 'already_reversed',
  'dts_incomplete', 'parameter_missing', 'matricule_digits_only'] as const;
export type DtsRefusal = (typeof DTS_REFUSALS)[number] | 'network' | 'other';

export function dtsRefusalOf(e: unknown): DtsRefusal {
  if (!(e instanceof ApiFailure)) return 'other';
  if (e.code === 'network' || e.status >= 500) return 'network';
  return (DTS_REFUSALS as readonly string[]).includes(e.code) ? (e.code as DtsRefusal) : 'other';
}

/** The i18n key of a missing item or a warning (an unknown code from a newer server: a generic line). */
export function issueKey(kind: 'missing' | 'warning', code: string): string {
  const known: readonly string[] = kind === 'missing' ? DTS_MISSING_CODES : DTS_WARNING_CODES;
  return known.includes(code) ? `dts.${kind}.${code}` : `dts.${kind}.other`;
}

/** The file name the server gave (Content-Disposition), only a 9421 one (TraitementEtSalaire_<IF>_<year>.xml or .zip). */
export function dtsFileNameOf(disposition: string | null): string | null {
  return /filename="(TraitementEtSalaire_[A-Za-z0-9]+_[0-9]{4}\.(?:zip|xml))"/.exec(disposition ?? '')?.[1] ?? null;
}

type Identity = z.output<typeof DtsIdentityRow>;
/** What the declaration needs of a person: nom, prénom, the document kind (here) and its number (employee card). */
export function identityGaps(r: Identity): ('name' | 'doc_type' | 'id_number')[] {
  const gaps: ('name' | 'doc_type' | 'id_number')[] = [];
  if (!r.lastName || !r.firstName) gaps.push('name');
  if (!r.idDocType) gaps.push('doc_type');
  if (!r.idNumber) gaps.push('id_number');
  return gaps;
}

/** Search text without accents and case ("Fès" finds "FES-MEDINA (AR)"). */
export const fold = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toUpperCase().trim();

/** Communes matching a search on the label or the code, at most `limit` (the list has 1 539). */
export function filterCommunes<T extends { code: string; label: string }>(list: readonly T[], query: string, limit = 40): T[] {
  const q = fold(query);
  if (q === '') return [];
  const starts: T[] = [];
  const inside: T[] = [];
  for (const c of list) {
    const label = fold(c.label);
    if (label.startsWith(q) || c.code.startsWith(q)) starts.push(c);
    else if (label.includes(q)) inside.push(c);
    if (starts.length >= limit) break;
  }
  return [...starts, ...inside].slice(0, limit);
}

/** An IR payment typed on the screen -> the op body, or the first field that is wrong. */
export interface RemittanceDraft {
  month: string;
  paidOn: string;
  principal: string;
  penalty: string;
  majoration: string;
  means: 'SIR' | 'ES' | 'CH';
  reference: string;
  receipt: string;
}
export type RemittanceProblem = 'month' | 'date' | 'principal' | 'penalty' | 'majoration' | 'total';
export function remittanceBody(year: number, d: RemittanceDraft): RemittanceProblem | {
  year: number; month: number; paidOn: string; principalCentimes: number; penaltyCentimes: number; majorationCentimes: number;
  means: 'SIR' | 'ES' | 'CH'; reference: string | null; receiptNumber: string | null;
} {
  const month = Number(d.month);
  if (!Number.isInteger(month) || month < 1 || month > 12) return 'month';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d.paidOn) || d.paidOn < `${year}-${String(month).padStart(2, '0')}-01`) return 'date';
  const amount = (s: string) => (s.trim() === '' ? 0 : parseMoney(s));
  const principal = amount(d.principal);
  if (principal === null) return 'principal';
  const penalty = amount(d.penalty);
  if (penalty === null) return 'penalty';
  const majoration = amount(d.majoration);
  if (majoration === null) return 'majoration';
  if (principal + penalty + majoration <= 0) return 'total';
  return {
    year, month, paidOn: d.paidOn, principalCentimes: principal, penaltyCentimes: penalty, majorationCentimes: majoration, means: d.means,
    reference: d.reference.trim() || null, receiptNumber: d.receipt.trim() || null,
  };
}
