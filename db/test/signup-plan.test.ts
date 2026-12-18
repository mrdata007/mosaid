// 1574: the plan chosen on the public sign-up form (Basic = 'atelier' / Pro / Marchés) and the 7-day trial.
// Covers: column default today+7, the plan stored on the sign-up and given to the company at verify (automatic path and
// staff-approved path), anything else refused with nothing stored, the old 17-argument submit (an API still on the old
// code during a deploy) and rows made before 1574 -> 'pro', no tier event, existing companies untouched by a replay.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';

let t: TestDb;
const sql = <T extends object>(text: string, params: unknown[] = []) => t.db.query<T>(text, params);
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const FAKE_SEALED = Buffer.from('a'.repeat(256)).toString('base64');
const MIGRATION = new URL('../migrations/1574_signup_plan_choice.sql', import.meta.url);

async function asRole<T extends object>(role: string, text: string, params: unknown[] = []): Promise<T[]> {
  await t.db.exec('BEGIN');
  try {
    await t.db.exec(`SET LOCAL ROLE ${role}`);
    const rows = await t.db.query<T>(text, params);
    await t.db.exec('COMMIT');
    return rows;
  } catch (e) {
    await t.db.exec('ROLLBACK');
    throw e;
  }
}

/** Deterministic 15-digit ICE divisible by 97 (own range: 0016...). */
function validMod97Ice(n: number): string {
  const base13 = BigInt(`0016000${String(n).padStart(6, '0')}`);
  const check = (97n - ((base13 * 100n) % 97n)) % 97n;
  return `${String(base13).padStart(13, '0')}${String(check).padStart(2, '0')}`;
}

let seq = 0;
function signup(over: { ice?: string } = {}) {
  seq += 1;
  const token = randomBytes(32).toString('base64url');
  return {
    company: `Plan Test ${String(seq).padStart(4, '0')} SARL`,
    ice: over.ice ?? validMod97Ice(seq),
    email: `plan.${seq}@signup-plan-test.ma`,
    phone: `+2127${String(20000000 + seq)}`,
    tokenHash: sha256(token),
    verifyUrl: `https://mosaid.ma/inscription/#v=${token}`,
  };
}
type Signup = ReturnType<typeof signup>;
const base = (s: Signup) => [s.company, s.ice, 'btp', 'Casablanca', 'Karim Benali', s.email, s.phone, 'fr', true, s.tokenHash, s.verifyUrl, 500, 5000, null, null, null, null];

interface SubmitRow { outcome: string; reason: string | null; signup_id: string | null }

const submitPlan = (s: Signup, tier: string | null) =>
  asRole<SubmitRow>(
    'app_auth',
    `SELECT outcome, reason, signup_id::text FROM auth.submit_self_signup_plan($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18)`,
    [...base(s), tier],
  ).then((r) => r[0]!);

