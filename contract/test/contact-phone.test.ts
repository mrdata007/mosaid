import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import { contactPhoneUpdate } from '../src/ops/partners.js';

const value = { clientEventId: randomUUID(), partnerId: randomUUID(), kind: 'customer',
  expectedName: 'Atlas', previousPhone: null, phone: '0612345678' };

it('requires the approval snapshot and accepts only a partner phone edit', () => {
  expect(contactPhoneUpdate.input.parse(value)).toEqual(value);
  for (const change of [
    { clientEventId: undefined }, { partnerId: undefined }, { expectedName: '' }, { previousPhone: undefined },
    { kind: 'worker' }, { phone: null }, { phone: '1234567890' }, { phone: '0612345678 et 0712345678' },
    { fields: { active: false } }, { legal: {} }, { paymentTermsDays: 1 }, { companyId: randomUUID() },
  ]) expect(contactPhoneUpdate.input.safeParse({ ...value, ...change }).success).toBe(false);
});
