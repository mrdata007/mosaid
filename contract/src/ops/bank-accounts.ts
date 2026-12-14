import { z } from 'zod';
import { defineOp } from '../op.js';
import { normalizeDigits } from '../imports/values.js';
import { readRib } from '../rib.js';

const uuid = z.uuid().transform((id) => id.toLowerCase());
// In Unicode mode this matches lone surrogate code units, not valid pairs.
const bankText = z.string().trim().refine((value) => !/[\uD800-\uDFFF]/u.test(value));
const name = bankText.min(1).max(120);
const digits4 = z.string().regex(/^[0-9]{4}$/);
// Retain the original formatting in the sealed value for old idempotent retries.
const rib = bankText.max(128).transform(normalizeDigits).refine((value) => readRib(value).error === null);
const idOutput = z.strictObject({ id: z.uuid() });
const accountEvent = z.strictObject({ clientEventId: uuid, accountId: uuid });
const accountFields = z.strictObject({ clientEventId: uuid, label: name, bankName: name });

export const bankAccountsList = defineOp({
  name: 'bank_accounts.list',
  input: z.strictObject({}),
  output: z.array(z.strictObject({
    id: z.uuid(), label: name, bankName: name, ribLast4: digits4, isDefault: z.boolean(), active: z.boolean(),
  })),
});
export const bankAccountsAdd = defineOp({
  name: 'bank_accounts.add', stepUp: true,
  input: accountFields.extend({ rib }), output: idOutput,
});
export const bankAccountsEdit = defineOp({
  name: 'bank_accounts.edit', stepUp: true,
  input: accountFields.extend({ accountId: uuid, rib: rib.optional() }), output: idOutput,
});
export const bankAccountsDeactivate = defineOp({
  name: 'bank_accounts.deactivate',
  input: accountEvent, output: idOutput,
});
export const bankAccountsSetDefault = defineOp({
  name: 'bank_accounts.set_default',
  input: accountEvent, output: idOutput,
});

export const BANK_ACCOUNTS_OPS = [
  bankAccountsList, bankAccountsAdd, bankAccountsEdit, bankAccountsDeactivate, bankAccountsSetDefault,
] as const;
