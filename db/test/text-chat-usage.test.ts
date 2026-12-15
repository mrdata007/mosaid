// 1521: Mosaid IA usage bar. app.text_chat_status returns the month's share used as a whole percent, a level
// (ok / near at >= 80 / exhausted) and the reset day (first of next month, Casablanca). Percent only, never
// money; one company's usage never shows in another's figure.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

const MODEL = 'gemini-4-hydrogen';
/** 100 USD: the text turn's worst case on Hydrogen (about 210 720 micro-USD) is about 0.21 % of it. */
const LIMIT = 100_000_000;

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;

const ownerOf = (c: SeededCompany): UserCtx => ({ companyId: c.companyId, userId: c.userIds.owner, deviceId: c.deviceId });
const finance = (): UserCtx => ({ companyId: A.companyId, userId: A.userIds.finance });

interface Row {
  enabled: boolean;
  allowed: boolean;
  budget_blocked: boolean;
  used_percent: number;
  usage_level: string;
  resets_on: string;
}

async function status(ctx: UserCtx): Promise<Row> {
  const rows = await t.asUser(ctx, (q) =>
    q<Row>(`SELECT enabled, allowed, budget_blocked, used_percent, usage_level, resets_on FROM app.text_chat_status($1)`, [MODEL]),
  );
  return rows[0]!;
}

async function spend(c: SeededCompany, micro: number): Promise<void> {
  await t.asAdmin((q) =>
    q(
      `INSERT INTO public.ai_usage (company_id, task, model, input_tokens, output_tokens, cost_micro_usd, outcome, user_id)
       VALUES ($1, 'text_chat', $2, 0, 0, $3, 'ok', $4)`,
      [c.companyId, MODEL, micro, c.userIds.owner],
    ),
  );
}

async function setLimit(c: SeededCompany, micro: number): Promise<void> {
  await t.asAdmin((q) =>
    q(
      `INSERT INTO public.ai_budgets (company_id, monthly_limit_micro_usd) VALUES ($1, $2)
       ON CONFLICT (company_id) DO UPDATE SET monthly_limit_micro_usd = EXCLUDED.monthly_limit_micro_usd`,
      [c.companyId, micro],
    ),
  );
}

/** First day of next month in Casablanca, as YYYY-MM-DD. */
function expectedReset(now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Casablanca', year: 'numeric', month: '2-digit' }).formatToParts(now);
  const y = Number(parts.find((p) => p.type === 'year')!.value);
  const m = Number(parts.find((p) => p.type === 'month')!.value);
  const ny = m === 12 ? y + 1 : y;
  const nm = m === 12 ? 1 : m + 1;
  return `${ny}-${String(nm).padStart(2, '0')}-01`;
}

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atlas Usage');
  B = await seedCompany(t, 'Badr Usage');
  await setLimit(A, LIMIT);
  await setLimit(B, LIMIT);
}, 600_000);

afterAll(async () => {
  await t?.db.close();
});

