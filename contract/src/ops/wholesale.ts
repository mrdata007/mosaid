// Wholesale layer (plan 2026-11-18-plan-wholesale.md), slices G1 + G2.
//   G1 (0088): packagings (= the item's unit conversions, with a label and sale / purchase flags) and
//              barcodes. Written through items.save (keys packagings, barcodes, weightGrams); read here.
//   G2 (0089): price lists, their rules (fixed price or discount, from a quantity, dated), the customer's
//              own prices, the customer's list, the discount limits, and THE price proposal of a line
//              (prices.for_line). The proposal is computed by the database (one function); the line keeps
//              what a person accepted (quotes.create / update: listPriceCentimes, discountBp, priceRuleId).
// Every amount is in centimes, in the company's current mode (prices with or without VAT).
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Decimal, Id, IdAnswer, Ok, PositiveQty, Timestamp } from './common.js';
import { IsoDate } from './sales.js';

// ---- G1: packagings and barcodes ------------------------------------------------------------------

/** What a keyboard scanner types: 1..64 printable ASCII characters, no space. */
export const Barcode = z.string().trim().regex(/^[!-~]{1,64}$/);

export const Packaging = z.strictObject({
  unitId: Id,
  unitCode: z.string(),
  /** How many base units one of this unit holds ("12.000000"). */
  factorToBase: Decimal,
  /** "Carton de 12"; null = show the unit code. */
  label: z.string().nullable(),
  forSale: z.boolean(),
  forPurchase: z.boolean(),
});

export const ItemBarcode = z.strictObject({
  code: z.string(),
  /** null = the base unit. */
  unitId: Id.nullable(),
});

/** One item's weight, packagings and barcodes (items.packaging, and each items.pick hit). */
export const ItemPackagingInfo = z.strictObject({
  itemId: Id,
  baseUnitId: Id,
  baseUnitCode: z.string(),
  weightGrams: z.number().int().nullable(),
  packagings: z.array(Packaging),
  barcodes: z.array(ItemBarcode),
});

/** Every member (the shop phone too). One item's weight, packagings and barcodes; null for an unknown / other company's item. */
export const itemsPackaging = defineOp({
  name: 'items.packaging',
  input: z.strictObject({ itemId: Id }),
  output: ItemPackagingInfo.nullable(),
  shop: true,
});

/** Most hits a product picker asks for (GA-04: never the whole catalogue). */
export const ITEMS_PICK_MAX = 50;

/**
 * Every member (the shop phone too, as items.list). GA-04 / GA-05 (W3-C): the product picker of the quote, order, invoice and
 * purchase lines asks the server for a few ACTIVE items instead of downloading items.list (316 KB for 800
 * products, once per line). text = every word inside the code or the name, accents and case ignored
 * ("tige filetee" finds "Tige filetée M8"); empty = the first items by name. A barcode is not matched here:
 * the scan (items.find_by_code) gives the item AND the packaging's unit. Order: code typed exactly, then code /
 * name starting with the text, then by name. Each hit carries its packaging (the items.packaging answer), so
 * a picked line needs no second call.
 */
export const itemsPick = defineOp({
  name: 'items.pick',
  input: z.strictObject({ text: z.string().trim().max(100).default(''), limit: z.number().int().min(1).max(ITEMS_PICK_MAX).default(20) }),
  output: z.array(z.strictObject({ id: Id, code: z.string(), name: z.string(), baseUnitId: Id, tracksBatches: z.boolean().default(false), packaging: ItemPackagingInfo })),
  shop: true,
});

/**
 * Every member (the shop phone too). The code and name of the items a saved document's lines hold (active or
 * archived), in ONE call for all the lines (GA-04: the line cells used to read items.list to find a name).
 * Unknown ids and other companies' ids are left out.
 */
export const itemsNames = defineOp({
  name: 'items.names',
  input: z.strictObject({ ids: z.array(Id).min(1).max(200) }),
  output: z.array(z.strictObject({ id: Id, code: z.string(), name: z.string() })),
  shop: true,
});

