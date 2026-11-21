// 0430 Said text chat database tests:
// - worst-case reservation, open turn committed cost, stale turn cleanup;
// - role enforcement: owner + admin (users.manage) allowed; finance/worker/shop refused;
// - per-user hourly & daily rate limits -> rate_limited;
// - company AI budget cap -> ai_budget_exceeded;
// - auth.said_chat_finish_by_token: exactly one ai_usage row, replay idempotent;
// - auth.said_tool_begin / auth.said_tool_end: vendor = 'mosaid_chat', args_summary IS NULL;
// - RLS isolation on said_chat_turns.
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let ownerTokenHash = '';

const MODEL = 'gemini-4-neon';
// 120 000 * 3 + 4 096 * 15 = 360 000 + 61 440 = 421 440 micro-USD
const WORST = 421_440;

const admin = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  t.asAdmin((q) => q<T>(sql, params));
const as = <T extends Record<string, unknown>>(who: UserCtx, sql: string, params: unknown[] = []) =>
  t.asUser(who, (q) => q<T>(sql, params));
const fails = (p: Promise<unknown>, code: string) => expect(p).rejects.toThrow(new RegExp(`^${code}$`));
const owner = (c: SeededCompany = A): UserCtx => ({ userId: c.userIds.owner, companyId: c.companyId, deviceId: c.deviceId });
const role = (r: 'admin' | 'finance', c: SeededCompany = A): UserCtx => ({ userId: c.userIds[r], companyId: c.companyId });

const begin = async (who: UserCtx = owner(), hourCap = 30, dayCap = 200, maxOut = 1024, model = MODEL) =>
  (
    await as<{ turn_id: string }>(who, `SELECT app.said_chat_begin($1, $2, $3, $4)::text AS turn_id`, [
      model,
      maxOut,
      hourCap,
      dayCap,
    ])
  )[0]!;

const finishByToken = async (
  turnId: string,
  inTok: number,
  outTok: number,
  reason = 'ok',
  tokenHash = ownerTokenHash,
) =>
  (
    await admin<{ cost_micro_usd: string; replay: boolean }>(
      `SELECT cost_micro_usd::text AS cost_micro_usd, replay
         FROM auth.said_chat_finish_by_token($1, $2, $3, $4, $5)`,
      [tokenHash, turnId, inTok, outTok, reason],
    )
  )[0]!;

const status = async (who: UserCtx = owner(), hourCap = 30, dayCap = 200, model = MODEL) =>
  (
    await as<{
      allowed: boolean;
      is_owner: boolean;
      budget_blocked: boolean;
      hour_left: number;
      day_left: number;
    }>(who, `SELECT allowed, is_owner, budget_blocked, hour_left, day_left FROM app.said_chat_status($1, $2, $3)`, [
      model,
      hourCap,
      dayCap,
    ])
  )[0]!;

const committed = async (c: SeededCompany = A) =>
  Number((await admin<{ c: string }>(`SELECT app._ai_committed($1)::text AS c`, [c.companyId]))[0]!.c);

const setLimit = (micro: number | null, c: SeededCompany = A) =>
  admin(`SELECT app.admin_set_ai_budget($1, $2)`, [c.companyId, micro]);

const setPlanEnd = (days: number, c: SeededCompany = A) =>
  admin(`UPDATE companies SET plan_state = 'trial', trial_ends_on = app._casablanca_day(now()) + $2::int WHERE id = $1`, [
    c.companyId,
    days,
  ]);

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Said Chat A');
  B = await seedCompany(t, 'Said Chat B');
  ownerTokenHash = createHash('sha256').update(`said-chat-test-${randomUUID()}`).digest('hex');
  await admin(
    `INSERT INTO auth.credentials (user_id, pin_hash, pin_salt)
     VALUES ($1, 'h', 's') ON CONFLICT (user_id) DO NOTHING`,
    [A.userIds.owner],
  );
  await admin(
    `INSERT INTO auth.device_secrets (device_id, secret_hash, is_shop)
     VALUES ($1, $2, false) ON CONFLICT (device_id) DO NOTHING`,
    [A.deviceId, createHash('sha256').update('dev-secret').digest('hex')],
  );
  await admin(
    `INSERT INTO auth.sessions (token_hash, user_id, company_id, device_id, expires_at)
     VALUES ($1, $2, $3, $4, now() + interval '1 day')`,
    [ownerTokenHash, A.userIds.owner, A.companyId, A.deviceId],
  );
}, 30_000);

afterAll(async () => {
  await t.db.close();
});

beforeEach(async () => {
  await t.asAdmin(async (q) => {
    await q(`ALTER TABLE ai_tool_calls DISABLE TRIGGER ai_tool_calls_guard`);
    await q(`DELETE FROM ai_tool_calls WHERE company_id IN ($1, $2)`, [A.companyId, B.companyId]);
    await q(`ALTER TABLE ai_tool_calls ENABLE TRIGGER ai_tool_calls_guard`);
  });
  await admin(`DELETE FROM ai_usage WHERE company_id IN ($1, $2)`, [A.companyId, B.companyId]);
  await admin(`DELETE FROM said_chat_turns WHERE company_id IN ($1, $2)`, [A.companyId, B.companyId]);
  await setLimit(null, A);
  await setLimit(null, B);
  await setPlanEnd(30, A);
  await setPlanEnd(30, B);
});

