// Shared test helpers for the API.
import type { TestDb } from '../../db/src/testing.js';
import type { Config } from '../src/config.js';
import { pgPool, singleConnectionPool, type DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';

export function testConfig(over: Partial<Config> = {}): Config {
  return {
    databaseUrl: 'postgres://unused/in-tests',
    host: '127.0.0.1',
    port: 0,
    dbPoolMax: 4,
    logLevel: 'silent',
    trustProxy: false,
    ...over,
  };
}

/** PGlite: the one connection behind a mutex. Real Postgres (TEST_DATABASE_URL): a pool of `size`. */
export function poolFor(t: TestDb, size = 4): DbPool {
  return t.url ? pgPool(t.url, size) : singleConnectionPool(t.db);
}

export const onPg = Boolean(process.env.TEST_DATABASE_URL);

type FakeSession = Omit<Session, 'pinVerifiedAt' | 'isShop'> & Partial<Session>;

/** Test-only resolver: a fixed map from token to context, no database (real sessions: Task 3). */
export function fakeSessions(map: Record<string, FakeSession>): SessionResolver {
  return async (_conn, token) => {
    const s = Object.prototype.hasOwnProperty.call(map, token) ? map[token] : undefined;
    if (!s) return null;
    return { pinVerifiedAt: null, isShop: false, ...s };
  };
}

export function bearer(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}
