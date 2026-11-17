// A one-connection `Db` (db/src/db.ts interface) over the api's own `pg`, for the CLI commands.
import pg from 'pg';
import type { Db } from '../../../db/src/db.js';

export async function openAdminDb(url: string): Promise<Db> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  return {
    async exec(sql) {
      await client.query(sql);
    },
    async query<T>(sql: string, params?: unknown[]) {
      const res = await client.query(sql, params ?? []);
      return res.rows as T[];
    },
    async close() {
      await client.end();
    },
  };
}

export function requireEnv(name: string): string {
  const v = process.env[name];
  if (!v) {
    console.error(`config_invalid: ${name}`);
    process.exit(1);
  }
  return v;
}
