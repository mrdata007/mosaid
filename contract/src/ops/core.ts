// Who am I: the permission codes (the app picks its mode from them) and the company flags.
import { z } from 'zod';
import { defineOp } from '../op.js';

export const mePermissions = defineOp({
  name: 'me.permissions',
  input: z.strictObject({}),
  output: z.array(z.string()),
  shop: true,
});

export const meCompany = defineOp({
  name: 'me.company',
  input: z.strictObject({}),
  output: z.strictObject({
    id: z.uuid(),
    name: z.string(),
    invoicingLive: z.boolean(),
    pricesIncludeVat: z.boolean(),
  }),
  shop: true,
});

export const CORE_OPS = [mePermissions, meCompany] as const;