/** Every member. Inventaire › Conditionnements de produits (I-55): every packaging of the company, by item name. */
export const packagingsList = defineOp({
  name: 'packagings.list',
  input: z.strictObject({}),
  output: z.array(Packaging.extend({ itemId: Id, itemCode: z.string(), itemName: z.string(), barcodes: z.array(z.string()) })),
  shop: true,
});

/** Every member. Codes-barres d'emballage (I-90): every barcode of the company. */
export const barcodesList = defineOp({
  name: 'barcodes.list',
  input: z.strictObject({}),
  output: z.array(
    z.strictObject({ code: z.string(), itemId: Id, itemCode: z.string(), itemName: z.string(), unitId: Id.nullable(), unitCode: z.string() }),
  ),
  shop: true,
});

/**
 * Every member (a scanner on the shop phone too). The item and unit a code names; the unit is the base
 * unit (factor "1") for a code without one. Unknown code, or another company's -> 404 not_found.
 */
export const itemsFindByCode = defineOp({
  name: 'items.find_by_code',
  input: z.strictObject({ code: Barcode }),
  output: z.strictObject({
    itemId: Id,
    itemCode: z.string(),
    itemName: z.string(),
    photoPath: z.string(),
    unitId: Id,
    unitCode: z.string(),
    factorToBase: Decimal,
  }),
  shop: true,
});

// ---- G2: price lists ------------------------------------------------------------------------------

export const PriceListRow = z.strictObject({
  id: Id,
  name: z.string(),
  active: z.boolean(),
  /** The company's default list (used for a customer without a list). At most one. */
  isDefault: z.boolean(),
  /** Copied from the company setting when the list was made; fixed prices are in this mode. */
  pricesIncludeVat: z.boolean(),
  validFrom: IsoDate.nullable(),
  validTo: IsoDate.nullable(),
  /** Live rules (deleted ones not counted). */
  ruleCount: z.number().int(),
});

/** sale_prices.view. Every list of the company (archived too), default first then by name. */
export const priceListsList = defineOp({ name: 'price_lists.list', input: z.strictObject({}), output: z.array(PriceListRow) });

export const PriceRule = z.strictObject({
  id: Id,
  /** null = every item. */
  itemId: Id.nullable(),
  itemName: z.string().nullable(),
  /** null = the item's base unit (min quantity then in base units). */
  unitId: Id.nullable(),
  unitCode: z.string().nullable(),
  minQty: Decimal,
  /** Exactly one of fixedPriceCentimes / discountBp is set. Fixed = per the rule's unit (else per base unit), in the list's mode. */
  fixedPriceCentimes: z.number().int().nullable(),
  /** Off the item's sale price, in basis points (1000 = 10 %). */
  discountBp: z.number().int().nullable(),
  validFrom: IsoDate.nullable(),
  validTo: IsoDate.nullable(),
  position: z.number().int(),
});

/** sale_prices.view. A list with its live rules (resolution order: item rules first, unit rules first, highest min quantity, position); null if unknown. */
export const priceListsGet = defineOp({
  name: 'price_lists.get',
  input: z.strictObject({ id: Id }),
  output: PriceListRow.extend({ rules: z.array(PriceRule) }).nullable(),
});

/**
 * pricelists.manage. Create (name required) or change (a key left out = unchanged). isDefault true makes
 * it the only default; an archived list cannot be the default (invalid_event); validFrom after validTo
 * -> invalid_date.
 */
export const priceListsSave = defineOp({
  name: 'price_lists.save',
  input: z.strictObject({
    id: Id.optional(),
    name: z.string().trim().min(1).max(80).optional(),
    active: z.boolean().optional(),
    isDefault: z.boolean().optional(),
    validFrom: IsoDate.nullable().optional(),
    validTo: IsoDate.nullable().optional(),
  }),
  output: IdAnswer,
});

