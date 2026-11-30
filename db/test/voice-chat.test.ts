// 0225 "Parler à Said" (REVIEW STOP: AI path, money, company data). The database side of a spoken
// conversation on Gemini Live (plan 2026-11-21-voice-chat-gemini-live.md §3.3, §3.4, §5 "Database (S1)"):
//   - the live price (four prices), the worst case of one conversation, open conversations in _ai_committed;
//   - voice_chat_begin: every refusal with its code, no session row, nothing reserved; max_seconds;
//   - voice_chat_finish: one ai_usage row per conversation, a second call is a replay, seconds clamped;
//   - a conversation left open > 10 minutes is closed at its worst case by the next begin (a late finish
//     replaces that estimate);
//   - the company switch (owner or admin (users.manage, 0502), audited), RLS on the sessions, grants.
// The fresh-PIN rule of company.enable_voice_chat is the API's (api/test/voice-chat-ops.test.ts).
import { createHash, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;

const MODEL = 'gemini-3.8-live';
// 120 000 x 0.75 + 7 500 x 3 + 2 000 x 4.50 + 7 500 x 12 micro-USD.
const WORST = 90_000 + 22_500 + 9_000 + 90_000;
const NOTICE = '2026-11-21';

const admin = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(sql, params));
const as = <T extends Record<string, unknown>>(who: UserCtx, sql: string, params: unknown[] = []) => t.asUser(who, (q) => q<T>(sql, params));
const fails = (p: Promise<unknown>, code: string) => expect(p).rejects.toThrow(new RegExp(`^${code}$`));
const owner = (c: SeededCompany = A): UserCtx => ({ userId: c.userIds.owner, companyId: c.companyId, deviceId: c.deviceId });
const role = (r: 'admin' | 'finance', c: SeededCompany = A): UserCtx => ({ userId: c.userIds[r], companyId: c.companyId });

const begin = async (who: UserCtx = owner(), caps: [number, number, number] = [300, 20, 60], model = MODEL) =>
  (
    await as<{ session_id: string; max_seconds: number }>(who, `SELECT session_id::text AS session_id, max_seconds FROM app.voice_chat_begin($1, $2, $3, $4)`, [
      model,
      ...caps,
    ])
  )[0]!;
const finish = async (id: string, seconds: number, tok: [number, number, number, number], reason = 'user_stop', who: UserCtx = owner()) =>
  (
    await as<{ cost: string; replay: boolean }>(who, `SELECT cost_micro_usd::text AS cost, replay FROM app.voice_chat_finish($1, $2, $3, $4, $5, $6, $7)`, [
      id,
      seconds,
      ...tok,
      reason,
    ])
  )[0]!;
const committed = async (c: SeededCompany = A) => Number((await admin<{ c: string }>(`SELECT app._ai_committed($1)::text AS c`, [c.companyId]))[0]!.c);
const sessions = async (c: SeededCompany = A) => (await admin<{ n: number }>(`SELECT count(*)::int AS n FROM voice_chat_sessions WHERE company_id = $1`, [c.companyId]))[0]!.n;
const usage = (c: SeededCompany = A) =>
  admin<{ voice_session_id: string; input_tokens: number; output_tokens: number; cost: string; outcome: string; model: string; user_id: string }>(
    `SELECT voice_session_id::text AS voice_session_id, input_tokens, output_tokens, cost_micro_usd::text AS cost, outcome, model, user_id::text AS user_id
       FROM ai_usage WHERE company_id = $1 AND task = 'voice_chat' ORDER BY created_at, id`,
    [c.companyId],
  );
const setLimit = (micro: number | null, c: SeededCompany = A) => admin(`SELECT app.admin_set_ai_budget($1, $2)`, [c.companyId, micro]);
const switchOn = (c: SeededCompany = A) => as(owner(c), `SELECT app.set_company_voice_chat(true, $1)`, [NOTICE]);
const setPlanEnd = (days: number, c: SeededCompany = A) =>
  admin(`UPDATE companies SET plan_state = 'trial', trial_ends_on = app._casablanca_day(now()) + $2::int WHERE id = $1`, [c.companyId, days]);
/** A closed conversation of `seconds`, started `ago` before now (admin: the past). */
const pastSession = (seconds: number, ago: string, c: SeededCompany = A) =>
  admin(
    `INSERT INTO voice_chat_sessions (company_id, user_id, model, max_seconds, started_at, ended_at, seconds, end_reason, cost_micro_usd)
     VALUES ($1, $2, $3, 540, now() - $4::interval, now() - $4::interval + interval '1 minute', $5, 'user_stop', 0)`,
    [c.companyId, c.userIds.owner, MODEL, ago, seconds],
  );
