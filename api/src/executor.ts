// The trust boundary. A request names an operation; the executor runs that operation's fixed SQL in
// one transaction:
//   BEGIN -> (session check) -> SET LOCAL ROLE app_user -> set_config(app.user_id | app.company_id |
//   app.device_id, ..., true) -> the one statement -> COMMIT;  any error -> ROLLBACK.
// SET LOCAL and set_config(..., true) end with the transaction, so nothing reaches the next request
// on the same connection. No SQL text, table or column name ever comes from the client.
import type { DbConn, DbPool } from './db.js';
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

/** Runs a registry entry for a bearer token. `input` is already validated by the entry's schema. */
export async function runOp(deps: ExecDeps, entry: RegistryEntry, token: string, input: unknown): Promise<unknown> {
  const rows = await inTransaction(deps.pool, async (conn) => {
    const session = await deps.sessions(conn, token);
    if (!session) throw new ApiError(401, 'no_session');
    // A shared shop phone runs only the ops meant for it (0041 review); the database's draft-only
    // role stays the second lock.
    if (session.isShop && !entry.op.shop) throw new ApiError(403, 'forbidden_role');
    if (entry.op.stepUp && !stepUpFresh(session, deps.now())) throw new ApiError(401, 'pin_required');
    await setUserContext(conn, session);
    return conn.query<Record<string, unknown>>(entry.sql, entry.params(input as never));
  });
  const mapped = entry.map ? entry.map(rows) : rows;
  const out = entry.op.output.safeParse(mapped);
  if (!out.success) throw new Error(`output_mismatch:${entry.op.name}`);
  return out.data;
}