/** pricelists.manage. active = false and not the default any more (= price_lists.save { id, active: false }). */
export const priceListsArchive = defineOp({ name: 'price_lists.archive', input: z.strictObject({ id: Id }), output: Ok });

/**
 * sale_prices.view. Every live rule of the list with the price it gives its own item today, in the
 * company's current mode: itemPriceCentimes = the item's sale price in the rule's unit, priceCentimes =
 * the rule's price (null for an every-item rule, or a discount on an item without a sale price).
 */
export const priceListsPreview = defineOp({
  name: 'price_lists.preview',
  input: z.strictObject({ id: Id }),
  output: z.array(
    z.strictObject({
      ruleId: Id,
      itemId: Id.nullable(),
      unitId: Id.nullable(),
      minQty: Decimal,
      fixedPriceCentimes: z.number().int().nullable(),
      discountBp: z.number().int().nullable(),
      validFrom: IsoDate.nullable(),
      validTo: IsoDate.nullable(),
      itemPriceCentimes: z.number().int().nullable(),
      priceCentimes: z.number().int().nullable(),
    }),
  ),
});

export const PRICE_MAX_CENTIMES = 1_000_000_000_000;

/**
 * pricelists.manage. A rule: exactly one of fixedPriceCentimes / discountBp (else invalid_event); a fixed price needs itemId (invalid_event). On a
 * change, a key left out is unchanged; sending either price key replaces both. unitId needs itemId and
 * must be the base unit or one of the item's packagings (no_conversion). Same list + item + unit +
 * minQty + period as a live rule -> 409 duplicate_rule.
 */
export const priceListRulesSave = defineOp({
  name: 'price_list_rules.save',
  input: z.strictObject({
    id: Id.optional(),
    priceListId: Id.optional(),
    itemId: Id.nullable().optional(),
    unitId: Id.nullable().optional(),
    minQty: z.number().finite().min(0).max(99_999_999_999).optional(),
    fixedPriceCentimes: z.number().int().min(0).max(PRICE_MAX_CENTIMES).nullable().optional(),
    discountBp: z.number().int().min(0).max(10000).nullable().optional(),
    validFrom: IsoDate.nullable().optional(),
    validTo: IsoDate.nullable().optional(),
    position: z.number().int().min(1).max(100000).optional(),
  }),
  output: IdAnswer,
});

/** pricelists.manage. The rule stops applying (kept for the lines that name it). */
export const priceListRulesDelete = defineOp({ name: 'price_list_rules.delete', input: z.strictObject({ id: Id }), output: Ok });

export const CustomerPriceRow = z.strictObject({
  id: Id,
  itemId: Id,
  itemName: z.string(),
  /** null = the item's base unit. */
  unitId: Id.nullable(),
  unitCode: z.string(),
  /** In the company's current mode; null when it cannot be converted (item without a sale VAT rate). */
  priceCentimes: z.number().int().nullable(),
  validTo: IsoDate.nullable(),
  updatedAt: Timestamp,
});

/**
 * sale_prices.view. One customer's pricing: its list (null = the company default applies) and its own
 * prices. Unknown customer -> null.
 */
export const customerPricesList = defineOp({
  name: 'customer_prices.list',
  input: z.strictObject({ customerId: Id }),
  output: z
    .strictObject({ customerId: Id, priceListId: Id.nullable(), priceListName: z.string().nullable(), prices: z.array(CustomerPriceRow) })
    .nullable(),
});

/** pricelists.manage. Create (customerId + itemId + priceCentimes) or change (unitId, priceCentimes, validTo). Same customer + item + unit -> 409 duplicate_rule. */
export const customerPricesSave = defineOp({
  name: 'customer_prices.save',
  input: z.strictObject({
    id: Id.optional(),
    customerId: Id.optional(),
    itemId: Id.optional(),
    unitId: Id.nullable().optional(),
    priceCentimes: z.number().int().min(0).max(PRICE_MAX_CENTIMES).optional(),
    validTo: IsoDate.nullable().optional(),
  }),
  output: IdAnswer,
});

