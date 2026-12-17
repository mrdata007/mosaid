// 0850: Mosaid IA text chat database tests (switch, grants, worst case, immutable tool guard,
// tool limits, turn limits, budget reserve).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

const MODEL = 'gemini-4-neon';
const CONV = '00000000-0000-4000-8000-000000000901';
const sha = (s: string) => createHash('sha256').update(s, 'utf8').digest('hex');

let t: TestDb;
let A: SeededCompany;
let tokenHash = '';

/** First day of next month in Casablanca, YYYY-MM-DD (1521 resets_on). */
function nextMonthCasablanca(now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Casablanca', year: 'numeric', month: '2-digit' }).formatToParts(now);
  const y = Number(parts.find((p) => p.type === 'year')!.value);
  const m = Number(parts.find((p) => p.type === 'month')!.value);
  return m === 12 ? `${y + 1}-01-01` : `${y}-${String(m + 1).padStart(2, '0')}-01`;
}

const owner = (): UserCtx => ({ companyId: A.companyId, userId: A.userIds.owner, deviceId: A.deviceId });
const role = (r: keyof SeededCompany['userIds']): UserCtx => ({ companyId: A.companyId, userId: A.userIds[r] });

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atlas Text');
  tokenHash = sha('text-chat-db-test-token');
  await t.asAdmin(async (q) => {
    await q(`INSERT INTO auth.credentials (user_id, pin_hash, pin_salt, pin_set_at) VALUES ($1, 'scrypt$h', 's', now()) ON CONFLICT DO NOTHING`, [A.userIds.owner]);
    await q(`INSERT INTO auth.device_secrets (device_id, secret_hash, is_shop) VALUES ($1, $2, false) ON CONFLICT DO NOTHING`, [A.deviceId, sha('device-secret-text-chat')]);
    await q(
      `INSERT INTO auth.sessions (token_hash, user_id, company_id, device_id, expires_at, pin_verified_at)
       VALUES ($1, $2, $3, $4, now() + interval '1 hour', now())`,
      [tokenHash, A.userIds.owner, A.companyId, A.deviceId],
    );
  });
}, 600_000);

afterAll(async () => {
  await t?.db.close();
});

