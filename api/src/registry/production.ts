// Production: open runs (any member), step taps and tap-count lines (production.draft, shop phone),
// runs (production.manage), decisions on steps and lines (production.confirm).
import {
  runsCancel,
  runsClose,
  runsCreate,
  runsOpen,
  runsSetAbnormal,
  runsSplit,
  shopfloorBoard,
  stepsDecide,
  stepsDone,
  stepsRecord,
  usagesAdd,
  usagesConfirm,
  usagesLots,
  usagesPropose,
  usagesReject,
  usagesReverse,
  usagesToConfirm,
} from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { bool, idOf, int, iso, ok, str, strArray, strOrNull } from '../rows.js';

export const PRODUCTION_ENTRIES = [
  registerOp(runsOpen, {
    sql: `SELECT run_id::text AS run_id, number, year, product_id::text AS product_id, quantity::text AS quantity,
                 project_id::text AS project_id, created_at, steps
            FROM app.open_runs()`,
    params: () => [],
    guard: 'member',
    map: (rows) =>
      rows.map((r) => ({
        runId: str(r.run_id),
        number: int(r.number),
        year: int(r.year),
        productId: str(r.product_id),
        quantity: str(r.quantity),
        projectId: strOrNull(r.project_id),
        createdAt: iso(r.created_at),
        steps: (r.steps as Record<string, unknown>[]).map((s) => ({
          stepId: str(s.step_id),
          position: int(s.position),
          running: strArray(s.running),
        })),
      })),
  }),
  registerOp(runsCreate, {
    // 0102: replay-safe on clientEventId (none = the plain function, as before). W2-E 0680: + the run's store.
    sql: `SELECT app.create_production_run_once($1::uuid, $2::uuid, $3::numeric, $4::uuid, $5::uuid)::text AS id`,
    params: (i) => [i.clientEventId ?? null, i.productId, i.quantity, i.projectId ?? null, i.locationId ?? null],
    guard: { permission: 'production.manage' },
    map: idOf,
  }),
  registerOp(runsSplit, {
    sql: `SELECT app.split_production_run_once($1::uuid, $2::uuid, $3::numeric, $4::numeric, $5::text)::text AS id`,
    params: (i) => [i.clientEventId, i.runId, i.expectedQuantity, i.quantity, i.reason],
    guard: { permission: 'production.manage' },
    map: idOf,
  }),
  registerOp(runsClose, {
    // W2-E 0682: a lot number (+ expiry) makes the finished item's lot; the run's store by default.
    // G11 0931: + the typed total cost (only where the recorded costs say 0; none recorded -> run_no_cost).
    sql: `SELECT app.close_production_run_lot($1::uuid, $2::numeric, $3::uuid, $4::uuid, $5::text, $6::date, $7::bigint)`,
    params: (i) => [
      i.runId,
      i.outputQty ?? null,
      i.outputLocationId ?? null,
      i.outputBatchId ?? null,
      i.outputBatchNumber ?? null,
      i.outputExpiryDate ?? null,
      i.declaredCostCentimes ?? null,
    ],
    guard: { permission: 'production.manage' },
    map: ok,
  }),
  registerOp(runsCancel, {
    sql: `SELECT app.cancel_production_run($1::uuid, $2::text, $3::numeric)`,
    params: (i) => [i.runId, i.reason, i.untouchedQuantity ?? null],
    guard: { permission: 'production.manage' },
    map: ok,
  }),
  registerOp(runsSetAbnormal, {
    sql: `SELECT app.set_run_abnormal($1::uuid, $2::boolean, $3::text)`,
    params: (i) => [i.runId, i.abnormal, i.reason ?? null],
    guard: { permission: 'production.manage' },
    map: ok,
  }),
  registerOp(stepsRecord, {
    sql: `SELECT app.record_step_event($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::app.step_event_kind, $6::timestamptz)::text AS id`,
    params: (i) => [i.clientEventId, i.runId, i.stepId, i.employeeId, i.kind, i.deviceAt],
    guard: { permission: 'production.draft' },
    map: idOf,
  }),
  // 0150: Terminé = the finish tap marked done (same replay rule as steps.record).
  registerOp(stepsDone, {
    sql: `SELECT app.finish_step_done($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::timestamptz)::text AS id`,
    params: (i) => [i.clientEventId, i.runId, i.stepId, i.employeeId, i.deviceAt],
    guard: { permission: 'production.draft' },
    map: idOf,
  }),
  // 0150: the worker's screen in one read (no cost, no stock figure, no price).
  registerOp(shopfloorBoard, {
    // W2-E 0680: + the run's store (production_runs is readable by every member under RLS).
    sql: `SELECT b.run_id::text AS run_id, b.number, b.year, b.quantity::text AS quantity, b.created_at, b.product_id::text AS product_id,
                 b.product_name, b.product_photo_path, b.steps, r.location_id::text AS location_id
            FROM app.shopfloor_board() WITH ORDINALITY AS b
            LEFT JOIN public.production_runs r ON r.company_id = app.current_company_id() AND r.id = b.run_id
           ORDER BY b.ordinality`,
    params: () => [],
    guard: { permission: 'production.draft' },
    map: (rows) =>
      rows.map((r) => ({
        runId: str(r.run_id),
        number: int(r.number),
        year: int(r.year),
        quantity: str(r.quantity),
        createdAt: iso(r.created_at),
        locationId: strOrNull(r.location_id),
        productId: str(r.product_id),
        productName: str(r.product_name),
        productPhotoPath: str(r.product_photo_path),
        steps: (r.steps as Record<string, unknown>[]).map((s) => ({
          stepId: str(s.step_id),
          position: int(s.position),
          name: str(s.name),
          photoPath: str(s.photo_path),
          running: strArray(s.running),
          done: bool(s.done),
        })),
      })),
  }),
  registerOp(stepsDecide, {
    sql: `SELECT app.decide_step_event($1::uuid, $2::boolean)`,
    params: (i) => [i.eventId, i.accept],
    guard: { permission: 'production.confirm' },
    map: ok,
  }),
  registerOp(usagesToConfirm, {
    sql: `SELECT x.id::text AS id, x.run_id::text AS run_id, x.item_id::text AS item_id, x.location_id::text AS location_id, x.direction,
                 x.proposed_qty_base::text AS proposed_qty_base, x.source, x.status, x.check_reason, x.photo_path,
                 x.employee_id::text AS employee_id, x.created_at,
                 r.number AS run_number, r.year AS run_year, i.code AS item_code, i.name AS item_name, u.code AS unit_code,
                 l.name AS location_name,
                 (SELECT mu.batch_id::text FROM public.material_usages mu WHERE mu.company_id = r.company_id AND mu.id = x.id) AS batch_id
            FROM app.usages_to_confirm() WITH ORDINALITY AS x
            JOIN public.production_runs r ON r.company_id = app.current_company_id() AND r.id = x.run_id
            JOIN public.items i ON i.company_id = r.company_id AND i.id = x.item_id
            JOIN public.units u ON u.company_id = i.company_id AND u.id = i.base_unit_id
            JOIN public.locations l ON l.company_id = r.company_id AND l.id = x.location_id
           ORDER BY x.ordinality`,
    params: () => [],
    guard: { permission: 'production.confirm' },
    map: (rows) =>
      rows.map((r) => ({
        id: str(r.id),
        runId: str(r.run_id),
        itemId: str(r.item_id),
        locationId: str(r.location_id),
        direction: str(r.direction) as 'used' | 'returned',
        proposedQtyBase: str(r.proposed_qty_base),
        source: str(r.source) as 'ai_photo' | 'tap_count',
        status: str(r.status) as 'proposed' | 'needs_check',
        checkReason: strOrNull(r.check_reason),
        photoPath: strOrNull(r.photo_path),
        employeeId: str(r.employee_id),
        createdAt: iso(r.created_at),
        runNumber: int(r.run_number),
        runYear: int(r.run_year),
        itemCode: str(r.item_code),
        itemName: str(r.item_name),
        unitCode: str(r.unit_code),
        locationName: str(r.location_name),
        batchId: strOrNull(r.batch_id),
      })),
  }),
  // The source is fixed: a phone sends tap-and-count; AI lines are written on the server (Task 13).
  registerOp(usagesPropose, {
    sql: `SELECT app.propose_material_usage($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::numeric, $6::app.usage_direction,
                                            'tap_count', $7::uuid, $8::text, NULL, $9::uuid)::text AS id`,
    params: (i) => [i.clientEventId, i.runId, i.itemId, i.unitId, i.qty, i.direction, i.employeeId, i.photoPath ?? null, i.locationId ?? null],
    guard: { permission: 'production.draft' },
    map: idOf,
  }),
  // W2-E 0681: + the lot (a return goes back into the run's lot when it is clear, else batch_required).
  // batchId absent = the lot already on the line; null = automatic (the stored lot is cleared).
  registerOp(usagesConfirm, {
    sql: `SELECT app.confirm_material_usage_lot($1::uuid, $2::numeric, $3::uuid, $4::boolean)::text AS status`,
    params: (i) => [i.usageId, i.qtyBase ?? null, i.batchId ?? null, i.batchId === undefined],
    guard: { permission: 'production.confirm' },
    map: (rows) => ({ status: str(rows[0]?.status) }),
  }),
  registerOp(usagesLots, {
    sql: `SELECT batch_id::text AS batch_id, batch_number, expiry_date::text AS expiry_date, out_qty::text AS out_qty,
                 stock_qty::text AS stock_qty
            FROM app.run_usage_lots($1::uuid, $2::uuid)`,
    params: (i) => [i.runId, i.itemId],
    guard: { permission: 'production.confirm' },
    map: (rows) =>
      rows.map((r) => ({
        batchId: str(r.batch_id),
        batchNumber: str(r.batch_number),
        expiryDate: strOrNull(r.expiry_date),
        outQtyBase: str(r.out_qty),
        stockQtyBase: str(r.stock_qty),
      })),
  }),
  registerOp(usagesAdd, {
    // one app.* call (registry rule): SELECT * gives usage_id / usage_status
    sql: `SELECT * FROM app.add_material_usage($1::uuid, $2::uuid, $3::uuid, $4::uuid, $5::numeric, $6::app.usage_direction, $7::uuid, $8::uuid, $9::uuid)`,
    params: (i) => [i.clientEventId, i.runId, i.itemId, i.unitId, i.qty, i.direction, i.employeeId, i.locationId ?? null, i.batchId ?? null],
    guard: { permission: 'production.confirm' },
    map: (rows) => ({ id: str(rows[0]?.usage_id), status: str(rows[0]?.usage_status) as 'confirmed' | 'needs_check' | 'proposed' | 'rejected' }),
  }),
  registerOp(usagesReject, {
    sql: `SELECT app.reject_material_usage($1::uuid)`,
    params: (i) => [i.usageId],
    guard: { permission: 'production.confirm' },
    map: ok,
  }),
  registerOp(usagesReverse, {
    sql: `SELECT app.reverse_material_usage($1::uuid, $2::text)`,
    params: (i) => [i.usageId, i.reason],
    guard: { permission: 'production.confirm' },
    map: ok,
  }),
];