/** Start of today in Casablanca, as seen by the database. */
const sinceDayStart = async () =>
  (await admin<{ s: string }>(`SELECT (now() - (date_trunc('day', now() AT TIME ZONE 'Africa/Casablanca') AT TIME ZONE 'Africa/Casablanca'))::text AS s`))[0]!.s;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Voix Chat A');
  B = await seedCompany(t, 'Voix Chat B');
});

afterAll(async () => {
  await t.db.close();
});

/** Each test starts from a clean company A: switch on, no conversation, no AI cost, default budget, plan full. */
beforeEach(async () => {
  // The voice tool log points at the conversations (append-only table: guard off for the clean-up).
  await t.asAdmin(async (q) => {
    await q(`ALTER TABLE ai_tool_calls DISABLE TRIGGER ai_tool_calls_guard`);
    await q(`DELETE FROM ai_tool_calls WHERE company_id = $1 AND voice_session_id IS NOT NULL`, [A.companyId]);
    await q(`ALTER TABLE ai_tool_calls ENABLE TRIGGER ai_tool_calls_guard`);
  });
  await admin(`DELETE FROM ai_usage WHERE company_id = $1`, [A.companyId]);
  await admin(`DELETE FROM voice_chat_sessions WHERE company_id = $1`, [A.companyId]);
  await setLimit(null);
  await setPlanEnd(30);
  await switchOn();
});

describe('price, worst case, grants', () => {
  it('live price: four prices per million, rounded up to the micro-dollar; unknown model -> invalid_input', async () => {
    const c = async (m: string, a: number, b: number, d: number, e: number) =>
      Number((await admin<{ c: string }>(`SELECT app._ai_live_cost_micro($1, $2, $3, $4, $5)::text AS c`, [m, a, b, d, e]))[0]!.c);
    expect(await c(MODEL, 1_000_000, 0, 0, 0)).toBe(750_000);
    expect(await c(MODEL, 0, 1_000_000, 0, 0)).toBe(3_000_000);
    expect(await c(MODEL, 0, 0, 1_000_000, 0)).toBe(4_500_000);
    expect(await c(MODEL, 0, 0, 0, 1_000_000)).toBe(12_000_000);
    expect(await c(MODEL, 1, 0, 0, 0)).toBe(1); // 0.75 -> 1
    expect(await c(MODEL, 0, 0, 1, 0)).toBe(5); // 4.5 -> 5
    expect(await c(MODEL, 0, 0, 0, 0)).toBe(0);
    await fails(c('gemini-9-live', 1, 1, 1, 1), 'invalid_input');
  });

  it("worst case of a conversation = 120 000 + 7 500 + 2 000 + 7 500 at the live price (≈ $0.21); the other tasks unchanged", async () => {
    const w = async (task: string, m: string) => Number((await admin<{ w: string }>(`SELECT app._ai_worst_case($1, $2)::text AS w`, [task, m]))[0]!.w);
    expect(await w('voice_chat', MODEL)).toBe(WORST);
    expect(WORST).toBe(211_500);
    expect(await w('tender_read', 'claude-opus-5-5')).toBe(400_000 * 4 + 16_000 * 20);
    expect(await w('inbox_read', 'claude-opus-5-5')).toBe(120_000 * 4 + 4_000 * 20);
    expect(await w('inbox_read', 'gemini-4-neon')).toBe(120_000 * 3 + 16_000 * 15);
    await fails(w('voice_chat', 'claude-opus-5-5'), 'invalid_input');
  });

  it('grants: the four callable functions to app_user; the helpers to nobody', async () => {
    const fns = await admin<{ name: string; app_user: boolean; pub: boolean }>(`
      SELECT p.proname AS name, has_function_privilege('app_user', p.oid, 'EXECUTE') AS app_user,
             EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee = 0) AS pub
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'app' AND p.proname IN ('voice_chat_begin', 'voice_chat_finish', 'voice_chat_status', 'set_company_voice_chat',
                                                 '_ai_live_cost_micro', '_voice_chat_dead', '_voice_chat_used', '_voice_chat_day_start')
       ORDER BY 1`);
    expect(fns.map((f) => [f.name, f.app_user, f.pub])).toEqual([
      ['_ai_live_cost_micro', false, false],
      ['_voice_chat_day_start', false, false],
      ['_voice_chat_dead', false, false],
      ['_voice_chat_used', false, false],
      ['set_company_voice_chat', true, false],
      ['voice_chat_begin', true, false],
      ['voice_chat_finish', true, false],
      ['voice_chat_status', true, false],
    ]);
    // Written only by the functions: app_user has no write on the table, nor on ai_usage.
    await expect(as(owner(), `INSERT INTO voice_chat_sessions (company_id, user_id, model, max_seconds) VALUES ($1, $2, $3, 60)`, [A.companyId, A.userIds.owner, MODEL])).rejects.toThrow(
      /permission denied/,
    );
    await expect(as(owner(), `UPDATE companies SET voice_chat = false WHERE id = $1`, [A.companyId])).rejects.toThrow(/permission denied/);
  });
});

