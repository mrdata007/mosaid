// Mosaid Capture (1579, docs/launch/CAPTURE_ARCHITECTURE.md, Slice 1A): public ops.
// Exact guards matching the SQL functions in 1579_capture.sql.
import {
  captureAccuracy,
  captureApprove,
  captureGet,
  captureList,
  captureReject,
  captureStatus,
  captureUpload,
  companySetCapture,
} from '@erp/contract';
import { ApiError } from '../errors.js';
import { registerOp } from '../op-registry.js';
import { idOf, ok } from '../rows.js';

const json = (v: unknown): never => v as never;

export const CAPTURE_ENTRIES = [
  registerOp(captureStatus, {
    sql: `SELECT s."on", s.is_owner, s.can_submit, s.can_process FROM app.capture_status() s`,
    params: () => [],
    guard: 'member_no_shop',
    map: (rows) => {
      const r = rows[0];
      if (!r) throw new ApiError(403, 'not_member');
      return {
        on: r.on === true,
        isOwner: r.is_owner === true,
        canSubmit: r.can_submit === true,
        canProcess: r.can_process === true,
      };
    },
  }),
  registerOp(companySetCapture, {
    sql: `SELECT app.set_company_capture($1::boolean) AS "on"`,
    params: (i) => [i.on],
    guard: 'owner',
    map: (rows) => ({ on: rows[0]?.on === true }),
  }),
  registerOp(captureUpload, {
    sql: `SELECT app.capture_upload_once($1, $2::uuid[], $3, $4)::text AS id`,
    params: (i) => [i.clientEventId, i.fileIds, i.note, i.mode],
    guard: { permission: 'inbox.submit' },
    map: idOf,
  }),
  registerOp(captureList, {
    sql: `SELECT app.capture_list($1, $2, $3) AS item`,
    params: (i) => [i.filter, i.limit, i.offset],
    guard: { anyOf: ['inbox.submit', 'inbox.view'] },
    map: (rows) => json(rows.map((r) => r.item)),
  }),
  registerOp(captureGet, {
    sql: `SELECT app.capture_get($1) AS item`,
    params: (i) => [i.id],
    guard: { anyOf: ['inbox.submit', 'inbox.view'] },
    map: (rows) => json(rows[0]?.item),
  }),
  registerOp(captureApprove, {
    sql: `SELECT app.capture_approve_once($1, $2, $3, $4::jsonb)::text AS id`,
    params: (i) => [i.clientEventId, i.id, i.target, JSON.stringify(i.fields)],
    guard: { permission: 'inbox.process' },
    map: idOf,
  }),
  registerOp(captureReject, {
    sql: `SELECT app.capture_reject($1) AS done`,
    params: (i) => [i.id],
    guard: { permission: 'inbox.process' },
    map: ok,
  }),
  registerOp(captureAccuracy, {
    sql: `SELECT app.capture_accuracy_stats($1::integer) AS stats`,
    params: (i) => [i.days ?? null],
    guard: { permission: 'inbox.view' },
    map: (rows) => json(rows[0]?.stats),
  }),
];
