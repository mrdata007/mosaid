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
import { isAiChannel } from './ai/channel.js';
import {
  CHECK_BY_ID_OPS,
  CONSTRUCTION_PACK_CHECK_SUBJECTS,
  isConstructionPackCall,
  isPayrollOp,
  isPlanReadOp,
  planNoReadWhenLocked,
  MARCHES_CHECK_SUBJECTS,
  PLAN_BLOCKED_ALLOW,
  planOnboardingWriteAllowed,
  planReadOnlyWriteAllowed,
  planTierAllows,
  requiredPlanForOp,
  type ApiErrorCode,
  type OpDef,
  type PlanTierValue,
} from '@erp/contract';
import { bankAccountsAdd, bankAccountsDeactivate, bankAccountsEdit, bankAccountsSetDefault } from '@erp/contract';
import { ApiError, mapDbError } from './errors.js';
import type { MasterKey } from './files/crypto.js';
import type { Guard, RegistryEntry } from './op-registry.js';

export interface Session {
  userId: string;
  companyId: string;
  deviceId: string;
  /** When the PIN was really typed in this session (login or step-up); null for shop phones. */
  pinVerifiedAt: Date | null;
  isShop: boolean;
  /** Set only by the verified customer-session resolver. Never serialized. */
  customerSessionHash?: string;
  /**
   * Last business step-up op that renewed the sliding window (0410 auth.sessions.step_up_renewed_at);
   * absent / null = never renewed. Never counts for ACCOUNT_STEP_UP_OPS.
   */
  stepUpRenewedAt?: Date | null;
  /**
   * Renews the PIN window (sliding, Ali 2026-11-21): called inside the request's transaction, before
   * SET LOCAL ROLE app_user, when a step-up op passes the PIN gate. Kept only if the op commits.
   * Only dbSessions sets it; MCP / voice / test resolvers leave it out (nothing to renew).
   */
  renewStepUp?: (conn: DbConn) => Promise<void>;
}

/**
 * Checks a bearer token inside the request's transaction and returns its context, or null.
 * May switch role (SET LOCAL ROLE app_auth); the executor switches to app_user afterwards.
 */
export type SessionResolver = (conn: DbConn, token: string) => Promise<Session | null>;

/**
 * A step-up op needs a PIN check this recent: 60 minutes, SLIDING (Ali 2026-11-21: "not on every
 * action, not too often"). Each step-up op that commits inside the window renews it
 * (auth.renew_step_up, 0410, which applies the same 60 minutes), so a person working steadily types the
 * PIN about once per working session. After 60 minutes without a protected op, after logout or on a
 * new device, the PIN is asked again. Shared shop / site phones never hold a PIN (null).
 */
export const STEP_UP_MS = 60 * 60 * 1000;

/**
 * Account security keeps a FRESH PIN (lead 2026-11-21): the PIN typed within the last 5 minutes,
 * never extended by the sliding window. For the routes that change login factors or the e-mail
 * (password change, /v1/auth/credentials, recovery e-mail start, account e-mail) and the ops below.
 */
export const ACCOUNT_STEP_UP_MS = 5 * 60 * 1000;

/**
 * Step-up ops that change a login factor, a recovery channel, an access grant, a person's or a role's
 * rights: ACCOUNT_STEP_UP_MS (fresh PIN, never renewed). Rare admin actions (lead ruling after the
 * independent PIN review, 2026-11-21), so a fresh PIN there respects Ali's "not annoying" rule.
 * FW1 (UX audit MOS-UX-003): company.set_invoicing_live too. Switching official invoicing on starts legal
 * numbering and locks the number format for good; it happens once per company, so the owner types the PIN
 * for it even inside the 60-minute business window (the audit saw it pass with no PIN at all).
 */
export const ACCOUNT_STEP_UP_OPS: ReadonlySet<string> = new Set([
  'people.reset_pin',
  'people.unlock',
  'people.unlock_now',
  'people.unlock_password',
  'people.set_face',
  'recovery.set_channel',
  'recovery.set_email',
  'enrolments.create',
  'connectors.approve',
  'company.set_ai_connectors',
  'company.set_ai_drafts',
  'people.issue_credentials',
  'people.create',
  'people.create_shop',
  'people.set_active',
  'people.set_role',
  'roles.create',
  'roles.set_permissions',
  'roles.set_active',
  'devices.revoke',
  'company.owner_transfer_request',
  'company.owner_transfer_confirm',
  'company.set_invoicing_live',
]);

