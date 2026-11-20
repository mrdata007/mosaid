// TOTP (RFC 6238: HMAC-SHA-1, 30-second steps, 6 digits) and base32 (RFC 4648), node:crypto only.
// The code an authenticator app shows is HOTP(secret, floor(unix seconds / 30)) (RFC 4226).
// matchTotp accepts the current step and one on each side (clock drift, plan R9) and only a step
// newer than the last one used, so a code works once; the database checks that again (0205).
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export const STEP_SECONDS = 30;
export const DIGITS = 6;
/** Steps accepted on each side of the current one. */
export const WINDOW = 1;

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';

/** RFC 4648 base32, upper case, no padding. */
export function base32Encode(buf: Buffer): string {
  let bits = 0;
  let value = 0;
  let out = '';
  for (const byte of buf) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

/** Base32 to bytes; spaces, dashes, '=' and lower case are accepted. Throws on any other character. */
export function base32Decode(s: string): Buffer {
  const clean = s.toUpperCase().replace(/[\s=-]/g, '');
  let bits = 0;
  let value = 0;
  const out: number[] = [];
  for (const ch of clean) {
    const i = ALPHABET.indexOf(ch);
    if (i < 0) throw new Error('bad_base32');
    value = ((value << 5) | i) & 0xffff;
    bits += 5;
    if (bits >= 8) {
      out.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(out);
}

/** RFC 4226 HOTP: dynamic truncation of HMAC-SHA-1(key, counter as 8 bytes big-endian). */
export function hotp(key: Buffer, counter: number, digits = DIGITS): string {
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac('sha1', key).update(msg).digest();
  const off = (mac[mac.length - 1] as number) & 0x0f;
  const bin = (((mac[off] as number) & 0x7f) << 24) | ((mac[off + 1] as number) << 16) | ((mac[off + 2] as number) << 8) | (mac[off + 3] as number);
  return String(bin % 10 ** digits).padStart(digits, '0');
}

/** The time-step of a moment (ms since 1970). */
export const stepAt = (ms: number): number => Math.floor(ms / 1000 / STEP_SECONDS);

/** The code for a moment (ms since 1970). */
export const totpAt = (key: Buffer, ms: number, digits = DIGITS): string => hotp(key, stepAt(ms), digits);

/**
 * The step the code matches (current step +- WINDOW, newer than lastStep), else null. Every
 * candidate is computed and compared in constant time (no early exit).
 */
export function matchTotp(key: Buffer, code: string, nowMs: number, lastStep: number | null): number | null {
  if (!/^[0-9]{6}$/.test(code)) return null;
  const typed = Buffer.from(code, 'utf8');
  const now = stepAt(nowMs);
  let found: number | null = null;
  for (let s = now - WINDOW; s <= now + WINDOW; s++) {
    const same = timingSafeEqual(Buffer.from(hotp(key, s), 'utf8'), typed);
    if (same && (lastStep === null || s > lastStep) && found === null) found = s;
  }
  return found;
}

/** A new secret: 20 random bytes (160 bits, the size RFC 4226 recommends). */
export const newTotpSecret = (): Buffer => randomBytes(20);

/** otpauth:// URI for an authenticator app (typed by hand or pasted; no QR library). */
export function otpauthUri(issuer: string, account: string, secretB32: string): string {
  const label = encodeURIComponent(`${issuer}:${account}`);
  return `otpauth://totp/${label}?secret=${secretB32}&issuer=${encodeURIComponent(issuer)}&algorithm=SHA1&digits=${DIGITS}&period=${STEP_SECONDS}`;
}
