// One table from database error to { status, code }. Business functions raise their code as the
// message (RAISE EXCEPTION 'forbidden_role', SQLSTATE P0001). Anything not in the table is a bug:
// 500 internal, logged with the request id only.
import { DB_CODES, type ApiErrorCode } from '@erp/contract';

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: ApiErrorCode,
  ) {
    super(code);
  }
}

type DbCode = (typeof DB_CODES)[number];

const FORBIDDEN: readonly DbCode[] = ['forbidden_role', 'not_member', 'other_company'];
const NOT_FOUND: readonly DbCode[] = ['not_found'];
// State codes: the request was well formed but the thing is not in a state that allows it.
const CONFLICT: readonly DbCode[] = [
  'already_decided',
  'already_reversed',
  'backdated',
  'basis_locked',
  'budget_frozen',
  'check_required',
  'code_taken',
  'deadline_passed',
  'document_linked',
  'duplicate_document',
  'duplicate_id_number',
  'duplicate_partner',
  'duplicate_rule',
  'duplicate_unit',
  'expired_only',
  'file_in_use',
  'format_locked',
  'immutable_row',
  'insufficient_cash',
  'insufficient_stock',
  'invalid_transition',
  'last_owner',
  'mentions_unverified',
  'not_live',
  'owner_role_locked',
  'phone_taken',
  'project_closed',
  'project_not_closable',
  'proposal_pending',
  'quota_exceeded',
  'reversal_not_possible',
  'role_in_use',
  'role_inactive',
  'role_name_taken',
  'run_closed',
  'run_not_closable',
  'tender_not_ready',
  'value_changed',
  'worker_busy',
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
  // read_only_sql_transaction: the company's trial is over (0060); runOp made the transaction READ ONLY.
  if (sqlstate === '25006') return { status: 403, code: 'account_read_only' };
  // insufficient_privilege: a grant or a row-level policy said no.
  if (sqlstate === '42501') return { status: 403, code: 'forbidden_role' };
  // Bad text for a type (e.g. not a uuid) that passed the input schema.
  if (sqlstate === '22P02') return { status: 400, code: 'invalid_input' };
  // numeric_value_out_of_range: a number too big for its column that passed the input schema.
  if (sqlstate === '22003') return { status: 400, code: 'invalid_input' };
  // Gemini H11: deadlock_detected / serialization_failure: the transaction was rolled back, nothing
  // written; the client may send the same request again (409 busy).
  if (sqlstate === '40P01' || sqlstate === '40001') return { status: 409, code: 'busy' };
  // query_canceled: the 15 s statement_timeout of runOp (or a cancel) -> 503 busy, also safe to retry.
  if (sqlstate === '57014') return { status: 503, code: 'busy' };
  return null;
}
