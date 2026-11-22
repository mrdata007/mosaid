// One table from database error to { status, code }. Business functions raise their code as the
// message (RAISE EXCEPTION 'forbidden_role', SQLSTATE P0001). Anything not in the table is a bug:
// 500 internal, logged with the request id only.
import { DB_CODES, type ApiErrorCode, type DashboardConflictBody } from '@erp/contract';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ApiErrorCode,
  ) {
    super(code);
  }
}

// dashboards B1: only the owning caller receives these fields. Never log the payload.
export class DashboardConflictError extends ApiError {
  constructor(readonly current: DashboardConflictBody) {
    super(409, 'conflict');
  }
}

type DbCode = (typeof DB_CODES)[number];

const FORBIDDEN: readonly DbCode[] = ['forbidden_role', 'not_member', 'other_company'];
const NOT_FOUND: readonly DbCode[] = ['not_found'];
// State codes: the request was well formed but the thing is not in a state that allows it.
const CONFLICT: readonly DbCode[] = [
  'not_ready',
  'ai_budget_exceeded',
  'ai_busy',
  'ai_disabled',
  'already_decided',
  'already_reversed',
  'backdated',
  'basis_locked',
  'budget_frozen',
  'check_required',
  // 0186: customer on manual credit hold (confirm / deliver)
  'credit_hold',
  'code_taken',
  'customer_required',
  'deadline_passed',
  'connectors_off',
  'cumulative_decrease',
  'document_linked',
  'drafts_off',
  'duplicate_document',
  'duplicate_id_number',
  'duplicate_partner',
  'duplicate_rule',
  'duplicate_unit',
  'email_taken',
  'email_unverified',
  'phone_missing',
  'expired_only',
  'file_in_use',
  'format_locked',
  'immutable_row',
  'import_busy',
  'import_column_pruned',
  'insufficient_cash',
  'insufficient_stock',
  'instrument_unavailable',
  'invalid_transition',
  'last_owner',
  'mentions_unverified',
  'negative_instalment',
  'not_live',
  'notice_unreadable',
  'owner_role_locked',
  'phone_taken',
  'project_closed',
  'project_not_closable',
  'proposal_pending',
  'quota_exceeded',
  'return_invoiced',
  'reversal_not_possible',
  'role_in_use',
  'role_inactive',
  'role_name_taken',
  'run_closed',
  'run_not_closable',
  'stale',
  'stock_moved_after',
  'tender_not_ready',
  'too_many',
  'terms_incomplete',
  'value_changed',
  'worker_busy',
  // 0225 Parler à Said
  'voice_chat_off',
  'voice_chat_busy',
  'voice_minutes_reached',
  // sage-task-1
  'parameter_missing',
  'rate_unverified',
  // plans
  'login_limit_reached',
  // dashboards B1
  'last_dashboard',
];

function statusOf(code: DbCode): number {
  if (FORBIDDEN.includes(code)) return 403;
  if (NOT_FOUND.includes(code)) return 404;
  if (CONFLICT.includes(code)) return 409;
  return 400; // input / business rule codes (invalid_*, over_*, draft_only_role, ...)
}

export const DB_ERRORS: Readonly<Record<string, { status: number; code: ApiErrorCode }>> = Object.freeze(
  Object.fromEntries(DB_CODES.map((c) => [c, { status: statusOf(c), code: c }])),
);

/** Maps an error thrown by a query. null = unknown (answer 500 internal). */
export function mapDbError(err: unknown): { status: number; code: ApiErrorCode } | null {
  if (err instanceof ApiError) return { status: err.status, code: err.code };
  const e = err as { code?: unknown; message?: unknown };
  const sqlstate = typeof e.code === 'string' ? e.code : '';
  const message = typeof e.message === 'string' ? e.message : '';
  if (sqlstate === 'P0001' && Object.prototype.hasOwnProperty.call(DB_ERRORS, message)) {
    return DB_ERRORS[message] ?? null;
  }
  // 0225: a paid AI begin function checks the plan itself (no spending on an unpaid account) and
  // raises the plan gate's own codes. 0406 raises pack_off. F2 record writes can raise plan_module_locked.
  if (sqlstate === 'P0001' && (message === 'account_read_only' || message === 'account_blocked' || message === 'pack_off' || message === 'plan_module_locked')) {
    return { status: 403, code: message };
  }
  // read_only_sql_transaction: the company's trial is over (0060); runOp made the transaction READ ONLY.
  if (sqlstate === '25006') return { status: 403, code: 'account_read_only' };
  // insufficient_privilege: a grant or a row-level policy said no.
  if (sqlstate === '42501') return { status: 403, code: 'forbidden_role' };
  // Bad text for a type (e.g. not a uuid) that passed the input schema.
  if (sqlstate === '22P02') return { status: 400, code: 'invalid_input' };
  // numeric_value_out_of_range: a number too big for its column that passed the input schema.
  if (sqlstate === '22003') return { status: 400, code: 'invalid_input' };
  return null;
}
