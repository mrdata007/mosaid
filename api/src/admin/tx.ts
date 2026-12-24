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

/** Codes raised by the staff.* functions (0205-0209) and their HTTP status. */
const STAFF_DB_CODES: Readonly<Record<string, { status: number; code: AdminCode }>> = Object.freeze({
  no_session: { status: 401, code: 'no_session' },
  password_change_required: { status: 403, code: 'password_change_required' },
  forbidden_role: { status: 403, code: 'forbidden_role' },
  invalid_input: { status: 400, code: 'invalid_input' },
  invalid_event: { status: 400, code: 'invalid_event' },
  not_found: { status: 404, code: 'not_found' },
  // 0209 (create a company / an access sheet): the credential plan's codes, kept as they are
  invalid_phone: { status: 400, code: 'invalid_phone' },
  same_phone: { status: 400, code: 'same_phone' },
  phone_taken: { status: 409, code: 'phone_taken' },
  phone_missing: { status: 409, code: 'phone_missing' },
  already_converted: { status: 409, code: 'already_converted' },
  // 1380: the activation link
  already_activated: { status: 409, code: 'already_activated' },
  resend_limit: { status: 429, code: 'resend_limit' },
  owner_link_refused: { status: 409, code: 'owner_link_refused' },
  // 1360: a known ICE / e-mail and the written reason does not say so
  reason_must_mention: { status: 400, code: 'reason_must_mention' },
  // 1391 (paid subscriptions): the amount is not the TTC amount of the chosen plan, nothing chosen yet, a suspended company,
  // the same payment typed twice
  amount_mismatch: { status: 409, code: 'amount_mismatch' },
  no_plan_choice: { status: 409, code: 'no_plan_choice' },
  company_locked: { status: 409, code: 'company_locked' },
  duplicate_payment: { status: 409, code: 'duplicate_payment' },
  // 1392: RISMA's RC / ICE / IF are not set; a test copy cannot take a payment
  seller_identity_incomplete: { status: 409, code: 'seller_identity_incomplete' },
  test_company: { status: 409, code: 'test_company' },
  // 1393: the paid-until correction needs a first payment
  no_payment_yet: { status: 409, code: 'no_payment_yet' },
  // 1518 review B: a legacy monthly choice cannot take a new payment; record a quarterly or yearly choice first
  monthly_closed: { status: 409, code: 'monthly_closed' },
  // QA STOP 5 S5-2: a person who belongs to another company too (0193 app._refuse_other_company)
  other_company: { status: 409, code: 'other_company' },
  // 1480: a sign-up already decided, or whose ICE / e-mail / phone is already on an account
  invalid_state: { status: 409, code: 'invalid_state' },
  already_exists: { status: 409, code: 'already_exists' },
  // 1612: more than 24 h since the contact's last WhatsApp message
  window_closed: { status: 409, code: 'window_closed' },
});

/**
 * A value Postgres refuses as such: bad text form (22P02), out of range (22003), bad date / time
 * (22007, 22008), and a byte it cannot store — a NUL (U+0000) in a text (22021) or a character the
 * encoding lacks (22P05). Staff input, so 400 invalid_input, never a 500 (QA STOP 2 F1).
 */
const BAD_VALUE = new Set(['22P02', '22003', '22007', '22008', '22021', '22P05']);

/** Maps an error thrown by a query or a route. null = unknown (500 internal). */
export function mapStaffError(err: unknown): { status: number; code: AdminCode } | null {
  if (err instanceof AdminError) return { status: err.status, code: err.code };
  const e = err as { code?: unknown; message?: unknown };
  const sqlstate = typeof e.code === 'string' ? e.code : '';
  const message = typeof e.message === 'string' ? e.message : '';
  if (sqlstate === 'P0001' && Object.prototype.hasOwnProperty.call(STAFF_DB_CODES, message)) return STAFF_DB_CODES[message] ?? null;
  if (BAD_VALUE.has(sqlstate)) return { status: 400, code: 'invalid_input' };
  // Two transactions on the same rows (two logins of the same staff member at once): retried once by staffTx; a second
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

const RECORDED = new Set(['forbidden_role']);

/**
 * staffTx for a call made with a session. A refusal by the database (wrong role) rolls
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
