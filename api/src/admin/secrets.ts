// Staff passwords (D1-bis: e-mail + password only), node:crypto only.
// - Hash: the PIN hasher (scrypt over password || STAFF_PEPPER, auth/pin.ts) with the staff pepper;
//   the stored format names its algorithm, so a later move to another hasher is a re-hash at the
//   next login. The database stores the hash and its salt, never a password.
// - Every password is NFKC-normalised before it is hashed or compared (the same text typed on
//   another keyboard gives the same password). A NEW password is 12-128 characters after that.
// - Temporary password (staff CLI reset / create): 20 characters from an alphabet without
//   look-alikes, in groups; shown once.
// (The TOTP secret wrapping of the first version is in _to_delete/api/src/admin/secrets.ts.)
import { randomInt } from 'node:crypto';
import { STAFF_PASSWORD_MAX, STAFF_PASSWORD_MIN } from '@erp/contract';
import { makePinHasher, type PinHasher } from '../auth/pin.js';

export type StaffHasher = PinHasher;

export { STAFF_PASSWORD_MAX, STAFF_PASSWORD_MIN };

/** scrypt with the staff pepper (32+ characters). */
export const makeStaffHasher = (pepper: string, o: { cost?: number } = {}): StaffHasher => {
  if (pepper.length < 32) throw new Error('config_invalid: STAFF_PEPPER');
  return makePinHasher(pepper, o);
};

/** NFKC form of a typed password (hashing and comparing always use this form). */
export const normalizePassword = (p: string): string => p.normalize('NFKC');

/** Length of a password in characters (code points) after NFKC. */
export const passwordLength = (p: string): number => [...normalizePassword(p)].length;

/** A new password is acceptable: 12-128 characters after NFKC. */
export const newPasswordOk = (p: string): boolean => {
  const n = passwordLength(p);
  return n >= STAFF_PASSWORD_MIN && n <= STAFF_PASSWORD_MAX;
};

/** Lower-case, trimmed e-mail (the database stores and compares this form). */
export const normalizeEmail = (e: string): string => e.trim().toLowerCase();

const PASS_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

/** 'xxxx-xxxx-xxxx-xxxx-xxxx': 20 characters from 31 (about 99 bits), 24 with the dashes. */
export function newTemporaryPassword(): string {
  const groups: string[] = [];
  for (let g = 0; g < 5; g++) {
    let s = '';
    for (let i = 0; i < 4; i++) s += PASS_ALPHABET[randomInt(PASS_ALPHABET.length)];
    groups.push(s);
  }
  return groups.join('-');
}
