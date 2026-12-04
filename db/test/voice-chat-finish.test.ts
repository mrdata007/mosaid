// 0226 "Parler à Said": the server closes a conversation by the web session's token hash
// (auth.voice_chat_finish_by_token, app_auth only). Checks:
//   - a logout mid-conversation (session revoked) still books the REAL tokens, once;
//   - an expired session too;
//   - another user's, another device's or an unknown token -> not_found, nothing booked;
//   - a second call is a replay; seconds clamped to max_seconds;
//   - a 'lost' conversation (worst case booked by a later begin) gets its real tokens instead;
//   - bad input -> invalid_input; granted to app_auth only.
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;

const MODEL = 'gemini-3.8-live';
const NOTICE = '2026-11-21';
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

const admin = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(sql, params));
const as = <T extends Record<string, unknown>>(who: UserCtx, sql: string, params: unknown[] = []) => t.asUser(who, (q) => q<T>(sql, params));
const asAuth = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_auth');
    return q<T>(sql, params);
  });
const owner = (): UserCtx => ({ userId: A.userIds.owner, companyId: A.companyId, deviceId: A.deviceId });

const begin = async () =>
  (await as<{ session_id: string; max_seconds: number }>(owner(), `SELECT session_id::text AS session_id, max_seconds FROM app.voice_chat_begin($1, 300, 20, 60)`, [MODEL]))[0]!;

/** A web session token for a user on a device of A (hash stored, as the API stores it). */
async function webSession(user: string, device: string): Promise<string> {
  const token = randomUUID();
  await admin(`INSERT INTO auth.credentials (user_id, pin_hash, pin_salt, pin_set_at) VALUES ($1, 'scrypt$h', 's', now()) ON CONFLICT DO NOTHING`, [user]);
  await admin(`INSERT INTO auth.device_secrets (device_id, secret_hash, is_shop) VALUES ($1, $2, false) ON CONFLICT DO NOTHING`, [device, sha(randomUUID())]);
  await admin(`INSERT INTO auth.sessions (token_hash, user_id, company_id, device_id, expires_at) VALUES ($1, $2, $3, $4, now() + interval '1 hour')`, [
    sha(token),
    user,
    A.companyId,
    device,
  ]);
  return token;
}

const finishByToken = async (token: string, id: string, seconds: number, tok: [number, number, number, number], reason = 'user_stop') =>
  (
    await asAuth<{ cost: string; replay: boolean }>(`SELECT cost_micro_usd::text AS cost, replay FROM auth.voice_chat_finish_by_token($1, $2, $3, $4, $5, $6, $7, $8)`, [
      sha(token),
      id,
      seconds,
      ...tok,
      reason,
    ])
  )[0]!;
const usage = () =>
  admin<{ voice_session_id: string; input_tokens: number; output_tokens: number; cost: string; outcome: string }>(
    `SELECT voice_session_id::text AS voice_session_id, input_tokens, output_tokens, cost_micro_usd::text AS cost, outcome FROM ai_usage WHERE company_id = $1 AND task = 'voice_chat'`,
    [A.companyId],
  );
const row = async (id: string) =>
  (await admin<{ ended: boolean; seconds: number | null; end_reason: string | null }>(`SELECT ended_at IS NOT NULL AS ended, seconds, end_reason FROM voice_chat_sessions WHERE id = $1`, [id]))[0]!;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Voix Fin A');
});

afterAll(async () => {
  await t.db.close();
});

beforeEach(async () => {
  await admin(`DELETE FROM ai_usage WHERE company_id = $1`, [A.companyId]);
  await admin(`DELETE FROM voice_chat_sessions WHERE company_id = $1`, [A.companyId]);
  await admin(`UPDATE companies SET plan_state = 'trial', trial_ends_on = app._casablanca_day(now()) + 30 WHERE id = $1`, [A.companyId]);
  await as(owner(), `SELECT app.set_company_voice_chat(true, $1)`, [NOTICE]);
});

