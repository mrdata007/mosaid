// Connections for the API. Two implementations of one small pool interface:
// - pgPool: real PostgreSQL through `pg` (production, and tests with TEST_DATABASE_URL);
// - singleConnectionPool: wraps the one-connection `Db` of db/src/db.ts (PGlite in tests) behind a
//   mutex, so requests take turns exactly as they would on a pool of size 1.
import pg from 'pg';
import type { Db } from '../../db/src/db.js';

export interface DbConn {
  query<T>(sql: string, params?: unknown[]): Promise<T[]>;
  /** Give the connection back. `destroy` = the connection may be in a bad state; close it. */
  release(destroy?: boolean): void;
}

export interface DbPool {
  connect(): Promise<DbConn>;
  end(): Promise<void>;
}

export function pgPool(connectionString: string, max: number): DbPool {
  const pool = new pg.Pool({ connectionString, max });
  // An idle client that errors (server restart) must not crash the process.
  pool.on('error', () => {});
  // Nor a client in use: the pool stops listening to a client it hands out, so a connection lost between two queries of
  // a request would end the process for every company. The request's next query fails instead, and the client is closed.
  pool.on('connect', (client) => client.on('error', () => {}));
  return {
    async connect() {
      const client = await pool.connect();
      return {
        async query<T>(sql: string, params?: unknown[]) {
          // queryMode 'extended' (pg lib/query.js): always the extended protocol, which accepts
          // exactly one statement, even when there are no parameters.
          const cfg = { text: sql, values: params ?? [], queryMode: 'extended' } as pg.QueryConfig;
          const res = await client.query(cfg);
          return res.rows as T[];
        },
        release(destroy = false) {
          client.release(destroy);
        },
      };
    },
    async end() {
      await pool.end();
    },
  };
}

/** One connection, handed out to one caller at a time (FIFO). For PGlite in tests. */
export function singleConnectionPool(db: Db): DbPool {
  let tail: Promise<void> = Promise.resolve();
  return {
    async connect() {
      let unlock!: () => void;
      const next = new Promise<void>((r) => {
        unlock = r;
      });
      const prev = tail;
      tail = prev.then(() => next);
      await prev;
      let released = false;
      return {
        query<T>(sql: string, params?: unknown[]) {
          if (released) throw new Error('connection_released');
          return db.query<T>(sql, params ?? []);
        },
        release() {
          if (released) return;
          released = true;
          unlock();
        },
      };
    },
    async end() {
      await tail;
    },
  };
}
