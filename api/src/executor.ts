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
// The entry sequence (session -> shop refusal -> PIN -> role + context -> plan gate -> pack gate) is
// written ONCE, in enterAsCaller(); runOp and runBatch (the import engine, plan 2026-11-19 D4) both use
// it, and every step of a batch passes the same per-op checks (checkCaller, plan / pack gates) as a
// single runOp would. Do not copy any of it.
import type { DbConn, DbPool } from './db.js';
import {
  CHECK_BY_ID_OPS,
  CONSTRUCTION_PACK_CHECK_SUBJECTS,
  isConstructionPackCall,
  isPlanReadOp,
  MARCHES_CHECK_SUBJECTS,
  PLAN_BLOCKED_ALLOW,
  planReadOnlyWriteAllowed,
  planTierAllows,
  requiredPlanForOp,
  type ApiErrorCode,
  type PlanTierValue,
} from '@erp/contract';
import { bankAccountsAdd, bankAccountsDeactivate, bankAccountsEdit, bankAccountsSetDefault } from '@erp/contract';
import { ApiError, mapDbError } from './errors.js';
import type { MasterKey } from './files/crypto.js';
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

const ONLINE_ONLY_BANK_WRITES = new Set([
  bankAccountsAdd.name, bankAccountsEdit.name, bankAccountsDeactivate.name, bankAccountsSetDefault.name,
]);

export interface ExecDeps {
  pool: DbPool;
  sessions: SessionResolver;
  now: () => Date;
  filesMasterKey?: MasterKey | null;
}

/**
 * One transaction on one connection; rolls back on any error and never leaks the role. `commit: false`
 * ends a successful run with ROLLBACK too (the import's dry run: the same work, nothing kept).
 */