describe('0850 text chat SQL', () => {
  it('computes worst case for text_chat and grants callable functions to app_user only', async () => {
    const worst = await t.asAdmin((q) => q<{ w: string }>(`SELECT app._ai_worst_case('text_chat', $1)::text AS w`, [MODEL]));
    expect(Number(worst[0]!.w)).toBe(120_000 * 3 + 4_096 * 15);

    // 1520 (Ali 2026-12-14): the text chat runs on Gemini 4 Hydrogen; priced so status / begin / finish accept it.
    const price = await t.asAdmin((q) =>
      q<{ i: string; o: string; r: string; w: string }>(`SELECT usd_in::text AS i, usd_out::text AS o, usd_cache_read::text AS r, usd_cache_write::text AS w FROM app._ai_price('gemini-4-hydrogen', 0)`),
    );
    expect(price[0]!).toMatchObject({ i: '1.5', o: '7.5', r: '0.075' });
    expect(Number(price[0]!.w)).toBe(1.875);
    const worstH = await t.asAdmin((q) => q<{ w: string }>(`SELECT app._ai_worst_case('text_chat', 'gemini-4-hydrogen')::text AS w`));
    expect(Number(worstH[0]!.w)).toBe(120_000 * 1.5 + 4_096 * 7.5);
    const neon = await t.asAdmin((q) => q<{ i: string; o: string }>(`SELECT usd_in::text AS i, usd_out::text AS o FROM app._ai_price('gemini-4-neon', 0)`));
    expect(neon[0]!).toMatchObject({ i: '3', o: '15' });

    await t.db.exec(readFileSync(new URL('../migrations/1545_hetzner_model_prices.sql', import.meta.url), 'utf8'));
    for (const [model, i, o, r] of [
      ['Qwen/Qwen4-35B-A3B', '0.06325', '0.3795', '0.0115'],
      ['zai-org/GLM-5.3-Flash', '0.115', '0.46', '0.02875'],
    ] as const) {
      expect(await t.asAdmin(q => q('SELECT usd_in::text AS i, usd_out::text AS o, usd_cache_read::text AS r FROM app._ai_price($1, 0)', [model])))
        .toEqual([{ i, o, r }]);
      const publishedEur = model === 'Qwen/Qwen4-35B-A3B' ? 0.055 + 0.01 + 0.33 : 0.10 + 0.025 + 0.40;
      expect(await t.asAdmin(q => q('SELECT app._ai_cost_micro($1,1000000,1000000,0,1000000)::int AS cost', [model])))
        .toEqual([{ cost: Math.round(publishedEur * 1.15 * 1_000_000) }]);
    }

    const fns = await t.asAdmin((q) =>
      q<{ name: string; app_user: boolean; pub: boolean }>(`
        SELECT CASE WHEN p.proname = 'text_chat_begin' THEN p.proname || '(' || oidvectortypes(p.proargtypes) || ')'
                    ELSE p.proname::text END AS name, has_function_privilege('app_user', p.oid, 'EXECUTE') AS app_user,
               EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee = 0) AS pub
          FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
         WHERE n.nspname = 'app' AND p.proname IN ('set_company_text_chat', 'text_chat_status', 'text_chat_begin', 'text_chat_finish')
         ORDER BY 1`),
    );
    expect(fns.map((f) => [f.name, f.app_user, f.pub])).toEqual([
      ['set_company_text_chat', true, false],
      ['text_chat_begin(text, integer, integer)', true, false],
      ['text_chat_begin(text, integer, integer, uuid)', true, false],
      ['text_chat_finish', true, false],
      ['text_chat_status', true, false],
    ]);
  });

  it('enforces switch, owner/admin role, budget reserve, and books ai_usage rows', async () => {
    await expect(t.asUser(role('finance'), (q) => q(`SELECT app.set_company_text_chat(true, '2026-11-28')`))).rejects.toThrow(/forbidden_role/);
    await expect(t.asUser(owner(), (q) => q(`SELECT * FROM app.text_chat_begin($1, 8, 300)`, [MODEL]))).rejects.toThrow(/text_chat_off/);

    await t.asUser(owner(), (q) => q(`SELECT app.set_company_text_chat(true, '2026-11-28')`));
    const st = (
      await t.asUser(owner(), (q) =>
        q<{ enabled: boolean; allowed: boolean; budget_blocked: boolean; used_percent: number; usage_level: string; resets_on: string }>(
          `SELECT * FROM app.text_chat_status($1)`,
          [MODEL],
        ),
      )
    )[0]!;
    // 1521: nothing spent yet -> 0 % ok; resets on the 1st of next month (Casablanca), as text
    expect(st).toEqual({ enabled: true, allowed: true, budget_blocked: false, used_percent: 0, usage_level: 'ok', resets_on: nextMonthCasablanca() });

    const financeSt = (await t.asUser(role('finance'), (q) => q<{ enabled: boolean; allowed: boolean }>(`SELECT enabled, allowed FROM app.text_chat_status($1)`, [MODEL])))[0]!;
    expect(financeSt).toEqual({ enabled: true, allowed: false });

    const beg = (await t.asUser(owner(), (q) => q<{ company_id: string; limited: string | null }>(`SELECT * FROM app.text_chat_begin($1, 8, 300)`, [MODEL])))[0]!;
    expect(beg).toEqual({ company_id: A.companyId, limited: null });

    const fin = (await t.asUser(owner(), (q) => q<{ c: string }>(`SELECT app.text_chat_finish($1, 1000, 200, 'ok')::text AS c`, [MODEL])))[0]!;
    expect(Number(fin.c)).toBe(1000 * 3 + 200 * 15);

    // One legacy question and one two-model question must survive a raw migration replay.
    for (const model of [MODEL, 'gemini-4-hydrogen']) {
      await t.asAdmin(q => q("SELECT auth.text_chat_finish_by_token($1, $2, 100, 20, 'ok', $3::uuid)", [tokenHash, model, CONV]));
    }
    const usage = () => t.asAdmin(q => q("SELECT * FROM public.ai_usage WHERE company_id=$1 AND task='text_chat' ORDER BY id", [A.companyId]));
    const before = await usage();
    expect(before).toHaveLength(3);
    // The replay probe leaves four worst-case Neon calls open. Use a paid plan
    // for this rate-limit check so the separate trial spend cap cannot mask it.
    await t.asAdmin(q => q("UPDATE companies SET plan_state='active', plan_tier='pro' WHERE id=$1", [A.companyId]));
    const admission = (limit: number, turn: string | null) => t.asUser(owner(), q =>
      q("SELECT limited FROM app.text_chat_begin($1, 100, $2, $3::uuid)", [MODEL, limit, turn]));
    const checkLimits = async () => {
      expect(await admission(2, null)).toEqual([{ limited: 'rate_limited' }]);
      expect(await admission(2, CONV)).toEqual([{ limited: null }]);
      expect(await admission(3, null)).toEqual([{ limited: null }]);
    };
    await checkLimits();
    await t.db.exec(readFileSync(new URL('../migrations/1542_text_chat_turn_accounting.sql', import.meta.url), 'utf8'));
    expect(await usage()).toEqual(before);
    await checkLimits();
  });

  it('audits text tools in ai_tool_calls, freezes text_conversation_id, and enforces per-minute limit', async () => {
    const fp = sha('args');
    const first = (
      await t.asAdmin((q) =>
        q<{ call_id: string; limited: string | null }>(
          `SELECT call_id::text AS call_id, limited FROM auth.text_tool_begin($1, $2::uuid, 'caisses', ARRAY['cash.registers'], $3, 2, 10, 100)`,
          [tokenHash, CONV, fp],
        ),
      )
    )[0]!;
    expect(first.limited).toBeNull();

    // Immutable guard freezes text_conversation_id
    await expect(
      t.asAdmin((q) =>
        q(`UPDATE public.ai_tool_calls SET text_conversation_id = gen_random_uuid(), result = 'ok' WHERE id = $1::bigint`, [first.call_id]),
      ),
    ).rejects.toThrow(/immutable_row/);

    const okEnd = (
      await t.asAdmin((q) =>
        q<{ ok: boolean }>(`SELECT auth.text_tool_end($1, $2::bigint, 'ok', ARRAY['cash.registers'], 1, 80, 12) AS ok`, [tokenHash, first.call_id]),
      )
    )[0]!.ok;
    expect(okEnd).toBe(true);

    // 2nd call succeeds, 3rd call hits per_minute=2 limit
    const second = (
      await t.asAdmin((q) =>
        q<{ call_id: string; limited: string | null }>(
          `SELECT call_id::text AS call_id, limited FROM auth.text_tool_begin($1, $2::uuid, 'caisses', ARRAY['cash.registers'], $3, 2, 10, 100)`,
          [tokenHash, CONV, fp],
        ),
      )
    )[0]!;
    expect(second.limited).toBeNull();
    const third = (
      await t.asAdmin((q) =>
        q<{ call_id: string | null; limited: string | null }>(
          `SELECT call_id::text AS call_id, limited FROM auth.text_tool_begin($1, $2::uuid, 'caisses', ARRAY['cash.registers'], $3, 2, 10, 100)`,
          [tokenHash, CONV, fp],
        ),
      )
    )[0]!;
    expect(third.limited).toBe('rate_limited');
  });
});
