// The four Moroccan legal ids of a firm (ICE, IF, RC, patente / TP): ONE home of their rules on the
// TypeScript side (forms, zod, the Excel import). The SQL side has its own one home, migration 0197:
// app.legal_id_bounds() (the numbers below, word for word; api/test/legal-ids.test.ts keeps them
// equal), app.legal_id_norm() and app.is_valid_legal_id().
//
//   ICE      exactly 15 digits (app.is_valid_ice, 0024, unchanged). Refused otherwise.
//   IF       digits only; outside IF_MIN..IF_MAX digits refused; outside the usual range a soft
//   RC       warning (French, shown under the field, never a refusal). The accountant has not
//   Patente  confirmed exact lengths [Verify]: tighten the bounds HERE and in 0197's
//            app.legal_id_bounds() together.
//
// Spaces (also the non-breaking ones Excel writes), dots and dashes are removed first:
// "12.345.678", "12 345 678" and "12-345-678" are the same IF.
import { z } from 'zod';
import { normalizeDigits } from './imports/values.js';

export const LEGAL_ID_KINDS = ['ice', 'taxId', 'tradeRegister', 'professionalTax'] as const;
export type LegalIdKind = (typeof LEGAL_ID_KINDS)[number];

/** ICE: exactly this many digits. */
export const ICE_DIGITS = 15;
/** IF (identifiant fiscal): refused outside these lengths. */
export const IF_MIN_DIGITS = 6;
export const IF_MAX_DIGITS = 10;
/** IF: a soft warning outside these lengths. */
export const IF_USUAL_MIN_DIGITS = 7;
export const IF_USUAL_MAX_DIGITS = 8;
/** RC (registre de commerce, the number; its court city is a separate field). */
export const RC_MIN_DIGITS = 1;
export const RC_MAX_DIGITS = 10;
export const RC_USUAL_MIN_DIGITS = 2;
export const RC_USUAL_MAX_DIGITS = 7;
/** Patente / TP (taxe professionnelle). */
export const TP_MIN_DIGITS = 5;
export const TP_MAX_DIGITS = 12;
export const TP_USUAL_MIN_DIGITS = 7;
export const TP_USUAL_MAX_DIGITS = 9;
/** Court city of an RC ("RC 12345 Casablanca"), as the company's own (0106). */
export const RC_CITY_MAX = 60;

export interface LegalIdRule {
  /** Short French name, as printed ("ICE", "IF", "RC", "Patente"). */
  label: string;
  min: number;
  max: number;
  usualMin: number;
  usualMax: number;
}

export const LEGAL_ID_RULES: Readonly<Record<LegalIdKind, LegalIdRule>> = {
  ice: { label: 'ICE', min: ICE_DIGITS, max: ICE_DIGITS, usualMin: ICE_DIGITS, usualMax: ICE_DIGITS },
  taxId: { label: 'IF', min: IF_MIN_DIGITS, max: IF_MAX_DIGITS, usualMin: IF_USUAL_MIN_DIGITS, usualMax: IF_USUAL_MAX_DIGITS },
  tradeRegister: { label: 'RC', min: RC_MIN_DIGITS, max: RC_MAX_DIGITS, usualMin: RC_USUAL_MIN_DIGITS, usualMax: RC_USUAL_MAX_DIGITS },
  professionalTax: { label: 'Patente', min: TP_MIN_DIGITS, max: TP_MAX_DIGITS, usualMin: TP_USUAL_MIN_DIGITS, usualMax: TP_USUAL_MAX_DIGITS },
};

/** The database column of each id (customers, suppliers and company_legal_details use the same names). */
export const LEGAL_ID_COLUMNS: Readonly<Record<LegalIdKind, string>> = {
  ice: 'ice',
  taxId: 'tax_id',
  tradeRegister: 'trade_register',
  professionalTax: 'professional_tax',
};

/** Arabic-Indic / Persian digits read as Western ones, then spaces (any kind), dots and dashes removed. The server removes the same separators (app.legal_id_norm); the digit reading is done here, before anything is sent (#360 / #361). */
export function normalizeLegalId(raw: string): string {
  return normalizeDigits(raw).replace(/[\s.\-\u00a0\u202f]/g, '');
}

