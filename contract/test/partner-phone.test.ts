// G10 (2026-11-30): a customer / supplier phone is a phone. "abc" was saved as is (Contacts); the zod of
// customers.* / suppliers.* (the server parses the same schema) now refuses it, and every shape already stored or
// imported still passes (an old value is never re-sent: the forms send changed keys only).
import { describe, expect, it } from 'vitest';
import { customersCreate, customersUpdate, normalizePhone, partnerPhoneProblem, suppliersCreate, suppliersUpdate } from '../src/index.js';

const ID = '00000000-0000-4000-8000-000000000001';

describe('partnerPhoneProblem', () => {
  it('accepts the Moroccan and international shapes people type and the importer stores', () => {
    for (const ok of ['0612345678', '06 12 34 56 78', '0522-11-22-33', '05.22.11.22.33', '+212612345678', '+212 6 12 34 56 78', '+212 522-00-00-00', '(+212) 522 00 00 00', '00212612345678', '612345678', '+33 1 23 45 67 89', '+2126000 01000', '06 12 34 56 78']) {
      expect(partnerPhoneProblem(ok), ok).toBeNull();
    }
    expect(partnerPhoneProblem('')).toBeNull();
    expect(partnerPhoneProblem('   ')).toBeNull();
  });

  it('refuses letters, junk, too few or too many digits', () => {
    expect(partnerPhoneProblem('abc')).toBe('not_phone');
    expect(partnerPhoneProblem('N/A')).toBe('not_phone');
    expect(partnerPhoneProblem('06 12 ab 56 78')).toBe('not_phone');
    expect(partnerPhoneProblem('06+12345678')).toBe('not_phone');
    expect(partnerPhoneProblem('12')).toBe('too_short');
    expect(partnerPhoneProblem('+')).toBe('too_short');
    expect(partnerPhoneProblem('0612345678901234')).toBe('too_long');
    expect(partnerPhoneProblem('+2126123456789012')).toBe('too_long');
  });

  it('whatever the importer normalises passes', () => {
    for (const raw of ['06 12 34 56 78', '+212 6 12 34 56 78', '612345678', '0033 1 23 45 67 89']) {
      const r = normalizePhone(raw);
      expect(r.ok && r.phone !== null && partnerPhoneProblem(r.phone) === null, raw).toBe(true);
    }
  });
});

describe('customers / suppliers zod (the server parses the same)', () => {
  it('create and update refuse "abc" at legal.phone / fields.phone; a real number and null pass', () => {
    const bad = customersCreate.input.safeParse({ name: 'Client', legal: { phone: 'abc' } });
    expect(bad.success).toBe(false);
    expect(bad.error?.issues[0]?.path).toEqual(['legal', 'phone']);
    expect(customersCreate.input.safeParse({ name: 'Client', legal: { phone: '06 12 34 56 78' } }).success).toBe(true);
    expect(customersCreate.input.safeParse({ name: 'Client', legal: { phone: null } }).success).toBe(true);
    expect(customersUpdate.input.safeParse({ customerId: ID, fields: { phone: 'abc' } }).success).toBe(false);
    expect(customersUpdate.input.safeParse({ customerId: ID, fields: { phone: '+212612345678' } }).success).toBe(true);
    expect(suppliersCreate.input.safeParse({ name: 'Fournisseur', legal: { phone: 'abc' } }).success).toBe(false);
    expect(suppliersUpdate.input.safeParse({ supplierId: ID, fields: { phone: 'abc' } }).success).toBe(false);
    expect(suppliersUpdate.input.safeParse({ supplierId: ID, fields: { phone: '0522 11 22 33' } }).success).toBe(true);
  });
});
