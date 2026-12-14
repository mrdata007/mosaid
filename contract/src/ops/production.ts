// Production runs, step taps and material lines. The shop phone may read open runs, tap steps and
// propose material lines (drafts, idempotent on clientEventId); everything else is office work.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Decimal, Id, IdAnswer, Ok, PhotoPath, PositiveQty, Qty, Timestamp } from './common.js';
import { IsoDate } from './sales.js';

export const runsOpen = defineOp({
  name: 'runs.open',
  input: z.strictObject({}),
  output: z.array(
    z.strictObject({
      runId: Id,
      number: z.number().int(),
      year: z.number().int(),
      productId: Id,
      quantity: Decimal,
      projectId: Id.nullable(),
      createdAt: Timestamp,
      /** The product's active steps in order; running = employees on that step now. */
      steps: z.array(z.strictObject({ stepId: Id, position: z.number().int(), running: z.array(Id) })),
    }),
  ),
  shop: true,
});

/**
 * production.manage. A new open run. clientEventId (0102, send one): the same id with the same
 * content -> the same run id (a lost answer retried never makes a second run); other content ->
 * invalid_event. Optional only so older callers keep working (no replay protection without it).
 */
export const runsCreate = defineOp({
  name: 'runs.create',
  input: z.strictObject({
    clientEventId: Id.optional(),
    productId: Id,
    quantity: Qty,
    projectId: Id.nullable().optional(),
    /**
     * W2-E (0680): the run's store, where its materials come from (the shop phone sends it with each
     * line) and where the close puts the output by default. null / absent = the default warehouse.
     * A damaged, inactive or unknown store -> invalid_movement.
     */
    locationId: Id.nullable().optional(),
  }),
  output: IdAnswer,
});

/** Move part of the untouched order to a second one, with the same product, project and store. */
export const runsSplit = defineOp({
  name: 'runs.split',
  input: z.strictObject({
    clientEventId: Id,
    runId: Id,
    expectedQuantity: PositiveQty,
    quantity: PositiveQty,
    reason: z.string().trim().min(1).max(500),
  }),
  output: IdAnswer,
});

/** G11: the highest typed cost of a run's output (10 000 000 000,00 DH, as other money inputs). */
export const RUN_DECLARED_COST_MAX_CENTIMES = 1_000_000_000_000;

/**
 * production.manage. outputBatchId = an existing lot of the finished item; or (W2-E, 0682)
 * outputBatchNumber (+ outputExpiryDate): the lot with that number, made now when it does not exist
 * (an existing lot with another expiry -> batch_expiry_conflict). Not both. A lot-tracked finished
 * item closed without either -> batch_required. outputLocationId null -> the run's store, else the
 * default warehouse.
 * G11 (0931): a product that goes into stock is never valued at 0 DH by default. Nothing recorded
 * against the run (no confirmed material line, no worked minutes) and no declaredCostCentimes ->
 * run_no_cost (409). declaredCostCentimes ("valuer au coût saisi") = the TOTAL value of the output,
 * typed by the person who closes; accepted only where the recorded costs add up to 0 (else, or for a
 * product with no stock item -> invalid_event). The closed run keeps cost_declared = true (audited).
 */
export const runsClose = defineOp({
  name: 'runs.close',
  input: z
    .strictObject({
      runId: Id,
      outputQty: Qty.nullable().optional(),
      outputLocationId: Id.nullable().optional(),
      outputBatchId: Id.nullable().optional(),
      outputBatchNumber: z.string().trim().min(1).max(60).nullable().optional(),
      outputExpiryDate: IsoDate.nullable().optional(),
      declaredCostCentimes: z.number().int().positive().max(RUN_DECLARED_COST_MAX_CENTIMES).nullable().optional(),
    })
    .refine((i) => !(i.outputBatchId && i.outputBatchNumber), { path: ['outputBatchNumber'] })
    .refine((i) => !i.outputExpiryDate || !!i.outputBatchNumber, { path: ['outputExpiryDate'] }),
  output: Ok,
});

