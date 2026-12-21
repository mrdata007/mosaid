// Plan 4 Task 3 (0038): login tables and functions, at the database level.
// The API side (scrypt, routes, rate limits) is tested in api/test/auth*.test.ts.
import { createHash, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import type { Db } from '../src/db.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const rnd = () => randomBytes(32).toString('hex');

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  B = await seedCompany(t, 'Atelier B');
  // A shop account on A's draft-only worker role.
  await t.asAdmin(async (q) => {
    const u = await q<{ id: string }>(`INSERT INTO users (display_name, is_shop_account) VALUES ('shop A', true) RETURNING id::text AS id`);
    shopUser = u[0]!.id;
    await q('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [A.companyId, shopUser, A.roleIds.worker]);
  });
});

afterAll(async () => {
  await t.db.close();
});

let shopUser = '';

const owner = (c: SeededCompany): UserCtx => ({ userId: c.userIds.owner, companyId: c.companyId, deviceId: c.deviceId });
const asAuth = <T>(fn: (q: Db['query']) => Promise<T>) =>
  t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_auth');
    return fn(q);
  });

async function enrol(c: SeededCompany, userId: string, isShop = false, label = 'phone'): Promise<string> {
  const code = rnd();
  await t.asUser(owner(c), (q) => q('SELECT app.create_enrolment($1, $2, $3, $4)', [userId, isShop, label, sha(code)]));
  return code;
}

async function redeem(code: string, secret: string) {
  return asAuth((q) =>
    q<{ device_id: string; user_id: string; company_id: string; needs_pin: boolean }>(
      'SELECT device_id::text, user_id::text, company_id::text, needs_pin FROM auth.redeem_enrolment($1, $2)',
      [sha(code), sha(secret)],
    ),
  );
}

async function setPin(secret: string, hash = 'scrypt$h', salt = 's'): Promise<boolean> {
  const r = await asAuth((q) => q<{ ok: boolean }>('SELECT auth.set_pin($1, $2, $3) AS ok', [sha(secret), hash, salt]));
  return r[0]!.ok;
}

async function begin(secret: string) {
  return asAuth((q) =>
    q<{ user_id: string; pin_hash: string; locked: boolean }>(
      'SELECT user_id::text, pin_hash, locked FROM auth.begin_login($1)',
      [sha(secret)],
    ),
  );
}

async function finish(secret: string, ok: boolean, token = rnd()): Promise<string | null> {
  const r = await asAuth((q) => q<{ id: string | null }>('SELECT auth.finish_login($1, $2, $3)::text AS id', [sha(secret), ok, sha(token)]));
  return r[0]!.id;
}

async function context(token: string) {
  return asAuth((q) =>
    q<{ user_id: string; company_id: string; device_id: string; is_shop: boolean }>(
      'SELECT user_id::text, company_id::text, device_id::text, is_shop FROM auth.session_context($1)',
      [sha(token)],
    ),
  );
}

async function failedCount(userId: string): Promise<{ failed_count: number; locked: boolean }> {
  const r = await t.asAdmin((q) =>
    q<{ failed_count: number; locked: boolean }>(
      'SELECT failed_count, locked_at IS NOT NULL AS locked FROM auth.credentials WHERE user_id = $1',
      [userId],
    ),
  );
  return r[0]!;
}

/** Enrol a personal phone for a user and set a PIN; returns the device secret. */
async function personalPhone(c: SeededCompany, userId: string): Promise<string> {
  const secret = rnd();
  const rows = await redeem(await enrol(c, userId), secret);
  expect(rows).toHaveLength(1);
  expect(await setPin(secret)).toBe(true);
  return secret;
}