describe('begin: refusals (each with its code, no session row, nothing reserved)', () => {
  const refused = async (code: string, run: () => Promise<unknown>) => {
    const n = await sessions();
    const c = await committed();
    await fails(run(), code);
    expect(await sessions()).toBe(n);
    expect(await committed()).toBe(c);
  };

  it('not the owner nor an admin (users.manage) -> forbidden_role', async () => {
    await refused('forbidden_role', () => begin(role('finance')));
  });

  it('an admin (role holding users.manage) may begin; the spend limits are per company (a second one is busy)', async () => {
    const s = await begin(role('admin'));
    expect(s.max_seconds).toBe(300);
    await refused('voice_chat_busy', () => begin(owner()));
    await finish(s.session_id, 10, [0, 0, 0, 0], 'user_stop', role('admin'));
    const row = (await admin<{ user_id: string }>(`SELECT user_id::text AS user_id FROM voice_chat_sessions WHERE id = $1`, [s.session_id]))[0]!;
    expect(row.user_id).toBe(A.userIds.admin);
  });

  it('the owner on a shop (shared) device -> forbidden_role', async () => {
    const shop = (
      await admin<{ id: string }>(`INSERT INTO enrolled_devices (company_id, label, enrolled_by) VALUES ($1, 'Caisse', $2) RETURNING id::text AS id`, [
        A.companyId,
        A.userIds.owner,
      ])
    )[0]!.id;
    await admin(`UPDATE enrolled_devices SET kind = 'shop' WHERE id = $1`, [shop]);
    await refused('forbidden_role', () => begin({ ...owner(), deviceId: shop }));
  });

  it('switch off -> voice_chat_off', async () => {
    await as(owner(), `SELECT app.set_company_voice_chat(false, NULL)`);
    await refused('voice_chat_off', () => begin());
  });

  it('plan not full: read-only -> account_read_only, blocked -> account_blocked', async () => {
    await setPlanEnd(-5);
    await refused('account_read_only', () => begin());
    await setPlanEnd(-31);
    await refused('account_blocked', () => begin());
  });

  it('budget short -> ai_budget_exceeded', async () => {
    await setLimit(WORST - 1);
    await refused('ai_budget_exceeded', () => begin());
    await setLimit(WORST);
    expect((await begin()).max_seconds).toBe(300);
  });

  it('month minutes used -> voice_minutes_reached; day minutes used -> voice_minutes_reached', async () => {
    // 60 minutes this month (earlier today: also today).
    await pastSession(540, '1 second');
    await refused('voice_minutes_reached', () => begin(owner(), [300, 20, 9]));
    // 9 minutes used today: a 9-minute day cap is used up, a 10-minute one leaves 60 s.
    await refused('voice_minutes_reached', () => begin(owner(), [300, 9, 60]));
    expect((await begin(owner(), [300, 10, 60])).max_seconds).toBe(60);
  });

  it('less than 10 seconds left counts as used up', async () => {
    await pastSession(531, '1 second');
    await refused('voice_minutes_reached', () => begin(owner(), [300, 9, 60]));
  });

  it('a second open conversation of the company -> voice_chat_busy', async () => {
    await begin();
    await refused('voice_chat_busy', () => begin());
  });

  it('bad caps or an unpriced model -> invalid_input', async () => {
    await refused('invalid_input', () => begin(owner(), [5, 20, 60]));
    await refused('invalid_input', () => begin(owner(), [600, 20, 60]));
    await refused('invalid_input', () => begin(owner(), [300, 0, 60]));
    await refused('invalid_input', () => begin(owner(), [300, 20, 60], 'claude-opus-5-5'));
  });
});

