// One small interface over the two ways we reach Postgres:
// - PGlite (in-process WASM Postgres) for tests, no Docker needed;
// - a real Postgres through `pg`, only when TEST_DATABASE_URL is set (fallback / concurrency run).
// Both use ONE connection, so BEGIN / COMMIT sent through exec() wrap the following queries.
import { PGlite } from '@electric-sql/pglite';

export interface Db {
  exec(sql: string): Promise<void>;
  query<T>(sql: string, params?: unknown[]): Promise<T[]>;
  close(): Promise<void>;
  /** PGlite only: the whole data directory as an uncompressed tar (test template cache). */
  dumpDataDir?(): Promise<Blob>;
}

/**
 * In-memory PGlite. Each call gives a fresh, empty database, or (tests) a copy of a saved data
 * directory from PGlite's dumpDataDir() when `loadDataDir` is given.
 */
export async function openPglite(opts: { loadDataDir?: Blob } = {}): Promise<Db> {
  const pg = await PGlite.create(opts.loadDataDir ? { loadDataDir: opts.loadDataDir } : {});
  return {
    async exec(sql) {
      await pg.exec(sql);
    },
    async query<T>(sql: string, params?: unknown[]) {
      const res = await pg.query<T>(sql, params);
      return res.rows;
    },
    async close() {
      await pg.close();
    },
    dumpDataDir: () => pg.dumpDataDir('none'),
  };
}

// Minimal shape of the `pg` Client we use. `pg` is a dev dependency, loaded only when needed.
interface PgClient {
  connect(): Promise<void>;
  query(sql: string, params?: unknown[]): Promise<{ rows: unknown[] }>;
  end(): Promise<void>;
}
interface PgModule {
  Client: new (opts: { connectionString: string }) => PgClient;
}

/** Real Postgres over one `pg` Client (dev dependency `pg`). */
export async function openPg(url: string): Promise<Db> {
  const moduleName = 'pg';
  let mod: { default?: PgModule } & Partial<PgModule>;
  try {
    mod = (await import(moduleName)) as { default?: PgModule } & Partial<PgModule>;
  } catch {
    throw new Error('pg_not_installed');
  }
  const Client = mod.default?.Client ?? mod.Client;
  if (!Client) throw new Error('pg_not_installed');
  const client = new Client({ connectionString: url });
  await client.connect();
  return {
    async exec(sql) {
      await client.query(sql);
    },
    async query<T>(sql: string, params?: unknown[]) {
      const res = await client.query(sql, params);
      return res.rows as T[];
    },
    async close() {
      await client.end();
    },
  };
}