/**
 * W2-E (0680). production.manage. Cancel an open run made by mistake, with a reason (kept on the run).
 * A confirmed material line -> run_has_usage (reverse it first); someone on a step now ->
 * run_not_closable; not open -> invalid_transition. Lines still waiting are rejected with it.
 */
export const runsCancel = defineOp({
  name: 'runs.cancel',
  input: z.strictObject({ runId: Id, reason: z.string().trim().min(1).max(500), untouchedQuantity: PositiveQty.optional() }),
  output: Ok,
});

export const runsSetAbnormal = defineOp({
  name: 'runs.set_abnormal',
  input: z.strictObject({ runId: Id, abnormal: z.boolean(), reason: z.string().max(500).nullable().optional() }),
  output: Ok,
});

/** A step tap from the phone; deviceAt = the phone clock (the server keeps both times). */
export const stepsRecord = defineOp({
  name: 'steps.record',
  input: z.strictObject({
    clientEventId: Id,
    runId: Id,
    stepId: Id,
    employeeId: Id,
    kind: z.enum(['start', 'finish']),
    deviceAt: z.iso.datetime({ offset: true }),
  }),
  output: IdAnswer,
  shop: true,
});

export const stepsDecide = defineOp({
  name: 'steps.decide',
  input: z.strictObject({ eventId: Id, accept: z.boolean() }),
  output: Ok,
});

export const usagesToConfirm = defineOp({
  name: 'usages.to_confirm',
  input: z.strictObject({}),
  output: z.array(
    z.strictObject({
      id: Id,
      runId: Id,
      itemId: Id,
      locationId: Id,
      direction: z.enum(['used', 'returned']),
      proposedQtyBase: Decimal,
      source: z.enum(['ai_photo', 'tap_count']),
      status: z.enum(['proposed', 'needs_check']),
      checkReason: z.string().nullable(),
      photoPath: z.string().nullable(),
      employeeId: Id,
      createdAt: Timestamp,
      /** 0102 (SP1): what the Consommations page shows without joining other lists. */
      runNumber: z.number().int(),
      runYear: z.number().int(),
      itemCode: z.string(),
      itemName: z.string(),
      /** The item's base unit (proposedQtyBase is in it). */
      unitCode: z.string(),
      locationName: z.string(),
      /** W2-E: the lot already on the line (set on the draft or by an earlier choice); null = none. */
      batchId: Id.nullable(),
    }),
  ),
});

/** Tap-and-count from the phone (the AI path writes its own lines on the server, Task 13). */
export const usagesPropose = defineOp({
  name: 'usages.propose',
  input: z.strictObject({
    clientEventId: Id,
    runId: Id,
    itemId: Id,
    unitId: Id,
    qty: Qty,
    direction: z.enum(['used', 'returned']),
    employeeId: Id,
    photoPath: PhotoPath.nullable().optional(),
    locationId: Id.nullable().optional(),
  }),
  output: IdAnswer,
  shop: true,
});

/**
 * production.confirm. batchId (W2-E, 0681): the lot the material comes out of / goes back into (any
 * lot of the line's item; a lot for an item without lots -> invalid_event). Absent = the lot already
 * on the line, if any; null = automatic (the stored lot is cleared): a 'used' line is split FEFO and a
 * 'returned' line goes back into the one lot the run still has out; when that is not clear the answer
 * is needs_check / batch_required and the office picks the lot.
 */
export const usagesConfirm = defineOp({
  name: 'usages.confirm',
  input: z.strictObject({ usageId: Id, qtyBase: Qty.nullable().optional(), batchId: Id.nullable().optional() }),
  output: z.strictObject({ status: z.string() }),
});

/**
 * W2-E (0681). production.confirm. The lots of one item for the office's picker: the current lots first, every
 * one of them (still out on this run: outQtyBase = net taken by the run; or with stock anywhere: stockQtyBase),
 * the run's own first, then FEFO; then the other lots, FEFO, at most 100.
 */