describe('begin and finish', () => {
  it('begin: one open row for the owner and his device; max_seconds = least(session cap, month left, day left)', async () => {
    const s = await begin();
    expect(s.max_seconds).toBe(300);
    const row = (await admin<Record<string, unknown>>(`SELECT * FROM voice_chat_sessions WHERE id = $1`, [s.session_id]))[0]!;
    expect(row).toMatchObject({ company_id: A.companyId, user_id: A.userIds.owner, device_id: A.deviceId, model: MODEL, max_seconds: 300, ended_at: null, seconds: null });
    await finish(s.session_id, 200, [0, 0, 0, 0]);
    // Month cap 60 minutes, 200 s used: 3 400 s left -> the session cap. Month cap 4 min -> 40 s.
    expect((await begin(owner(), [300, 20, 4])).max_seconds).toBe(40);
  });

  it('an open conversation counts at its worst case in _ai_committed; after finish only the real cost counts', async () => {
    const before = await committed();
    const s = await begin();
    expect(await committed()).toBe(before + WORST);
    const r = await finish(s.session_id, 120, [3000, 3000, 400, 3000]);
    const cost = Math.ceil(3000 * 0.75 + 3000 * 3 + 400 * 4.5 + 3000 * 12);
    expect(r).toEqual({ cost: String(cost), replay: false });
    expect(await committed()).toBe(before + cost);
  });

  it('two begin on the last dollar: the first passes, the second is refused (busy or budget), one row', async () => {
    await setLimit(WORST + WORST / 2);
    const n = await sessions();
    await begin();
    await fails(begin(), 'voice_chat_busy');
    expect(await sessions()).toBe(n + 1);
    // Another task on the same budget cannot pass the last dollar either while the conversation is open.
    const left = (await admin<{ ok: boolean }>(`SELECT app._ai_committed($1) + $2::bigint <= app._ai_limit($1) AS ok`, [A.companyId, WORST]))[0]!.ok;
    expect(left).toBe(false);
  });

  it('begin takes the company budget lock (the one of 0140) before it checks', async () => {
    const locks = await t.asUser(owner(), async (q) => {
      await q(`SELECT * FROM app.voice_chat_begin($1, 300, 20, 60)`, [MODEL]);
      return q<{ n: number }>(`SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND pid = pg_backend_pid()`);
    });
    expect(locks[0]!.n).toBeGreaterThan(0);
  });

  it('finish twice = one ai_usage row; the second is a replay that changes nothing; seconds clamped to max_seconds', async () => {
    const s = await begin(owner(), [120, 20, 60]);
    const r1 = await finish(s.session_id, 999, [1000, 2000, 300, 4000], 'cap');
    const r2 = await finish(s.session_id, 10, [9, 9, 9, 9], 'user_stop');
    expect(r2).toEqual({ cost: r1.cost, replay: true });
    const u = await usage();
    expect(u).toEqual([
      { voice_session_id: s.session_id, input_tokens: 3000, output_tokens: 4300, cost: r1.cost, outcome: 'ok', model: MODEL, user_id: A.userIds.owner },
    ]);
    expect(Number(r1.cost)).toBe(Math.ceil(1000 * 0.75 + 2000 * 3 + 300 * 4.5 + 4000 * 12));
    const row = (await admin<Record<string, unknown>>(`SELECT seconds, end_reason, text_in_tokens, audio_out_tokens FROM voice_chat_sessions WHERE id = $1`, [s.session_id]))[0]!;
    expect(row).toEqual({ seconds: 120, end_reason: 'cap', text_in_tokens: 1000, audio_out_tokens: 4000 });
  });

  it('Google never answered: finish with no token frees the reserve, one echec row at 0', async () => {
    const before = await committed();
    const s = await begin();
    await finish(s.session_id, 0, [0, 0, 0, 0], 'upstream_error');
    expect(await committed()).toBe(before);
    expect((await usage()).map((u) => [u.cost, u.outcome])).toEqual([['0', 'echec']]);
  });

  it("finish: only the caller's own conversation (else not_found); bad input -> invalid_input", async () => {
    const s = await begin();
    await fails(finish(s.session_id, 10, [1, 1, 1, 1], 'user_stop', role('admin')), 'not_found');
    await fails(finish(s.session_id, 10, [1, 1, 1, 1], 'user_stop', owner(B)), 'not_found');
    await fails(finish(randomUUID(), 10, [1, 1, 1, 1]), 'not_found');
    await fails(finish(s.session_id, -1, [1, 1, 1, 1]), 'invalid_input');
    await fails(finish(s.session_id, 10, [-1, 1, 1, 1]), 'invalid_input');
    await fails(finish(s.session_id, 10, [1, 1, 1, 1], 'lost'), 'invalid_input');
    await fails(finish(s.session_id, 10, [1, 1, 1, 1], 'Bad Reason'), 'invalid_input');
    expect(await usage()).toEqual([]);
  });

  it('a conversation open for more than 10 minutes is closed at its worst case by the next begin; a late finish replaces it', async () => {
    const s = await begin();
    await admin(`UPDATE voice_chat_sessions SET started_at = now() - interval '11 minutes' WHERE id = $1`, [s.session_id]);
    const s2 = await begin();
    expect(s2.session_id).not.toBe(s.session_id);
    const dead = (await admin<Record<string, unknown>>(`SELECT seconds, end_reason, cost_micro_usd::text AS cost FROM voice_chat_sessions WHERE id = $1`, [s.session_id]))[0]!;
    expect(dead).toEqual({ seconds: 300, end_reason: 'lost', cost: String(WORST) });
    expect(await usage()).toEqual([
      { voice_session_id: s.session_id, input_tokens: 127_500, output_tokens: 9_500, cost: String(WORST), outcome: 'echec', model: MODEL, user_id: A.userIds.owner },
    ]);
    // The lost one counts as spent (worst case), the new one as in progress.
    const spent = Number((await admin<{ c: string }>(`SELECT app._ai_spent($1)::text AS c`, [A.companyId]))[0]!.c);
    expect(spent).toBe(WORST);
    expect(await committed()).toBe(WORST * 2);
    // The old server comes back and reports: its real tokens replace the estimate, never added.
    const late = await finish(s.session_id, 250, [100, 100, 100, 100], 'user_stop');
    expect(late.replay).toBe(false);
    const u = (await usage()).filter((x) => x.voice_session_id === s.session_id);
    expect(u.map((x) => [x.input_tokens, x.output_tokens, x.outcome])).toEqual([[200, 200, 'ok']]);
    // Then it is closed like any other.
    expect((await finish(s.session_id, 1, [1, 1, 1, 1])).replay).toBe(true);
  });

  it('a conversation open less than 10 minutes is not closed (busy)', async () => {
    const s = await begin();
    await admin(`UPDATE voice_chat_sessions SET started_at = now() - interval '9 minutes' WHERE id = $1`, [s.session_id]);
    await fails(begin(), 'voice_chat_busy');
    expect(await usage()).toEqual([]);
  });

  it('an open conversation older than 15 minutes no longer counts as in progress (0200 rule)', async () => {
    const before = await committed();
    const s = await begin();
    await admin(`UPDATE voice_chat_sessions SET started_at = now() - interval '16 minutes' WHERE id = $1`, [s.session_id]);
    expect(await committed()).toBe(before);
  });
});

