// Who am I: the permission codes (the app picks its mode from them) and the company flags.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Ok } from './common.js';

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
    /** 0059: "Verrouiller les ventes confirmées" (orders are born locked; the Verrouiller button shows). */
    lockConfirmedOrders: z.boolean(),
  }),
  shop: true,
});

/**
 * company.edit. Turns "Verrouiller les ventes confirmées" on / off (0059). Orders already made keep
 * their lock state. No PIN: the company.edit settings ops have none (activity_types.save; the HT / TTC
 * switch has no op yet).
 */
export const companySetLockConfirmedOrders = defineOp({
  name: 'company.set_lock_confirmed_orders',
  input: z.strictObject({ on: z.boolean() }),
  output: Ok,
});

export const CORE_OPS = [mePermissions, meCompany, companySetLockConfirmedOrders] as const;
