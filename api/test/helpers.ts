// Shared test helpers for the API.
import { createHash } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { TestDb } from '../../db/src/testing.js';
import type { Config } from '../src/config.js';
import { pgPool, singleConnectionPool, type DbConn, type DbPool } from '../src/db.js';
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

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * 1320 (PIN reduction): the database PIN gates read the caller's session row (auth.sessions, by the hash the executor
 * binds). A fake session gets a REAL row mirroring its own PIN times, so the database judges it exactly as the executor
 * does: PIN typed now -> fresh; null or 61 minutes old -> not fresh (the gate asks the PIN). Upserted inside the request
 * transaction (rolled back with it), only when the company / person / device exist and the transaction may write.
 * Anything else: no hash, and the gate fails closed.
 */
async function fakeSessionRow(conn: DbConn, token: string, s: Session): Promise<string | undefined> {
  if (![s.companyId, s.userId, s.deviceId].every((v) => UUID.test(v))) return undefined;
  const [ro] = await conn.query<{ ro: string }>("SELECT current_setting('transaction_read_only') AS ro");
  if (ro?.ro !== 'off') return undefined;
  const hash = createHash('sha256').update(`fake-session:${token}:${s.companyId}:${s.userId}:${s.deviceId}`).digest('hex');
  const rows = await conn.query<{ token_hash: string }>(
    `INSERT INTO auth.sessions (token_hash, company_id, user_id, device_id, expires_at, pin_verified_at, step_up_renewed_at)
     SELECT $1, $2::uuid, $3::uuid, $4::uuid, now() + interval '12 hours', $5::timestamptz, $6::timestamptz
      WHERE EXISTS (SELECT 1 FROM public.enrolled_devices d WHERE d.company_id = $2::uuid AND d.id = $4::uuid)
        AND EXISTS (SELECT 1 FROM public.memberships m WHERE m.company_id = $2::uuid AND m.user_id = $3::uuid)
     ON CONFLICT (token_hash) DO UPDATE
       SET pin_verified_at = EXCLUDED.pin_verified_at, step_up_renewed_at = EXCLUDED.step_up_renewed_at,
           revoked_at = NULL, expires_at = EXCLUDED.expires_at
     RETURNING token_hash`,
    [hash, s.companyId, s.userId, s.deviceId, s.isShop ? null : s.pinVerifiedAt, s.stepUpRenewedAt ?? null],
  );
  return rows[0]?.token_hash;
}

/**
 * Test-only resolver: a fixed map from token to context (real sessions: Task 3). Since 1320 a session without its own
 * customerSessionHash is mirrored in auth.sessions (fakeSessionRow) so the database PIN gates see its PIN.
 */
export function fakeSessions(map: Record<string, FakeSession>, opts: { mirror?: boolean } = {}): SessionResolver {
  const resolver: SessionResolver = async (_conn, token) => {
    const s = Object.prototype.hasOwnProperty.call(map, token) ? map[token] : undefined;
    if (!s) return null;
    return { pinVerifiedAt: null, isShop: false, ...s };
  };
  // mirror: false for a test about sessions themselves (a synthetic context must stay without a session hash)
  return opts.mirror === false ? resolver : mirrorSessions(resolver);
}

/** Any test resolver -> the same sessions, each mirrored in auth.sessions (fakeSessionRow) when it has no hash of its own. */
export function mirrorSessions(resolver: SessionResolver): SessionResolver {
  return async (conn, token) => {
    const session = await resolver(conn, token);
    if (!session || session.customerSessionHash !== undefined) return session;
    const hash = await fakeSessionRow(conn, token, session);
    return hash ? { ...session, customerSessionHash: hash } : session;
  };
}

export function bearer(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}
