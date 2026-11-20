// Staff secrets, node:crypto only.
// - Passphrase: the PIN hasher (scrypt over passphrase || STAFF_PEPPER, auth/pin.ts) with the staff
//   pepper; the stored format names its algorithm, so a later move to another hasher is a re-hash at
//   the next login.
// - TOTP secret: AES-256-GCM with STAFF_TOTP_KEY (admin program environment only), bound to the
//   staff login (AAD), stored as 'v1.<iv>.<ciphertext>.<tag>' (base64url). The database never holds
//   a usable secret; a row copied onto another login does not open.
// - Temporary passphrase (staff CLI): 20 characters from an alphabet without look-alikes, in groups.
import { createCipheriv, createDecipheriv, randomBytes, randomInt } from 'node:crypto';
import { makePinHasher, type PinHasher } from '../auth/pin.js';

export type StaffHasher = PinHasher;

/** scrypt with the staff pepper (32+ characters). */
export const makeStaffHasher = (pepper: string, o: { cost?: number } = {}): StaffHasher => {
  if (pepper.length < 32) throw new Error('config_invalid: STAFF_PEPPER');
  return makePinHasher(pepper, o);
};

/** STAFF_TOTP_KEY: 32 random bytes, base64. Throws a message naming the variable only. */
export function parseTotpKey(b64: string | undefined): Buffer {
  if (!b64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(b64)) throw new Error('config_invalid: STAFF_TOTP_KEY');
  const key = Buffer.from(b64, 'base64');
  if (key.length !== 32) throw new Error('config_invalid: STAFF_TOTP_KEY');
  return key;
}

const aad = (login: string) => Buffer.from(`mosaid-staff-totp-v1:${login.toLowerCase()}`, 'utf8');

export function encryptTotpSecret(key: Buffer, login: string, secret: Buffer): string {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(aad(login));
  const ct = Buffer.concat([c.update(secret), c.final()]);
  return `v1.${iv.toString('base64url')}.${ct.toString('base64url')}.${c.getAuthTag().toString('base64url')}`;
}

/** The secret, or Error('totp_unwrap_failed') (another key, another login, a changed row). */
export function decryptTotpSecret(key: Buffer, login: string, enc: string): Buffer {
  const m = /^v1\.([A-Za-z0-9_-]{16})\.([A-Za-z0-9_-]{8,200})\.([A-Za-z0-9_-]{22})$/.exec(enc);
  if (!m) throw new Error('totp_unwrap_failed');
  try {
    const d = createDecipheriv('aes-256-gcm', key, Buffer.from(m[1] as string, 'base64url'));
    d.setAAD(aad(login));
    d.setAuthTag(Buffer.from(m[3] as string, 'base64url'));
    return Buffer.concat([d.update(Buffer.from(m[2] as string, 'base64url')), d.final()]);
  } catch {
    throw new Error('totp_unwrap_failed');
  }
}

const PASS_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';

/** 'xxxx-xxxx-xxxx-xxxx-xxxx': 20 characters from 31 (about 99 bits), 24 with the dashes. */
export function newTemporaryPassphrase(): string {
  const groups: string[] = [];
  for (let g = 0; g < 5; g++) {
    let s = '';
    for (let i = 0; i < 4; i++) s += PASS_ALPHABET[randomInt(PASS_ALPHABET.length)];
    groups.push(s);
  }
  return groups.join('-');
}
