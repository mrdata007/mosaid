// Production: open runs (any member), step taps and tap-count lines (production.draft, shop phone),
// runs (production.manage), decisions on steps and lines (production.confirm).
import {
  runsClose,
  runsCreate,
  runsOpen,
  runsSetAbnormal,
  stepsDecide,
  stepsRecord,
  usagesConfirm,
  usagesPropose,
  usagesReject,
  usagesReverse,
  usagesToConfirm,
} from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { idOf, int, iso, ok, str, strArray, strOrNull } from '../rows.js';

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
    sql: `SELECT app.create_production_run($1::uuid, $2::numeric, $3::uuid)::text AS id`,
    params: (i) => [i.productId, i.quantity, i.projectId ?? null],
    guard: { permission: 'production.manage' },
    map: idOf,
  }),
  registerOp(runsClose, {
    sql: `SELECT app.close_production_run($1::uuid, $2::numeric, $3::uuid, $4::uuid)`,
    params: (i) => [i.runId, i.outputQty ?? null, i.outputLocationId ?? null, i.outputBatchId ?? null],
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
  registerOp(stepsDecide, {
    sql: `SELECT app.decide_step_event($1::uuid, $2::boolean)`,
    params: (i) => [i.eventId, i.accept],
    guard: { permission: 'production.confirm' },
    map: ok,
  }),
  registerOp(usagesToConfirm, {
    sql: `SELECT id::text AS id, run_id::text AS run_id, item_id::text AS item_id, location_id::text AS location_id, direction,
                 proposed_qty_base::text AS proposed_qty_base, source, status, check_reason, photo_path,
                 employee_id::text AS employee_id, created_at
            FROM app.usages_to_confirm()`,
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
  registerOp(usagesConfirm, {
    sql: `SELECT app.confirm_material_usage($1::uuid, $2::numeric)::text AS status`,
    params: (i) => [i.usageId, i.qtyBase ?? null],
    guard: { permission: 'production.confirm' },
    map: (rows) => ({ status: str(rows[0]?.status) }),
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
