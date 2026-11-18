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
    /** The printed invoice number pattern (tokens {kind_prefix}, {year}, {number:0000}; 0035 / 0036). */
    invoiceNumberFormat: z.string(),
    /** The caller holds the owner role: only then show the owner switches (invoicing live, number format). */
    isOwner: z.boolean(),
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

/**
 * OWNER ONLY (the database refuses anyone else: forbidden_role), fresh PIN. The go-live switch
 * (0035): on starts legal invoice numbering; refused while a required invoice mention is not verified
 * (mentions_unverified). Off is always allowed. Same value again -> ok.
 */
export const companySetInvoicingLive = defineOp({
  name: 'company.set_invoicing_live',
  input: z.strictObject({ on: z.boolean() }),
  output: Ok,
  stepUp: true,
});

/**
 * OWNER ONLY, fresh PIN. The printed invoice number pattern (0035 / 0036): must hold {kind_prefix},
 * {year} and {number} or {number:0…0}, no other braces, at most 64 characters (invalid_event).
 * Locked once invoicing is live or an invoice is numbered (format_locked).
 */
export const companySetInvoiceNumberFormat = defineOp({
  name: 'company.set_invoice_number_format',
  input: z.strictObject({ format: z.string().min(1).max(64) }),
  output: Ok,
  stepUp: true,
});

export const CORE_OPS = [mePermissions, meCompany, companySetLockConfirmedOrders, companySetInvoicingLive, companySetInvoiceNumberFormat] as const;