describe('status', () => {
  const status = async (who: UserCtx = owner(), caps: [number, number] = [20, 60]) =>
    (await as<Record<string, unknown>>(who, `SELECT * FROM app.voice_chat_status($1, $2, $3)`, [MODEL, ...caps]))[0]!;

  it('any member: on, is_owner, seconds left this month / today, busy, budget blocked', async () => {
    expect(await status()).toEqual({ enabled: true, is_owner: true, month_seconds_left: 3600, day_seconds_left: 1200, busy: false, budget_blocked: false });
    await pastSession(100, '1 second');
    const s = await begin();
    expect(await status(role('admin'))).toMatchObject({ is_owner: true });
    expect(await status(role('finance'))).toEqual({
      enabled: true,
      is_owner: false,
      month_seconds_left: 3600 - 100 - 300,
      day_seconds_left: 1200 - 100 - 300,
      busy: true,
      budget_blocked: false,
    });
    await finish(s.session_id, 50, [0, 0, 0, 0]);
    await setLimit(WORST - 1);
    expect(await status()).toMatchObject({ month_seconds_left: 3600 - 150, busy: false, budget_blocked: true });
    await as(owner(), `SELECT app.set_company_voice_chat(false, NULL)`);
    expect((await status()).enabled).toBe(false);
  });

  it('minutes of an earlier day count for the month only', async () => {
    const since = await sinceDayStart();
    // Started 1 minute before today's start (Casablanca): yesterday, unless today is the 1st of the month.
    await admin(
      `INSERT INTO voice_chat_sessions (company_id, user_id, model, max_seconds, started_at, ended_at, seconds, end_reason, cost_micro_usd)
       VALUES ($1, $2, $3, 540, now() - $4::interval - interval '1 minute', now() - $4::interval, 200, 'user_stop', 0)`,
      [A.companyId, A.userIds.owner, MODEL, since],
    );
    const firstOfMonth = (await admin<{ f: boolean }>(`SELECT app._voice_chat_day_start() = app._ai_month_start() AS f`))[0]!.f;
    expect(await status()).toMatchObject({ day_seconds_left: 1200, month_seconds_left: firstOfMonth ? 3600 : 3400 });
  });
});

