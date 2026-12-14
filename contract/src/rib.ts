// Moroccan RIB (24 digits: bank 3, city 3, account 16, key 2). The key is the ISO 7064 MOD 97-10 national
// check of the Moroccan IBAN (ISO 13616; IBAN = MA + 2 check digits + RIB):
//   key = 97 - ((first 22 digits * 100) mod 97)
// Worked on the published example MA64 0115 1900 0001 2050 0053 4921 (iban.com/structure): the key is 21.
// Same rule in SQL: app._rib_key_ok (migration 1351). No Bank Al-Maghrib text was found online.
import { z } from 'zod';
import { normalizeDigits } from './imports/values.js';

export function isValidRib(rib: string): boolean {
  if (!/^[0-9]{24}$/.test(rib)) return false;
  let rest = 0;
  for (const ch of rib.slice(0, 22)) rest = (rest * 10 + Number(ch)) % 97;
  rest = (rest * 100) % 97;
  return 97 - rest === Number(rib.slice(22));
}

export const normalizeRib = (s: string): string => normalizeDigits(s).replace(/[\s.-]/g, '');

/** Account setup and payroll export use the same normalization and check digits. */
export function readRib(text: string) {
  const digits = normalizeRib(text);
  if (!/^[0-9]{24}$/.test(digits)) return { error: 'rib_length', digits: null } as const;
  if (!isValidRib(digits)) return { error: 'rib_invalid', digits: null } as const;
  return { error: null, digits } as const;
}

/** Typed with Arabic-Indic digits or spaces: read as the 24 Western digits. */
export const Rib = z
  .string()
  .transform(normalizeRib)
  .pipe(z.string().regex(/^[0-9]{24}$/).refine(isValidRib, 'rib_key'));