describe('1521 text chat usage percent', () => {
  it('returns percent, level and reset day only (no money column), same grants as before', async () => {
    const cols = await t.asAdmin((q) =>
      q<{ n: string }>(`SELECT unnest(p.proargnames) AS n FROM pg_proc p JOIN pg_namespace s ON s.oid = p.pronamespace
                         WHERE s.nspname = 'app' AND p.proname = 'text_chat_status'`),
    );
    expect(cols.map((c) => c.n)).toEqual(['p_model', 'enabled', 'allowed', 'budget_blocked', 'used_percent', 'usage_level', 'resets_on']);
    // resets_on is text built in SQL (Casablanca), never a date the driver or server timezone could shift
    const ty = await t.asAdmin((q) =>
      q<{ t: string }>(`SELECT format_type(t, NULL) AS t FROM pg_proc p JOIN pg_namespace s ON s.oid = p.pronamespace,
                         unnest(p.proallargtypes) WITH ORDINALITY AS u(t, i)
                        WHERE s.nspname = 'app' AND p.proname = 'text_chat_status' ORDER BY u.i`),
    );
    expect(ty.map((x) => x.t)).toEqual(['text', 'boolean', 'boolean', 'boolean', 'integer', 'text', 'text']);

    const fn = (
      await t.asAdmin((q) =>
        q<{ owner: string; secdef: boolean; app_user: boolean; pub: boolean; cfg: string[] }>(`
          SELECT pg_get_userbyid(p.proowner) AS owner, p.prosecdef AS secdef, p.proconfig AS cfg,
                 has_function_privilege('app_user', p.oid, 'EXECUTE') AS app_user,
                 EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee = 0) AS pub
            FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
           WHERE n.nspname = 'app' AND p.proname = 'text_chat_status'`),
      )
    )[0]!;
    expect(fn).toMatchObject({ owner: 'app_owner', secdef: true, app_user: true, pub: false });
    expect(fn.cfg).toEqual(['search_path=app, public, pg_temp']);
  });

  it('starts at 0 % (ok) even when another company has spent past its limit', async () => {
    await spend(B, LIMIT * 2);
    const a = await status(ownerOf(A));
    expect(a).toMatchObject({ budget_blocked: false, used_percent: 0, usage_level: 'ok', resets_on: expectedReset() });
    const b = await status(ownerOf(B));
    expect(b).toMatchObject({ budget_blocked: true, used_percent: 100, usage_level: 'exhausted' });
  });

  it('79 % is ok, 80 % and 99 % are near, any member reads the same figure', async () => {
    await spend(A, 79_000_000);
    expect(await status(ownerOf(A))).toMatchObject({ budget_blocked: false, used_percent: 79, usage_level: 'ok' });
    // 79.99 % still floors to 79
    await spend(A, 990_000);
    expect(await status(ownerOf(A))).toMatchObject({ used_percent: 79, usage_level: 'ok' });
    await spend(A, 10_000);
    expect(await status(ownerOf(A))).toMatchObject({ budget_blocked: false, used_percent: 80, usage_level: 'near' });
    expect(await status(finance())).toMatchObject({ allowed: false, used_percent: 80, usage_level: 'near', resets_on: expectedReset() });
    await spend(A, 19_000_000);
    expect(await status(ownerOf(A))).toMatchObject({ budget_blocked: false, used_percent: 99, usage_level: 'near' });
  });

  it('reads 100 % exhausted once a text turn no longer fits, at 100 % and over', async () => {
    // 99.85 %: the next turn's worst case (0.21 %) does not fit -> blocked, shown full
    await spend(A, 850_000);
    expect(await status(ownerOf(A))).toMatchObject({ budget_blocked: true, used_percent: 100, usage_level: 'exhausted' });
    await spend(A, 150_000);
    expect(await status(ownerOf(A))).toMatchObject({ budget_blocked: true, used_percent: 100, usage_level: 'exhausted' });
    await spend(A, 50_000_000);
    expect(await status(ownerOf(A))).toMatchObject({ budget_blocked: true, used_percent: 100, usage_level: 'exhausted', resets_on: expectedReset() });
  });

  it('a zero limit reads 100 % exhausted', async () => {
    const C = await seedCompany(t, 'Chaouia Usage');
    await setLimit(C, 0);
    expect(await status(ownerOf(C))).toMatchObject({ budget_blocked: true, used_percent: 100, usage_level: 'exhausted' });
  });
  // Live 2026-12-14: on a company whose « Écrire à Mosaid IA » switch was off, the panel said « Budget Mosaid IA du
  // mois atteint ». The figures never read the switch or the role: off reads the real share, so the panel (not
  // this function) must rank the reasons. A staff test copy (app.test_companies) without an ai_budgets row has a
  // 0 limit, which is what reads blocked / 100 % there, switch on or off.
  it('the company switch and the reader\'s role never change the figures (off with room left reads ok, not exhausted)', async () => {
    const D = await seedCompany(t, 'Doukkala Usage');
    await setLimit(D, LIMIT);
    await spend(D, 12_000_000);
    const switchTo = (on: boolean) => t.asAdmin((q) => q(`UPDATE public.companies SET text_chat = $2, text_chat_notice = CASE WHEN $2 THEN '2026-11-28' END WHERE id = $1`, [D.companyId, on]));
    await switchTo(false);
    const off = await status(ownerOf(D));
    expect(off).toMatchObject({ enabled: false, allowed: true, budget_blocked: false, used_percent: 12, usage_level: 'ok' });
    await switchTo(true);
    const on = await status(ownerOf(D));
    expect(on).toMatchObject({ enabled: true, allowed: true, budget_blocked: false, used_percent: 12, usage_level: 'ok' });
    // a member who may not write reads the same share
    const member = await status({ companyId: D.companyId, userId: D.userIds.finance });
    expect(member).toMatchObject({ enabled: true, allowed: false, budget_blocked: false, used_percent: 12, usage_level: 'ok' });
  });

  it('a staff test copy without a budget row reads blocked / 100 %, whatever the switch', async () => {
    const E = await seedCompany(t, 'Essaouira Usage');
    await t.asAdmin((q) => q(`DELETE FROM public.ai_budgets WHERE company_id = $1`, [E.companyId]));
    await t.asAdmin((q) => q(`INSERT INTO app.test_companies (company_id) VALUES ($1) ON CONFLICT DO NOTHING`, [E.companyId]));
    for (const on of [false, true]) {
      await t.asAdmin((q) => q(`UPDATE public.companies SET text_chat = $2, text_chat_notice = CASE WHEN $2 THEN '2026-11-28' END WHERE id = $1`, [E.companyId, on]));
      expect(await status(ownerOf(E))).toMatchObject({ enabled: on, budget_blocked: true, used_percent: 100, usage_level: 'exhausted' });
    }
  });
});