export async function inTransaction<T>(pool: DbPool, fn: (conn: DbConn) => Promise<T>, opts: { commit?: boolean } = {}): Promise<T> {
  const conn = await pool.connect();
  let broken = false;
  try {
    await conn.query('BEGIN');
    try {
      await conn.query(`SET LOCAL statement_timeout = '15s'`);
      const out = await fn(conn);
      await conn.query(opts.commit === false ? 'ROLLBACK' : 'COMMIT');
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
  /**
   * The company's plan must be 'full': read-only -> 403 account_read_only, blocked -> 403
   * account_blocked, before anything runs (imports: refused at upload, plan D3).
   */
  requireFullPlan?: boolean;
}

/**
 * The plan gate, inside the request's transaction, after setUserContext. Returns the access it
 * applied. Exported for the tests.
 */
export async function applyPlanGate(conn: DbConn, opName: string, opts: RunOpOptions = {}, input: unknown = undefined): Promise<PlanAccess> {
  const r = await conn.query<{ access: string }>('SELECT access FROM app.plan_status()');
  const access = r[0]?.access;
  if (access === 'full') return 'full';
  if (opts.requireFullPlan) throw new ApiError(403, access === 'read_only' ? 'account_read_only' : 'account_blocked');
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

/**
 * The pricing plan module gate (0420; reads kept by the 2026-11-21 decision), after the pack gate. An
 * op whose module needs 'pro' or 'marches' (contract/src/ops/plan.ts), or a Checker call on a Marchés
 * subject, while the company's plan_tier is lower:
 * - a write -> 403 plan_module_locked, before its SQL runs;
 * - a read (list / get / pdf / export: isPlanReadOp) -> runs, in a READ ONLY transaction (a read that
 *   writes all the same -> 25006 -> 403 plan_module_locked, see runOp). Not in a batch (one transaction
 *   for many steps: the read rule alone decides there) nor for the PDF route's own file registration.
 * Returns 'read' when it let a locked read through, else null. Atelier ops: no query.
 */
export async function applyPlanModuleGate(
  conn: DbConn,
  opName: string,
  input: unknown = undefined,
  opts: RunOpOptions & { inBatch?: boolean } = {},
): Promise<'read' | null> {
  const byCheck = CHECK_BY_ID_OPS.includes(opName);
  const needed = requiredPlanForOp(opName, input);
  if (!byCheck && !needed) return null;
  const r = await conn.query<{ tier: string }>('SELECT app.company_plan_tier() AS tier');
  const actual = (r[0]?.tier ?? 'pro') as PlanTierValue;
  if (needed) {
    if (planTierAllows(actual, needed)) return null;
  } else {
    if (planTierAllows(actual, 'marches')) return null;
    const id = (input as { checkId?: unknown } | null)?.checkId;
    if (typeof id !== 'string') return null;
    const s = await conn.query<{ subject_type: string }>('SELECT c.subject_type FROM public.text_checks c WHERE c.id = $1', [id]);
    if (!s[0] || !MARCHES_CHECK_SUBJECTS.includes(s[0].subject_type)) return null;
  }
  if (!isPlanReadOp(opName)) throw new ApiError(403, 'plan_module_locked');
  if (!opts.inBatch && !opts.allowWriteWhenReadOnly) await conn.query('SET TRANSACTION READ ONLY');
  return 'read';
}

/** What the entry gates need to know of an op: a registry entry's OpDef, or a batch's own name. */
export interface GateOp {
  readonly name: string;
  readonly stepUp: boolean;
  readonly shop: boolean;
}

/**
 * The caller checks that need no query: a shared shop phone runs only the ops meant for it (0041
 * review; the database's draft-only role stays the second lock); a step-up op needs a PIN check in the
 * last 5 minutes. For runOp, runBatch's entry, and every step of a batch.
 */
export function checkCaller(session: Session, op: GateOp, now: Date): void {
  if (session.isShop && !op.shop) throw new ApiError(403, 'forbidden_role');
  if (op.stepUp && !stepUpFresh(session, now)) throw new ApiError(401, 'pin_required');
}

/**
 * THE entry sequence, inside the request's transaction: session (401 no_session) -> shop refusal and
 * PIN (checkCaller) -> SET LOCAL ROLE app_user + context -> plan gate -> pack gate -> plan module gate.
 * Returns the session and the plan access applied.
 */
export async function enterAsCaller(
  conn: DbConn,
  deps: ExecDeps,
  token: string,
  op: GateOp,
  input: unknown,
  opts: RunOpOptions = {},
  batch = false,
): Promise<{ session: Session; access: PlanAccess; lockedRead: boolean }> {
  const session = await deps.sessions(conn, token);
  if (!session) throw new ApiError(401, 'no_session');
  checkCaller(session, op, deps.now());
  await setUserContext(conn, session);
  const access = await applyPlanGate(conn, op.name, opts, input);
  await applyPackGate(conn, op.name, input);
  const lockedRead = (await applyPlanModuleGate(conn, op.name, input, { ...opts, inBatch: batch })) === 'read';
  return { session, access, lockedRead };
}

/** An entry's rows -> its contract output (map, then the output schema; a mismatch is a bug). */
function outputOf(entry: RegistryEntry, rows: Record<string, unknown>[]): unknown {
  const mapped = entry.map ? entry.map(rows) : rows;
  const out = entry.op.output.safeParse(mapped);
  if (!out.success) throw new Error(`output_mismatch:${entry.op.name}`);
  return out.data;
}

/** Resolve server-only parameters after the caller gates, inside the same transaction. */
async function opStatement(deps: ExecDeps, conn: DbConn, session: Session, entry: RegistryEntry, input: unknown) {
  const args = entry.prepare
    ? await entry.prepare(input as never, { conn, companyId: session.companyId, filesMasterKey: deps.filesMasterKey ?? null })
    : entry.params(input as never);
  return conn.query<Record<string, unknown>>(entry.sql, args);
}

/** Runs a registry entry for a bearer token. `input` is already validated by the entry's schema. */
export async function runOp(deps: ExecDeps, entry: RegistryEntry, token: string, input: unknown, opts: RunOpOptions = {}): Promise<unknown> {
  const rows = await inTransaction(deps.pool, async (conn) => {
    const { session, access, lockedRead } = await enterAsCaller(conn, deps, token, entry.op, input, opts);
    try {
      return await opStatement(deps, conn, session, entry, input);
    } catch (err) {
      // A locked module's read that tried to write (the read list is wrong for it): the plan refuses
      // it, not the trial (the company's own plan is full).
      if (lockedRead && access === 'full' && (err as { code?: unknown } | null)?.code === '25006') throw new ApiError(403, 'plan_module_locked');
      throw err;
    }
  });
  return outputOf(entry, rows);
}

/** One line's outcome inside a batch: its value, or the code the screen would have shown (or an UndoLine code). */
export type Attempt<T> = { ok: true; value: T } | { ok: false; status: number; code: ApiErrorCode | string; sqlstate?: string };

/**
 * Thrown inside tx.attempt to undo the line on purpose (its replay key was already taken by another
 * import): the savepoint is rolled back and the attempt answers { ok: false, status: 409, code }.
 */
export class UndoLine extends Error {
  constructor(readonly code: string) {
    super(code);
    this.name = 'UndoLine';
  }
}

/** The batch's transaction, as the caller. */
export interface BatchTx {
  readonly session: Session;
  /**
   * Runs one registry entry (public or internal) in this transaction exactly as runOp would: the input
   * validated by THAT op's own schema (400 invalid_input), the same caller checks (shop, PIN), the plan
   * gate (when the plan is not full) and the pack gate for THAT op name, its own fixed SQL, its own
   * output check.
   */
  run(entry: RegistryEntry, input: unknown): Promise<unknown>;
  /**
   * Runs `work` inside a SAVEPOINT: on an error the savepoint is rolled back (this line's writes are
   * undone, its neighbours' kept) and the error mapped by mapDbError to the same { status, code } the
   * screen would get. An unnamed SQLSTATE of class 22 / 23 -> invalid_value (+ sqlstate). pin_required is
   * re-thrown (the whole request answers 401). Any other error mapDbError does not know is a bug:
   * re-thrown, the whole batch rolls back.
   */
  attempt<T>(work: () => Promise<T>): Promise<Attempt<T>>;
}

export interface BatchOptions extends RunOpOptions {
  /** false = dry run: the same steps, the transaction ends with ROLLBACK. */
  commit: boolean;
  /**
   * The entries tx.run may run in this batch (the engine's own bookkeeping ops and the public ops its
   * targets name). Anything else is a bug: refused before its SQL (500), the batch rolls back.
   */
  allowEntry: (entry: RegistryEntry) => boolean;
}

/**
 * Runs `fn` in ONE transaction entered as the caller (enterAsCaller with the batch's own name, e.g.
 * imports.run, and its input, e.g. { target }: shop / PIN / plan / pack decided on that). The import
 * engine (api/src/imports/engine.ts) drives it: its chunk ops, each line's steps inside tx.attempt, each
 * step through tx.run. Returns what `fn` returns, committed or rolled back per `opts.commit`.
 */
export async function runBatch<T>(
  deps: ExecDeps,
  token: string,
  batch: GateOp,
  batchInput: unknown,
  fn: (tx: BatchTx) => Promise<T>,
  opts: BatchOptions,
): Promise<T> {
  return inTransaction(
    deps.pool,
    async (conn) => {
      const { session, access } = await enterAsCaller(conn, deps, token, batch, batchInput, opts, true);
      let savepoints = 0;
      const tx: BatchTx = {
        session,
        async run(entry, input) {
          if (!opts.allowEntry(entry)) throw new Error(`batch_entry_refused:${entry.op.name}`);
          if (ONLINE_ONLY_BANK_WRITES.has(entry.op.name)) throw new ApiError(409, 'bank_write_online_only');
          const parsed = entry.op.input.safeParse(input);
          if (!parsed.success) throw new ApiError(400, 'invalid_input');
          checkCaller(session, entry.op, deps.now());
          // A full plan stays full for this transaction; otherwise the step's own name decides (a
          // read-only plan already made the whole transaction READ ONLY at entry).
          if (access !== 'full') await applyPlanGate(conn, entry.op.name, opts, parsed.data);
          await applyPackGate(conn, entry.op.name, parsed.data);
          await applyPlanModuleGate(conn, entry.op.name, parsed.data, { ...opts, inBatch: true });
          const rows = await opStatement(deps, conn, session, entry, parsed.data);
          return outputOf(entry, rows);
        },
        async attempt(work) {
          // a fixed name from a counter: never client text
          const name = `line_${++savepoints}`;
          await conn.query(`SAVEPOINT ${name}`);
          try {
            const value = await work();
            await conn.query(`RELEASE SAVEPOINT ${name}`);
            return { ok: true, value };
          } catch (err) {
            await conn.query(`ROLLBACK TO SAVEPOINT ${name}`);
            await conn.query(`RELEASE SAVEPOINT ${name}`);
            if (err instanceof UndoLine) return { ok: false, status: 409, code: err.code };
            // A PIN that expired mid-batch is the request's answer (401), never one line's.
            if (err instanceof ApiError && err.code === 'pin_required') throw err;
            const mapped = mapDbError(err);
            if (mapped) return { ok: false, status: mapped.status, code: mapped.code };
            // A data exception (class 22) or an integrity violation (class 23) the error table does not
            // name is this line's bad value, not a broken batch: invalid_value, with the SQLSTATE for the
            // log (never the message: it may quote the value).
            const sqlstate = typeof (err as { code?: unknown }).code === 'string' ? (err as { code: string }).code : '';
            if (/^2[23][0-9A-Z]{3}$/.test(sqlstate)) return { ok: false, status: 400, code: 'invalid_value', sqlstate };
            throw err;
          }
        },
      };
      return fn(tx);
    },
    { commit: opts.commit },
  );
}