/**
 * Import only: Odoo (l10n_ma) and some exports print Moroccan ids with the country code, "MA001234567000089". The "MA" prefix
 * (any case, then optional spaces / dots / dashes, then a digit) is dropped; anything else is left untouched, so a name
 * that starts with "MA" is never cut. Forms and the server keep their own rule (digits only).
 */
export function stripMaPrefix(raw: string): string {
  return raw.replace(/^\s*MA[\s.\-\u00a0\u202f]*(?=[0-9\u0660-\u0669\u06f0-\u06f9])/i, '');
}

export type LegalIdProblem = 'not_digits' | 'too_short' | 'too_long' | 'repeated_digit';

/** The hard rule (the server refuses the same values): null = acceptable. An empty value is not checked here (it means "none"). */
export function legalIdProblem(kind: LegalIdKind, raw: string): LegalIdProblem | null {
  const v = normalizeLegalId(raw);
  if (v === '') return null;
  if (!/^[0-9]+$/.test(v)) return 'not_digits';
  const r = LEGAL_ID_RULES[kind];
  if (v.length < r.min) return 'too_short';
  if (v.length > r.max) return 'too_long';
  if (kind === 'ice' && /^([0-9])\1{14}$/.test(v)) return 'repeated_digit';
  return null;
}

const range = (a: number, b: number) => (a === b ? `${a}` : `${a} à ${b}`);

/** French sentence for a refused value (under the field, in the import report). */
export function legalIdError(kind: LegalIdKind, raw: string): string | null {
  const p = legalIdProblem(kind, raw);
  if (p === null) return null;
  const r = LEGAL_ID_RULES[kind];
  if (kind === 'ice') {
    return p === 'repeated_digit'
      ? `L'ICE ne peut pas être composé d'un seul chiffre répété.`
      : `L'ICE doit avoir ${ICE_DIGITS} chiffres.`;
  }
  if (p === 'not_digits') return `${r.label} : uniquement des chiffres (${range(r.min, r.max)}).`;
  return `${r.label} : ${normalizeLegalId(raw).length} chiffres, il en faut ${range(r.min, r.max)}.`;
}

/**
 * The soft rule: digits of an unusual length -> a French warning (never a refusal); null when the
 * value is usual, empty, or already refused by the hard rule (legalIdError says that).
 */
export function legalIdWarning(kind: LegalIdKind, raw: string): string | null {
  if (legalIdProblem(kind, raw) !== null) return null;
  const v = normalizeLegalId(raw);
  if (v === '') return null;
  const r = LEGAL_ID_RULES[kind];
  if (v.length >= r.usualMin && v.length <= r.usualMax) return null;
  return `${r.label} inhabituel : ${v.length} chiffres (d'habitude ${range(r.usualMin, r.usualMax)}). Vérifiez le numéro.`;
}

/** Soft warning: an RC number without the city of its court. */
export function rcCityWarning(rc: string, city: string): string | null {
  return normalizeLegalId(rc) !== '' && city.trim() === '' ? 'RC sans ville du tribunal : ajoutez-la (ex. Casablanca).' : null;
}

/**
 * An RC cell that also holds its court city, as old software exports it: "1001 Rabat",
 * "123456 Casablanca", "RC 4567/Rabat", "4567 - Rabat", "RC 123456 - Tribunal de Casablanca".
 * Answers the number (still to be judged by legalIdProblem) and the city (null when the cell has
 * only a number), or null when the cell is not "number then city" (junk stays refused).
 */