describe('0038 auth: who can touch what', () => {
  it('app_user cannot read the credential tables nor call auth functions', async () => {
    for (const sql of [
      'SELECT * FROM auth.credentials',
      'SELECT * FROM auth.sessions',
      'SELECT * FROM auth.device_secrets',
      'SELECT * FROM auth.enrolments',
      `SELECT auth.begin_login('x')`,
      `SELECT * FROM auth.session_context('x')`,
    ]) {
      await expect(t.asUser(owner(A), (q) => q(sql)), sql).rejects.toThrow(/permission denied/);
    }
  });

  it('app_auth cannot read the tables directly nor call app business functions', async () => {
    await expect(asAuth((q) => q('SELECT * FROM auth.credentials'))).rejects.toThrow(/permission denied/);
    await expect(asAuth((q) => q('SELECT * FROM public.companies'))).rejects.toThrow(/permission denied/);
    await expect(asAuth((q) => q('SELECT app.my_permissions()'))).rejects.toThrow(/permission denied/);
  });

  it('nobody but app_auth may execute auth.* (PUBLIC revoked)', async () => {
    const rows = await t.asAdmin((q) =>
      q<{ sig: string; helper: boolean; app_user: boolean; app_auth: boolean }>(`
        SELECT p.oid::regprocedure::text AS sig,
               left(p.proname, 1) = '_' AS helper,
               has_function_privilege('app_user', p.oid, 'EXECUTE') AS app_user,
               has_function_privilege('app_auth', p.oid, 'EXECUTE') AS app_auth
          FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'auth' AND p.prokind = 'f' AND p.prorettype <> 'trigger'::regtype`),
    );
    expect(rows.filter((r) => !r.helper).length).toBeGreaterThanOrEqual(10);
    for (const r of rows) {
      expect(r.app_user, r.sig).toBe(false);
      // Internal helpers (_name) are called only by the other auth functions (as their owner).
      expect(r.app_auth, r.sig).toBe(!r.helper);
    }
  });

  it('every auth table has RLS on, no policy, and is owned by app_owner', async () => {
    const rows = await t.asAdmin((q) =>
      q<{ name: string; owner: string; rls: boolean; policies: number }>(`
        SELECT c.relname AS name, pg_get_userbyid(c.relowner) AS owner, c.relrowsecurity AS rls,
               (SELECT count(*)::int FROM pg_policy p WHERE p.polrelid = c.oid) AS policies
          FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'auth' AND c.relkind = 'r' ORDER BY 1`),
    );
    // 0098: the AI connectors' OAuth tables. 0156: account_notices, recoveries.
    expect(rows.map((r) => r.name)).toEqual([
      'account_notices',
      // 1380: the e-mailed activation links (token hash only).
      'activation_links',
      // 1380: the outbox the customer API's sender mails from (sealed token, erased once sent).
      'activation_outbox',
      // 1301: the draft tools' list read by auth.connector_begin_draft (one row per tool).
      'connector_draft_tools',
      'connector_tokens',
      'connectors',
      'credentials',
      'device_secrets',
      'enrolments',
      'events',
      'guide_brevo_calls', // 1592: Brevo calls per day of the guide 2027 form (counts only)
      'guide_leads', // 1592: leads of the free guide 2027 (personal data; SECURITY DEFINER functions only)
      'oauth_clients',
      'oauth_codes',
      'oauth_requests',
      'recoveries',
      'self_signups', // 1480: self-service sign-ups (personal data; SECURITY DEFINER functions only)
      'sessions',
      // First-login onboarding (0530 and 0533).
      'welcome_reservations',
    ]);
    for (const r of rows) expect(r, r.name).toMatchObject({ owner: 'app_owner', rls: true, policies: 0 });
  });
});

