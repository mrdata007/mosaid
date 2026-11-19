// Production runs, step taps and material lines. The shop phone may read open runs, tap steps and
// propose material lines (drafts, idempotent on clientEventId); everything else is office work.
import { z } from 'zod';
import { defineOp } from '../op.js';
import { Decimal, Id, IdAnswer, Ok, PhotoPath, Qty, Timestamp } from './common.js';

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
  input: z.strictObject({ clientEventId: Id.optional(), productId: Id, quantity: Qty, projectId: Id.nullable().optional() }),
  output: IdAnswer,
});

export const runsClose = defineOp({
  name: 'runs.close',
  input: z.strictObject({
    runId: Id,
    outputQty: Qty.nullable().optional(),
    outputLocationId: Id.nullable().optional(),
    outputBatchId: Id.nullable().optional(),
  }),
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

export const usagesConfirm = defineOp({
  name: 'usages.confirm',
  input: z.strictObject({ usageId: Id, qtyBase: Qty.nullable().optional() }),
  output: z.strictObject({ status: z.string() }),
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
  runsClose,
  runsSetAbnormal,
  stepsRecord,
  stepsDone,
  shopfloorBoard,
  stepsDecide,
  usagesToConfirm,
  usagesPropose,
  usagesConfirm,
  usagesReject,
  usagesReverse,
] as const;