describe('the company switch', () => {
  it('owner or admin; ON stores who, when and the notice version; OFF keeps the notice; audited', async () => {
    await as(owner(), `SELECT app.set_company_voice_chat(false, NULL)`);
    await fails(as(role('finance'), `SELECT app.set_company_voice_chat(true, $1)`, [NOTICE]), 'forbidden_role');
    await fails(as(role('finance'), `SELECT app.set_company_voice_chat(false, NULL)`), 'forbidden_role');
    await as(role('admin'), `SELECT app.set_company_voice_chat(true, $1)`, [NOTICE]);
    expect((await admin<{ v: boolean }>(`SELECT voice_chat AS v FROM companies WHERE id = $1`, [A.companyId]))[0]!.v).toBe(true);
    await as(role('admin'), `SELECT app.set_company_voice_chat(false, NULL)`);
    expect((await admin<{ v: boolean }>(`SELECT voice_chat AS v FROM companies WHERE id = $1`, [A.companyId]))[0]!.v).toBe(false);
    await fails(as(owner(), `SELECT app.set_company_voice_chat(true, NULL)`), 'invalid_input');
    await fails(as(owner(), `SELECT app.set_company_voice_chat(true, 'Bad Notice!')`), 'invalid_input');
    const auditBefore = (await admin<{ n: number }>(`SELECT count(*)::int AS n FROM audit_log WHERE table_name = 'companies' AND row_id = $1`, [A.companyId]))[0]!.n;
    await as(owner(), `SELECT app.set_company_voice_chat(true, $1)`, ['2026-12-01']);
    const c = (await admin<Record<string, unknown>>(`SELECT voice_chat, voice_chat_notice, voice_chat_by::text AS by, voice_chat_at IS NOT NULL AS at FROM companies WHERE id = $1`, [A.companyId]))[0]!;
    expect(c).toEqual({ voice_chat: true, voice_chat_notice: '2026-12-01', by: A.userIds.owner, at: true });
    await as(owner(), `SELECT app.set_company_voice_chat(true, $1)`, ['2026-12-01']); // no change: no audit row
    await as(owner(), `SELECT app.set_company_voice_chat(false, NULL)`);
    const audit = await admin<{ action: string; old_on: boolean; new_on: boolean; user_id: string }>(
      `SELECT action, (old_row->>'voice_chat')::boolean AS old_on, (new_row->>'voice_chat')::boolean AS new_on, user_id::text AS user_id
         FROM audit_log WHERE table_name = 'companies' AND row_id = $1 ORDER BY id OFFSET $2`,
      [A.companyId, auditBefore],
    );
    expect(audit).toEqual([
      { action: 'update', old_on: false, new_on: true, user_id: A.userIds.owner },
      { action: 'update', old_on: true, new_on: false, user_id: A.userIds.owner },
    ]);
    const off = (await admin<Record<string, unknown>>(`SELECT voice_chat, voice_chat_notice FROM companies WHERE id = $1`, [A.companyId]))[0]!;
    expect(off).toEqual({ voice_chat: false, voice_chat_notice: '2026-12-01' });
  });

  it('off by default for a new company; members may read the switch column only', async () => {
    expect((await admin<{ v: boolean }>(`SELECT voice_chat AS v FROM companies WHERE id = $1`, [B.companyId]))[0]!.v).toBe(false);
    expect((await as<{ v: boolean }>(role('finance'), `SELECT voice_chat AS v FROM companies WHERE id = $1`, [A.companyId]))[0]!.v).toBe(true);
    await expect(as(role('finance'), `SELECT voice_chat_notice FROM companies WHERE id = $1`, [A.companyId])).rejects.toThrow(/permission denied/);
  });
});

describe('who reads the conversations', () => {
  it("the owner reads his company's rows; another company's owner and a non-owner read none", async () => {
    const s = await begin();
    await finish(s.session_id, 30, [1, 1, 1, 1]);
    const read = async (who: UserCtx) => (await as<{ id: string }>(who, `SELECT id::text AS id FROM voice_chat_sessions`)).map((r) => r.id);
    expect(await read(owner())).toContain(s.session_id);
    expect(await read(owner(B))).toEqual([]);
    expect(await read(role('admin'))).toEqual([]);
    expect(await read(role('finance'))).toEqual([]);
    // ai_usage stays unreadable directly (0140: through the owner's summary only).
    await expect(as(owner(), `SELECT * FROM ai_usage`)).rejects.toThrow(/permission denied/);
  });
});