describe('auth.voice_chat_finish_by_token (0226)', () => {
  it('logout mid-conversation: the revoked session still books the real tokens, once', async () => {
    const token = await webSession(A.userIds.owner, A.deviceId);
    const s = await begin();
    await asAuth(`SELECT auth.revoke_session($1)`, [sha(token)]);
    // 1 000 x 0.75 + 100 x 3 + 10 x 4.50 + 80 x 12 = 750 + 300 + 45 + 960 micro-USD.
    expect(await finishByToken(token, s.session_id, 42, [1000, 100, 10, 80], 'session_invalid')).toEqual({ cost: '2055', replay: false });
    expect(await row(s.session_id)).toEqual({ ended: true, seconds: 42, end_reason: 'session_invalid' });
    expect(await usage()).toEqual([{ voice_session_id: s.session_id, input_tokens: 1100, output_tokens: 90, cost: '2055', outcome: 'ok' }]);
    // The company is free again at once (not busy for 10 minutes).
    await expect(begin()).resolves.toBeTruthy();
  });

  it('an expired session books too', async () => {
    const token = await webSession(A.userIds.owner, A.deviceId);
    const s = await begin();
    await admin(`UPDATE auth.sessions SET expires_at = now() - interval '1 minute' WHERE token_hash = $1`, [sha(token)]);
    expect((await finishByToken(token, s.session_id, 10, [1, 1, 1, 1])).replay).toBe(false);
    expect((await usage()).length).toBe(1);
  });

  it("another user's, another device's or an unknown token -> not_found, nothing booked", async () => {
    const s = await begin();
    const adminTok = await webSession(A.userIds.admin, A.deviceId);
    const dev = (await admin<{ id: string }>(`INSERT INTO enrolled_devices (company_id, label, enrolled_by) VALUES ($1, 'Autre poste', $2) RETURNING id::text AS id`, [A.companyId, A.userIds.owner]))[0]!.id;
    const otherDevice = await webSession(A.userIds.owner, dev);
    for (const token of [adminTok, otherDevice, randomUUID()]) {
      await expect(finishByToken(token, s.session_id, 10, [1, 1, 1, 1])).rejects.toThrow(/^not_found$/);
    }
    expect(await usage()).toEqual([]);
    expect((await row(s.session_id)).ended).toBe(false);
  });

  it('a second call is a replay that changes nothing; seconds are clamped to max_seconds', async () => {
    const token = await webSession(A.userIds.owner, A.deviceId);
    const s = await begin();
    await finishByToken(token, s.session_id, 9999, [100, 0, 0, 0]);
    expect((await row(s.session_id)).seconds).toBe(s.max_seconds);
    expect(await finishByToken(token, s.session_id, 5, [9, 9, 9, 9], 'cap')).toEqual({ cost: '75', replay: true });
    expect((await usage()).length).toBe(1);
    expect((await row(s.session_id)).end_reason).toBe('user_stop');
  });

  it("a 'lost' conversation (worst case booked by a later begin) gets its real tokens instead, never added", async () => {
    const token = await webSession(A.userIds.owner, A.deviceId);
    const s = await begin();
    await admin(`UPDATE voice_chat_sessions SET started_at = now() - interval '11 minutes' WHERE id = $1`, [s.session_id]);
    const s2 = await begin(); // closes the first one as 'lost' at the worst case
    expect((await row(s.session_id)).end_reason).toBe('lost');
    expect(await finishByToken(token, s.session_id, 60, [10, 10, 10, 10])).toEqual({ cost: '203', replay: false });
    const rows = await usage();
    expect(rows.filter((r) => r.voice_session_id === s.session_id)).toEqual([{ voice_session_id: s.session_id, input_tokens: 20, output_tokens: 20, cost: '203', outcome: 'ok' }]);
    expect((await row(s2.session_id)).ended).toBe(false);
  });

  it("bad input -> invalid_input; the reason 'lost' is the database's own", async () => {
    const token = await webSession(A.userIds.owner, A.deviceId);
    const s = await begin();
    const bad: [string, string, number, [number, number, number, number], string][] = [
      ['not-a-hash', s.session_id, 1, [0, 0, 0, 0], 'user_stop'],
      [sha(token), s.session_id, -1, [0, 0, 0, 0], 'user_stop'],
      [sha(token), s.session_id, 1, [-1, 0, 0, 0], 'user_stop'],
      [sha(token), s.session_id, 1, [0, 0, 0, 0], 'lost'],
      [sha(token), s.session_id, 1, [0, 0, 0, 0], 'Bad Reason'],
    ];
    for (const [hash, id, sec, tok, reason] of bad) {
      await expect(
        asAuth(`SELECT * FROM auth.voice_chat_finish_by_token($1, $2, $3, $4, $5, $6, $7, $8)`, [hash, id, sec, ...tok, reason]),
      ).rejects.toThrow(/^invalid_input$/);
    }
  });

  it("another company's valid token cannot close this company's conversation (guessing the id does not help)", async () => {
    const B = await seedCompany(t, 'Voix Fin B');
    const s = await begin();
    const tokB = randomUUID();
    await admin(`INSERT INTO auth.credentials (user_id, pin_hash, pin_salt, pin_set_at) VALUES ($1, 'scrypt$h', 's', now()) ON CONFLICT DO NOTHING`, [B.userIds.owner]);
    await admin(`INSERT INTO auth.device_secrets (device_id, secret_hash, is_shop) VALUES ($1, $2, false) ON CONFLICT DO NOTHING`, [B.deviceId, sha(randomUUID())]);
    await admin(`INSERT INTO auth.sessions (token_hash, user_id, company_id, device_id, expires_at) VALUES ($1, $2, $3, $4, now() + interval '1 hour')`, [
      sha(tokB),
      B.userIds.owner,
      B.companyId,
      B.deviceId,
    ]);
    await expect(finishByToken(tokB, s.session_id, 10, [1, 1, 1, 1])).rejects.toThrow(/^not_found$/);
    expect((await row(s.session_id)).ended).toBe(false);
    expect(await usage()).toEqual([]);
  });

  it('granted to app_auth only', async () => {
    const r = await admin<{ role: string; ok: boolean }>(
      `SELECT r AS role, has_function_privilege(r, 'auth.voice_chat_finish_by_token(text, uuid, integer, bigint, bigint, bigint, bigint, text)', 'EXECUTE') AS ok
         FROM unnest(ARRAY['app_auth', 'app_user']) r ORDER BY r`,
    );
    expect(r).toEqual([
      { role: 'app_auth', ok: true },
      { role: 'app_user', ok: false },
    ]);
  });
});

