// The sentences under a legal-id field (ICE, IF, RC, patente), in the language of the screen. The rules (what is
// refused, what is only unusual) stay in @erp/contract legal-ids.ts; its French sentences (legalIdError /
// legalIdWarning / rcCityWarning) are for the Excel import report on the server. Here the same cases read the
// common:legalId.* keys (FR + AR).
import { ICE_DIGITS, LEGAL_ID_RULES, legalIdProblem, normalizeLegalId, type LegalIdKind } from '@erp/contract';
import { i18n } from './index';

type Key = 'rangeBetween' | 'iceDigits' | 'iceRepeated' | 'notDigits' | 'wrongLength' | 'unusual' | 'rcCity' | 'legacy' | `label.${LegalIdKind}`;
const t = (key: Key, o: Record<string, string | number> = {}): string => i18n.t(`legalId.${key}`, { ns: 'common', ...o });
const range = (min: number, max: number): string => (min === max ? `${min}` : t('rangeBetween', { min, max }));
const label = (kind: LegalIdKind): string => t(`label.${kind}`);

/** The refusal of a typed value (the save is blocked too); null = acceptable or empty. */
export function legalIdErrorText(kind: LegalIdKind, raw: string): string | null {
  const p = legalIdProblem(kind, raw);
  if (p === null) return null;
  const r = LEGAL_ID_RULES[kind];
  if (kind === 'ice') return p === 'repeated_digit' ? t('iceRepeated') : t('iceDigits', { n: ICE_DIGITS });
  if (p === 'not_digits') return t('notDigits', { label: label(kind), range: range(r.min, r.max) });
  return t('wrongLength', { label: label(kind), count: normalizeLegalId(raw).length, range: range(r.min, r.max) });
}

/** The soft warning of an unusual length (never a refusal); null when usual, empty or already refused. */
export function legalIdWarningText(kind: LegalIdKind, raw: string): string | null {
  if (legalIdProblem(kind, raw) !== null) return null;
  const v = normalizeLegalId(raw);
  if (v === '') return null;
  const r = LEGAL_ID_RULES[kind];
  if (v.length >= r.usualMin && v.length <= r.usualMax) return null;
  return t('unusual', { label: label(kind), count: v.length, range: range(r.usualMin, r.usualMax) });
}

/** The error or, failing that, the warning: one line under the field. */
export function legalIdHintText(kind: LegalIdKind, raw: string): string | null {
  return legalIdErrorText(kind, raw) ?? legalIdWarningText(kind, raw);
}

/** Soft warning: an RC number without the city of its court. */
export function rcCityWarningText(rc: string, city: string): string | null {
  return normalizeLegalId(rc) !== '' && city.trim() === '' ? t('rcCity') : null;
}

/** Soft line under an unchanged value saved before the digit rule (0197). */
export const legacyHintText = (): string => t('legacy');
