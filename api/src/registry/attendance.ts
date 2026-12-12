// Pointage (0080, plan 2026-11-18-plan-construction.md slice C2a). Every read is one app.* definer
// function that checks the permission first, then the site row rule (app.can_see_site): a site the
// caller may not see gives null / nothing. Every write is one app.* definer call. Declared guards are
// what the matrix test (setup-ops) sees for its sample bodies. The site phone (shop session) runs
// sheet_get / sheet_save / list / workers.proposals; proposing (ID photo) needs a personal login and
// signing needs a fresh PIN
// (never a shop session) and the database refuses a shop account as signer too. No day rate or gross
// leaves the database without wages.view; no CIN / CNSS number without employees.view; the CIN typed
// on the site (0105, workers.propose idNumber) only for whoever may see the worker's RH folder.
import {
  attendanceDayCorrect,
  attendanceExport,
  attendanceList,
  attendanceMonth,
  attendanceMySites,
  attendanceSheetGet,
  attendanceSheetReject,
  attendanceSheetSave,
  attendanceSheetSign,
  attendanceSheetValidate,
  attendanceWithoutCnss,
  workersAccept,
  workersDeleteIdNumber,
  workersIdentityCheck,
  workersList,
  workersPropose,
  workersProposals,
  workersReject,
  workersSave,
} from '@erp/contract';
import { registerOp } from '../op-registry.js';
import { idOf, jsonOf, ok, snakeKeys } from '../rows.js';

const col = (rows: Record<string, unknown>[], name: string): never => (rows[0]?.[name] ?? null) as never;
const arr = (rows: Record<string, unknown>[], name: string): never => (Array.isArray(rows[0]?.[name]) ? rows[0]![name] : []) as never;