describe('the voice tool log (ai_tool_calls, vendor mosaid_voice)', () => {
  const sha = (s: string) => createHash('sha256').update(s).digest('hex');
  const asAuth = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
    t.asAdmin(async (q) => {
      await q('SET LOCAL ROLE app_auth');
      return q<T>(sql, params);
    });
  let ownerToken = '';
  let adminToken = '';

  /** A web session token (hash stored) for a user on a device of A with its secret. */
  async function session(user: string, device: string): Promise<string> {
    const token = randomUUID();
    await admin(`INSERT INTO auth.credentials (user_id, pin_hash, pin_salt, pin_set_at) VALUES ($1, 'scrypt$h', 's', now()) ON CONFLICT DO NOTHING`, [user]);
    await admin(`INSERT INTO auth.device_secrets (device_id, secret_hash, is_shop) VALUES ($1, $2, false) ON CONFLICT DO NOTHING`, [device, sha(randomUUID())]);
    await admin(`INSERT INTO auth.sessions (token_hash, user_id, company_id, device_id, expires_at, pin_verified_at) VALUES ($1, $2, $3, $4, now() + interval '1 hour', now())`, [
      sha(token),
      user,
      A.companyId,
      device,
    ]);
    return token;
  }
  const toolBegin = async (token: string, voice: string, limits: [number, number, number] = [8, 40, 300], summary = 'stock chaise') =>
    asAuth<{ call_id: string | null; limited: string | null }>(
      `SELECT call_id::text AS call_id, limited FROM auth.voice_tool_begin($1, $2, 'stock', ARRAY['stock.on_hand'], $3, $4, '10.0.0.1', $5, $6, $7)`,
      [sha(token), voice, sha('args'), summary, ...limits],
    );
  const toolEnd = async (token: string, id: string, result = 'ok') =>
    (await asAuth<{ ok: boolean }>(`SELECT auth.voice_tool_end($1, $2, $3, NULL, 3, 120, 45) AS ok`, [sha(token), id, result]))[0]!.ok;
  const calls = (voice: string) =>
    admin<{ result: string; vendor: string; client_name: string; device_id: string; user_id: string; args_summary: string | null; row_count: number | null }>(
      `SELECT result, vendor, client_name, device_id::text AS device_id, user_id::text AS user_id, args_summary, row_count
         FROM ai_tool_calls WHERE voice_session_id = $1 ORDER BY id`,
      [voice],
    );
  /** Runs `sql` with the append-only guard of ai_tool_calls off (test set-up only). */
  const unguarded = (sql: string, params: unknown[] = []) =>
    t.asAdmin(async (q) => {
      await q(`ALTER TABLE ai_tool_calls DISABLE TRIGGER ai_tool_calls_guard`);
      await q(sql, params);
      await q(`ALTER TABLE ai_tool_calls ENABLE TRIGGER ai_tool_calls_guard`);
    });
  /** Moves every call of the conversation 2 minutes back (out of the per-minute window). */
  const age = (voice: string) => unguarded(`UPDATE ai_tool_calls SET at = at - interval '2 minutes' WHERE voice_session_id = $1`, [voice]);
  /**
   * Same, but never before the start of the current Casablanca day: the per-company daily limit counts
   * calls of today only, so a plain 2 minutes back would fall on yesterday when the run crosses 00:00
   * Africa/Casablanca (#175). Clamped calls sit exactly on the day start and still count as today.
   */
  const ageWithinToday = (voice: string) =>
    unguarded(
      `UPDATE ai_tool_calls
          SET at = greatest(at - interval '2 minutes', date_trunc('day', now() AT TIME ZONE 'Africa/Casablanca') AT TIME ZONE 'Africa/Casablanca')
        WHERE voice_session_id = $1`,
      [voice],
    );

  beforeAll(async () => {
    ownerToken = await session(A.userIds.owner, A.deviceId);
    const adminDevice = (
      await admin<{ id: string }>(`INSERT INTO enrolled_devices (company_id, label, enrolled_by) VALUES ($1, 'admin tel', $2) RETURNING id::text AS id`, [
        A.companyId,
        A.userIds.owner,
      ])
    )[0]!.id;
    adminToken = await session(A.userIds.admin, adminDevice);
  });
  beforeEach(async () => {
    await unguarded(`DELETE FROM ai_tool_calls WHERE company_id = $1`, [A.companyId]);
  });

  it('begin -> a pending row of the conversation (mosaid_voice, the web device), NO spoken summary stored (security review); end -> its result, once', async () => {
    const s = await begin();
    const r = await toolBegin(ownerToken, s.session_id, [8, 40, 300], 'x'.repeat(400));
    expect(r).toHaveLength(1);
    expect(r[0]!.limited).toBeNull();
    expect((await calls(s.session_id))[0]).toEqual({
      result: 'pending',
      vendor: 'mosaid_voice',
      client_name: 'Parler à Said',
      device_id: A.deviceId,
      user_id: A.userIds.owner,
      args_summary: null,
      row_count: null,
    });
    expect(await toolEnd(ownerToken, r[0]!.call_id!)).toBe(true);
    expect(await toolEnd(ownerToken, r[0]!.call_id!, 'failed')).toBe(false);
    expect((await calls(s.session_id)).map((c) => [c.result, c.row_count])).toEqual([['ok', 3]]);
    // The owner's AI log reads it (ai_log.view, RLS).
    expect((await as<{ n: number }>(owner(), `SELECT count(*)::int AS n FROM ai_tool_calls WHERE voice_session_id = $1`, [s.session_id]))[0]!.n).toBe(1);
    await expect(toolEnd(ownerToken, r[0]!.call_id!, 'pending')).rejects.toThrow(/^invalid_input$/);
  });

  it("no row (no call) for: an unknown token, another user's token, a closed or unknown conversation, a revoked session; end with another token -> false", async () => {
    const s = await begin();
    expect(await toolBegin(randomUUID(), s.session_id)).toEqual([]);
    expect(await toolBegin(adminToken, s.session_id)).toEqual([]);
    expect(await toolBegin(ownerToken, randomUUID())).toEqual([]);
    const ok = (await toolBegin(ownerToken, s.session_id))[0]!.call_id!;
    expect(await toolEnd(adminToken, ok)).toBe(false);
    await finish(s.session_id, 10, [1, 1, 1, 1]);
    expect(await toolBegin(ownerToken, s.session_id)).toEqual([]);
    expect((await calls(s.session_id)).length).toBe(1);
    const s2 = await begin();
    await admin(`UPDATE auth.sessions SET revoked_at = now() WHERE token_hash = $1`, [sha(ownerToken)]);
    try {
      expect(await toolBegin(ownerToken, s2.session_id)).toEqual([]);
    } finally {
      await admin(`UPDATE auth.sessions SET revoked_at = NULL WHERE token_hash = $1`, [sha(ownerToken)]);
    }
  });

  it('per minute: the 3rd call of a 2-a-minute limit is rate_limited (one refused row a minute, refused calls never count)', async () => {
    const s = await begin();
    expect((await toolBegin(ownerToken, s.session_id, [2, 40, 300]))[0]!.limited).toBeNull();
    expect((await toolBegin(ownerToken, s.session_id, [2, 40, 300]))[0]!.limited).toBeNull();
    const r3 = (await toolBegin(ownerToken, s.session_id, [2, 40, 300]))[0]!;
    expect(r3.limited).toBe('rate_limited');
    expect(r3.call_id).not.toBeNull();
    expect((await toolBegin(ownerToken, s.session_id, [2, 40, 300]))[0]!).toEqual({ call_id: null, limited: 'rate_limited' });
    expect((await calls(s.session_id)).map((c) => c.result)).toEqual(['pending', 'pending', 'rate_limited']);
    await age(s.session_id);
    expect((await toolBegin(ownerToken, s.session_id, [2, 40, 300]))[0]!.limited).toBeNull();
  });

  it('per conversation, and per company per Casablanca day', async () => {
    const s = await begin();
    for (let i = 0; i < 3; i++) expect((await toolBegin(ownerToken, s.session_id, [8, 3, 300]))[0]!.limited).toBeNull();
    await ageWithinToday(s.session_id);
    expect((await toolBegin(ownerToken, s.session_id, [8, 3, 300]))[0]!.limited).toBe('rate_limited');
    // 3 accepted voice calls today for the company: a limit of 3 refuses the next one, even in a new conversation.
    await finish(s.session_id, 10, [1, 1, 1, 1]);
    const s2 = await begin();
    expect((await toolBegin(ownerToken, s2.session_id, [8, 40, 3]))[0]!.limited).toBe('rate_limited');
    expect((await toolBegin(ownerToken, s2.session_id, [8, 40, 4]))[0]!.limited).toBeNull();
  });

  it('bad input -> invalid_input; app_auth only; voice_session_id is frozen like the rest of the row', async () => {
    const s = await begin();
    await expect(toolBegin(ownerToken, s.session_id, [0, 40, 300])).rejects.toThrow(/^invalid_input$/);
    await expect(
      asAuth(`SELECT * FROM auth.voice_tool_begin($1, $2, 'Bad Tool', NULL, NULL, NULL, NULL, 8, 40, 300)`, [sha(ownerToken), s.session_id]),
    ).rejects.toThrow(/^invalid_input$/);
    const fns = await admin<{ name: string; app_user: boolean; app_auth: boolean }>(`
      SELECT p.proname AS name, has_function_privilege('app_user', p.oid, 'EXECUTE') AS app_user, has_function_privilege('app_auth', p.oid, 'EXECUTE') AS app_auth
        FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
       WHERE n.nspname = 'auth' AND p.proname IN ('voice_tool_begin', 'voice_tool_end') ORDER BY 1`);
    expect(fns).toEqual([
      { name: 'voice_tool_begin', app_user: false, app_auth: true },
      { name: 'voice_tool_end', app_user: false, app_auth: true },
    ]);
    const id = (await toolBegin(ownerToken, s.session_id))[0]!.call_id!;
    const s2 = await begin(owner(), [300, 20, 60]).catch(() => null);
    expect(s2).toBeNull(); // busy: one conversation at a time, so "another" conversation id is a random one
    await expect(admin(`UPDATE ai_tool_calls SET voice_session_id = NULL, vendor = NULL, result = 'ok' WHERE id = $1`, [id])).rejects.toThrow(/immutable_row/);
  });
});
