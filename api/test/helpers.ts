// Shared test helpers for the API.
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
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
    pinPepper: 'test-pepper-not-secret-0123456789abcdef',
    authIpMax: 10_000,
    authDeviceMax: 10_000,
    enrolIpMax: 10_000,
    resetIpMaxPerHour: 10_000,
    // setup-ops probes every op for every role (~670 ops x the template roles, over 10 000 calls) and runs in
    // under a minute on an idle machine: a 10 000 cap made its plan-gate tests answer 429 (W2-E, after #61/#63).
    // The op limit itself is not what these tests check.
    opIpMax: 1_000_000,
    filesIpMax: 10_000,
    healthIpMax: 10_000,
    filesDir: './data/test-files-unused',
    webOrigins: ['https://app.test.ma'],
    cookieSecure: true,
    pwaMode: 'off',
    ...over,
  };
}

/** PGlite: the one connection behind a mutex. Real Postgres (TEST_DATABASE_URL): a pool of `size`. */
export function poolFor(t: TestDb, size = 4): DbPool {
  return t.url ? pgPool(t.url, size) : singleConnectionPool(t.db);
}

export const onPg = Boolean(process.env.TEST_DATABASE_URL);

/** Name of the newest file in db/migrations, e.g. '0038_auth'. */
export function lastMigrationName(): string {
  const dir = fileURLToPath(new URL('../../db/migrations/', import.meta.url));
  const files = readdirSync(dir)
    .filter((f) => /^\d{4}_[A-Za-z0-9_-]+\.sql$/.test(f))
    .sort();
  return (files[files.length - 1] ?? '').replace(/\.sql$/, '');
}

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
