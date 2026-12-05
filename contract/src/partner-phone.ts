// A customer's / supplier's phone as typed (G10, 2026-11-30): one rule for the Contacts form and the zod of
// customers.* / suppliers.* (the server parses the same schema). Digits with the usual separators (spaces, dots,
// dashes, brackets), one "+" in front; 8 to 15 digits (E.164 at most), a "00" international prefix not counted.
// Accepts every shape already stored or imported: 0612345678, 06 12 34 56 78, 0522-11-22-33, +212612345678,
// +212 6 12 34 56 78, (+212) 522 00 00 00, 00212612345678, 612345678. Refuses letters and junk ("abc", "N/A").
// Only a typed or changed value is checked (the forms send changed keys only): an old free-text phone stays.
import { z } from 'zod';
import { normalizeDigits } from './imports/values.js';

export type PartnerPhoneProblem = 'not_phone' | 'too_short' | 'too_long';

export const PARTNER_PHONE_DIGITS = { min: 8, max: 15 } as const;

export function partnerPhoneProblem(raw: string): PartnerPhoneProblem | null {
  const v = normalizeDigits(raw).trim();
  if (v === '') return null;
  // separators: spaces (also non-breaking), dots, dashes, brackets; one + before the first digit
  if (!/^[(\s]*\+?[0-9\s().\-]*$/u.test(v)) return 'not_phone';
  let digits = v.replace(/[^0-9]/g, '');
  if (!v.includes('+') && digits.startsWith('00')) digits = digits.slice(2);
  if (digits.length < PARTNER_PHONE_DIGITS.min) return 'too_short';
  if (digits.length > PARTNER_PHONE_DIGITS.max) return 'too_long';
  return null;
}

/** zod for a partner phone as typed: the rule above (the database keeps the text as given). */
export const PartnerPhone = z
  .string()
  .transform(normalizeDigits)
  .pipe(z.string().trim()
  .min(1)
  .max(40)
  .refine((v) => partnerPhoneProblem(v) === null, { message: 'Téléphone invalide' }));