const ONLINE_ONLY_BANK_WRITES = new Set([
  bankAccountsAdd.name, bankAccountsEdit.name, bankAccountsDeactivate.name, bankAccountsSetDefault.name,
]);

export interface ExecDeps {
  pool: DbPool;
  sessions: SessionResolver;
  now: () => Date;
  filesMasterKey?: MasterKey | null;
  /** Server-only provenance for a model-backed route, including tools using a personal login. */
  aiChannel?: boolean;
}

/**
 * One transaction on one connection; rolls back on any error and never leaks the role. `commit: false`
 * ends a successful run with ROLLBACK too (the import's dry run: the same work, nothing kept).
 */
export async function inTransaction<T>(
  pool: DbPool,
  fn: (conn: DbConn) => Promise<T>,
  opts: { commit?: boolean; aiChannel?: boolean; keepStatementTimeout?: boolean } = {},
): Promise<T> {
  const conn = await pool.connect();
  let broken = false;
  try {
    await conn.query('BEGIN');
    try {
      if (!opts.keepStatementTimeout) await conn.query(`SET LOCAL statement_timeout = '15s'`);
      if (opts.aiChannel || isAiChannel()) await conn.query("SET LOCAL app.ai_channel = '1'");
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

/** Background readers and connector bookkeeping use the same transaction-local marker as model tools. */
export function inAiTransaction<T>(pool: DbPool, fn: (conn: DbConn) => Promise<T>): Promise<T> {
  return inTransaction(pool, fn, { aiChannel: true });
}

/**
 * The caller's context for the database. app.pin_session_hash (PIN reduction 2026-12-04, 1320): the hash of the
 * caller's own session, read by the database PIN gates (app._pin_fresh: same company / user / device, not
 * revoked, PIN typed or renewed in the last 60 minutes). Bound for EVERY op, in the same statement (no extra round
 * trip), so a path that reaches a gated function through another op (bank_statements.confirm bounce, a cheque outcome)
 * is judged on the real session instead of always asking the PIN. A session without a hash (MCP, voice, a test's fake
 * resolver) binds '' and is never fresh: the gate fails closed.
 */
export async function setUserContext(conn: DbConn, s: Session): Promise<void> {
  await conn.query('SET LOCAL ROLE app_user');
  await conn.query(
    `SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true), set_config('app.device_id', $3, true), set_config('app.ledger_cli', 'off', true), set_config('app.pin_operator', 'off', true), set_config('app.pin_session_hash', $4, true)`,
    [s.userId, s.companyId, s.deviceId, s.customerSessionHash ?? ''],
  );
}

/** Business step-up: the PIN typed, or the window renewed by a business step-up op, within STEP_UP_MS. */
export function stepUpFresh(s: Session, now: Date): boolean {
  if (s.pinVerifiedAt === null) return false;
  const last = Math.max(s.pinVerifiedAt.getTime(), s.stepUpRenewedAt?.getTime() ?? 0);
  return now.getTime() - last <= STEP_UP_MS;
}

/** Account-security step-up: the PIN itself typed within ACCOUNT_STEP_UP_MS (renewals never count). */
export function accountStepUpFresh(s: Session, now: Date): boolean {
  return s.pinVerifiedAt !== null && now.getTime() - s.pinVerifiedAt.getTime() <= ACCOUNT_STEP_UP_MS;
}

export type PlanAccess = 'full' | 'read_only' | 'blocked';

export interface RunOpOptions {
  /** A preparatory read can require a PIN while leaving renewal to the write that finishes the action. */
  renewStepUp?: boolean;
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
    // Only the validated write exceptions and the PDF route's own file registration can write.
    if (!opts.allowWriteWhenReadOnly && !planReadOnlyWriteAllowed(opName, input)) await conn.query('SET TRANSACTION READ ONLY');
    return 'read_only';
  }
  // 'blocked', or anything unexpected: deny.
  if (!PLAN_BLOCKED_ALLOW.includes(opName)) throw new ApiError(403, 'account_blocked');
  // The onboarding exceptions have dedicated flag/claim SQL and are refused inside batches.
  if (access !== 'blocked' || !planOnboardingWriteAllowed(opName)) await conn.query('SET TRANSACTION READ ONLY');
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
 * - an explicitly registered read -> the caller runs its statement in READ ONLY mode.
 * Returns 'read' when it permits a locked read, else null. Atelier ops require no tier query.
 */
export async function applyPlanModuleGate(
  conn: DbConn,
  opName: string,
  input: unknown = undefined,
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
  // 2026-12-18: the cash forecast gets no read on a lower plan (contract plan.ts PLAN_NO_READ_WHEN_LOCKED_OPS).
  if (!isPlanReadOp(opName) || planNoReadWhenLocked(opName)) throw new ApiError(403, 'plan_module_locked');
  return 'read';
}

/** What the entry gates need to know of an op: a registry entry's OpDef, or a batch's own name. */
export interface GateOp {
  readonly name: string;
  readonly stepUp: boolean;
  /** Decided by the database function (1320); the executor neither checks nor renews the PIN for it. */
  readonly pinGate?: OpDef['pinGate'];
  readonly shop: boolean;
}

/**
 * The caller checks that need no query: a shared shop phone runs only the ops meant for it (0041
 * review; the database's draft-only role stays the second lock); a step-up op needs a PIN check in the
 * last STEP_UP_MS (60 minutes, sliding: enterAsCaller renews it), or for ACCOUNT_STEP_UP_OPS the PIN
 * itself typed in the last ACCOUNT_STEP_UP_MS (5 minutes). For runOp, runBatch's entry, and every step of a batch.
 */
export function checkCaller(session: Session, op: GateOp, now: Date): void {
  if (op.name === 'onboarding.welcome_once' && !session.customerSessionHash) throw new ApiError(403, 'forbidden_role');
  if (session.isShop && !op.shop) throw new ApiError(403, 'forbidden_role');
  if (op.stepUp && !(ACCOUNT_STEP_UP_OPS.has(op.name) ? accountStepUpFresh(session, now) : stepUpFresh(session, now))) {
    throw new ApiError(401, 'pin_required');
  }
}

/** Checks the registry entry's declared permission guard in the caller's app_user context. */
export async function checkGuard(conn: DbConn, guard: Guard): Promise<boolean> {
  if (guard === 'member' || guard === 'member_no_shop') return true;
  if (guard === 'owner') {
    const r = await conn.query<{ ok: boolean }>('SELECT app.is_owner() AS ok');
    return r[0]?.ok === true;
  }
  if (guard === 'users_admin') {
    const r = await conn.query<{ ok: boolean }>(`SELECT app.is_owner() OR app.has_permission('users.manage') AS ok`);
    return r[0]?.ok === true;
  }
  if ('permission' in guard) {
    const r = await conn.query<{ ok: boolean }>('SELECT app.has_permission($1) AS ok', [guard.permission]);
    return r[0]?.ok === true;
  }
  if ('allOf' in guard) {
    const r = await conn.query<{ ok: boolean }>('SELECT NOT EXISTS (SELECT 1 FROM unnest($1::text[]) p WHERE NOT app.has_permission(p)) AS ok', [
      [...guard.allOf],
    ]);
    return r[0]?.ok === true;
  }
  const r = await conn.query<{ ok: boolean }>('SELECT EXISTS (SELECT 1 FROM unnest($1::text[]) p WHERE app.has_permission(p)) AS ok', [
    [...guard.anyOf],
  ]);
  return r[0]?.ok === true;
}

/**
 * Pre-validation access check (Block B2): called when an op request fails input schema validation
 * so an unauthenticated caller gets 401 no_session and a caller lacking the op's guard gets
 * 403 forbidden_role instead of 400 invalid_input. Runs read-only and never leaks schema details.
 */
export async function verifyOpAccess(deps: ExecDeps, entry: RegistryEntry, token: string): Promise<void> {
  await inTransaction(deps.pool, async (conn) => {
    await conn.query('SET TRANSACTION READ ONLY');
    const session = await deps.sessions(conn, token);
    if (!session) throw new ApiError(401, 'no_session');
    if (entry.op.name === 'onboarding.welcome_once' && !session.customerSessionHash) throw new ApiError(403, 'forbidden_role');
    if (session.isShop && !entry.op.shop) throw new ApiError(403, 'forbidden_role');
    await setUserContext(conn, session);
    if (isPayrollOp(entry.op.name)) await conn.query('SELECT app.require_payroll_enabled()');
    if (!(await checkGuard(conn, entry.guard))) throw new ApiError(403, 'forbidden_role');
  }, { aiChannel: deps.aiChannel });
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
  if (batch && planOnboardingWriteAllowed(op.name)) throw new ApiError(403, 'forbidden_role');
  const payroll = isPayrollOp(op.name);
  const now = deps.now();
  if (!payroll) checkCaller(session, op, now);
  // Sliding PIN window: still under the resolver's role (app_auth); rolled back with a failed op.
  // Accepted (PIN review 2026-11-21): a step-up op that SUCCEEDS renews the window even when it changed
  // nothing (a replay of the same clientEventId, a value set to what it already was).
  // Payroll checks the PIN after its privacy wall, so renewal here requires a still-fresh business PIN.
  if (opts.renewStepUp !== false && op.stepUp && !ACCOUNT_STEP_UP_OPS.has(op.name) && session.renewStepUp && stepUpFresh(session, now)) {
    await session.renewStepUp(conn);
  }
  await setUserContext(conn, session);
  if (payroll) {
    // An inactive module or AI channel is refused even when the caller's PIN has expired.
    await conn.query('SELECT app.require_payroll_enabled()');
    checkCaller(session, op, now);
  }
  if (['issued.cancel', 'issued.print_live', 'issued.print_answer', 'issued.give', 'issued.outcome'].includes(op.name)) {
    await conn.query("SELECT set_config('app.cheque_session_hash', $1, true)", [session.customerSessionHash ?? '']);
  }
  if (op.name === 'payroll._transfer_batch_record') {
    await conn.query("SELECT set_config('app.payroll_transfer_session_hash', $1, true)", [session.customerSessionHash ?? '']);
  }
  const access = await applyPlanGate(conn, op.name, opts, input);
  await applyPackGate(conn, op.name, input);
  const lockedRead = (await applyPlanModuleGate(conn, op.name, input)) === 'read';
  // Block B6: approving company_legal through checks.decide also enforces a fresh PIN so it cannot bypass checks.decide_company_legal.
  if (op.name === 'checks.decide' && (input as { approve?: unknown } | null)?.approve === true) {
    const id = (input as { checkId?: unknown } | null)?.checkId;
    if (typeof id === 'string') {
      const s = await conn.query<{ subject_type: string }>('SELECT c.subject_type FROM public.text_checks c WHERE c.id = $1', [id]);
      if (s[0]?.subject_type === 'company_legal' && !stepUpFresh(session, deps.now())) {
        throw new ApiError(401, 'pin_required');
      }
    }
  }
  // 1130: accepting the 'ai_data' text opens the company's AI / voice wall (data leaves Morocco): the owner's PIN in
  // the last hour (the usual sliding step-up). The other documents need none.
  if (op.name === 'terms.accept' && (input as { kind?: unknown } | null)?.kind === 'ai_data' && !stepUpFresh(session, deps.now())) {
    throw new ApiError(401, 'pin_required');
  }
  if (lockedRead && !opts.allowWriteWhenReadOnly) await conn.query('SET TRANSACTION READ ONLY');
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
    ? await entry.prepare(input as never, {
      conn,
      companyId: session.companyId,
      filesMasterKey: deps.filesMasterKey ?? null,
      customerSessionHash: session.customerSessionHash ?? null,
    })
    : entry.params(input as never);
  return conn.query<Record<string, unknown>>(entry.sql, args);
}

/** A read-only violation in a locked module uses the trial error only if the trial itself restricts access. */
async function runStatement<T>(work: () => Promise<T>, access: PlanAccess, lockedRead: boolean): Promise<T> {
  try {
    return await work();
  } catch (err) {
    if (lockedRead && access === 'full' && (err as { code?: unknown } | null)?.code === '25006') {
      throw new ApiError(403, 'plan_module_locked');
    }
    throw err;
  }
}

/** Runs a registry entry for a bearer token. `input` is already validated by the entry's schema. */
export async function runOp(deps: ExecDeps, entry: RegistryEntry, token: string, input: unknown, opts: RunOpOptions = {}): Promise<unknown> {
  let rows: Record<string, unknown>[];
  try {
    rows = await inTransaction(deps.pool, async (conn) => {
      const { session, access, lockedRead } = await enterAsCaller(conn, deps, token, entry.op, input, opts);
      return runStatement(() => opStatement(deps, conn, session, entry, input), access, lockedRead);
    }, { aiChannel: deps.aiChannel });
  } catch (err) {
    // query_canceled by the 15 s cut: the activation of a big company (or its dry run) is meant for the server's
    // command line, which has no time limit (api/src/cli/ledger-activate.ts). Nothing was recorded.
    if ((err as { code?: unknown } | null)?.code === '57014' && LEDGER_LONG_OPS.includes(entry.op.name)) throw new ApiError(409, 'ledger_cli_required');
    throw err;
  }
  return outputOf(entry, rows);
}

/** Ops that can legitimately outlast the API's statement timeout: the cut answers ledger_cli_required instead of a bare error. */
export const LEDGER_LONG_OPS: readonly string[] = ['ledger.activate', 'ledger.activate_check'];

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

/**
 * L4 exports (docs/specs/2026-11-25/L4-exports.md, lead change 3): the export route reads a list in
 * pages of EXPORT_PAGE_LIMIT rows instead of the public LIST_MAX (80), so 20,000 rows are 20 reads,
 * not 250. Only inside the batch named EXPORT_BATCH and only for these paged ListQuery ops (the ones
 * api/src/export/lists defines columns for; a test keeps the two lists equal). The public input is
 * validated as sent (limit <= 80) and every gate runs on it; the trusted limit replaces it just before
 * the op's own SQL, in the same transaction. Never reachable from /v1/op.
 */
export const EXPORT_BATCH = 'export.read';
export const EXPORT_PAGE_LIMIT = 1000;
export const EXPORT_PAGED_OPS: ReadonlySet<string> = new Set([
  'customers.list', 'quotes.list', 'orders.list', 'deliveries.list', 'invoices.list', 'delivery_returns.list',
  'opportunities.list', 'suppliers.list', 'purchase_orders.list', 'receipts.list', 'payments.list', 'bills.list',
  'supplier_payments.list', 'stock.on_hand', 'stock.items', 'stock.moves', 'transfers.list', 'batches.list',
  'runs.list', 'projects.list', 'tasks.list', 'timesheets.list', 'chantiers.list', 'site_requests.list',
  'tenders.list', 'guarantees.list', 'contracts.list', 'decomptes.list', 'tender_notices.list',
  'marches_reco.history_list', 'drive_documents.list', 'activities.mine',
  'stock_counts.list', 'stock_lots.list', 'supplier_returns.list',
  'company.cost_basis_switch_lines',
]);

/** tx.run options. */
export interface BatchRunOptions {
  /** Read one page of EXPORT_PAGE_LIMIT rows (EXPORT_BATCH + EXPORT_PAGED_OPS only; anything else is a bug: 500). */
  exportPage?: boolean;
}

/** The batch's transaction, as the caller. */
export interface BatchTx {
  readonly session: Session;
  /**
   * Runs one registry entry (public or internal) in this transaction exactly as runOp would: the input
   * validated by THAT op's own schema (400 invalid_input), the same caller checks (shop, PIN), the plan
   * gate (when the plan is not full) and the pack gate for THAT op name, its own fixed SQL, its own
   * output check. `exportPage`: see EXPORT_PAGE_LIMIT.
   */
  run(entry: RegistryEntry, input: unknown, options?: BatchRunOptions): Promise<unknown>;
  /**
   * Runs `work` inside a SAVEPOINT: on an error the savepoint is rolled back (this line's writes are
   * undone, its neighbours' kept) and the error mapped by mapDbError to the same { status, code } the
   * screen would get. An unnamed SQLSTATE of class 22 / 23 -> invalid_value (+ sqlstate). pin_required is
   * re-thrown (the whole request answers 401). Any other error mapDbError does not know is a bug:
   * re-thrown, the whole batch rolls back.
   */
  attempt<T>(work: () => Promise<T>): Promise<Attempt<T>>;
  /**
   * The company's plan tier, by the plan gate's own query (app.company_plan_tier). Mosaid IA (2026-12-18) leaves the
   * tools a lower plan may not even read out of a turn. Optional: only runBatch's own transaction has it.
   */
  planTier?(): Promise<PlanTierValue>;
}

export interface BatchOptions extends Pick<RunOpOptions, 'requireFullPlan'> {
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
      const planOptions = { requireFullPlan: opts.requireFullPlan };
      const { session, access, lockedRead } = await enterAsCaller(conn, deps, token, batch, batchInput, planOptions, true);
      let savepoints = 0;
      const tx: BatchTx = {
        session,
        async run(entry, input, runOptions = {}) {
          if (planOnboardingWriteAllowed(entry.op.name)) throw new ApiError(403, 'forbidden_role');
          if (!opts.allowEntry(entry)) throw new Error(`batch_entry_refused:${entry.op.name}`);
          if (ONLINE_ONLY_BANK_WRITES.has(entry.op.name)) throw new ApiError(409, 'bank_write_online_only');
          if (runOptions.exportPage && (batch.name !== EXPORT_BATCH || !EXPORT_PAGED_OPS.has(entry.op.name))) {
            throw new Error(`export_page_refused:${entry.op.name}`);
          }
          if (isPayrollOp(entry.op.name)) await conn.query('SELECT app.require_payroll_enabled()');
          const parsed = entry.op.input.safeParse(input);
          if (!parsed.success) throw new ApiError(400, 'invalid_input');
          checkCaller(session, entry.op, deps.now());
          // A full plan stays full for this transaction; otherwise the step's own name decides (a
          // read-only plan already made the whole transaction READ ONLY at entry).
          if (access !== 'full') await applyPlanGate(conn, entry.op.name, planOptions, parsed.data);
          await applyPackGate(conn, entry.op.name, parsed.data);
          const stepLockedRead = (await applyPlanModuleGate(conn, entry.op.name, parsed.data)) === 'read';
          // The trusted export page size, set after every check on the public input, right before the SQL.
          const data = runOptions.exportPage ? { ...(parsed.data as Record<string, unknown>), limit: EXPORT_PAGE_LIMIT } : parsed.data;
          const work = () => opStatement(deps, conn, session, entry, data);
          if (!stepLockedRead || lockedRead || access !== 'full') {
            return outputOf(entry, await runStatement(work, access, lockedRead || stepLockedRead));
          }
          // READ ONLY is scoped to this step. Rolling back to the savepoint restores transaction
          // mode and releases any locks the read acquired before neighbouring steps continue.
          const name = `plan_read_${++savepoints}`;
          await conn.query(`SAVEPOINT ${name}`);
          try {
            await conn.query('SET TRANSACTION READ ONLY');
            return outputOf(entry, await runStatement(work, access, true));
          } finally {
            await conn.query(`ROLLBACK TO SAVEPOINT ${name}`);
            await conn.query(`RELEASE SAVEPOINT ${name}`);
          }
        },
        async planTier() {
          const r = await conn.query<{ tier: string }>('SELECT app.company_plan_tier() AS tier');
          return (r[0]?.tier ?? 'pro') as PlanTierValue;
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
            // A PIN that expired mid-batch is the request's answer (401), never one line's: the executor's ApiError
            // or a database gate's pin_required (1320: the AMOUNT / ONCE / WHEN ops decide the PIN in their function).
            if (err instanceof ApiError && err.code === 'pin_required') throw err;
            const mapped = mapDbError(err);
            if (mapped?.code === 'pin_required') throw new ApiError(401, 'pin_required');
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
    { commit: opts.commit, aiChannel: deps.aiChannel },
  );
}