describe('auth.voice_chat_alive (0226): may a live conversation go on?', () => {
  const alive = async (token: string, id: string) =>
    (await asAuth<{ state: string; company_id: string | null }>(`SELECT state, company_id::text AS company_id FROM auth.voice_chat_alive($1, $2)`, [sha(token), id]))[0]!;

  it("ok for the owner's open conversation, with the company id", async () => {
    const token = await webSession(A.userIds.owner, A.deviceId);
    const s = await begin();
    expect(await alive(token, s.session_id)).toEqual({ state: 'ok', company_id: A.companyId });
  });

  it('logout, expiry or a revoked device -> session_invalid', async () => {
    for (const kill of [
      (tok: string) => asAuth(`SELECT auth.revoke_session($1)`, [sha(tok)]),
      (tok: string) => admin(`UPDATE auth.sessions SET expires_at = now() - interval '1 second' WHERE token_hash = $1`, [sha(tok)]),
    ]) {
      await admin(`DELETE FROM voice_chat_sessions WHERE company_id = $1`, [A.companyId]);
      const token = await webSession(A.userIds.owner, A.deviceId);
      const s = await begin();
      await kill(token);
      expect((await alive(token, s.session_id)).state).toBe('session_invalid');
    }
    await admin(`DELETE FROM voice_chat_sessions WHERE company_id = $1`, [A.companyId]);
    const token = await webSession(A.userIds.owner, A.deviceId);
    const s = await begin();
    await admin(`UPDATE enrolled_devices SET revoked_at = now() WHERE id = $1`, [A.deviceId]);
    try {
      expect((await alive(token, s.session_id)).state).toBe('session_invalid');
    } finally {
      await admin(`UPDATE enrolled_devices SET revoked_at = NULL WHERE id = $1`, [A.deviceId]);
    }
  });

  it('the switch turned off -> voice_chat_off', async () => {
    const token = await webSession(A.userIds.owner, A.deviceId);
    const s = await begin();
    await as(owner(), `SELECT app.set_company_voice_chat(false, NULL)`);
    expect(await alive(token, s.session_id)).toEqual({ state: 'voice_chat_off', company_id: A.companyId });
  });

  it('an admin: ok while the role holds users.manage; removed mid-conversation -> forbidden_role (0502)', async () => {
    const token = await webSession(A.userIds.admin, A.deviceId);
    const s = (await as<{ session_id: string; max_seconds: number }>({ userId: A.userIds.admin, companyId: A.companyId }, `SELECT session_id::text AS session_id, max_seconds FROM app.voice_chat_begin($1, 300, 20, 60)`, [MODEL]))[0]!;
    expect((await alive(token, s.session_id)).state).toBe('ok');
    const adminRole = (await admin<{ id: string }>(`SELECT role_id::text AS id FROM memberships WHERE company_id = $1 AND user_id = $2`, [A.companyId, A.userIds.admin]))[0]!.id;
    await admin(`DELETE FROM role_permissions WHERE role_id = $1 AND permission_code = 'users.manage'`, [adminRole]);
    try {
      expect((await alive(token, s.session_id)).state).toBe('forbidden_role');
    } finally {
      await admin(`INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, 'users.manage') ON CONFLICT DO NOTHING`, [A.companyId, adminRole]);
    }
  });

  it('the user is no longer owner (a second owner takes over, the first is demoted to a role without users.manage) -> forbidden_role', async () => {
    const token = await webSession(A.userIds.owner, A.deviceId);
    const s = await begin();
    const role = async (u: string) => (await admin<{ id: string }>(`SELECT role_id::text AS id FROM memberships WHERE company_id = $1 AND user_id = $2`, [A.companyId, u]))[0]!.id;
    const ownerRole = await role(A.userIds.owner);
    const adminRole = await role(A.userIds.admin);
    const lowRole = await role(A.userIds.finance);
    // Swap ownership cleanly in one statement while demoting the original owner to a role without users.manage.
    await admin(
      `UPDATE memberships
          SET role_id = CASE WHEN user_id = $2 THEN $4::uuid ELSE $5::uuid END
        WHERE company_id = $1 AND user_id IN ($2, $3)`,
      [A.companyId, A.userIds.admin, A.userIds.owner, ownerRole, lowRole],
    );
    try {
      expect((await alive(token, s.session_id)).state).toBe('forbidden_role');
    } finally {
      await admin(
        `UPDATE memberships
            SET role_id = CASE WHEN user_id = $2 THEN $4::uuid ELSE $5::uuid END
          WHERE company_id = $1 AND user_id IN ($2, $3)`,
        [A.companyId, A.userIds.owner, A.userIds.admin, ownerRole, adminRole],
      );
    }
  });

  it("a closed conversation or another user's -> ended; granted to app_auth only", async () => {
    const token = await webSession(A.userIds.owner, A.deviceId);
    const adminTok = await webSession(A.userIds.admin, A.deviceId);
    const s = await begin();
    expect((await alive(adminTok, s.session_id)).state).toBe('ended');
    await finishByToken(token, s.session_id, 5, [1, 1, 1, 1]);
    expect((await alive(token, s.session_id)).state).toBe('ended');
    const r = await admin<{ ok: boolean }>(`SELECT has_function_privilege('app_user', 'auth.voice_chat_alive(text, uuid)', 'EXECUTE') AS ok`);
    expect(r[0]!.ok).toBe(false);
  });
});
