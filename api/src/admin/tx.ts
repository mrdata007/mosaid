// The admin program's trust boundary: one transaction, SET LOCAL ROLE app_staff, then staff.*
// functions only (app_staff holds no table privilege; each function checks the session itself).
// Database codes become { status, code } here; anything else is a 500 with no message.
import type { AdminCode } from '@erp/contract';
import type { DbConn, DbPool } from '../db.js';
import { inTransaction } from '../executor.js';

export class AdminError extends Error {
  constructor(
    readonly status: number,
    readonly code: AdminCode,
  ) {
    super(code);
  }
}

/** Codes raised by the staff.* functions (0205) and their HTTP status. */
const STAFF_DB_CODES: Readonly<Record<string, { status: number; code: AdminCode }>> = Object.freeze({
  no_session: { status: 401, code: 'no_session' },
  password_change_required: { status: 403, code: 'password_change_required' },
  forbidden_role: { status: 403, code: 'forbidden_role' },
  step_up_required: { status: 403, code: 'step_up_required' },
  invalid_input: { status: 400, code: 'invalid_input' },
  invalid_event: { status: 400, code: 'invalid_event' },
  not_found: { status: 404, code: 'not_found' },
});

/** Maps an error thrown by a query or a route. null = unknown (500 internal). */
export function mapStaffError(err: unknown): { status: number; code: AdminCode } | null {
  if (err instanceof AdminError) return { status: err.status, code: err.code };
  const e = err as { code?: unknown; message?: unknown };
  const sqlstate = typeof e.code === 'string' ? e.code : '';
  const message = typeof e.message === 'string' ? e.message : '';
  if (sqlstate === 'P0001' && Object.prototype.hasOwnProperty.call(STAFF_DB_CODES, message)) return STAFF_DB_CODES[message] ?? null;
  if (sqlstate === '22P02' || sqlstate === '22003' || sqlstate === '22007' || sqlstate === '22008') return { status: 400, code: 'invalid_input' };
  // Two transactions on the same rows (a login racing a step-up): retried once by staffTx; a second
  // conflict answers a clean, retryable 503 (QA STOP 1 leftover), never a 500.
  if (RETRYABLE.has(sqlstate)) return { status: 503, code: 'busy' };
  return null;
}

/** Deadlock detected, serialization failure: the transaction did nothing and can run again. */
const RETRYABLE = new Set(['40P01', '40001']);
const isRetryable = (err: unknown): boolean => {
  const c = (err as { code?: unknown }).code;
  return typeof c === 'string' && RETRYABLE.has(c);
};

/**
 * One transaction as app_staff. A deadlock / serialization failure rolled the whole transaction back,
 * so it runs once more (fn only sends queries); a second one is thrown (mapped to 503 busy).
 */
export async function staffTx<T>(pool: DbPool, fn: (conn: DbConn) => Promise<T>): Promise<T> {
  const once = () =>
    inTransaction(pool, async (conn) => {
      await conn.query('SET LOCAL ROLE app_staff');
      return fn(conn);
    });
  try {
    return await once();
  } catch (err) {
    if (!isRetryable(err)) throw err;
    return once();
  }
}

const RECORDED = new Set(['forbidden_role', 'step_up_required']);

/**
 * staffTx for a call made with a session. A refusal by the database (wrong role, no step-up) rolls
 * its transaction back; it is then recorded in a second one (staff.note_refused -> auth_events
 * 'refused') and the refusal is thrown on.
 */
export async function staffCall<T>(pool: DbPool, tokenHash: string, fn: (conn: DbConn) => Promise<T>): Promise<T> {
  try {
    return await staffTx(pool, fn);
  } catch (err) {
    const m = mapStaffError(err);
    if (m && RECORDED.has(m.code)) {
      try {
        await staffTx(pool, (c) => c.query('SELECT staff.note_refused($1, $2)', [tokenHash, m.code]));
      } catch {
        // the refusal itself is what the caller gets; a failed note changes nothing
      }
    }
    throw err;
  }
}
