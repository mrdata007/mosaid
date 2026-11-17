// Test harness: a migrated database plus helpers to run work as the admin or as a signed-in user.
// asUser mirrors what the server will do per request: one transaction, SET LOCAL ROLE app_user,
// then the session context through set_config(..., true) so nothing outlives the transaction.
import { fileURLToPath } from 'node:url';
import { openPg, openPglite, type Db } from './db.js';
import { migrate } from './migrate.js';

export const MIGRATIONS_DIR = fileURLToPath(new URL('../migrations/', import.meta.url));

export interface UserCtx {
  userId: string;
  companyId: string;
  deviceId?: string;
}

export interface TestDb {
  db: Db;
  asAdmin<T>(fn: (q: Db['query']) => Promise<T>): Promise<T>;
  asUser<T>(ctx: UserCtx, fn: (q: Db['query']) => Promise<T>): Promise<T>;
}

async function inTransaction<T>(db: Db, setup: string[], params: unknown[][], fn: (q: Db['query']) => Promise<T>): Promise<T> {
  await db.exec('BEGIN');
  try {
    for (let i = 0; i < setup.length; i++) {
      await db.query(setup[i] as string, params[i]);
    }
    const result = await fn(db.query.bind(db));
    await db.exec('COMMIT');
    return result;
  } catch (err) {
    await db.exec('ROLLBACK');
    throw err;
  }
}

/** Fresh migrated database. PGlite in memory, or real Postgres when TEST_DATABASE_URL is set. */
export async function createTestDb(): Promise<TestDb> {
  const url = process.env.TEST_DATABASE_URL;
  const db = url ? await openPg(url) : await openPglite();
  await migrate(db, MIGRATIONS_DIR);

  return {
    db,
    asAdmin(fn) {
      return inTransaction(db, [], [], fn);
    },
    asUser(ctx, fn) {
      return inTransaction(
        db,
        [
          'SET LOCAL ROLE app_user',
          `SELECT set_config('app.user_id', $1, true)`,
          `SELECT set_config('app.company_id', $1, true)`,
          `SELECT set_config('app.device_id', $1, true)`,
        ],
        [[], [ctx.userId], [ctx.companyId], [ctx.deviceId ?? '']],
        fn,
      );
    },
  };
}
