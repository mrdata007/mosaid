// Pruning old sessions must never make an established person look new again: the welcome
// reservation (0530) and the guide flags (0531) are kept apart from session lifetime.
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../src/db.js';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';

let t: TestDb;
let company: SeededCompany;

const hash = () => randomBytes(32).toString('hex');
const asAuth = <T>(run: (q: Db['query']) => Promise<T>) =>
  t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_auth');
    return run(q);
  });

beforeAll(async () => {
  t = await createTestDb();
  company = await seedCompany(t, 'Synthetic pruning');
}, 120_000);

afterAll(async () => {
  await t?.db.close();
});

async function addMember() {
  const [member] = await t.db.query<{ id: string }>(
    "INSERT INTO users (display_name) VALUES ('Synthetic person') RETURNING id",
  );
  await t.db.query('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)',
    [company.companyId, member!.id, company.roleIds.worker]);
  return member!.id;
}

async function passwordDevice(userId: string, deviceHash: string) {
  const email = `${userId}@mosaid.test`;
  const pwHash = `argon2id$19456$2$1$${randomBytes(16).toString('hex')}$${hash()}`;
  await t.db.query(`INSERT INTO auth.credentials (user_id, email, pw_hash, pin_hash, pin_salt, pin_set_at)
                    VALUES ($1, $2, $3, 'scrypt$h', 's', now())`, [userId, email, pwHash]);
  await asAuth((q) => q('SELECT user_id FROM auth.begin_password_login($1)', [email]));
  const [device] = await asAuth((q) => q<{ device_id: string }>(
    'SELECT device_id FROM auth.finish_password_login($1, true, $2, $3)', [email, pwHash, deviceHash],
  ));
  return device!.device_id;
}

async function login(deviceHash: string) {
  const tokenHash = hash();
  await asAuth((q) => q('SELECT user_id FROM auth.begin_login($1)', [deviceHash]));
  const [row] = await asAuth((q) => q<{ id: string; welcome_pending: boolean }>(
    'SELECT id::text, welcome_pending FROM auth.finish_login_with_welcome($1, true, $2)', [deviceHash, tokenHash],
  ));
  expect(row?.id).toBeTruthy();
  return { id: row!.id, tokenHash, welcomePending: row!.welcome_pending };
}

async function welcomeRole(deviceHash: string, tokenHash: string) {
  const [web] = await asAuth((q) => q<{ state: string; welcome_role: string | null }>(
    'SELECT state, welcome_role FROM auth.web_session($1, $2)', [deviceHash, tokenHash],
  ));
  expect(web?.state).toBe('signed_in');
  const [hint] = await asAuth((q) => q<{ role: string | null }>('SELECT auth.pending_welcome_role($1) AS role', [tokenHash]));
  expect(hint?.role).toBe(web!.welcome_role);
  return web!.welcome_role;
}

const reservation = (userId: string) =>
  t.db.query<{ first_session_id: string | null; welcomed: boolean }>(
    'SELECT first_session_id::text, welcomed_at IS NOT NULL AS welcomed FROM auth.welcome_reservations WHERE user_id = $1',
    [userId],
  );

const prune = (userId: string) => t.db.query('DELETE FROM auth.sessions WHERE user_id = $1', [userId]);

describe('session pruning keeps established people established', () => {
  it('keeps an unclaimed reservation and never re-offers the welcome after every session is pruned', async () => {
    const userId = await addMember();
    const deviceHash = hash();
    await passwordDevice(userId, deviceHash);

    const first = await login(deviceHash);
    expect(first.welcomePending).toBe(true);
    expect(await welcomeRole(deviceHash, first.tokenHash)).toBe('workshop');
    expect(await reservation(userId)).toEqual([{ first_session_id: first.id, welcomed: false }]);

    await login(deviceHash);
    await prune(userId);
    expect(await t.db.query('SELECT 1 FROM auth.sessions WHERE user_id = $1', [userId])).toEqual([]);
    expect(await reservation(userId)).toEqual([{ first_session_id: first.id, welcomed: false }]);

    const after = await login(deviceHash);
    expect(after.welcomePending).toBe(false);
    expect(await welcomeRole(deviceHash, after.tokenHash)).toBeNull();
    expect(await reservation(userId)).toEqual([{ first_session_id: first.id, welcomed: false }]);
  });

  it('keeps a claimed welcome claimed after pruning', async () => {
    const userId = await addMember();
    const deviceHash = hash();
    const deviceId = await passwordDevice(userId, deviceHash);

    const first = await login(deviceHash);
    expect(first.welcomePending).toBe(true);
    const [claim] = await t.asUser({ userId, companyId: company.companyId, deviceId },
      (q) => q<{ ok: boolean }>('SELECT app.claim_welcome($1) AS ok', [first.tokenHash]));
    expect(claim?.ok).toBe(true);

    await prune(userId);
    const after = await login(deviceHash);
    expect(after.welcomePending).toBe(false);
    expect(await welcomeRole(deviceHash, after.tokenHash)).toBeNull();
    expect(await reservation(userId)).toEqual([{ first_session_id: first.id, welcomed: true }]);
  });

  it('keeps a rollout backfill marker after the sessions that earned it are pruned', async () => {
    const userId = await addMember();
    const deviceHash = hash();
    await passwordDevice(userId, deviceHash);
    // What 0530 writes for a person who had signed in before the rollout.
    await t.db.query('INSERT INTO auth.welcome_reservations (user_id, welcomed_at) VALUES ($1, now())', [userId]);

    const after = await login(deviceHash);
    expect(after.welcomePending).toBe(false);
    expect(await welcomeRole(deviceHash, after.tokenHash)).toBeNull();
    expect(await reservation(userId)).toEqual([{ first_session_id: null, welcomed: true }]);
  });

  it('keeps the established cohort guide hidden after the owner sessions are pruned', async () => {
    const owner = company.userIds.owner;
    await t.db.query(`INSERT INTO auth.sessions (token_hash, user_id, company_id, device_id, expires_at)
      VALUES ($1, $2, $3, $4, now() - interval '1 day')`, [hash(), owner, company.companyId, company.deviceId]);

    // Reapply 0531 on the populated schema in a rollback-only transaction, then prune.
    const sql = await readFile(new URL('../migrations/0531_first_day_guide.sql', import.meta.url), 'utf8');
    await t.db.exec('BEGIN');
    try {
      await t.db.exec(`
        DROP FUNCTION app.onboarding_status(), app.onboarding_set_later(text, boolean), app.onboarding_hide(),
                      app._onboarding_company(), app._onboarding_data_destinations();
        DROP TABLE app.onboarding_flags;
      `);
      await t.db.exec(sql);
      await t.db.query('DELETE FROM auth.sessions WHERE user_id = $1', [owner]);
      expect(await t.db.query('SELECT hidden FROM app.onboarding_flags WHERE company_id = $1', [company.companyId]))
        .toEqual([{ hidden: true }]);

      await t.db.exec('SET LOCAL ROLE app_user');
      await t.db.query("SELECT set_config('app.user_id', $1, true), set_config('app.company_id', $2, true)",
        [owner, company.companyId]);
      const [status] = await t.db.query<{ s: { hidden: boolean; isOwner: boolean } }>('SELECT app.onboarding_status() AS s');
      expect(status?.s).toMatchObject({ isOwner: true, hidden: true });
    } finally {
      await t.db.exec('ROLLBACK');
    }
  });
});
