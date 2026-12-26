// A database connection lost while a request holds it (server restart, crashed backend) must fail that request only.
import { afterAll, expect, it } from 'vitest';
import { pgPool } from '../src/db.js';
import { inTransaction } from '../src/executor.js';
import { onPg } from './helpers.js';

const pool = onPg ? pgPool(process.env['TEST_DATABASE_URL']!, 2) : null;
afterAll(async () => { await pool?.end(); });

it.skipIf(!onPg)('a connection lost between two queries fails the request, never the process', async () => {
  // vitest reports an 'error' event nobody listens to as an unhandled error and fails the run.
  await expect(
    inTransaction(pool!, async (conn) => {
      const [me] = await conn.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
      await inTransaction(pool!, (other) => other.query('SELECT pg_terminate_backend($1)', [me!.pid]));
      await new Promise((r) => setTimeout(r, 200));
      await conn.query('SELECT 1');
    }),
  ).rejects.toThrow();
  expect(await inTransaction(pool!, (conn) => conn.query('SELECT 1 AS one'))).toEqual([{ one: 1 }]);
});
