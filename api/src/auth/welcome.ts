import { WelcomeRole, type z } from '@erp/contract';
import type { DbPool } from '../db.js';
import { inTransaction } from '../executor.js';
import { sha256hex } from './session.js';

export function wantsWelcome(query: unknown): boolean {
  return (query as { welcome?: unknown } | undefined)?.welcome === '1';
}

/** Optional metadata gets its own transaction so SQL errors never undo login or bootstrap. */
export async function pendingWelcomeRole(pool: DbPool, token: string): Promise<z.output<typeof WelcomeRole> | undefined> {
  try {
    const rows = await inTransaction(pool, async (conn) => {
      await conn.query('SET LOCAL ROLE app_auth');
      return conn.query<{ role: string | null }>('SELECT auth.pending_welcome_role($1) AS role', [sha256hex(token)]);
    });
    const role = WelcomeRole.safeParse(rows[0]?.role);
    return role.success ? role.data : undefined;
  } catch {
    return undefined;
  }
}
