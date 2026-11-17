// Catalogue set-up (catalog.edit): units, items (with a photo), locations, products and their steps.
// Reads are open to every member, the shop phone included (it shows the photos).
// Save ops: id absent = create; a key absent = unchanged; nothing else is computed here.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Decimal, Id, IdAnswer, Name, PhotoPath, Qty } from './common.js';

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
      minQtyBase: Decimal.nullable(),
      tracksBatches: z.boolean(),
      active: z.boolean(),
      /** Quantity in stock, all locations, in the base unit. */
      qtyBase: Decimal,
    }),
  ),
  shop: true,
});

/** No code -> the next IT-nnnn; no name -> the code. A photo is required. */
export const itemsSave = defineOp({
  name: 'items.save',
  input: z.strictObject({
    id: Id.optional(),
    code: z.string().trim().min(1).max(40).optional(),
    name: Name.optional(),
    photoPath: PhotoPath.optional(),
    baseUnitId: Id.optional(),
    minQtyBase: Qty.nullable().optional(),
    tracksBatches: z.boolean().optional(),
    active: z.boolean().optional(),
  }),
  output: IdAnswer,
});

export const LocationKind = z.enum(['warehouse', 'vehicle', 'damaged']);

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
    kind: LocationKind.optional(),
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

export const CATALOG_OPS = [unitsList, unitsSave, itemsList, itemsSave, locationsList, locationsSave, productsList, productsSave, productsSaveSteps] as const;