export function splitTradeRegister(raw: string): { number: string; city: string | null } | null {
  let s = raw.replace(/[  ]/g, ' ').trim();
  // a leading "RC", "R.C.", "RC n°", "Registre de commerce :" label
  s = s.replace(/^(?:r\.?\s?c\.?|registre\s+(?:de|du)\s+commerce)(?![a-z])\s*(?:(?:n\s?[°º]|no|num)\.?)?\s*[:#\-]?\s*/i, '');
  const m = /^(\d(?:[\d.]|\s(?=\d))*)(.*)$/su.exec(s);
  if (!m) return null;
  const number = normalizeLegalId(m[1]!);
  let rest = (m[2] ?? '').replace(/^[\s/\\\-–—,:;|]+/, '').replace(/[\s,.;]+$/, '');
  if (rest === '') return { number, city: null };
  // "Tribunal de Casablanca", "Tribunal de commerce de Fès", "TC Rabat"
  rest = rest.replace(/^(?:tribunal(?:\s+de\s+commerce)?|t\.?\s?c\.?)\s+(?:(?:de|du)\s+|d['’]\s*)?/i, '').trim();
  if (rest === '' || rest.length > RC_CITY_MAX || !/^\p{L}[\p{L}\p{M}\s'’-]*$/u.test(rest)) return null;
  return { number, city: rest.replace(/\s+/g, ' ') };
}

/** The error or, failing that, the warning: one line under the field. */
export function legalIdHint(kind: LegalIdKind, raw: string): string | null {
  return legalIdError(kind, raw) ?? legalIdWarning(kind, raw);
}

/** zod for one id as typed (raw text; the server normalises): the hard rule only. */
export function legalIdSchema(kind: LegalIdKind) {
  return z
    .string()
    .trim()
    .min(1)
    .max(40)
    .refine((v) => legalIdProblem(kind, v) === null, { message: `${LEGAL_ID_RULES[kind].label} invalide` })
    .transform(normalizeLegalId);
}

// ---- Excel / CSV header synonyms (the import maps a column to a field with these) ----

/** Column headers recognised for each id (and the RC's court city). Compared folded (foldHeader). */
export const LEGAL_ID_HEADER_SYNONYMS: Readonly<Record<LegalIdKind | 'tradeRegisterCity', readonly string[]>> = {
  ice: ['ICE', 'N° ICE', 'Num ICE', 'Numéro ICE', 'Identifiant commun de l’entreprise', "Identifiant commun de l'entreprise", 'التعريف الموحد للمقاولة (ICE)', 'التعريف الموحد للمقاولة', 'المعرف الموحد للمقاولة', 'المعرف الموحد للمقاولة (ICE)', 'التعريف الجبائي الموحد'],
  taxId: ['IF', 'N° IF', 'Num IF', 'Numéro IF', 'Identifiant fiscal', 'Id fiscal', 'التعريف الضريبي (IF)', 'التعريف الضريبي', 'رقم التعريف الضريبي', 'المعرف الضريبي', 'المعرف الجبائي', 'التعريف الجبائي', 'رقم التعريف الجبائي'],
  tradeRegister: ['RC', 'N° RC', 'Num RC', 'Numéro RC', 'Registre de commerce', 'Registre du commerce', 'N° registre de commerce', 'السجل التجاري (RC)', 'السجل التجاري', 'رقم السجل التجاري'],
  professionalTax: ['Patente', 'N° Patente', 'Num Patente', 'TP', 'N° TP', 'Taxe professionnelle', 'N° taxe professionnelle', 'الرسم المهني (TP)', 'الرسم المهني', 'رقم الرسم المهني', 'الضريبة المهنية', 'رقم الضريبة المهنية', 'الباتانتا'],
  tradeRegisterCity: ['Ville RC', 'Ville du RC', 'Tribunal', 'Tribunal RC', 'Tribunal de commerce', 'Lieu RC', 'محكمة السجل التجاري'],
};

/** A header for comparison: no accents, lower case, "n°" / "no" / "num" / "numero" dropped, punctuation and spaces squeezed. */
export function foldHeader(h: string): string {
  return h
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[’'`´]/g, ' ')
    .replace(/[_.:;,()\-/°º#]/g, ' ')
    .replace(/\b(n|no|num|numero|nr)\b/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const FOLDED = new Map<string, LegalIdKind | 'tradeRegisterCity'>(
  (Object.entries(LEGAL_ID_HEADER_SYNONYMS) as [LegalIdKind | 'tradeRegisterCity', readonly string[]][]).flatMap(([k, list]) =>
    list.map((s) => [foldHeader(s), k] as [string, LegalIdKind | 'tradeRegisterCity']),
  ),
);

/** The legal id a column header names, or null. */
export function legalIdForHeader(header: string): LegalIdKind | 'tradeRegisterCity' | null {
  return FOLDED.get(foldHeader(header)) ?? null;
}