describe('0038 auth: enrolment', () => {
  // 0039: users.manage (admin template) may make codes too, within its limits (people-and-setup.test.ts).
  it('a role without users.manage calling app.create_enrolment -> forbidden_role', async () => {
    for (const role of ['rh', 'worker', 'ventes', 'finance'] as const) {
      await expect(
        t.asUser({ userId: A.userIds[role], companyId: A.companyId }, (q) =>
          q('SELECT app.create_enrolment($1, false, $2, $3)', [A.userIds.ventes, 'p', sha(rnd())]),
        ),
      ).rejects.toThrow(/forbidden_role/);
    }
  });

  it('target outside the company -> not_found; shop flag not matching the user -> invalid_event', async () => {
    await expect(
      t.asUser(owner(A), (q) => q('SELECT app.create_enrolment($1, false, $2, $3)', [B.userIds.ventes, 'p', sha(rnd())])),
    ).rejects.toThrow(/not_found/);
    await expect(
      t.asUser(owner(A), (q) => q('SELECT app.create_enrolment($1, true, $2, $3)', [A.userIds.ventes, 'p', sha(rnd())])),
    ).rejects.toThrow(/invalid_event/);
    await expect(
      t.asUser(owner(A), (q) => q('SELECT app.create_enrolment($1, false, $2, $3)', [shopUser, 'p', sha(rnd())])),
    ).rejects.toThrow(/invalid_event/);
    await expect(
      t.asUser(owner(A), (q) => q('SELECT app.create_enrolment($1, false, $2, $3)', [A.userIds.ventes, 'p', 'not-a-hash'])),
    ).rejects.toThrow(/invalid_event/);
  });

  it('valid code -> device row, needs_pin true; same code again -> nothing; expired code -> nothing', async () => {
    const code = await enrol(A, A.userIds.ventes);
    const secret = rnd();
    const rows = await redeem(code, secret);
    expect(rows).toEqual([{ device_id: expect.any(String), user_id: A.userIds.ventes, company_id: A.companyId, needs_pin: true }]);
    const dev = await t.asAdmin((q) =>
      q<{ user_id: string; enrolled_by: string; revoked_at: string | null }>(
        'SELECT user_id::text, enrolled_by::text, revoked_at FROM enrolled_devices WHERE id = $1',
        [rows[0]!.device_id],
      ),
    );
    expect(dev[0]).toEqual({ user_id: A.userIds.ventes, enrolled_by: A.userIds.owner, revoked_at: null });
    expect(await redeem(code, rnd())).toEqual([]);

    const old = await enrol(A, A.userIds.ventes);
    await t.asAdmin((q) => q(`UPDATE auth.enrolments SET expires_at = now() - interval '1 second' WHERE code_hash = $1`, [sha(old)]));
    expect(await redeem(old, rnd())).toEqual([]);
  });

  it('a code expires 10 minutes after it is made', async () => {
    const code = await enrol(A, A.userIds.ventes);
    const r = await t.asAdmin((q) =>
      q<{ mins: number }>(`SELECT round(extract(epoch FROM expires_at - created_at) / 60)::int AS mins FROM auth.enrolments WHERE code_hash = $1`, [sha(code)]),
    );
    expect(r[0]!.mins).toBe(10);
  });

  it('set_pin works once per enrolment; a device without an enrolment right -> false', async () => {
    const secret = rnd();
    await redeem(await enrol(A, A.userIds.finance), secret);
    expect(await setPin(secret)).toBe(true);
    expect(await setPin(secret, 'other', 'x')).toBe(false);
    expect(await setPin(rnd())).toBe(false);
  });

  it('a shop phone: no PIN, a session from the device secret alone; login with it -> nothing', async () => {
    const secret = rnd();
    const rows = await redeem(await enrol(A, shopUser, true, 'shop'), secret);
    expect(rows[0]?.needs_pin).toBe(false);
    expect(await setPin(secret)).toBe(false);
    expect(await begin(secret)).toEqual([]);
    const token = rnd();
    const sid = await asAuth((q) => q<{ id: string | null }>('SELECT auth.shop_session($1, $2)::text AS id', [sha(secret), sha(token)]));
    expect(sid[0]!.id).toEqual(expect.any(String));
    expect(await context(token)).toEqual([{ user_id: shopUser, company_id: A.companyId, device_id: rows[0]!.device_id, is_shop: true }]);
    // A personal secret cannot get a shop session.
    const personal = await personalPhone(A, A.userIds.achats);
    const none = await asAuth((q) => q<{ id: string | null }>('SELECT auth.shop_session($1, $2)::text AS id', [sha(personal), sha(rnd())]));
    expect(none[0]!.id).toBeNull();
  });
});

