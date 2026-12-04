// Wholesale G3 (0165): customer credit, WARN ONLY (Ali 2026-11-18 decision 9). Over the limit the quote /
// order shows the orange warning (V-46) and can still be confirmed: nothing here blocks a document.
// Every amount is in centimes, TTC (what the customer owes, VAT included).
//   exposure = open invoices + cheques / LCN not cleared (once, allocated or not) - on account
//              + delivered not invoiced + open orders not delivered
//   colour   = red (over the limit, over the maximum days late, or a bounced cheque not settled) /
//              orange (over the company's warning %, default 80) / green. Equal to the limit is NOT over.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Id, IdAnswer, Ok } from './common.js';

export const CREDIT_MAX_CENTIMES = 1_000_000_000_000;
export const CreditColour = z.enum(['green', 'orange', 'red']);

/** payments.view. One customer's figures (customers.exposure). Unknown / other company's customer -> 404. */
export const CustomerExposure = z.strictObject({
  customerId: Id,
  /** null = no limit (no check). */
  creditLimitCentimes: z.number().int().nullable(),
  /** null = no check. */
  maxOverdueDays: z.number().int().nullable(),
  /** Orange from this % of the limit (company setting). */
  warnPct: z.number().int(),
  invoicesOpenCentimes: z.number().int(),
  /** Every cheque / LCN still recorded or deposited, allocated or not. */
  pendingInstrumentsCentimes: z.number().int(),
  /** Unallocated part of live payments + customer credit (credit notes on paid invoices). */
  onAccountCentimes: z.number().int(),
  /** invoicesOpen + pendingInstruments - onAccount. */
  receivableCentimes: z.number().int(),
  deliveredNotInvoicedCentimes: z.number().int(),
  openOrdersCentimes: z.number().int(),
  exposureCentimes: z.number().int(),
  /** The oldest open invoice past its due date; null = none late. */
  oldestOverdueDays: z.number().int().nullable(),
  /** Bounced cheques / LCN, shown apart (not added: the bounce re-opened the invoice). */
  bouncedCount: z.number().int(),
  bouncedCentimes: z.number().int(),
  bouncedUnsettled: z.boolean(),
  colour: CreditColour,
});

export const customersExposure = defineOp({
  name: 'customers.exposure',
  input: z.strictObject({ customerId: Id }),
  output: CustomerExposure,
});

/**
 * payments.view. The V-46 warning for a quote / order of extraCentimes (TTC) for this customer.
 * excludeOrderId: the order on screen, so it is not counted twice (its amount is extraCentimes); another
 * customer's order -> 404. overLimit = exposure + extra > limit (equal is not over); warn = overLimit OR
 * overDays. Confirming stays allowed.
 */
export const customersCreditCheck = defineOp({
  name: 'customers.credit_check',
  input: z.strictObject({
    customerId: Id,
    extraCentimes: z.number().int().min(0).max(CREDIT_MAX_CENTIMES),
    excludeOrderId: Id.nullable().default(null),
  }),
  output: z.strictObject({
    customerId: Id,
    creditLimitCentimes: z.number().int().nullable(),
    maxOverdueDays: z.number().int().nullable(),
    exposureCentimes: z.number().int(),
    extraCentimes: z.number().int(),
    totalAfterCentimes: z.number().int(),
    oldestOverdueDays: z.number().int().nullable(),
    bouncedUnsettled: z.boolean(),
    overLimit: z.boolean(),
    overDays: z.boolean(),
    warn: z.boolean(),
    /** The colour once this document is added. */
    colour: CreditColour,
  }),
});

/** sales.view. The colour only, no amount (the quote / order screen of a person without payments.view). */
export const customersCreditColour = defineOp({
  name: 'customers.credit_colour',
  input: z.strictObject({ customerId: Id }),
  output: z.strictObject({ colour: CreditColour }),
});

/**
 * credit.manage, fresh PIN. The customer's credit limit (null = none) and maximum days late (null = no
 * check). Same clientEventId + same content -> the same answer, nothing re-run; other content -> 400
 * invalid_event. customers.update never takes these keys.
 */
export const customersSetCredit = defineOp({
  name: 'customers.set_credit',
  input: z.strictObject({
    clientEventId: Id,
    customerId: Id,
    creditLimitCentimes: z.number().int().min(0).max(CREDIT_MAX_CENTIMES).nullable(),
    maxOverdueDays: z.number().int().min(0).max(3650).nullable(),
  }),
  output: IdAnswer,
  pinGate: 'amount',
});

/** credit.manage (no PIN since the 2026-12-04 PIN reduction). The company's orange threshold, 1..100 % of the limit (default 80). */
export const companySetCreditWarnPct = defineOp({
  name: 'company.set_credit_warn_pct',
  input: z.strictObject({ pct: z.number().int().min(1).max(100) }),
  output: Ok,
});

/**
 * 0186. sales.view or payments.view; a rep (sales.own) for a customer of his own scope (the database checks). The manual credit hold:
 * reason / since (Casablanca text) / byName only while on hold (null otherwise).
 */
export const customersCreditHold = defineOp({
  name: 'customers.credit_hold',
  input: z.strictObject({ customerId: Id }),
  output: z.strictObject({
    customerId: Id,
    onHold: z.boolean(),
    reason: z.string().nullable(),
    since: z.string().nullable(),
    byName: z.string().nullable(),
  }),
});

/**
 * 0186. credit.manage (the owner holds every code), fresh PIN. Put on (onHold true) or lift (false) the manual
 * credit hold; a reason is required both ways (1..500). While on hold, confirming an order and posting a delivery
 * note answer 409 credit_hold; quotes, invoicing what was delivered and payments stay allowed. Same clientEventId +
 * same content -> the same answer, nothing re-run; other content -> 400 invalid_event.
 */
export const customersSetCreditHold = defineOp({
  name: 'customers.set_credit_hold',
  input: z.strictObject({
    clientEventId: Id,
    customerId: Id,
    onHold: z.boolean(),
    reason: z.string().trim().min(1).max(500),
  }),
  output: IdAnswer,
  pinGate: 'when',
});

/**
 * 0186. sales.own (Ali 2026-11-20): the held customers of the rep's own scope, read-only (status = listed, reason,
 * since in Casablanca text). Another rep's customer never shows. Setting / lifting stays credit.manage; the PIN only to lift a hold.
 */
export const repCreditHolds = defineOp({
  name: 'rep.credit_holds',
  input: z.strictObject({}),
  output: z.array(z.strictObject({ customerId: Id, reason: z.string().nullable(), since: z.string().nullable() })),
});

export const CREDIT_OPS = [customersExposure, customersCreditCheck, customersCreditColour, customersSetCredit, companySetCreditWarnPct, customersCreditHold, customersSetCreditHold, repCreditHolds] as const;
