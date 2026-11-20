// The trust boundary. A request names an operation; the executor runs that operation's fixed SQL in
// one transaction:
//   BEGIN -> (session check) -> SET LOCAL ROLE app_user -> set_config(app.user_id | app.company_id |
//   app.device_id, ..., true) -> plan gate (0060) -> pack gate (0175) -> the one statement -> COMMIT;  any error -> ROLLBACK.
// Plan gate: app.plan_status().access of the caller's company. 'blocked' -> only PLAN_BLOCKED_ALLOW
// runs (403 account_blocked); 'read_only' -> SET TRANSACTION READ ONLY before the statement, so
// PostgreSQL itself refuses any write (SQLSTATE 25006 -> 403 account_read_only): default-deny, no
// per-op read / write flag to keep right. 'full' -> as before.
// SET LOCAL and set_config(..., true) end with the transaction, so nothing reaches the next request
// on the same connection. No SQL text, table or column name ever comes from the client.
import type { DbConn, DbPool } from './db.js';
import { CHECK_BY_ID_OPS, CONSTRUCTION_PACK_CHECK_SUBJECTS, isConstructionPackCall, PLAN_BLOCKED_ALLOW, planReadOnlyWriteAllowed } from '@erp/contract';
import { ApiError } from './errors.js';
import type { RegistryEntry } from './op-registry.js';

export interface Session {
  userId: string;
  companyId: string;
  deviceId: string;
  /** Last PIN check of this session (login or step-up); null for shop phones. */
  pinVerifiedAt: Date | null;
  isShop: boolean;
}

/**
 * Checks a bearer token inside the request's transaction and returns its context, or null.
 * May switch role (SET LOCAL ROLE app_auth); the executor switches to app_user afterwards.
 */
export type SessionResolver = (conn: DbConn, token: string) => Promise<Session | null>;

/** A step-up op needs a PIN check this recent. */
export const STEP_UP_MS = 5 * 60 * 1000;

export interface ExecDeps {
  pool: DbPool;
  sessions: SessionResolver;
  now: () => Date;
}

/** One transaction on one connection; rolls back on any error and never leaks the role. */
export async function inTransaction<T>(pool: DbPool, fn: (conn: DbConn) => Promise<T>): Promise<T> {
  const conn = await pool.connect();
  let broken = false;
  try {
    await conn.query('BEGIN');
    try {
      await conn.query(`SET LOCAL statement_timeout = '15s'`);
      const out = await fn(conn);
      await conn.query('COMMIT');
      return out;
    } catch (err) {
      try {
        await conn.query('ROLLBACK');
      } catch {
        broken = true;
      }
      throw err;
    }
  } finally {
    conn.release(broken);
  }
}

export async function setUserContext(conn: DbConn, s: Session): Promise<void> {
  await conn.query('SET LOCAL ROLE app_user');
  await conn.query(
    `SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true), set_config('app.device_id', $3, true)`,
    [s.userId, s.companyId, s.deviceId],
  );
}

export function stepUpFresh(s: Session, now: Date): boolean {
  return s.pinVerifiedAt !== null && now.getTime() - s.pinVerifiedAt.getTime() <= STEP_UP_MS;
}

export type PlanAccess = 'full' | 'read_only' | 'blocked';

export interface RunOpOptions {
  /**
   * Lets this one call write while the company is read-only (never when blocked). Only for the
   * server's own PDF of a document the caller may read (pdf/routes.ts registers the rendered file):
   * an owner must always be able to print his invoices.
   */
  allowWriteWhenReadOnly?: boolean;
}

/**
 * The plan gate, inside the request's transaction, after setUserContext. Returns the access it
 * applied. Exported for the tests.
 */
export async function applyPlanGate(conn: DbConn, opName: string, opts: RunOpOptions = {}, input: unknown = undefined): Promise<PlanAccess> {
  const r = await conn.query<{ access: string }>('SELECT access FROM app.plan_status()');
  const access = r[0]?.access;
  if (access === 'full') return 'full';
  if (access === 'read_only') {
    // Writes stay possible only for PLAN_READ_ONLY_WRITE_ALLOW (devices.revoke; people.set_active
    // with active = false, checked on the validated input) and the PDF route's own file
    // registration; everything else runs in a READ ONLY transaction.
    if (!opts.allowWriteWhenReadOnly && !planReadOnlyWriteAllowed(opName, input)) await conn.query('SET TRANSACTION READ ONLY');
    return 'read_only';
  }
  // 'blocked', or anything unexpected: deny.
  if (!PLAN_BLOCKED_ALLOW.includes(opName)) throw new ApiError(403, 'account_blocked');
  // An allowed op on a blocked account still never writes.
  await conn.query('SET TRANSACTION READ ONLY');
  return 'blocked';
}

/**
 * The construction pack gate (0175), after the plan gate: an op of the pack, or a chatter call on a
 * tender / guarantee (contract/src/ops/pack.ts), while the company has the pack off -> 403 pack_off,
 * before its SQL runs. Other calls: no query. Exported for the tests.
 */
export async function applyPackGate(conn: DbConn, opName: string, input: unknown = undefined): Promise<void> {
  const byCheck = CHECK_BY_ID_OPS.includes(opName);
  if (!byCheck && !isConstructionPackCall(opName, input)) return;
  const r = await conn.query<{ pack_on: boolean }>('SELECT app.construction_pack_on() AS pack_on');
  if (r[0]?.pack_on === true) return;
  if (!byCheck) throw new ApiError(403, 'pack_off');
  // a Checker check on a pack subject (tender bid, guarantee, qualification): refused; other checks run.
  // text_checks is company-scoped by its policy; an unknown id finds nothing and goes on (the op answers).
  const id = (input as { checkId?: unknown } | null)?.checkId;
  if (typeof id !== 'string') return;
  const s = await conn.query<{ subject_type: string }>('SELECT c.subject_type FROM public.text_checks c WHERE c.id = $1', [id]);
  if (s[0] && CONSTRUCTION_PACK_CHECK_SUBJECTS.includes(s[0].subject_type)) throw new ApiError(403, 'pack_off');
}

/** Runs a registry entry for a bearer token. `input` is already validated by the entry's schema. */
export async function runOp(deps: ExecDeps, entry: RegistryEntry, token: string, input: unknown, opts: RunOpOptions = {}): Promise<unknown> {
  const rows = await inTransaction(deps.pool, async (conn) => {
    const session = await deps.sessions(conn, token);
    if (!session) throw new ApiError(401, 'no_session');
    // A shared shop phone runs only the ops meant for it (0041 review); the database's draft-only
    // role stays the second lock.
    if (session.isShop && !entry.op.shop) throw new ApiError(403, 'forbidden_role');
    if (entry.op.stepUp && !stepUpFresh(session, deps.now())) throw new ApiError(401, 'pin_required');
    await setUserContext(conn, session);
    await applyPlanGate(conn, entry.op.name, opts, input);
    await applyPackGate(conn, entry.op.name, input);
    return conn.query<Record<string, unknown>>(entry.sql, entry.params(input as never));
  });
  const mapped = entry.map ? entry.map(rows) : rows;
  const out = entry.op.output.safeParse(mapped);
  if (!out.success) throw new Error(`output_mismatch:${entry.op.name}`);
  return out.data;
}
