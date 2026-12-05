import { z } from 'zod';
import { defineOp } from '../op.js';
import { Decimal, Id } from './common.js';
import { chantiersCostsByLot } from './sites.js';

const estimate = z.strictObject({ id: Id });
const project = estimate.extend({ projectId: Id.nullable().default(null) });
const revision = z.number().int().positive();
const cents = z.number().int();
const margin = {
  estimatedMarginCentimes: cents, quotedMarginCentimes: cents, actualMarginCentimes: cents,
  invoicedHtCentimes: cents.nullable(),
};

export const projectsBudgetFromCalc = defineOp({ name: 'projects.budget_from_calc', input: project, output: z.strictObject({ projectId: Id }) });
export const projectLotsSeedFromCalc = defineOp({ name: 'project_lots.seed_from_calc', input: project, output: projectsBudgetFromCalc.output });
export const projectsCalcCompare = defineOp({
  name: 'projects.calc_compare', input: estimate,
  output: z.strictObject({
    projectId: Id, plannedCentimes: cents, actualCentimes: cents, ...margin,
    byKind: z.array(z.strictObject({ kind: z.enum(['material','labour','subcontract','equipment','transport','overhead','risk','other']), plannedCentimes: cents, actualCentimes: cents.nullable() })),
    byLot: chantiersCostsByLot.output.nullable(),
    byItem: z.array(z.strictObject({ itemId: Id, name: z.string(), unit: z.string(), plannedQty: Decimal.nullable(), issuedQty: Decimal })),
  }).nullable(),
});
export const projectsCalcMargins = defineOp({
  name: 'projects.calc_margins', input: z.strictObject({}),
  output: z.array(z.strictObject({ templateKey: z.string().nullable(), jobs: z.number().int(), ...margin })),
});

const choice = z.strictObject({
  lineId: Id, itemId: Id.optional(), supplierId: Id.optional(),
  unitPriceHtCentimes: cents.min(0).max(1_000_000_000_000).optional(), vatRateBp: cents.min(0).max(10000).optional(),
  /** « Je n'achète pas cette ligne »: the line buys 0 and never blocks the other orders. */
  skip: z.boolean().optional(),
});
export type CalcPurchaseChoice = z.infer<typeof choice>;
const purchases = estimate.extend({ choices: z.array(choice).max(2000).default([]) });
export const purchaseOrdersCalcPlan = defineOp({
  name: 'purchase_orders.calc_plan', input: purchases.extend({ projectId: Id.nullable().default(null) }),
  output: z.strictObject({
    projectId: Id.nullable(), orders: z.array(Id),
    lines: z.array(z.strictObject({
      lineId: Id, kind: z.enum(['material','subcontract']), label: z.string(), itemId: Id.nullable(), unit: z.string().nullable(),
      requiredQty: Decimal.nullable(), availableQty: Decimal.nullable(), buyQty: Decimal.nullable(),
      supplierId: Id.nullable(), supplierName: z.string().nullable(), unitPriceHtCentimes: cents.nullable(), vatRateBp: cents.nullable(),
      skipped: z.boolean(),
    })),
  }),
});
export const purchaseOrdersCreateFromCalc = defineOp({
  name: 'purchase_orders.create_from_calc', input: purchases.extend({ projectId: Id.nullable().default(null) }), output: z.strictObject({ ids: z.array(Id) }),
});

export const productsCostForCalc = defineOp({
  name: 'products.cost_for_calc', input: z.strictObject({ lineId: Id, productId: Id }),
  output: z.strictObject({ runs: z.number().int(), per100Centimes: cents.nullable() }),
});
export const productsApplyCalcCost = defineOp({
  name: 'products.apply_calc_cost', input: productsCostForCalc.input.extend({ id: Id, revision }),
  output: z.strictObject({ revision }),
});
export const runsCreateFromCalc = defineOp({ name: 'runs.create_from_calc', input: estimate, output: z.strictObject({ ids: z.array(Id) }) });
export const tenderLinesToCalc = defineOp({ name: 'tender_lines.to_calc', input: z.strictObject({ tenderId: Id }), output: z.strictObject({ id: Id }) });
export const tenderLinesCostFromCalc = defineOp({
  name: 'tender_lines.cost_from_calc', input: tenderLinesToCalc.input.extend({ id: Id, revision }), output: z.strictObject({ count: z.number().int() }),
});
export const tenderLinesPriceFromCalc = defineOp({
  name: 'tender_lines.price_from_calc', input: z.strictObject({ lineId: Id, marginBp: cents.min(0).max(9999) }),
  output: z.strictObject({ unitPriceCentimes: cents }),
});

export const CALC_CONNECTION_OPS = [
  projectsBudgetFromCalc, projectLotsSeedFromCalc, projectsCalcCompare, projectsCalcMargins, purchaseOrdersCalcPlan,
  purchaseOrdersCreateFromCalc, productsCostForCalc, productsApplyCalcCost, runsCreateFromCalc,
  tenderLinesToCalc, tenderLinesCostFromCalc, tenderLinesPriceFromCalc,
] as const;
