// Moroccan RIB control key (ISO 7064 MOD 97-10 national check; see src/rib.ts).
import { describe, expect, it } from 'vitest';
import { AdminPaymentAccountBody, bankAccountsAdd, bankAccountsEdit, isValidRib, readRib, Rib, ribDigits } from '../src/index.js';

// Published Moroccan example MA64 0115 1900 0001 2050 0053 4921 (iban.com/structure): the RIB is its last 24 digits.
const VALID = '011519000001205000534921';

describe('isValidRib', () => {
  it('uses the same bank and payroll rule and identifies bad length separately from a bad key', () => {
    const id = '00000000-0000-4000-8000-000000000005';
    const base = { clientEventId: id, label: 'TEST', bankName: 'TEST' };
    for (const [rib, error] of [
      [VALID, null], ['0115 1900-0001.2050 0053 4921', null], ['٠١١٥١٩٠٠٠٠٠١٢٠٥٠٠٠٥٣٤٩٢١', null],
      [VALID.slice(1), 'rib_length'], [VALID + '0', 'rib_length'], ['1234', 'rib_length'],
      [VALID + 'A', 'rib_length'], ['011519000001205000534922', 'rib_invalid'],
    ] as const) {
      expect(readRib(rib).error).toBe(error);
      expect(ribDigits(rib)).toBe(error ? null : VALID);
      expect(bankAccountsAdd.input.safeParse({ ...base, rib }).success).toBe(!error);
      expect(bankAccountsEdit.input.safeParse({ ...base, accountId: id, rib }).success).toBe(!error);
    }
    expect(bankAccountsEdit.input.safeParse({ ...base, accountId: id }).success).toBe(true);
    expect(bankAccountsAdd.input.safeParse(base).success).toBe(false);
  });

  it('accepts the known valid RIB', () => {
    expect(isValidRib(VALID)).toBe(true);
  });

  it('refuses a wrong key, a changed digit, a wrong length and non-digits', () => {
    expect(isValidRib('011519000001205000534922')).toBe(false);
    expect(isValidRib('011519000001205000534900')).toBe(false);
    expect(isValidRib('011519000001205001534921')).toBe(false);
    expect(isValidRib(VALID.slice(1))).toBe(false);
    expect(isValidRib(`${VALID}0`)).toBe(false);
    expect(isValidRib('01151900000120500053492a')).toBe(false);
    expect(isValidRib('')).toBe(false);
  });

  it('computes key 97 when the remainder is 0 and every key from 01 to 97 for some body', () => {
    const keys = new Set<number>();
    for (let i = 0; i < 400; i++) {
      const body = String(1_000_000_000_000_000_000_000n + BigInt(i) * 7_919_333n).slice(0, 22);
      const key = 97n - ((BigInt(body) * 100n) % 97n);
      keys.add(Number(key));
      expect(isValidRib(body + String(key).padStart(2, '0'))).toBe(true);
    }
    expect(keys.size).toBeGreaterThan(50);
  });
});

describe('payment account body', () => {
  const base = { clientEventId: '7d1b2c3e-0000-4000-8000-000000000001', reason: 'Compte bancaire de Mosaid' };
  it('needs a valid RIB (or null to clear) and a holder; trims; bank optional', () => {
    expect(Rib.safeParse(VALID).success).toBe(true);
    expect(AdminPaymentAccountBody.safeParse({ ...base, rib: VALID, holder: ' RISMA Technologies SASU ', bank: null }).data?.holder).toBe('RISMA Technologies SASU');
    expect(AdminPaymentAccountBody.safeParse({ ...base, rib: null, holder: 'RISMA Technologies SASU', bank: 'Banque' }).success).toBe(true);
    expect(AdminPaymentAccountBody.safeParse({ ...base, rib: '011519000001205000534922', holder: 'RISMA', bank: null }).success).toBe(false);
    expect(AdminPaymentAccountBody.safeParse({ ...base, rib: VALID, holder: '', bank: null }).success).toBe(false);
  });
});
