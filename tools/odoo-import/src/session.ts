// One transaction per call, as app_user with the session context — the same thing the API does per
// request (db/src/testing.ts asUser): SET LOCAL ROLE app_user + set_config(..., true). Nothing
// outlives the transaction. The login role of --database-url must be allowed to SET ROLE app_user.
import type { Q, RunAsOwner } from './load.js';

export interface Conn {
  exec(sql: string): Promise<void>;
  query<T>(sql: string, params?: unknown[]): Promise<T[]>;
}

export interface SessionCtx {
  companyId: string;
  userId: string;
}

export function sessionRunner(conn: Conn, ctx: SessionCtx): RunAsOwner {
  return async <T>(fn: (q: Q) => Promise<T>): Promise<T> => {
    await conn.exec('BEGIN');
    try {
      await conn.query('SET LOCAL ROLE app_user');
      await conn.query(`SELECT set_config('app.user_id', $1, true)`, [ctx.userId]);
      await conn.query(`SELECT set_config('app.company_id', $1, true)`, [ctx.companyId]);
      await conn.query(`SELECT set_config('app.device_id', '', true)`);
      const out = await fn(<R>(sql: string, params?: unknown[]) => conn.query<R>(sql, params));
      await conn.exec('COMMIT');
      return out;
    } catch (err) {
      await conn.exec('ROLLBACK');
      throw err;
    }
  };
}

interface PgClient {
  connect(): Promise<void>;
  query(sql: string, params?: unknown[]): Promise<{ rows: unknown[] }>;
  end(): Promise<void>;
}

/** A real Postgres connection (package pg). Only used by --load. */
export async function connectPg(url: string): Promise<Conn & { close(): Promise<void> }> {
  const pg = await import('pg');
  const Client = (pg.default?.Client ?? (pg as unknown as { Client: typeof pg.default.Client }).Client) as unknown as new (o: {
    connectionString: string;
  }) => PgClient;
  const client = new Client({ connectionString: url });
  await client.connect();
  return {
    async exec(sql) {
      await client.query(sql);
    },
    async query<T>(sql: string, params?: unknown[]) {
      return (await client.query(sql, params)).rows as T[];
    },
    async close() {
      await client.end();
    },
  };
}
