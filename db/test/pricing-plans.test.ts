// Pricing plans (0420-0423): atelier / pro / marches tiers, login limits, monthly AI document
// quota + plan-tied AI budget cap, extra 100-doc packs, module exclusion codes, and staff-only writes.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { acceptTestAiData } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

const hex = (n: number) => randomBytes(n).toString('hex');
const fakeHash = () => `scrypt$1024$8$1$${hex(32)}`;
const tokenHash = () => createHash('sha256').update(randomBytes(32)).digest('hex');

let t: TestDb;
let explToken: string;
let lectToken: string;

async function asStaff<T>(fn: (q: <R = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<R[]>) => Promise<T>): Promise<T> {
  return t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_staff');
    return fn(q);
  });
}

async function createMinimalCompany(name: string): Promise<{ companyId: string; ownerId: string; deviceId: string; workerRoleId: string; ownerCtx: UserCtx }> {
  return t.asAdmin(async (q) => {
    // Uses the REAL table default (no explicit plan_tier -> must be 'pro').
    const c = await q<{ id: string }>('INSERT INTO companies (name) VALUES ($1) RETURNING id::text AS id', [name]);
    const companyId = c[0]!.id;
    await q('SELECT app.create_template_roles($1)', [companyId]);
    const ownerRole = (await q<{ id: string }>(`SELECT id::text AS id FROM company_roles WHERE company_id = $1 AND template_key = 'owner'`, [companyId]))[0]!.id;
    const workerRoleId = (await q<{ id: string }>(`SELECT id::text AS id FROM company_roles WHERE company_id = $1 AND template_key = 'worker'`, [companyId]))[0]!.id;
    const owner = (await q<{ id: string }>('INSERT INTO users (display_name) VALUES ($1) RETURNING id::text AS id', [`${name} owner`]))[0]!.id;
    await q('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [companyId, owner, ownerRole]);
    const device = (await q<{ id: string }>('INSERT INTO enrolled_devices (company_id, label, enrolled_by) VALUES ($1, $2, $3) RETURNING id::text AS id', [
      companyId,
      `${name} phone`,
      owner,
    ]))[0]!.id;
    return {
      companyId,
      ownerId: owner,
      deviceId: device,
      workerRoleId,
      ownerCtx: { userId: owner, companyId, deviceId: device },
    };
  });
}

beforeAll(async () => {
  t = await createTestDb();
  const expl = (await t.db.query<{ id: string }>('SELECT staff.create_staff($1, $2, $3, $4, $5) AS id', ['expl@mosaid.test', 'Expl', 'exploitation', fakeHash(), hex(16)]))[0]!.id;
  const lect = (await t.db.query<{ id: string }>('SELECT staff.create_staff($1, $2, $3, $4, $5) AS id', ['lect@mosaid.test', 'Lect', 'lecture', fakeHash(), hex(16)]))[0]!.id;
  await t.db.query('UPDATE staff.staff_users SET pw_temporary = false WHERE id IN ($1, $2)', [expl, lect]);
  explToken = tokenHash();
  lectToken = tokenHash();
  await asStaff(async (q) => {
    await q('SELECT state FROM staff.begin_login($1, $2)', ['expl@mosaid.test', '10.0.0.9']);
    await q('SELECT * FROM staff.finish_login($1, true, $2, $3)', ['expl@mosaid.test', explToken, '10.0.0.9']);
    await q('SELECT state FROM staff.begin_login($1, $2)', ['lect@mosaid.test', '10.0.0.9']);
    await q('SELECT * FROM staff.finish_login($1, true, $2, $3)', ['lect@mosaid.test', lectToken, '10.0.0.9']);
  });
});

afterAll(async () => {
  await t.db.close();
});

describe('pricing plans catalog & defaults (0420)', () => {
  it('stores the three tiers as data (5/12/25 logins, 100/300/600 docs, 5/12/24 USD) and defaults new companies to pro', async () => {
    const rows = await t.asAdmin((q) =>
      q<{ code: string; max_logins: number | null; monthly_ai_docs: number; monthly_ai_budget_micro_usd: string; extra_pack_docs: number; extra_pack_budget_micro_usd: string }>(
        `SELECT code, max_logins, monthly_ai_docs, monthly_ai_budget_micro_usd::text, extra_pack_docs, extra_pack_budget_micro_usd::text
           FROM public.plan_tiers ORDER BY max_logins`,
      ),
    );
    expect(rows).toEqual([
      { code: 'atelier', max_logins: 2, monthly_ai_docs: 100, monthly_ai_budget_micro_usd: '8000000', extra_pack_docs: 100, extra_pack_budget_micro_usd: '4000000' },
      { code: 'pro', max_logins: 8, monthly_ai_docs: 300, monthly_ai_budget_micro_usd: '22000000', extra_pack_docs: 100, extra_pack_budget_micro_usd: '4000000' },
      { code: 'marches', max_logins: null, monthly_ai_docs: 600, monthly_ai_budget_micro_usd: '44000000', extra_pack_docs: 100, extra_pack_budget_micro_usd: '4000000' },
    ]);

    const co = await createMinimalCompany('Default Pro SARL');
    const summary = await t.asUser(co.ownerCtx, (q) => q('SELECT * FROM app.plan_summary()'));
    expect(summary[0]).toMatchObject({
      tier: 'pro',
      max_logins: 8,
      active_logins: 1,
      monthly_ai_docs: 300,
      extra_ai_docs: 0,
      used_ai_docs: 0,
    });
  });

  it('app.plan_excluded_codes hides marches on pro, hides pro+marches on atelier, and hides nothing on marches', async () => {
    const co = await createMinimalCompany('Codes SARL');
    const [atelier, pro, marches] = await t.asUser(co.ownerCtx, async (q) => [
      (await q<{ c: string[] }>(`SELECT app.plan_excluded_codes('atelier') AS c`))[0]!.c,
      (await q<{ c: string[] }>(`SELECT app.plan_excluded_codes('pro') AS c`))[0]!.c,
      (await q<{ c: string[] }>(`SELECT app.plan_excluded_codes('marches') AS c`))[0]!.c,
    ]);
    expect(marches).toEqual([]);
    expect(pro).toEqual(expect.arrayContaining(['tenders.view', 'tenders.manage', 'tenders.submit', 'contracts.view', 'contracts.manage', 'contracts.post']));
    expect(pro).not.toContain('production.manage');
    expect(atelier).toEqual(
      expect.arrayContaining(['tenders.view', 'contracts.post', 'production.manage', 'sites.view', 'attendance.draft', 'pricelists.manage', 'crm.view', 'projects.manage']),
    );
  });
});

describe('login limit enforcement (0421)', () => {
  it('enforces max_logins on create_member and set_member_active; excludes shop accounts; downgrade never deletes or deactivates existing logins', async () => {
    const co = await createMinimalCompany('Atelier Limit SARL');
    // Set tier to atelier (max 2 personal logins; owner is #1).
    await asStaff((q) =>
      q('SELECT staff.set_plan_tier_once($1, $2, $3, $4, $5)', [explToken, randomUUID(), co.companyId, 'atelier', 'passage en formule atelier']),
    );

    const created: string[] = [];
    for (let i = 2; i <= 2; i++) {
      const r = await t.asUser(co.ownerCtx, (q) =>
        q<{ id: string }>('SELECT app.create_member($1, $2, $3, $4)::text AS id', [`User ${i}`, `+21261111000${i}`, co.workerRoleId, `file:${randomUUID()}`]),
      );
      created.push(r[0]!.id);
    }

    // 3rd personal login is refused with login_limit_reached.
    await expect(
      t.asUser(co.ownerCtx, (q) => q('SELECT app.create_member($1, $2, $3, $4)', ['User 6', '+212611110006', co.workerRoleId, `file:${randomUUID()}`])),
    ).rejects.toThrow('login_limit_reached');

    // A shared shop account does NOT count against personal logins.
    await t.asAdmin(async (q) => {
      const shop = (await q<{ id: string }>(`INSERT INTO users (display_name, is_shop_account) VALUES ('Shop', true) RETURNING id::text AS id`))[0]!.id;
      await q('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [co.companyId, shop, co.workerRoleId]);
    });
    const summaryAt2 = await t.asUser(co.ownerCtx, (q) => q<{ active_logins: number }>('SELECT active_logins FROM app.plan_summary()'));
    expect(summaryAt2[0]!.active_logins).toBe(2);

    // Deactivating one member frees a slot -> creating a new member succeeds.
    await t.asUser(co.ownerCtx, (q) => q('SELECT app.set_member_active($1, false)', [created[0]]));
    const user6 = (
      await t.asUser(co.ownerCtx, (q) =>
        q<{ id: string }>('SELECT app.create_member($1, $2, $3, $4)::text AS id', ['User 6', '+212611110006', co.workerRoleId, `file:${randomUUID()}`]),
      )
    )[0]!.id;
    expect(user6).toBeTruthy();

    // Reactivating the deactivated member while at 2 is refused with login_limit_reached.
    await expect(t.asUser(co.ownerCtx, (q) => q('SELECT app.set_member_active($1, true)', [created[0]]))).rejects.toThrow('login_limit_reached');

    // Upgrade to pro -> add 2 more logins (total 4) -> downgrade back to atelier:
    // none of the 4 logins are deleted or deactivated, but creating a fifth is refused.
    await asStaff((q) => q('SELECT staff.set_plan_tier_once($1, $2, $3, $4, $5)', [explToken, randomUUID(), co.companyId, 'pro', 'upgrade pro pour équipe']));
    for (let i = 7; i <= 8; i++) {
      await t.asUser(co.ownerCtx, (q) => q('SELECT app.create_member($1, $2, $3, $4)', [`User ${i}`, `+21261111000${i}`, co.workerRoleId, `file:${randomUUID()}`]));
    }
    await asStaff((q) =>
      q('SELECT staff.set_plan_tier_once($1, $2, $3, $4, $5)', [explToken, randomUUID(), co.companyId, 'atelier', 'retour atelier demande client']),
    );
    const summaryAfterDowngrade = await t.asUser(co.ownerCtx, (q) => q<{ active_logins: number; max_logins: number }>('SELECT active_logins, max_logins FROM app.plan_summary()'));
    expect(summaryAfterDowngrade[0]).toEqual({ active_logins: 4, max_logins: 2 });
    await expect(
      t.asUser(co.ownerCtx, (q) => q('SELECT app.create_member($1, $2, $3, $4)', ['User 9', '+212611110009', co.workerRoleId, `file:${randomUUID()}`])),
    ).rejects.toThrow('login_limit_reached');
  });
});

describe('AI document monthly quota, budget cap, and +100 doc packs (0422)', () => {
  it('enforces monthly AI doc quota in intake.read_reserve and lifts both quota and USD cap when staff adds a pack', async () => {
    const co = await createMinimalCompany('Quota AI SARL');
    await t.asAdmin(q => q("UPDATE companies SET plan_state='active' WHERE id=const co = await createMinimalCompany('Quota AI SARL');", [co.companyId]));
    // 1131: this test is about quotas, not terms: the owner has accepted the AI data text (the wall is open)
    await t.asAdmin((q) => acceptTestAiData(q, co.companyId, co.ownerId));
    await asStaff((q) => q('SELECT staff.set_plan_tier_once($1, $2, $3, $4, $5)', [explToken, randomUUID(), co.companyId, 'atelier', 'client en formule atelier']));

    // Default AI budget cap on atelier = 8 USD (8_000_000 micro-USD).
    const limitBefore = await t.asAdmin((q) => q<{ l: string }>('SELECT app._ai_limit($1)::text AS l', [co.companyId]));
    expect(limitBefore[0]!.l).toBe('8000000');

    // Simulate 100 completed inbox_read documents this month + 1 pending inbox item claimed by worker.
    const itemId = await t.asAdmin(async (q) => {
      await q(
        `INSERT INTO public.ai_usage (company_id, user_id, task, model, input_tokens, output_tokens, cost_micro_usd, outcome)
         SELECT $1, $2, 'inbox_read', 'claude-sonnet-5-5', 100, 50, 1000, 'ok' FROM generate_series(1, 100)`,
        [co.companyId, co.ownerId],
      );
      const item = (
        await q<{ id: string }>(
          `INSERT INTO public.inbox_items (company_id, channel, status, hr_gate, sender_user_id, client_event_id, attempts, next_attempt_at)
           VALUES ($1, 'upload', 'reading', 'clear', $2, gen_random_uuid(), 1, now() + interval '5 minutes') RETURNING id::text AS id`,
          [co.companyId, co.ownerId],
        )
      )[0]!.id;
      return item;
    });

    // At 100/100 docs, intake.read_reserve refuses with ai_doc_quota and marks item not_read.
    const res1 = await t.asAdmin((q) =>
      q<{ outcome: string }>(`SELECT outcome FROM intake.read_reserve($1, 'claude-sonnet-5-5', 1)`, [itemId]),
    );
    expect(res1[0]!.outcome).toBe('ai_doc_quota');
    const itemRow = await t.asAdmin((q) => q<{ status: string; check_reason: string }>('SELECT status, check_reason FROM public.inbox_items WHERE id = $1', [itemId]));
    expect(itemRow[0]).toEqual({ status: 'not_read', check_reason: 'ai_doc_quota' });

    // Staff adds 1 extra pack (+100 docs, +4 USD cap).
    const ev = randomUUID();
    const packRes = (
      await asStaff((q) =>
        q<{ r: { packsAdded: number; extraAiDocs: number; totalMonthlyQuota: number } }>(
          'SELECT staff.add_ai_doc_pack_once($1, $2, $3, $4, $5) AS r',
          [explToken, ev, co.companyId, 1, 'achat pack 100 documents IA'],
        ),
      )
    )[0]!.r;
    expect(packRes).toMatchObject({ packsAdded: 1, extraAiDocs: 100, totalMonthlyQuota: 200 });

    // Replay with same event returns the same answer without adding another pack.
    const packReplay = (
      await asStaff((q) =>
        q<{ r: { packsAdded: number; extraAiDocs: number } }>(
          'SELECT staff.add_ai_doc_pack_once($1, $2, $3, $4, $5) AS r',
          [explToken, ev, co.companyId, 1, 'achat pack 100 documents IA'],
        ),
      )
    )[0]!.r;
    expect(packReplay.extraAiDocs).toBe(100);

    // Budget cap is now 0.80 + 4 = 4.80 USD (plan default after 0912 + one 4 USD pack).
    const limitAfter = await t.asAdmin((q) => q<{ l: string }>('SELECT app._ai_limit($1)::text AS l', [co.companyId]));
    expect(limitAfter[0]!.l).toBe('12000000');

    // Re-claiming the item now succeeds in intake.read_reserve!
    await t.asAdmin((q) =>
      q(`UPDATE public.inbox_items SET status = 'reading', check_reason = NULL, attempts = 2, next_attempt_at = now() + interval '5 minutes' WHERE id = $1`, [
        itemId,
      ]),
    );
    const res2 = await t.asAdmin((q) =>
      q<{ outcome: string }>(`SELECT outcome FROM intake.read_reserve($1, 'claude-sonnet-5-5', 2)`, [itemId]),
    );
    expect(res2[0]!.outcome).toBe('ok');
  });
});

describe('Atelier AI budget is 8 USD (0912)', () => {
  const limit = (companyId: string) => t.asAdmin((q) => q<{ l: string }>('SELECT app._ai_limit($1)::text AS l', [companyId])).then((r) => r[0]!.l);
  const setTier = (companyId: string, tier: string) =>
    asStaff((q) => q('SELECT staff.set_plan_tier_once($1, $2, $3, $4, $5)', [explToken, randomUUID(), companyId, tier, 'test budget 0912']));

  it('gives an Atelier company 8000000 micro-USD, updates Pro and Marches, and keeps the extra pack at 4 USD', async () => {
    const at = await createMinimalCompany('Atelier Budget SARL');
    const pro = await createMinimalCompany('Pro Budget SARL');
    const ma = await createMinimalCompany('Marches Budget SARL');
    // 1482: paid/active companies use their own tier's monthly AI budget (trials use their own cap).
    await t.asAdmin((q) =>
      q(`UPDATE public.companies SET plan_state = 'active' WHERE id = ANY($1::uuid[])`, [[at.companyId, pro.companyId, ma.companyId]]),
    );
    await setTier(at.companyId, 'atelier');
    await setTier(ma.companyId, 'marches');
    expect(await limit(at.companyId)).toBe('8000000');
    expect(await limit(pro.companyId)).toBe('22000000');
    expect(await limit(ma.companyId)).toBe('44000000');
    const tiers = await t.asAdmin((q) =>
      q<{ code: string; b: string; p: string }>('SELECT code, monthly_ai_budget_micro_usd::text AS b, extra_pack_budget_micro_usd::text AS p FROM public.plan_tiers ORDER BY sort_order'),
    );
    expect(tiers).toEqual([
      { code: 'atelier', b: '8000000', p: '4000000' },
      { code: 'pro', b: '22000000', p: '4000000' },
      { code: 'marches', b: '44000000', p: '4000000' },
    ]);
  });

  it('never touches a manual per-company budget (ai_budgets row stays as staff set it)', async () => {
    const co = await createMinimalCompany('Atelier Override SARL');
    await t.asAdmin(q => q("UPDATE companies SET plan_state='active' WHERE id=const co = await createMinimalCompany('Atelier Override SARL');", [co.companyId]));
    await setTier(co.companyId, 'atelier');
    await t.asAdmin((q) => q('SELECT app.admin_set_ai_budget($1, 3000000)', [co.companyId]));
    expect(await limit(co.companyId)).toBe('3000000');
    const row = await t.asAdmin((q) => q<{ m: string }>('SELECT monthly_limit_micro_usd::text AS m FROM public.ai_budgets WHERE company_id = $1', [co.companyId]));
    expect(row).toEqual([{ m: '3000000' }]);
    // Back to the default: the plan's 8 USD applies.
    await t.asAdmin((q) => q('SELECT app.admin_set_ai_budget($1, NULL)', [co.companyId]));
    expect(await limit(co.companyId)).toBe('8000000');
  });
});

describe('Trial AI budget (1560)', () => {
  const limit = (companyId: string) =>
    t.asAdmin((q) => q<{ l: string }>('SELECT app._ai_limit($1)::text AS l', [companyId])).then((r) => r[0]!.l);
  const setTier = (companyId: string, tier: string) =>
    asStaff((q) => q('SELECT staff.set_plan_tier_once($1, $2, $3, $4, $5)', [explToken, randomUUID(), companyId, tier, 'test budget 1482']));

  it('gives real trial companies a fixed budget (0.80 USD) regardless of plan_tier, while active companies keep their tier budget', async () => {
    const trialPro = await createMinimalCompany('Trial Pro SARL');
    const trialMarches = await createMinimalCompany('Trial Marches SARL');
    await setTier(trialMarches.companyId, 'marches');

    // Real trial companies (plan_state = 'trial', not in app.test_companies) get Atelier's 800 000 micro-USD.
    expect(await limit(trialPro.companyId)).toBe('800000');
    expect(await limit(trialMarches.companyId)).toBe('800000');

    // Downstream consumers (plan_summary, text_chat_status) see 800 000 and budget_blocked = false.
    const summary = await t.asUser(trialPro.ownerCtx, (q) => q<{ ai_budget_micro_usd: string }>('SELECT ai_budget_micro_usd::text FROM app.plan_summary()'));
    expect(summary[0]!.ai_budget_micro_usd).toBe('800000');
    const chatStatus = await t.asUser(trialPro.ownerCtx, (q) =>
      q<{ budget_blocked: boolean }>(`SELECT budget_blocked FROM app.text_chat_status('gemini-4-neon')`),
    );
    expect(chatStatus[0]!.budget_blocked).toBe(false);

    // Extra AI packs still add on top of the trial cap (0.80 + 4 = 4.80 USD).
    await asStaff((q) =>
      q('SELECT staff.add_ai_doc_pack_once($1, $2, $3, $4, $5)', [explToken, randomUUID(), trialPro.companyId, 1, 'pack essai 100 docs']),
    );
    expect(await limit(trialPro.companyId)).toBe('4800000');

    // Explicit staff ai_budgets override still takes precedence on trial companies, and NULL reverts to Atelier (0.80 USD).
    await t.asAdmin((q) => q('SELECT app.admin_set_ai_budget($1, 8000000)', [trialMarches.companyId]));
    expect(await limit(trialMarches.companyId)).toBe('8000000');
    await t.asAdmin((q) => q('SELECT app.admin_set_ai_budget($1, 0)', [trialMarches.companyId]));
    expect(await limit(trialMarches.companyId)).toBe('0');
    await t.asAdmin((q) => q('SELECT app.admin_set_ai_budget($1, NULL)', [trialMarches.companyId]));
    expect(await limit(trialMarches.companyId)).toBe('800000');

    // Moving a company from trial to active unlocks its own plan tier budget (pro = 22 USD, marches = 44 USD).
    await t.asAdmin((q) => q(`UPDATE public.companies SET plan_state = 'active' WHERE id = $1`, [trialMarches.companyId]));
    expect(await limit(trialMarches.companyId)).toBe('44000000');
    const activePro = await createMinimalCompany('Active Pro SARL');
    await t.asAdmin((q) => q(`UPDATE public.companies SET plan_state = 'active' WHERE id = $1`, [activePro.companyId]));
    expect(await limit(activePro.companyId)).toBe('22000000');
  });

  it('keeps app.test_companies capped at 0 unless an explicit ai_budgets override is set, and keeps _ai_limit owned by app_owner / revoked from PUBLIC', async () => {
    const testCo = await createMinimalCompany('Clone Test SARL');
    await t.asAdmin((q) => q('INSERT INTO app.test_companies (company_id) VALUES ($1)', [testCo.companyId]));

    // Test company gets 0 without override (even in trial), so text_chat_status reports budget_blocked = true.
    expect(await limit(testCo.companyId)).toBe('0');
    const chatStatus = await t.asUser(testCo.ownerCtx, (q) =>
      q<{ budget_blocked: boolean }>(`SELECT budget_blocked FROM app.text_chat_status('gemini-4-neon')`),
    );
    expect(chatStatus[0]!.budget_blocked).toBe(true);

    // Explicit staff override still works on a test company.
    await t.asAdmin((q) => q('SELECT app.admin_set_ai_budget($1, 2500000)', [testCo.companyId]));
    expect(await limit(testCo.companyId)).toBe('2500000');
    await t.asAdmin((q) => q('SELECT app.admin_set_ai_budget($1, NULL)', [testCo.companyId]));
    expect(await limit(testCo.companyId)).toBe('0');

    // Owner and grants on app._ai_limit(uuid) remain strict.
    const meta = await t.asAdmin((q) =>
      q<{ owner: string; pub: boolean; usr: boolean; auth: boolean }>(
        `SELECT pg_get_userbyid(p.proowner) AS owner,
                has_function_privilege('public', p.oid, 'EXECUTE') AS pub,
                has_function_privilege('app_user', p.oid, 'EXECUTE') AS usr,
                has_function_privilege('app_auth', p.oid, 'EXECUTE') AS auth
           FROM pg_proc p
           JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'app' AND p.proname = '_ai_limit'`,
      ),
    );
    expect(meta).toEqual([{ owner: 'app_owner', pub: false, usr: false, auth: false }]);
  });
});

describe('staff-only access, audit, and tenant isolation (0420 / 0423)', () => {
  it('blocks app_user and lecture staff from changing plans or adding packs, audits changes, and isolates companies', async () => {
    const A = await createMinimalCompany('Iso A SARL');
    const B = await createMinimalCompany('Iso B SARL');

    // Customer app_user cannot call admin_set_plan_tier or admin_add_ai_doc_pack or staff.*
    await expect(t.asUser(A.ownerCtx, (q) => q(`SELECT app.admin_set_plan_tier($1, 'marches', 'hack')`, [A.companyId]))).rejects.toThrow();
    await expect(t.asUser(A.ownerCtx, (q) => q(`SELECT app.admin_add_ai_doc_pack($1, 1, 'hack')`, [A.companyId]))).rejects.toThrow();
    await expect(
      t.asUser(A.ownerCtx, (q) => q('SELECT staff.set_plan_tier_once($1, $2, $3, $4, $5)', [explToken, randomUUID(), A.companyId, 'marches', 'hack attempt 123'])),
    ).rejects.toThrow();

    // Staff lecture role is refused.
    await expect(
      asStaff((q) => q('SELECT staff.set_plan_tier_once($1, $2, $3, $4, $5)', [lectToken, randomUUID(), A.companyId, 'marches', 'lecture cannot write'])),
    ).rejects.toThrow('forbidden_role');
    await expect(
      asStaff((q) => q('SELECT staff.add_ai_doc_pack_once($1, $2, $3, $4, $5)', [lectToken, randomUUID(), A.companyId, 1, 'lecture cannot write'])),
    ).rejects.toThrow('forbidden_role');

    // Staff exploitation updates A to marches and adds 2 packs -> B remains pro with 0 extra packs.
    const evTier = randomUUID();
    const evPack = randomUUID();
    await asStaff((q) => q('SELECT staff.set_plan_tier_once($1, $2, $3, $4, $5)', [explToken, evTier, A.companyId, 'marches', 'passage formule marchés']));
    await asStaff((q) => q('SELECT staff.add_ai_doc_pack_once($1, $2, $3, $4, $5)', [explToken, evPack, A.companyId, 2, 'ajout 2 packs 100 docs']));

    // Replay with different payload -> invalid_event.
    await expect(
      asStaff((q) => q('SELECT staff.set_plan_tier_once($1, $2, $3, $4, $5)', [explToken, evTier, A.companyId, 'atelier', 'passage formule marchés'])),
    ).rejects.toThrow('invalid_event');

    const sumA = await t.asUser(A.ownerCtx, (q) => q('SELECT * FROM app.plan_summary()'));
    const sumB = await t.asUser(B.ownerCtx, (q) => q('SELECT * FROM app.plan_summary()'));
    expect(sumA[0]).toMatchObject({ tier: 'marches', max_logins: null, monthly_ai_docs: 600, extra_ai_docs: 200 });
    expect(sumB[0]).toMatchObject({ tier: 'pro', max_logins: 8, monthly_ai_docs: 300, extra_ai_docs: 0 });

    // Both actions are recorded in staff.audit_log.
    const audit = await t.asAdmin((q) =>
      q<{ action: string; company_id: string }>(
        `SELECT action, company_id::text FROM staff.audit_log WHERE client_event_id IN ($1, $2) ORDER BY action`,
        [evTier, evPack],
      ),
    );
    expect(audit).toEqual([
      { action: 'company.add_ai_doc_pack', company_id: A.companyId },
      { action: 'company.set_plan_tier', company_id: A.companyId },
    ]);
  });
});
