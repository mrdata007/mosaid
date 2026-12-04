// PIN reduction (2026-12-04), imports: one PIN per import. Each run chunk (runBatch with imports.run, a stepUp batch)
// renews the 60-minute window, so a 3-chunk run asks the PIN once; a run resumed after more than 60 minutes without a
// chunk asks it again. Real sessions (auth.sessions + dbSessions): the window renewal is the database's (0410).
// No import target uses a 5-minute account op (targets: customers, suppliers, items, employees with employees.set_wage
// (60-minute KEEP), price rules, opening items (ONCE), opening stock, tender lines).
import { createHash, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { dbSessions } from '../src/auth/session.js';
import type { DbPool } from '../src/db.js';
import { runBatch, type ExecDeps } from '../src/executor.js';
import { poolFor } from './helpers.js';

let t: TestDb;
let A: SeededCompany;
let pool: DbPool;
let deps: ExecDeps;
const token = randomBytes(32).toString('base64url');
const hash = createHash('sha256').update(token, 'utf8').digest('hex');
const GATE = { name: 'imports.run', stepUp: true, shop: false };

/** pin / renewed: minutes ago (null = never). */
const setWindow = (pin: number, renewed: number | null) => t.asAdmin((q) => q(
  `UPDATE auth.sessions SET pin_verified_at = now() - make_interval(mins => $2), step_up_renewed_at = now() - make_interval(mins => $3)
    WHERE token_hash = $1`, [hash, pin, renewed]));
const renewedMinutesAgo = async () => {
  const r = await t.asAdmin((q) => q<{ m: number | null }>(
    'SELECT floor(extract(epoch FROM now() - step_up_renewed_at) / 60)::int AS m FROM auth.sessions WHERE token_hash = $1', [hash]));
  return r[0]!.m;
};
const chunk = () => runBatch(deps, token, GATE, { target: 'customers' }, async () => 'chunk done', { commit: true, allowEntry: () => false });

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Import PIN');
  await t.asAdmin(async (q) => {
    await q('INSERT INTO auth.device_secrets (device_id, secret_hash, is_shop) VALUES ($1, $2, false)',
      [A.deviceId, createHash('sha256').update(A.deviceId).digest('hex')]);
    await q('INSERT INTO auth.credentials (user_id) VALUES ($1) ON CONFLICT DO NOTHING', [A.userIds.owner]);
    await q(`INSERT INTO auth.sessions (token_hash, company_id, user_id, device_id, expires_at, pin_verified_at)
             VALUES ($1, $2, $3, $4, now() + interval '12 hours', now())`, [hash, A.companyId, A.userIds.owner, A.deviceId]);
  });
  pool = poolFor(t, 2);
  deps = { pool, sessions: dbSessions, now: () => new Date() };
});
afterAll(async () => {
  await pool.end();
  await t.db.close();
});

describe('imports.run: one PIN per import', () => {
  it('a 3-chunk run 50 minutes apart asks the PIN once (each chunk renews); resumed after 61 minutes -> 401 pin_required', async () => {
    // chunk 1: the PIN typed 50 minutes ago
    await setWindow(50, null);
    await expect(chunk()).resolves.toBe('chunk done');
    expect(await renewedMinutesAgo()).toBe(0);
    // chunk 2, 50 minutes after chunk 1 (the PIN itself is now 100 minutes old): passes on the renewal, renews again
    await setWindow(100, 50);
    await expect(chunk()).resolves.toBe('chunk done');
    expect(await renewedMinutesAgo()).toBe(0);
    // chunk 3, 50 minutes later again
    await setWindow(150, 50);
    await expect(chunk()).resolves.toBe('chunk done');
    // the run stopped, resumed 61 minutes after its last chunk: the PIN again
    await setWindow(211, 61);
    await expect(chunk()).rejects.toMatchObject({ status: 401, code: 'pin_required' });
  });
});