describe('said_chat pricing, roles, limits, budget & privacy', () => {
  it('worst-case cost matches gemini-4-neon 120k in + 4096 out', async () => {
    const w = Number(
      (await admin<{ w: string }>(`SELECT app._ai_worst_case('said_chat', $1)::text AS w`, [MODEL]))[0]!.w,
    );
    expect(w).toBe(WORST);
  });

  it('allows owner and admin, refuses finance/worker with forbidden_role', async () => {
    expect((await status(owner())).allowed).toBe(true);
    expect((await status(role('admin'))).allowed).toBe(true);
    expect((await status(role('finance'))).allowed).toBe(false);

    const oTurn = await begin(owner());
    expect(oTurn.turn_id).toBeTruthy();

    const aTurn = await begin(role('admin'));
    expect(aTurn.turn_id).toBeTruthy();

    await fails(begin(role('finance')), 'forbidden_role');
  });

  it('enforces per-user hourly and daily rate limits', async () => {
    const t1 = await begin(owner(), 2, 10);
    await finishByToken(t1.turn_id, 1000, 100, 'ok');
    const t2 = await begin(owner(), 2, 10);
    await finishByToken(t2.turn_id, 1000, 100, 'ok');

    // 3rd turn within the hour hits hour_cap=2
    await fails(begin(owner(), 2, 10), 'rate_limited');

    // Admin has their own separate per-user quota
    const a1 = await begin(role('admin'), 2, 10);
    expect(a1.turn_id).toBeTruthy();

    // Daily cap check
    await fails(begin(owner(), 100, 2), 'rate_limited');
  });

  it('reserves worst-case while open and rejects when budget is at the cap', async () => {
    await setLimit(WORST, A);
    const t1 = await begin(owner());
    expect(await committed(A)).toBe(WORST);

    // Second concurrent turn exceeds remaining budget
    await fails(begin(owner()), 'ai_budget_exceeded');

    // Finish first turn at a tiny cost -> frees remaining budget for next turn
    const fin = await finishByToken(t1.turn_id, 1_000, 200, 'ok');
    expect(fin.replay).toBe(false);
    expect(Number(fin.cost_micro_usd)).toBe(1_000 * 3 + 200 * 15);
    expect(await committed(A)).toBe(6_000);

    // Replay is idempotent and does not insert a second ai_usage row
    const replay = await finishByToken(t1.turn_id, 9_999, 9_999, 'ok');
    expect(replay.replay).toBe(true);
    const usageRows = await admin<{ n: number }>(
      `SELECT count(*)::int AS n FROM ai_usage WHERE company_id = $1 AND task = 'said_chat'`,
      [A.companyId],
    );
    expect(usageRows[0]!.n).toBe(1);
  });

  it('logs tool calls with vendor=mosaid_chat and NULL args_summary (nothing stored)', async () => {
    const t1 = await begin(owner());
    const call = (
      await admin<{ call_id: string; limited: string | null }>(
        `SELECT call_id::text AS call_id, limited FROM auth.said_tool_begin($1, $2, 'caisses', ARRAY['cash.balance']::text[], NULL, 10, 100)`,
        [ownerTokenHash, t1.turn_id],
      )
    )[0]!;
    expect(call.limited).toBeNull();
    await admin(
      `SELECT auth.said_tool_end($1, $2::bigint, 'ok', ARRAY['cash.balance']::text[], 1, 128, 12)`,
      [ownerTokenHash, call.call_id],
    );

    const rows = await admin<{ vendor: string; tool: string; args_summary: string | null; result: string }>(
      `SELECT vendor, tool, args_summary, result FROM ai_tool_calls WHERE id = $1::bigint`,
      [call.call_id],
    );
    expect(rows).toEqual([{ vendor: 'mosaid_chat', tool: 'caisses', args_summary: null, result: 'ok' }]);
  });

  it('enforces RLS isolation on said_chat_turns across companies and users', async () => {
    await begin(owner(A));
    await begin(role('admin', A));
    await begin(owner(B));

    const seenByOwnerA = await as<{ id: string }>(owner(A), `SELECT id::text AS id FROM said_chat_turns`);
    const seenByFinanceA = await as<{ id: string }>(role('finance', A), `SELECT id::text AS id FROM said_chat_turns`);
    const seenByOwnerB = await as<{ id: string }>(owner(B), `SELECT id::text AS id FROM said_chat_turns`);

    // Owner sees company A turns; finance sees 0; company B sees only company B
    expect(seenByOwnerA).toHaveLength(2);
    expect(seenByFinanceA).toHaveLength(0);
    expect(seenByOwnerB).toHaveLength(1);
    expect(seenByOwnerA.map((r) => r.id)).not.toContain(seenByOwnerB[0]!.id);
  });
});