export const customerPricesDelete = defineOp({ name: 'customer_prices.delete', input: z.strictObject({ id: Id }), output: Ok });

/** pricelists.manage. The customer's list (V-45); null = the company's default list. */
export const customersSetPriceList = defineOp({
  name: 'customers.set_price_list',
  input: z.strictObject({ customerId: Id, priceListId: Id.nullable() }),
  output: Ok,
});

/**
 * sale_prices.view. A saved quote supplies its pricesIncludeVat. New documents use the company's current VAT mode.
 * The proposal uses the customer's own price, the first matching rule on their list or the default list,
 * then the item's sale price. A null result leaves the price to the seller.
 * listPriceCentimes / discountBp / priceRuleId are what quotes.create / update take back.
 * maxDiscountBp: the caller's discount limit (extra, under priceCentimes; 10000 = none).
 */
export const pricesForLine = defineOp({
  name: 'prices.for_line',
  input: z.strictObject({
    customerId: Id.nullable(),
    pricesIncludeVat: z.boolean().optional(),
    date: IsoDate.nullable().default(null),
    lines: z.array(z.strictObject({ itemId: Id, unitId: Id.nullable().default(null), qty: PositiveQty })).min(1).max(200),
  }),
  output: z.strictObject({
    maxDiscountBp: z.number().int(),
    lines: z.array(
      z.strictObject({
        itemId: Id,
        unitId: Id,
        qty: Decimal,
        priceCentimes: z.number().int().nullable(),
        listPriceCentimes: z.number().int().nullable(),
        discountBp: z.number().int().nullable(),
        source: z.enum(['customer', 'rule', 'item']).nullable(),
        priceRuleId: Id.nullable(),
        priceListId: Id.nullable(),
        vatRateBp: z.number().int().nullable(),
        /** A customer price or fixed rule matched but is stored in the other VAT mode and the item has no sale VAT rate: it was skipped (never converted with a guessed rate). Show a warning. */
        vatModeSkipped: z.boolean(),
      }),
    ),
  }),
});

/**
 * pricelists.manage. The discount limits (bp of extra discount under the proposed price): per role
 * (null = not set = 0 %) and per person (null = the role's). The owner role is not listed (no limit).
 */
export const discountLimitsList = defineOp({
  name: 'discount_limits.list',
  input: z.strictObject({}),
  output: z.strictObject({
    roles: z.array(z.strictObject({ roleId: Id, roleName: z.string(), maxDiscountBp: z.number().int().nullable() })),
    people: z.array(
      z.strictObject({
        userId: Id,
        name: z.string(),
        roleId: Id,
        maxDiscountBp: z.number().int().nullable(),
        effectiveBp: z.number().int(),
      }),
    ),
  }),
});

/**
 * pricelists.manage. Exactly one of roleId / userId; maxDiscountBp null removes the setting. The owner
 * role / an owner -> 409 owner_role_locked; your own role or yourself (unless owner) -> 403.
 */
export const discountLimitsSet = defineOp({
  name: 'discount_limits.set',
  input: z
    .strictObject({ roleId: Id.nullable().default(null), userId: Id.nullable().default(null), maxDiscountBp: z.number().int().min(0).max(10000).nullable() })
    .refine((v) => (v.roleId === null) !== (v.userId === null), { message: 'one of roleId / userId' }),
  output: Ok,
  stepUp: true,
});

export const WHOLESALE_OPS = [
  itemsPackaging,
  itemsPick,
  itemsNames,
  packagingsList,
  barcodesList,
  itemsFindByCode,
  priceListsList,
  priceListsGet,
  priceListsSave,
  priceListsArchive,
  priceListsPreview,
  priceListRulesSave,
  priceListRulesDelete,
  customerPricesList,
  customerPricesSave,
  customerPricesDelete,
  customersSetPriceList,
  pricesForLine,
  discountLimitsList,
  discountLimitsSet,
] as const;
