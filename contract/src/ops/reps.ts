// Wholesale G4 (0166): sales reps. A rep (sales.own) sees his own customers only (a setting per role,
// overridable per person, default own), their quotes and orders, the credit COLOUR (never an amount) and
// the open invoice balance; never a cost or another customer's price. He drafts quotes and SUBMITS them to
// the office (no number); the office sends, numbers and confirms with the normal quote ops.
// Rep writes carry a clientEventId (replay-safe: same id + same content -> the first answer) and the
// phone's own clock (deviceAt, kept as given; the server time is recorded too).
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Expected, Id, IdAnswer, Ok, Revised, Timestamp, WithRevision } from './common.js';
import { CreditColour } from './credit.js';
import { IsoDate, QuoteLineEdit, QuoteLineInput, QuoteStatus, SalesPriceSource } from './sales.js';

const RepLines = z.array(QuoteLineInput).max(200);
const DeviceAt = z.iso.datetime({ offset: true }).nullable().default(null);
export const RepScope = z.enum(['own', 'all']);

/** sales.manage. The customer's rep (null = nobody's); not an active member -> 404. Documents already written keep theirs. */
export const customersSetSalesperson = defineOp({
  name: 'customers.set_salesperson',
  input: z.strictObject({ customerId: Id, userId: Id.nullable() }),
  output: Ok,
});

/** partners.edit. The customer's delivery zone (null = none) and visit note (null = none, at most 500 characters). */
export const customersSetVisit = defineOp({
  name: 'customers.set_visit',
  input: z.strictObject({ customerId: Id, zoneId: Id.nullable(), visitNote: z.string().trim().max(500).nullable() }),
  output: Ok,
});

export const DeliveryZone = z.strictObject({ id: Id, name: z.string(), position: z.number().int(), active: z.boolean() });

/** Every member but the shop phone. The company's delivery zones by position. */
export const deliveryZonesList = defineOp({ name: 'delivery_zones.list', input: z.strictObject({}), output: z.array(DeliveryZone) });

/** partners.edit. Create (name required) or change a zone (a key left out = unchanged). */
export const deliveryZonesSave = defineOp({
  name: 'delivery_zones.save',
  input: z.strictObject({
    id: Id.optional(),
    name: z.string().trim().min(1).max(60).optional(),
    position: z.number().int().min(1).max(100000).optional(),
    active: z.boolean().optional(),
  }),
  output: IdAnswer,
});

/**
 * pricelists.manage. Who sees which customers: per role (null = not set = own) and per person (null = the
 * role's). effective 'all' for a role holding sales.view (the office sees every customer anyway).
 */
export const repScopesList = defineOp({
  name: 'rep_scopes.list',
  input: z.strictObject({}),
  output: z.strictObject({
    roles: z.array(z.strictObject({ roleId: Id, roleName: z.string(), scope: RepScope.nullable(), effective: RepScope })),
    people: z.array(z.strictObject({ userId: Id, name: z.string(), roleId: Id, scope: RepScope.nullable(), effective: RepScope })),
  }),
});

/** pricelists.manage. Exactly one of roleId / userId; scope null removes the setting. Owner role -> 409 owner_role_locked; own role / yourself -> 403. */
export const repScopesSet = defineOp({
  name: 'rep_scopes.set',
  input: z
    .strictObject({ roleId: Id.nullable().default(null), userId: Id.nullable().default(null), scope: RepScope.nullable() })
    .refine((v) => (v.roleId === null) !== (v.userId === null), { message: 'one of roleId / userId' }),
  output: Ok,
});

/** sales.own. The rep's active customers by name: colour and open invoice balance (TTC), never the exposure. */
export const repCustomers = defineOp({
  name: 'rep.customers',
  input: z.strictObject({}),
  output: z.array(
    z.strictObject({
      id: Id,
      name: z.string(),
      photoPath: z.string(),
      city: z.string().nullable(),
      phone: z.string().nullable(),
      zoneId: Id.nullable(),
      zoneName: z.string().nullable(),
      visitNote: z.string().nullable(),
      salespersonUserId: Id.nullable(),
      colour: CreditColour,
      openBalanceCentimes: z.number().int(),
    }),
  ),
});

