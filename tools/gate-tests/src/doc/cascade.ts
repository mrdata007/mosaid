/**
 * Option A: Sonnet reads every document first; Opus re-reads a document only when Sonnet is unsure.
 *
 * THE RULE (fixed 2026-11-19, before any run; NOT tuned on the 56 labelled documents, so they score it fairly):
 * escalate to Opus when ANY of these is true of Sonnet's answer (codes in brackets):
 *   1. [low_confidence]  Sonnet's own confidence is not "high".
 *   2. [type_other]      document type is "other".
 *   3. [type_vs_title]   the title printed on the page names a type (keyword table TITLE_TYPES) and it differs
 *                        from the answered type. No title or an unknown title is no signal.
 *   4. [missing_number] / [missing_date]  BC, BL, facture or devis with no document number / no date.
 *   5. [missing_total]   facture, devis, règlement or reçu with no total TTC.
 *   6. [vat_mismatch]    HT, TVA and TTC are all given and HT + TVA differs from TTC by more than 0.05 DH.
 *   7. [ice_invalid]     a supplier ICE is given and is not 15 digits or fails the ICE check
 *                        (python-stdnum ma.ice: the 15-digit number mod 97 must be 0).
 * Opus's answer then replaces Sonnet's for that document. No reading is merged field by field.
 */
import type { DocAnswer } from './score.js';

/** Extra fields the cascade asks for (beside DocAnswer); used only by the rule, never scored. */
export interface Signals {
  confidence: 'high' | 'medium' | 'low';
  title_printed: string | null;
  total_ht: number | null;
  tva: number | null;
}

export const ESCALATION_CODES = [
  'low_confidence',
  'type_other',
  'type_vs_title',
  'missing_number',
  'missing_date',
  'missing_total',
  'vat_mismatch',
  'ice_invalid',
] as const;
export type EscalationCode = (typeof ESCALATION_CODES)[number];

const fold = (s: string): string =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase();

/** Printed title keyword -> type. First match wins, so more specific phrases come first. */
export const TITLE_TYPES: [RegExp, string][] = [
  [/bon\s+de\s+commande|purchase\s+order/, 'BC'],
  [/bon\s+de\s+livraison|bon\s+de\s+reception|\bb\.?l\b/, 'BL'],
  [/releve\s+d.?identite\s+bancaire|\brib\b/, 'RIB'],
  [/ordre\s+de\s+virement|avis\s+de\s+virement|\bcheque\b|\blcn\b|lettre\s+de\s+change|\btraite\b/, 'règlement'],
  [/\brecu\b|quittance/, 'reçu'],
  [/\bdevis\b|\bestimation\b/, 'devis'],
  [/facture|\bavoir\b|invoice/, 'facture'],
];

export function typeFromTitle(title: string | null): string | null {
  if (title === null) return null;
  const t = fold(title);
  for (const [re, type] of TITLE_TYPES) if (re.test(t)) return type;
  return null;
}

/** python-stdnum ma.ice: 15 digits and the whole number mod 97 = 0 (computed digit by digit, no float). */
export function iceValid(raw: string): boolean {
  const d = raw.replace(/[\s\-/.]/g, '');
  if (!/^\d{15}$/.test(d)) return false;
  let r = 0;
  for (const c of d) r = (r * 10 + Number(c)) % 97;
  return r === 0;
}

const NEEDS_NUMBER_DATE = new Set(['BC', 'BL', 'facture', 'devis']);
const NEEDS_TOTAL = new Set(['facture', 'devis', 'règlement', 'reçu']);

/** Why Sonnet's answer goes to Opus; empty = keep Sonnet's answer. */
export function escalationReasons(a: DocAnswer, s: Signals): EscalationCode[] {
  const out: EscalationCode[] = [];
  if (s.confidence !== 'high') out.push('low_confidence');
  if (a.doc_type === 'other') out.push('type_other');
  const titled = typeFromTitle(s.title_printed);
  if (titled !== null && titled !== a.doc_type) out.push('type_vs_title');
  if (NEEDS_NUMBER_DATE.has(a.doc_type) && a.doc_number === null) out.push('missing_number');
  if (NEEDS_NUMBER_DATE.has(a.doc_type) && a.date === null) out.push('missing_date');
  if (NEEDS_TOTAL.has(a.doc_type) && a.total_ttc === null) out.push('missing_total');
  if (s.total_ht !== null && s.tva !== null && a.total_ttc !== null && Math.abs(s.total_ht + s.tva - a.total_ttc) > 0.05) {
    out.push('vat_mismatch');
  }
  if (a.supplier_ice !== null && !iceValid(a.supplier_ice)) out.push('ice_invalid');
  return out;
}
