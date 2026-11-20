// TOTP / base32 / secret wrapping (plan T6: RFC vectors). No database.
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { decryptTotpSecret, encryptTotpSecret, newTemporaryPassphrase, parseTotpKey } from '../src/admin/secrets.js';
import { base32Decode, base32Encode, hotp, matchTotp, otpauthUri, stepAt, totpAt } from '../src/admin/totp.js';

const RFC_KEY = Buffer.from('12345678901234567890', 'ascii');

describe('RFC 4226 / RFC 6238 vectors', () => {
  it('HOTP appendix D (6 digits, counters 0-9)', () => {
    const want = ['755224', '287082', '359152', '969429', '338314', '254676', '287922', '162583', '399871', '520489'];
    expect(want.map((_, i) => hotp(RFC_KEY, i))).toEqual(want);
  });

  it('TOTP appendix B, SHA-1, 8 digits', () => {
    const cases: [number, string][] = [
      [59, '94287082'],
      [1111111109, '07081804'],
      [1111111111, '14050471'],
      [1234567890, '89005924'],
      [2000000000, '69279037'],
      [20000000000, '65353130'],
    ];
    for (const [sec, code] of cases) expect(totpAt(RFC_KEY, sec * 1000, 8)).toBe(code);
  });
});

describe('base32', () => {
  it('RFC 4648 test vectors (no padding) and round trip', () => {
    const v: [string, string][] = [['', ''], ['f', 'MY'], ['fo', 'MZXQ'], ['foo', 'MZXW6'], ['foob', 'MZXW6YQ'], ['fooba', 'MZXW6YTB'], ['foobar', 'MZXW6YTBOI']];
    for (const [plain, enc] of v) {
      expect(base32Encode(Buffer.from(plain))).toBe(enc);
      expect(base32Decode(enc).toString()).toBe(plain);
    }
    const r = randomBytes(20);
    expect(base32Decode(base32Encode(r).toLowerCase().replace(/(.{4})/g, '$1 '))).toEqual(r);
    expect(() => base32Decode('ABC1')).toThrow('bad_base32');
  });
});

describe('matchTotp', () => {
  const key = randomBytes(20);
  const now = Date.UTC(2026, 10, 20, 10, 0, 15);
  const s = stepAt(now);

  it('current step and one on each side; not two away', () => {
    expect(matchTotp(key, hotp(key, s), now, null)).toBe(s);
    expect(matchTotp(key, hotp(key, s - 1), now, null)).toBe(s - 1);
    expect(matchTotp(key, hotp(key, s + 1), now, null)).toBe(s + 1);
    expect(matchTotp(key, hotp(key, s - 2), now, null)).toBeNull();
    expect(matchTotp(key, hotp(key, s + 2), now, null)).toBeNull();
  });

  it('a step is used once: not at or before the last used step', () => {
    expect(matchTotp(key, hotp(key, s), now, s)).toBeNull();
    expect(matchTotp(key, hotp(key, s - 1), now, s - 1)).toBeNull();
    expect(matchTotp(key, hotp(key, s + 1), now, s)).toBe(s + 1);
  });

  it('refuses anything but 6 digits', () => {
    expect(matchTotp(key, '12345', now, null)).toBeNull();
    expect(matchTotp(key, '12345a', now, null)).toBeNull();
  });

  it('otpauth URI names the algorithm, digits and period', () => {
    expect(otpauthUri('Mosaid', 'ali', 'ABC')).toBe('otpauth://totp/Mosaid%3Aali?secret=ABC&issuer=Mosaid&algorithm=SHA1&digits=6&period=30');
  });
});

describe('TOTP secret wrapping (AES-256-GCM, bound to the login)', () => {
  const key = randomBytes(32);
  it('round trip; another key, another login or a changed byte do not open', () => {
    const secret = randomBytes(20);
    const enc = encryptTotpSecret(key, 'ali', secret);
    expect(enc).toMatch(/^v1\.[A-Za-z0-9_-]{16}\.[A-Za-z0-9_-]{27}\.[A-Za-z0-9_-]{22}$/);
    expect(decryptTotpSecret(key, 'ALI', enc)).toEqual(secret);
    expect(() => decryptTotpSecret(randomBytes(32), 'ali', enc)).toThrow('totp_unwrap_failed');
    expect(() => decryptTotpSecret(key, 'other', enc)).toThrow('totp_unwrap_failed');
    const parts = enc.split('.');
    const ct = Buffer.from(parts[2]!, 'base64url');
    ct[0] = (ct[0]! ^ 1) & 0xff;
    expect(() => decryptTotpSecret(key, 'ali', [parts[0], parts[1], ct.toString('base64url'), parts[3]].join('.'))).toThrow('totp_unwrap_failed');
    expect(enc).not.toContain(base32Encode(secret));
  });

  it('STAFF_TOTP_KEY must be 32 bytes of base64; the error names the variable only', () => {
    expect(parseTotpKey(randomBytes(32).toString('base64'))).toHaveLength(32);
    expect(() => parseTotpKey(undefined)).toThrow('config_invalid: STAFF_TOTP_KEY');
    expect(() => parseTotpKey(randomBytes(16).toString('base64'))).toThrow('config_invalid: STAFF_TOTP_KEY');
    expect(() => parseTotpKey('not base64!')).toThrow('config_invalid: STAFF_TOTP_KEY');
  });

  it('temporary passphrase: 5 groups of 4, no look-alike characters, different each time', () => {
    const a = newTemporaryPassphrase();
    expect(a).toMatch(/^[a-hjkmnp-z2-9]{4}(-[a-hjkmnp-z2-9]{4}){4}$/);
    expect(newTemporaryPassphrase()).not.toBe(a);
  });
});
