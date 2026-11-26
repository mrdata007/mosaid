// Catalogue set-up (catalog.edit): units, items (with a photo), locations, products and their steps.
// Reads are open to every member, the shop phone included (it shows the photos).
// Save ops: id absent = create; a key absent = unchanged; nothing else is computed here.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Decimal, Id, IdAnswer, InvoicePolicy, Name, PhotoPath, Qty } from './common.js';

export const unitsList = defineOp({
  name: 'units.list',
  input: z.strictObject({}),
  output: z.array(z.strictObject({ id: Id, code: z.string(), icon: z.string().nullable() })),
  shop: true,
});

export const unitsSave = defineOp({
  name: 'units.save',
  input: z.strictObject({ id: Id.optional(), code: z.string().trim().min(1).max(40).optional(), icon: z.string().max(300).nullable().optional() }),
  output: IdAnswer,
});

const ItemType = z.enum(['stockable', 'service', 'consumable']);

export const itemsList = defineOp({
  name: 'items.list',
  input: z.strictObject({}),
  output: z.array(
    z.strictObject({
      id: Id,
      code: z.string(),
      name: z.string(),
      photoPath: z.string(),
      baseUnitId: Id,
      costCentimes: z.number().int().nullable().optional(),
      category: z.string().nullable().optional(),
      itemType: ItemType.nullable().optional(),
      minQtyBase: Decimal.nullable(),
      tracksBatches: z.boolean(),
      active: z.boolean(),
      /** Usable quantity in stock (every location but the scrap place, Rebut: BTP-006), in the base unit; null for a role with no stock, sales, purchases or production code (0410: the worker's production.draft counts). */
      qtyBase: Decimal.nullable(),
      /** Sale price per base unit in the company's current mode (with / without VAT); null without sale_prices.view (the shop phone never holds it). */
      salePriceCentimes: z.number().int().nullable(),
      saleVatRateBp: z.number().int().nullable(),
      /** 0077: order | delivery (see InvoicePolicy). */
      invoicePolicy: InvoicePolicy,
    }),
  ),
  shop: true,
});

/** Amount cap of a sale price (same as the money ops). */
export const SALE_PRICE_MAX_CENTIMES = 1_000_000_000_000;

/**
 * No code -> the next IT-nnnn; no name -> the code. No photo on create -> the server stores
 * PHOTO_PLACEHOLDER_WEB; a photo sent must be file:<uuid> (never a placeholder, never empty).
 * Sale price (0061): salePriceCentimes + saleVatRateBp (per base unit, typed in the company's current
 * mode); null deletes it. These keys need sale_prices.view on top of catalog.edit, else 403 and nothing
 * of the call is saved. Inactive rate -> invalid_rate. The server never fills a document's price from it.
 * invoicePolicy (0077): order | delivery; left out = unchanged (a new item gets order). Each change is
 * audited. It sets the invoicing ceiling of this item's order lines (invoices.create / update / post).
 * 0088 (wholesale G1): weightGrams (integer >= 0, null clears); packagings = the item's WHOLE list of
 * unit conversions (a unit left out is removed with its barcodes; the base unit or a unit twice ->
 * invalid_event; changing the factor of, or removing, a unit a document line uses -> 409 document_linked);
 * barcodes = the item's WHOLE list of codes (unitId null / absent = base unit, else one of its packagings,
 * else no_conversion; a code used by another item -> 409 code_taken). Read back with items.packaging.
 */