describe('0038 auth: login and lockout', () => {
  it('begin_login counts the attempt before anything is compared', async () => {
    const secret = await personalPhone(A, A.userIds.rh);
    const r = await begin(secret);
    expect(r).toEqual([{ user_id: A.userIds.rh, pin_hash: 'scrypt$h', locked: false }]);
    expect((await failedCount(A.userIds.rh)).failed_count).toBe(1);
    const token = rnd();
    expect(await finish(secret, true, token)).toEqual(expect.any(String));
    expect((await failedCount(A.userIds.rh)).failed_count).toBe(0);
    expect(await context(token)).toHaveLength(1);
  });

  it('4 wrong then right -> ok, counter 0; 5 wrong -> locked; right while locked -> no session', async () => {
    const secret = await personalPhone(A, A.userIds.production);
    for (let i = 0; i < 4; i++) {
      await begin(secret);
      expect(await finish(secret, false)).toBeNull();
    }
    expect(await failedCount(A.userIds.production)).toEqual({ failed_count: 4, locked: false });
    await begin(secret);
    expect(await finish(secret, true)).toEqual(expect.any(String));
    expect(await failedCount(A.userIds.production)).toEqual({ failed_count: 0, locked: false });

    for (let i = 0; i < 5; i++) {
      const r = await begin(secret);
      expect(r[0]?.locked).toBe(false);
      await finish(secret, false);
    }
    expect((await failedCount(A.userIds.production)).locked).toBe(true);
    const r = await begin(secret);
    expect(r[0]?.locked).toBe(true);
    expect(await finish(secret, true)).toBeNull();
  });

  it('a sixth attempt still in flight is reported locked even before any finish', async () => {
    const secret = await personalPhone(A, A.userIds.checker);
    const seen: boolean[] = [];
    for (let i = 0; i < 7; i++) seen.push((await begin(secret))[0]!.locked);
    expect(seen).toEqual([false, false, false, false, false, true, true]);
    expect((await failedCount(A.userIds.checker)).locked).toBe(true);
  });

  it('a new enrolment for a locked user -> new PIN -> unlocked, login works', async () => {
    const secret = await personalPhone(A, A.userIds.rep);
    for (let i = 0; i < 6; i++) await begin(secret);
    expect((await failedCount(A.userIds.rep)).locked).toBe(true);
    const fresh = await personalPhone(A, A.userIds.rep);
    expect(await failedCount(A.userIds.rep)).toEqual({ failed_count: 0, locked: false });
    await begin(fresh);
    expect(await finish(fresh, true)).toEqual(expect.any(String));
  });

  it('lock and unlock are written to auth.events (no hash in it), which is append-only', async () => {
    const rows = await t.asAdmin((q) =>
      q<{ kind: string; row: string }>(`SELECT kind, to_jsonb(e)::text AS row FROM auth.events e WHERE user_id = $1 ORDER BY id`, [A.userIds.rep]),
    );
    expect(rows.map((r) => r.kind)).toEqual(expect.arrayContaining(['enrolment_created', 'device_enrolled', 'pin_set', 'locked', 'unlocked']));
    for (const r of rows) expect(r.row).not.toMatch(/[0-9a-f]{64}|scrypt/);
    await expect(t.asAdmin((q) => q('UPDATE auth.events SET kind = kind'))).rejects.toThrow(/immutable_row/);
    await expect(t.asAdmin((q) => q('DELETE FROM auth.events'))).rejects.toThrow(/immutable_row/);
  });
});