export const usagesLots = defineOp({
  name: 'usages.lots',
  input: z.strictObject({ runId: Id, itemId: Id }),
  output: z.array(z.strictObject({ batchId: Id, batchNumber: z.string(), expiryDate: IsoDate.nullable(), outQtyBase: Decimal, stockQtyBase: Decimal })),
});

/**
 * W2-E (0681). production.confirm. The office enters a material line on the run (who used it, the
 * item, the quantity in a unit, used / returned) and it is confirmed at once: status 'confirmed', or
 * 'needs_check' (short stock, expired lots only, a lot to pick: the line then waits on Consommations
 * à valider). locationId null -> the run's store, else the default warehouse. Replay-safe on
 * clientEventId: the same id and content -> the same line; other content -> invalid_event (send a new
 * id when a field changes). Run not open -> run_closed.
 */
export const usagesAdd = defineOp({
  name: 'usages.add',
  input: z.strictObject({
    clientEventId: Id,
    runId: Id,
    itemId: Id,
    unitId: Id,
    qty: Qty,
    direction: z.enum(['used', 'returned']),
    employeeId: Id,
    locationId: Id.nullable().optional(),
    batchId: Id.nullable().optional(),
  }),
  output: z.strictObject({ id: Id, status: z.enum(['confirmed', 'needs_check', 'proposed', 'rejected']) }),
});

export const usagesReject = defineOp({
  name: 'usages.reject',
  input: z.strictObject({ usageId: Id }),
  output: Ok,
});

export const usagesReverse = defineOp({
  name: 'usages.reverse',
  input: z.strictObject({ usageId: Id, reason: z.string().trim().min(1).max(500) }),
  output: Ok,
});

/**
 * 0150 (shop floor). A step tap that also says "this step is finished for the run" (Terminé): the same
 * finish event as steps.record (one clientEventId, replay-safe: the same id gives the same event), marked done.
 * A step is done while nobody is on it and a done mark comes after its last start; a new start opens it again.
 */
export const stepsDone = defineOp({
  name: 'steps.done',
  input: z.strictObject({
    clientEventId: Id,
    runId: Id,
    stepId: Id,
    employeeId: Id,
    deviceAt: z.iso.datetime({ offset: true }),
  }),
  output: IdAnswer,
  shop: true,
});

/**
 * 0150 (shop floor). production.draft. What the worker's screen shows, in one read: the open runs (oldest
 * first) with their product's name and photo and the product's active steps in order, each with its name,
 * photo, who is on it now (employee ids) and whether it is done. No cost, no stock figure, no price.
 */
export const shopfloorBoard = defineOp({
  name: 'shopfloor.board',
  input: z.strictObject({}),
  output: z.array(
    z.strictObject({
      runId: Id,
      number: z.number().int(),
      year: z.number().int(),
      quantity: Decimal,
      createdAt: Timestamp,
      /** W2-E (0680): the run's store (null = the default warehouse); the phone sends it with each material line. */
      locationId: Id.nullable(),
      productId: Id,
      productName: z.string(),
      productPhotoPath: z.string(),
      steps: z.array(
        z.strictObject({
          stepId: Id,
          position: z.number().int(),
          name: z.string(),
          photoPath: z.string(),
          running: z.array(Id),
          done: z.boolean(),
        }),
      ),
    }),
  ),
  shop: true,
});

export const PRODUCTION_OPS = [
  runsOpen,
  runsCreate,
  runsSplit,
  runsClose,
  runsCancel,
  runsSetAbnormal,
  stepsRecord,
  stepsDone,
  shopfloorBoard,
  stepsDecide,
  usagesToConfirm,
  usagesPropose,
  usagesConfirm,
  usagesLots,
  usagesAdd,
  usagesReject,
  usagesReverse,
] as const;