export const ATTENDANCE_ENTRIES = [
  // ---- sheets -------------------------------------------------------------------------------------
  registerOp(attendanceSheetGet, {
    sql: `SELECT app.attendance_sheet_get($1, $2::date) AS v`,
    params: (i) => [i.projectId, i.workDate],
    guard: { permission: 'attendance.draft' },
    map: (rows) => col(rows, 'v'),
  }),

  registerOp(attendanceSheetSave, {
    // Legacy offline drafts omit the revision. Keep their six-argument replay hash.
    // An explicit zero is a versioned create and must still reject an existing sheet.
    sql: `SELECT CASE WHEN $7::integer IS NULL
                   THEN app.attendance_sheet_save_once($1, $2, $3::date, $4::timestamptz, $5, $6::jsonb)
                   ELSE app.attendance_sheet_save_once($1, $2, $3::date, $4::timestamptz, $5, $6::jsonb, $7::integer)
                 END::text AS id`,
    params: (i) => [
      i.clientEventId,
      i.projectId,
      i.workDate,
      i.deviceAt,
      i.proofPhotoPath,
      JSON.stringify(i.days.map((d) => snakeKeys(d))),
      i.expectedRevision ?? null,
    ],
    guard: { permission: 'attendance.draft' },
    map: idOf,
  }),

  registerOp(attendanceSheetSign, {
    sql: `SELECT app.attendance_sheet_sign_once($1, $2, $3::integer)::text AS id`,
    params: (i) => [i.clientEventId, i.sheetId, i.expectedRevision ?? null],
    guard: { permission: 'attendance.draft' },
    map: idOf,
  }),

  registerOp(attendanceSheetValidate, {
    sql: `SELECT app.attendance_sheet_validate($1)`,
    params: (i) => [i.sheetId],
    guard: { permission: 'attendance.approve' },
    map: ok,
  }),

  registerOp(attendanceSheetReject, {
    sql: `SELECT app.attendance_sheet_reject($1, $2)`,
    params: (i) => [i.sheetId, i.note],
    guard: { permission: 'attendance.approve' },
    map: ok,
  }),

  registerOp(attendanceDayCorrect, {
    sql: `SELECT app.correct_attendance_day_once($1, $2, $3, $4::int, $5::int, $6)::text AS id`,
    params: (i) => [i.clientEventId, i.dayId, i.state, i.minutes, i.overtimeMinutes, i.reason],
    guard: { permission: 'attendance.approve' },
    map: idOf,
  }),

  registerOp(attendanceList, {
    sql: `SELECT app.attendance_sheets_list($1, $2::text[], $3::date, $4::date, $5::int) AS v`,
    params: (i) => [i.projectId, i.statuses, i.from, i.to, i.limit],
    guard: { permission: 'attendance.draft' },
    map: (rows) => arr(rows, 'v'),
  }),

  registerOp(attendanceMySites, {
    sql: `SELECT app.attendance_my_sites() AS v`,
    params: () => [],
    guard: { permission: 'attendance.draft' },
    map: (rows) => arr(rows, 'v'),
  }),

  registerOp(attendanceMonth, {
    sql: `SELECT coalesce(json_agg(json_build_object(
                   'employeeId', m.employee_id, 'displayName', m.display_name, 'workerKind', m.worker_kind, 'trade', m.trade,
                   'idNumber', m.id_number, 'cnssNumber', m.cnss_number, 'identityStatus', m.identity_status,
                   'fullDays', m.full_days, 'halfDays', m.half_days, 'overtimeMinutes', m.overtime_minutes,
                   'workedMinutes', m.worked_minutes, 'sites', m.sites, 'payBasis', m.pay_basis, 'grossCentimes', m.gross_centimes)
                 ORDER BY lower(m.display_name), m.employee_id), '[]'::json) AS v
            FROM app.attendance_month($1::int, $2::int, $3::uuid) m`,
    params: (i) => [i.year, i.month, i.projectId],
    guard: { permission: 'attendance.approve' },
    map: (rows) => arr(rows, 'v'),
  }),

  registerOp(attendanceWithoutCnss, {
    sql: `SELECT coalesce(json_agg(json_build_object(
                   'employeeId', m.employee_id, 'displayName', m.display_name, 'workerKind', m.worker_kind, 'idNumber', m.id_number,
                   'fullDays', m.full_days, 'halfDays', m.half_days, 'sites', m.sites)
                 ORDER BY lower(m.display_name), m.employee_id), '[]'::json) AS v
            FROM app.workers_without_cnss($1::int, $2::int) m`,
    params: (i) => [i.year, i.month],
    guard: { permission: 'attendance.approve' },
    map: (rows) => arr(rows, 'v'),
  }),

  registerOp(attendanceExport, {
    sql: `SELECT format('pointage-%s-%s.csv', $1::int, lpad($2::int::text, 2, '0')) AS filename, app.attendance_export_csv($1::int, $2::int) AS csv`,
    params: (i) => [i.year, i.month],
    guard: { permission: 'attendance.approve' },
    map: (rows) => ({ filename: String(rows[0]?.filename), csv: String(rows[0]?.csv ?? '') }),
  }),

  // ---- workers ------------------------------------------------------------------------------------
  registerOp(workersPropose, {
    sql: `SELECT app.propose_worker_once($1, $2, $3, $4, $5, $6, $7, $8)::text AS id`,
    params: (i) => [i.clientEventId, i.projectId, i.displayName, i.trade, i.facePhotoPath, i.idFileId, i.note, i.idNumber],
    guard: { permission: 'attendance.draft' },
    map: idOf,
  }),

  registerOp(workersProposals, {
    sql: `SELECT app.worker_proposals_list($1, $2::text[]) AS v`,
    params: (i) => [i.projectId, i.statuses],
    guard: { permission: 'attendance.draft' },
    map: (rows) => arr(rows, 'v'),
  }),

  registerOp(workersAccept, {
    sql: `SELECT app.accept_worker_proposal($1, $2::jsonb)::text AS id`,
    params: ({ proposalId, ...fields }) => [proposalId, jsonOf(fields)],
    guard: { permission: 'attendance.approve' },
    map: idOf,
  }),

  registerOp(workersReject, {
    sql: `SELECT app.reject_worker_proposal_once($1, $2, $3, $4)`,
    params: (i) => [i.clientEventId, i.proposalId, i.note, i.deleteIdNumber],
    guard: { permission: 'attendance.approve' },
    map: ok,
  }),

  registerOp(workersDeleteIdNumber, {
    sql: `SELECT app.delete_proposal_id_number($1)`,
    params: (i) => [i.proposalId],
    guard: { permission: 'attendance.approve' },
    map: ok,
  }),

  registerOp(workersList, {
    sql: `SELECT app.workers_list() AS v`,
    params: () => [],
    guard: { permission: 'employees.view' },
    map: (rows) => arr(rows, 'v'),
  }),

  registerOp(workersSave, {
    sql: `SELECT app.save_employee($1::jsonb)::text AS id`,
    params: (i) => [jsonOf(i)],
    guard: { permission: 'employees.edit' },
    map: idOf,
  }),

  registerOp(workersIdentityCheck, {
    sql: `SELECT app.worker_identity_check_get($1) AS v`,
    params: (i) => [i.checkId],
    guard: { permission: 'text.check' },
    map: (rows) => col(rows, 'v'),
  }),
];