describe('0038 auth: sessions end when the person or the phone does', () => {
  it('revoke_device -> its sessions stop; owner of B revoking A device -> not_found', async () => {
    const secret = await personalPhone(A, A.userIds.driver);
    await begin(secret);
    const token = rnd();
    await finish(secret, true, token);
    const ctx = await context(token);
    expect(ctx).toHaveLength(1);
    const deviceId = ctx[0]!.device_id;

    await expect(t.asUser(owner(B), (q) => q('SELECT app.revoke_device($1)', [deviceId]))).rejects.toThrow(/not_found/);
    await expect(
      t.asUser({ userId: A.userIds.rh, companyId: A.companyId }, (q) => q('SELECT app.revoke_device($1)', [deviceId])),
    ).rejects.toThrow(/forbidden_role/);
    expect(await context(token)).toHaveLength(1);

    await t.asUser(owner(A), (q) => q('SELECT app.revoke_device($1)', [deviceId]));
    expect(await context(token)).toEqual([]);
    expect(await begin(secret)).toEqual([]);
    const listed = await t.asUser(owner(A), (q) =>
      q<{ id: string; revoked: boolean }>('SELECT id::text, revoked_at IS NOT NULL AS revoked FROM app.list_devices() WHERE id = $1', [deviceId]),
    );
    expect(listed).toEqual([{ id: deviceId, revoked: true }]);
  });

  it('user set inactive, or membership inactive -> no context; expired or revoked session -> no context', async () => {
    const secret = await personalPhone(B, B.userIds.ventes);
    await begin(secret);
    const token = rnd();
    await finish(secret, true, token);
    expect(await context(token)).toHaveLength(1);

    await t.asAdmin((q) => q('UPDATE users SET active = false WHERE id = $1', [B.userIds.ventes]));
    expect(await context(token)).toEqual([]);
    await t.asAdmin((q) => q('UPDATE users SET active = true WHERE id = $1', [B.userIds.ventes]));
    expect(await context(token)).toHaveLength(1);

    await t.asAdmin((q) => q('UPDATE memberships SET active = false WHERE user_id = $1', [B.userIds.ventes]));
    expect(await context(token)).toEqual([]);
    await t.asAdmin((q) => q('UPDATE memberships SET active = true WHERE user_id = $1', [B.userIds.ventes]));

    await t.asAdmin((q) => q(`UPDATE auth.sessions SET expires_at = now() - interval '1 second' WHERE token_hash = $1`, [sha(token)]));
    expect(await context(token)).toEqual([]);

    const t2 = rnd();
    await begin(secret);
    await finish(secret, true, t2);
    await asAuth((q) => q('SELECT auth.revoke_session($1)', [sha(t2)]));
    expect(await context(t2)).toEqual([]);
  });

  it('list_devices is owner / users.manage only and shows only the company devices', async () => {
    await expect(t.asUser({ userId: A.userIds.rh, companyId: A.companyId }, (q) => q('SELECT * FROM app.list_devices()'))).rejects.toThrow(
      /forbidden_role/,
    );
    const rows = await t.asUser(owner(B), (q) => q<{ id: string }>('SELECT id::text FROM app.list_devices()'));
    const all = await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM enrolled_devices WHERE company_id = $1', [B.companyId]));
    expect(rows.map((r) => r.id).sort()).toEqual(all.map((r) => r.id).sort());
  });

  it('SQL text in inputs is only data', async () => {
    const evil = `'); DROP TABLE auth.credentials; --`;
    expect(await asAuth((q) => q('SELECT * FROM auth.begin_login($1)', [evil]))).toEqual([]);
    expect(await asAuth((q) => q('SELECT * FROM auth.session_context($1)', [evil]))).toEqual([]);
    expect(await asAuth((q) => q<{ ok: boolean }>('SELECT auth.set_pin($1, $2, $3) AS ok', [evil, evil, evil]))).toEqual([{ ok: false }]);
    expect(await asAuth((q) => q('SELECT * FROM auth.redeem_enrolment($1, $2)', [evil, evil]))).toEqual([]);
    await expect(
      t.asUser(owner(A), (q) => q('SELECT app.create_enrolment($1, false, $2, $3)', [A.userIds.ventes, evil, evil])),
    ).rejects.toThrow(/invalid_event/);
    const n = await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM auth.credentials'));
    expect(n[0]!.n).toBeGreaterThan(0);
  });
});
