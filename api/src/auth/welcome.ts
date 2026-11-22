import { WelcomeRole, type z } from '@erp/contract';
import type { DbConn } from '../db.js';

export function wantsWelcome(query: unknown): boolean {
  return (query as { welcome?: unknown } | undefined)?.welcome === '1';
}

// Reuse the authenticated connection. A missing function on an older schema or a SQL error
// rolls back only this optional lookup, after the core login/bootstrap work succeeds.
export async function pendingWelcomeRole(conn: DbConn, tokenHash: string): Promise<z.output<typeof WelcomeRole> | undefined> {
  await conn.query('SAVEPOINT welcome_hint');
  let role: unknown;
  try {
    // The reservation lock is NOWAIT. Bound lock waits on related metadata too.
    await conn.query("SET LOCAL lock_timeout = '1ms'");
    const rows = await conn.query<{ role: string | null }>('SELECT auth.pending_welcome_role($1) AS role', [tokenHash]);
    role = rows[0]?.role;
  } catch {
    // Fall back to the valid login/bootstrap response.
  } finally {
    // The optional work only reads. Roll back even on success to restore lock_timeout and
    // release any locks acquired by the lookup before committing the authenticated work.
    await conn.query('ROLLBACK TO SAVEPOINT welcome_hint');
    await conn.query('RELEASE SAVEPOINT welcome_hint');
  }
  const parsed = WelcomeRole.safeParse(role);
  return parsed.success ? parsed.data : undefined;
}