/** sales.own. Quotes of the rep's customers, newest first (200 at most). */
export const repQuotes = defineOp({
  name: 'rep.quotes',
  input: z.strictObject({}),
  output: z.array(
    z.strictObject({
      id: Id,
      displayNumber: z.string().nullable(),
      status: QuoteStatus,
      customerId: Id,
      customerName: z.string(),
      quoteDate: IsoDate.nullable(),
      ttcCentimes: z.number().int(),
      source: z.enum(['office', 'rep']),
      createdAt: Timestamp,
      submittedAt: Timestamp.nullable(),
    }),
  ),
});

/** sales.own. Orders of the rep's customers, newest first (200 at most). */
export const repOrders = defineOp({
  name: 'rep.orders',
  input: z.strictObject({}),
  output: z.array(
    z.strictObject({
      id: Id,
      displayNumber: z.string().nullable(),
      status: z.enum(['open', 'closed', 'cancelled']),
      customerId: Id,
      customerName: z.string(),
      orderDate: IsoDate,
      ttcCentimes: z.number().int(),
      quoteId: Id.nullable(),
    }),
  ),
});

/** sales.own. One quote of the rep's customers with its lines; another customer's / unknown -> null. */
export const repQuoteGet = defineOp({
  name: 'rep.quote_get',
  input: z.strictObject({ quoteId: Id, ...WithRevision }),
  output: z
    .strictObject({
      ...Revised,
      id: Id,
      displayNumber: z.string().nullable(),
      status: QuoteStatus,
      customerId: Id,
      customerName: z.string(),
      quoteDate: IsoDate.nullable(),
      pricesIncludeVat: z.boolean(),
      htCentimes: z.number().int(),
      vatCentimes: z.number().int(),
      ttcCentimes: z.number().int(),
      source: z.enum(['office', 'rep']),
      createdAt: Timestamp,
      deviceAt: Timestamp.nullable(),
      submittedAt: Timestamp.nullable(),
      submittedDeviceAt: Timestamp.nullable(),
      lines: z.array(
        z.strictObject({
          position: z.number().int(),
          itemId: Id.nullable(),
          description: z.string(),
          unitId: Id.nullable(),
          qty: z.string(),
          unitPriceCentimes: z.number().int(),
          vatRateBp: z.number().int(),
          ttcCentimes: z.number().int(),
          listPriceCentimes: z.number().int().nullable(),
          discountBp: z.number().int().nullable(),
          quoteLineId: Id.optional(),
          priceRuleId: Id.nullable().optional(),
          priceSource: SalesPriceSource.optional(),
        }),
      ),
    })
    .nullable(),
});

/**
 * sales.own. A draft quote for one of the rep's customers (another customer -> 404). The G2 discount limit
 * applies (discount_over_limit). Replay-safe.
 */
export const repQuoteCreate = defineOp({
  name: 'rep.quote_create',
  input: z.strictObject({ clientEventId: Id, customerId: Id, lines: RepLines, deviceAt: DeviceAt }),
  output: IdAnswer,
});

/** sales.own. Replaces the lines of the rep's own draft, not yet submitted (else 409 already_decided). Replay-safe. */
export const repQuoteUpdate = defineOp({
  name: 'rep.quote_update',
  input: z.strictObject({ clientEventId: Id, quoteId: Id, lines: z.array(QuoteLineEdit).max(200), deviceAt: DeviceAt, ...Expected }),
  output: IdAnswer.extend(Revised),
});

/**
 * sales.own. "Envoyer" for a rep = submit to the office: no number, the quote stays a draft until the office
 * sends or confirms it. No line -> empty_document; already submitted -> already_decided. Replay-safe.
 */
export const repQuoteSubmit = defineOp({
  name: 'rep.quote_submit',
  input: z.strictObject({ clientEventId: Id, quoteId: Id, deviceAt: DeviceAt, ...Expected }),
  output: IdAnswer,
});

export const REPS_OPS = [
  customersSetSalesperson,
  customersSetVisit,
  deliveryZonesList,
  deliveryZonesSave,
  repScopesList,
  repScopesSet,
  repCustomers,
  repQuotes,
  repOrders,
  repQuoteGet,
  repQuoteCreate,
  repQuoteUpdate,
  repQuoteSubmit,
] as const;
