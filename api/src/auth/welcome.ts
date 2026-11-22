import type { DbConn, DbPool } from '../db.js';
import { inTransaction } from '../executor.js';

export function wantsWelcome(query: unknown): boolean {
  return (query as { welcome?: unknown } | undefined)?.welcome === '1';
}

type WelcomeFunction = 'auth.web_session(text,text)' | 'auth.finish_login_with_welcome(text,boolean,text)';

// During a rolling upgrade, choose the available SQL entry point in the same round trip as
// setting the auth role. The welcome-aware functions isolate the optional read in PostgreSQL.
export function welcomeAuthTx<T>(
  pool: DbPool,
  entryPoint: WelcomeFunction | undefined,
  run: (conn: DbConn, welcomeAvailable: boolean) => Promise<T>,
): Promise<T> {
  return inTransaction(pool, async (conn) => {
    if (!entryPoint) {
      await conn.query('SET LOCAL ROLE app_auth');
      return run(conn, false);
    }
    const [capability] = await conn.query<{ available: boolean | null }>(
      `SELECT set_config('role', 'app_auth', true),
              has_function_privilege('app_auth', to_regprocedure($1), 'EXECUTE') AS available`,
      [entryPoint],
    );
    return run(conn, capability?.available === true);
  });
}