const submitOld = (s: Signup) =>
  asRole<SubmitRow>(
    'app_auth',
    `SELECT outcome, reason, signup_id::text FROM auth.submit_self_signup($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
    base(s),
  ).then((r) => r[0]!);

const verify = (tokenHash: string) =>
  asRole<{ outcome: string; company_id: string | null; trial_ends_on: string | null }>(
    'app_auth',
    `SELECT outcome, company_id::text, trial_ends_on::text FROM auth.verify_self_signup($1, $2, $3, 7, 500)`,
    [tokenHash, sha256(randomBytes(32).toString('base64url')), FAKE_SEALED],
  ).then((r) => r[0]!);

async function companyPlan(id: string) {
  return (await sql<{ plan_tier: string; plan_state: string; days: number; events: number }>(
    `SELECT c.plan_tier, c.plan_state::text, (c.trial_ends_on - app._casablanca_day(now()))::int AS days,
            (SELECT count(*)::int FROM public.company_plan_tier_events e WHERE e.company_id = c.id) AS events
       FROM public.companies c WHERE c.id = $1`,
    [id],
  ))[0]!;
}

const signupTier = async (id: string) =>
  (await sql<{ plan_tier: string }>(`SELECT plan_tier FROM auth.self_signups WHERE id = $1`, [id]))[0]!.plan_tier;

async function staffToken(): Promise<string> {
  const th = sha256(randomBytes(32).toString('base64url'));
  const uid = (await sql<{ id: string }>(
    `INSERT INTO staff.staff_users (email, display_name, role, pw_hash, pw_salt, pw_temporary)
     VALUES ($1, 'Staff plan', 'exploitation', $2, $3, false) RETURNING id::text AS id`,
    [`staff-${randomUUID().slice(0, 8)}@mosaid.ma`, 'a'.repeat(64), 'b'.repeat(32)],
  ))[0]!.id;
  await sql(`INSERT INTO staff.sessions (token_hash, staff_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')`, [th, uid]);
  return th;
}

beforeAll(async () => {
  t = await createTestDb();
}, 240_000);

afterAll(async () => {
  await t.db.close();
});

describe('1574: 7-day trial for new companies', () => {
  it('the column default is Casablanca-today + 7 and a new company gets it', async () => {
    const d = await sql<{ d: string }>(
      `SELECT column_default AS d FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name = 'companies' AND column_name = 'trial_ends_on'`,
    );
    expect(d[0]!.d).toMatch(/_casablanca_day\(now\(\)\) \+ 7/);
    const id = (await sql<{ id: string }>(`INSERT INTO public.companies (name) VALUES ('Trial Default 1574') RETURNING id::text AS id`))[0]!.id;
    expect(await companyPlan(id)).toMatchObject({ plan_state: 'trial', days: 7, plan_tier: 'pro' });
  });
});

describe('1574: the plan chosen on the sign-up form', () => {
  for (const tier of ['atelier', 'pro', 'marches'] as const) {
    it(`${tier}: stored on the sign-up, the company is born on it with a 7-day trial and no tier event`, async () => {
      const s = signup();
      const sub = await submitPlan(s, tier);
      expect(sub.outcome).toBe('pending');
      expect(await signupTier(sub.signup_id!)).toBe(tier);
      const ver = await verify(s.tokenHash);
      expect(ver.outcome).toBe('verified');
      expect(await companyPlan(ver.company_id!)).toEqual({ plan_tier: tier, plan_state: 'trial', days: 7, events: 0 });
    });
  }

  it('anything but the three plans is refused, nothing stored', async () => {
    for (const bad of ['basic', 'Basic', 'PRO', 'entreprise', '', ' pro', null]) {
      const s = signup();
      await expect(submitPlan(s, bad)).rejects.toThrow('invalid_input');
      expect((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM auth.self_signups WHERE owner_email = $1`, [s.email]))[0]!.n).toBe(0);
    }
  });

  it('the table refuses a plan outside the three even for its owner (CHECK)', async () => {
    const s = signup();
    const sub = await submitPlan(s, 'pro');
    await expect(sql(`UPDATE auth.self_signups SET plan_tier = 'trial' WHERE id = $1`, [sub.signup_id])).rejects.toThrow(/self_signups_plan_tier/);
  });

  it('a duplicate never changes the plan of the earlier sign-up (no signup_id is returned for it)', async () => {
    const first = signup();
    const sub = await submitPlan(first, 'atelier');
    const dup = await submitPlan({ ...signup(), ice: first.ice }, 'marches');
    expect(dup).toMatchObject({ outcome: 'duplicate', signup_id: null });
    expect(await signupTier(sub.signup_id!)).toBe('atelier');
  });

  it('old 17-argument submit (API on the old code during a deploy) still works and gives Pro', async () => {
    const s = signup();
    const sub = await submitOld(s);
    expect(sub.outcome).toBe('pending');
    expect(await signupTier(sub.signup_id!)).toBe('pro');
    const ver = await verify(s.tokenHash);
    expect(await companyPlan(ver.company_id!)).toMatchObject({ plan_tier: 'pro', days: 7, events: 0 });
  });

  it('a reviewed sign-up approved by staff gets the chosen plan too', async () => {
    const ok = validMod97Ice(900);
    const bad = `${ok.slice(0, 14)}${(Number(ok[14]) + 1) % 10}`;
    const s = signup({ ice: bad });
    const sub = await submitPlan(s, 'marches');
    expect((await sql<{ status: string }>(`SELECT status FROM auth.self_signups WHERE id = $1`, [sub.signup_id]))[0]!.status).toBe('to_review');
    expect((await verify(s.tokenHash)).company_id).toBeNull();
    const r = await asRole<{ r: { companyId: string } }>(
      'app_staff',
      `SELECT staff.approve_signup_once($1, $2, $3, $4, $5, $6, 7) AS r`,
      [await staffToken(), randomUUID(), sub.signup_id, 'Verified ICE certificate', sha256(randomBytes(32).toString('base64url')), FAKE_SEALED],
    );
    expect(await companyPlan(r[0]!.r.companyId)).toMatchObject({ plan_tier: 'marches', plan_state: 'trial', days: 7, events: 0 });
  });

  it('grants: the new function is a pinned definer, app_auth only; app_user cannot call it', async () => {
    const fn = await sql<{ owner: string; definer: boolean; config: string[]; auth_exec: boolean; user_exec: boolean; public_exec: boolean }>(
      `SELECT pg_get_userbyid(p.proowner) AS owner, p.prosecdef AS definer, p.proconfig AS config,
              has_function_privilege('app_auth', p.oid, 'EXECUTE') AS auth_exec,
              has_function_privilege('app_user', p.oid, 'EXECUTE') AS user_exec,
              EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0) AS public_exec
         FROM pg_proc p WHERE p.proname = 'submit_self_signup_plan' AND p.pronamespace = 'auth'::regnamespace`,
    );
    expect(fn).toEqual([{ owner: 'app_owner', definer: true, config: ['search_path=auth, app, public, pg_temp'], auth_exec: true, user_exec: false, public_exec: false }]);
  });
});

describe('1574: rows made before it and existing companies', () => {
  it('a pending row without a plan value reads Pro and verifies on Pro; a replay of 1574 changes no company and no sign-up', async () => {
    // A row made before 1574 has no plan_tier written by anyone: same as a row inserted without the column.
    const s = signup();
    const sub = await submitOld(s);
    const before = await seedCompany(t, 'Before 1574 Co');
    await sql(`UPDATE public.companies SET trial_ends_on = DATE '2026-11-01', plan_tier = 'atelier' WHERE id = $1`, [before.companyId]);
    const chosen = signup();
    const subChosen = await submitPlan(chosen, 'marches');

    await t.db.exec(readFileSync(MIGRATION, 'utf8'));

    expect(await signupTier(sub.signup_id!)).toBe('pro');
    expect(await signupTier(subChosen.signup_id!)).toBe('marches');
    expect((await sql<{ d: string; tier: string }>(
      `SELECT trial_ends_on::text AS d, plan_tier AS tier FROM public.companies WHERE id = $1`, [before.companyId],
    ))[0]).toEqual({ d: '2026-11-01', tier: 'atelier' });
    expect(await companyPlan((await verify(s.tokenHash)).company_id!)).toMatchObject({ plan_tier: 'pro', days: 7 });
    expect(await companyPlan((await verify(chosen.tokenHash)).company_id!)).toMatchObject({ plan_tier: 'marches', days: 7 });
  });
});