export const itemsSave = defineOp({
  name: 'items.save',
  input: z.strictObject({
    id: Id.optional(),
    code: z.string().trim().min(1).max(40).optional(),
    name: Name.optional(),
    photoPath: PhotoPath.optional(),
    baseUnitId: Id.optional(),
    costCentimes: z.number().int().min(0).max(SALE_PRICE_MAX_CENTIMES).optional(),
    /** null clears the category (EPI-001: the product form edits it). */
    category: z.string().trim().min(1).max(2000).nullable().optional(),
    itemType: ItemType.optional(),
    defaultSaleVatRateBp: z.number().int().min(0).max(10000).optional(),
    minQtyBase: Qty.nullable().optional(),
    tracksBatches: z.boolean().optional(),
    active: z.boolean().optional(),
    salePriceCentimes: z.number().int().min(0).max(SALE_PRICE_MAX_CENTIMES).nullable().optional(),
    saleVatRateBp: z.number().int().min(0).max(10000).optional(),
    invoicePolicy: InvoicePolicy.optional(),
    weightGrams: z.number().int().min(0).max(2_147_483_647).nullable().optional(),
    packagings: z
      .array(
        z.strictObject({
          unitId: Id,
          factorToBase: z.number().finite().positive().max(1_000_000_000),
          label: z.string().trim().min(1).max(80).nullable().optional(),
          forSale: z.boolean().optional(),
          forPurchase: z.boolean().optional(),
        }),
      )
      .max(50)
      .optional(),
    barcodes: z
      .array(z.strictObject({ code: z.string().trim().regex(/^[!-~]{1,64}$/), unitId: Id.nullable().optional() }))
      .max(100)
      .optional(),
  }),
  output: IdAnswer,
});

/** 'site' (0079): the store of one chantier, made only by chantiers.create (never by locations.save). */
export const LocationKind = z.enum(['warehouse', 'vehicle', 'damaged', 'site']);
export const LocationSaveKind = z.enum(['warehouse', 'vehicle', 'damaged']);

export const locationsList = defineOp({
  name: 'locations.list',
  input: z.strictObject({}),
  output: z.array(
    z.strictObject({ id: Id, kind: LocationKind, name: z.string(), photoPath: z.string().nullable(), isDefault: z.boolean(), active: z.boolean() }),
  ),
  shop: true,
});

export const locationsSave = defineOp({
  name: 'locations.save',
  input: z.strictObject({
    id: Id.optional(),
    kind: LocationSaveKind.optional(),
    name: z.string().trim().min(1).max(80).optional(),
    photoPath: z.string().max(300).nullable().optional(),
    isDefault: z.boolean().optional(),
    active: z.boolean().optional(),
  }),
  output: IdAnswer,
});

export const productsList = defineOp({
  name: 'products.list',
  input: z.strictObject({}),
  output: z.array(
    z.strictObject({
      id: Id,
      name: z.string(),
      photoPath: z.string(),
      active: z.boolean(),
      stockItemId: Id.nullable(),
      steps: z.array(z.strictObject({ id: Id, position: z.number().int(), name: z.string(), photoPath: z.string(), active: z.boolean() })),
    }),
  ),
  shop: true,
});

export const productsSave = defineOp({
  name: 'products.save',
  input: z.strictObject({
    id: Id.optional(),
    name: Name.optional(),
    photoPath: PhotoPath.optional(),
    active: z.boolean().optional(),
    stockItemId: Id.nullable().optional(),
  }),
  output: IdAnswer,
});

/** The steps in their new order. A step left out is deactivated (never deleted). */
export const productsSaveSteps = defineOp({
  name: 'products.save_steps',
  input: z.strictObject({
    productId: Id,
    steps: z
      .array(z.strictObject({ id: Id.nullable().optional(), name: z.string().trim().min(1).max(80).optional(), photoPath: PhotoPath.optional() }))
      .max(50),
  }),
  output: z.strictObject({ stepIds: z.array(Id) }),
});

/**
 * catalog.edit (0102). The product and its steps in ONE write: both saved or none (a refused step
 * leaves no new product). product = the products.save input; steps = the products.save_steps list
 * (a step left out is deactivated), null = steps not touched. clientEventId: the same id with the
 * same content -> the same answer (a lost answer retried never adds a step twice; on a replay,
 * stepIds = the product's active steps now, in order); other content -> invalid_event.
 */
export const productsSaveWithSteps = defineOp({
  name: 'products.save_with_steps',
  input: z.strictObject({
    clientEventId: Id,
    product: productsSave.input,
    steps: productsSaveSteps.input.shape.steps.nullable(),
  }),
  output: z.strictObject({ productId: Id, stepIds: z.array(Id) }),
});

export const CATALOG_OPS = [unitsList, unitsSave, itemsList, itemsSave, locationsList, locationsSave, productsList, productsSave, productsSaveSteps, productsSaveWithSteps] as const;
