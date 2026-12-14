// 1480: Self-service company sign-up DB tests.
// Covers: app_user grants on is_valid_ice & _ice_checksum_ok, mod-97 real public ICEs + random failures,
// soft to_review routing + staff approve_signup_once / reject_signup_once, live-pending & verified blocking
// (expired unverified does NOT block), verified daily cap vs pending cap, single-use + 24h expiry,
// company creation via admin_create_company_one_seat + 1380 activation_outbox, VERIFY_URL scrubbing,
// 1457 lifecycle events firing on self-signup companies, 7-day purge, and RLS isolation.
// 1522 (last block; its last test publishes a new 'ai_data' version): the 'ai_data' acceptance ticked on the form,
// recorded for the owner; with it, Mosaid IA text chat and the calculator help ON (voice stays off).
// 1523: the box is optional; unticked -> company created with no acceptance, switches off, wall closed.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';

let t: TestDb;
const sql = <T extends object>(text: string, params: unknown[] = []) => t.db.query<T>(text, params);
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const FAKE_SEALED = Buffer.from('a'.repeat(256)).toString('base64');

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

/** Generate a deterministic 15-digit ICE divisible by 97 (preserves leading zeros). */
function validMod97Ice(n: number): string {
  const base13 = BigInt(`0015000${String(n).padStart(6, '0')}`);
  const rem = (base13 * 100n) % 97n;
  const check = (97n - rem) % 97n;
  return `${String(base13).padStart(13, '0')}${String(check).padStart(2, '0')}`;
}

/** 15-digit ICE that fails mod-97 (valid one with the last digit shifted). */
function badModIce(n: number): string {
  const v = validMod97Ice(n);
  return `${v.slice(0, 14)}${(Number(v[14]) + 1) % 10}`;
}

let seq = 0;
function uniqueSignup(over: Partial<{
  company: string; ice: string; trade: string; city: string;
  owner: string; email: string; phone: string; lang: string;
  cgu: boolean; tokenHash: string; verifyUrl: string; dailyMax: number; pendingMax: number;
  aiVersion: number | null | undefined; aiLang: string | null; aiSha: string | null; ipHash: string | null;
}> = {}) {
  seq += 1;
  const n = String(seq).padStart(6, '0');
  const token = randomBytes(32).toString('base64url');
  return {
    company: `Atelier Test ${n} SARL`,
    ice: validMod97Ice(seq),
    trade: 'btp',
    city: 'Casablanca',
    owner: `Karim Benali ${seq}`,
    email: `karim.${seq}@signup-test.ma`,
    phone: `+2126${String(10000000 + seq)}`,
    lang: 'fr',
    cgu: true,
    tokenHash: sha256(token),
    verifyUrl: `https://mosaid.ma/inscription/#v=${token}`,
    dailyMax: 500,
    pendingMax: 5000,
    // 1522: the 'ai_data' box. aiVersion undefined = ticked on the latest published text (the test template has the
    // seed's fixture text); null = not ticked.
    aiVersion: undefined as number | null | undefined,
    aiLang: null as string | null,
    aiSha: null as string | null,
    ipHash: null as string | null,
    ...over,
  };
}

interface SubmitRow {
  outcome: string;
  reason: string | null;
  signup_id: string | null;
  dedupe_key: string | null;
}

/** 1522: the latest published 'ai_data' text in one language (the box the sign-up form shows). */
async function latestAiData(lang = 'fr'): Promise<{ version: number; sha: string } | null> {
  const r = await sql<{ version: number; sha: string }>(
    `SELECT version, body_sha256 AS sha FROM public.terms_documents
      WHERE kind = 'ai_data' AND lang = $1 AND version = (SELECT max(version) FROM public.terms_documents WHERE kind = 'ai_data')`,
    [lang],
  );
  return r[0] ?? null;
}

async function submit(s: ReturnType<typeof uniqueSignup>) {
  if (s.aiVersion === undefined) {
    const doc = await latestAiData(s.lang === 'ar' ? 'ar' : 'fr');
    s = { ...s, aiVersion: doc?.version ?? null, aiLang: doc ? (s.lang === 'ar' ? 'ar' : 'fr') : null, aiSha: doc?.sha ?? null };
  }
  return asRole<SubmitRow>(
    'app_auth',
    `SELECT outcome, reason, signup_id::text, dedupe_key
       FROM auth.submit_self_signup($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)`,
    [s.company, s.ice, s.trade, s.city, s.owner, s.email, s.phone, s.lang, s.cgu, s.tokenHash, s.verifyUrl, s.dailyMax, s.pendingMax,
     s.aiVersion, s.aiLang, s.aiSha, s.ipHash],
  ).then((r) => r[0]!);
}

interface VerifyRow {
  outcome: string;
  company_id: string | null;
  owner_user_id: string | null;
  company_name: string | null;
  owner_name: string | null;
  owner_email: string | null;
  lang: string | null;
  trial_ends_on: string | null;
  activation_expires_at: string | null;
}

function verify(tokenHash: string, activationHash = sha256(randomBytes(32).toString('base64url')), sealed = FAKE_SEALED, days = 7, dailyMax = 500) {
  return asRole<VerifyRow>(
    'app_auth',
    `SELECT outcome, company_id::text, owner_user_id::text, company_name, owner_name, owner_email, lang,
            trial_ends_on::text, activation_expires_at::text
       FROM auth.verify_self_signup($1, $2, $3, $4, $5)`,
    [tokenHash, activationHash, sealed, days, dailyMax],
  ).then((r) => r[0]!);
}

async function makeStaffSession(role: 'lecture' | 'exploitation' | 'admin'): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  const th = sha256(token);
  const uid = (await sql<{ id: string }>(
    `INSERT INTO staff.staff_users (email, display_name, role, pw_hash, pw_salt, pw_temporary)
     VALUES ($1, $2, $3, $4, $5, false) RETURNING id::text AS id`,
    [`staff-${randomUUID().slice(0, 8)}@mosaid.ma`, `Staff ${role}`, role, 'a'.repeat(64), 'b'.repeat(32)],
  ))[0]!.id;
  await sql(
    `INSERT INTO staff.sessions (token_hash, staff_id, expires_at)
     VALUES ($1, $2, now() + interval '1 hour')`,
    [th, uid],
  );
  return th;
}

beforeAll(async () => {
  t = await createTestDb();
}, 240_000);

afterAll(async () => {
  await t.db.close();
});

describe('ICE mod-97 checksum, app_user grants, and field validation', () => {
  it('app_user can call app.is_valid_ice and app._ice_checksum_ok directly without permission denied', async () => {
    const res = await asRole<{ fmt: boolean; chk: boolean }>(
      'app_user',
      `SELECT app.is_valid_ice('001535275000040') AS fmt, app._ice_checksum_ok('001535275000040') AS chk`,
    );
    expect(res[0]).toEqual({ fmt: true, chk: true });
  });

  it('app._ice_checksum_ok passes real public Moroccan ICEs (mod 97 = 0) and fails random/invalid numbers', async () => {
    // Real public ICEs from ice-check-digits-2026-12-06.md
    const realPublic = [
      '000083806000054', // Maroc Assistance Internationale
      '001535275000040', // Legrand Maroc
      '002840255000054', // Michelin Maroc
      '002448465000049', // Sketch Casa
      '003300820000005', // Rizkouner
      '000007532000045', // Gomobile
      '000000237000003', // Maroc Assureur Conseil
      '001561191000066', // python-stdnum
      '002136093000040', // python-stdnum
    ];
    for (const ice of realPublic) {
      const r = await asRole<{ ok: boolean }>('app_user', `SELECT app._ice_checksum_ok($1) AS ok`, [ice]);
      expect(r[0]!.ok, `expected ${ice} to pass mod-97`).toBe(true);
    }
    const failing = [
      '001561191000065', // off by 1
      '003282850000049', // mod 97 = 48
      '003189472000054', // mod 97 = 71
      '001234567000089', // random non-mod-97
      '000000000000000', // repeated zeros
      '00153527500004',  // 14 digits
    ];
    for (const ice of failing) {
      const r = await asRole<{ ok: boolean }>('app_user', `SELECT app._ice_checksum_ok($1) AS ok`, [ice]);
      expect(r[0]!.ok, `expected ${ice} to fail mod-97`).toBe(false);
    }
  });

  it('refuses invalid format inputs (bad ICE, non-+212 phone, unchecked CGU, bad trade, control chars)', async () => {
    await expect(submit(uniqueSignup({ ice: '111111111111111' }))).rejects.toThrow('invalid_input');
    await expect(submit(uniqueSignup({ ice: '00153527500004' }))).rejects.toThrow('invalid_input');
    await expect(submit(uniqueSignup({ phone: '+33612345678' }))).rejects.toThrow('invalid_input');
    await expect(submit(uniqueSignup({ cgu: false }))).rejects.toThrow('invalid_input');
    await expect(submit(uniqueSignup({ trade: 'unknown' }))).rejects.toThrow('invalid_input');
    await expect(submit(uniqueSignup({ company: 'A' }))).rejects.toThrow('invalid_input');
    await expect(submit(uniqueSignup({ lang: 'en' }))).rejects.toThrow('invalid_input');
    await expect(submit(uniqueSignup({ company: 'Bad\nName' }))).rejects.toThrow('invalid_input');
  });
});

describe('blocking rules (live pending / verified block; expired unverified does NOT block) and daily caps', () => {
  it('blocks on live pending (< 24h) or verified/existing company, but allows retry once an unverified row expires', async () => {
    // 1) Live pending (< 24 h) blocks ICE, email, phone
    const s1 = uniqueSignup();
    const r1 = await submit(s1);
    expect(r1.outcome).toBe('pending');
    expect((await submit(uniqueSignup({ ice: s1.ice }))).reason).toBe('ice_taken');
    expect((await submit(uniqueSignup({ email: s1.email.toUpperCase() }))).reason).toBe('email_taken');
    expect((await submit(uniqueSignup({ phone: s1.phone }))).reason).toBe('phone_taken');

    // 2) Once unverified row expires (> 24 h), it must NOT block the real owner's ICE / email / phone
    await sql(`UPDATE auth.self_signups SET created_at = now() - interval '25 hours', expires_at = now() - interval '1 hour' WHERE id = $1`, [r1.signup_id]);
    const rRetry = await submit(uniqueSignup({ ice: s1.ice, email: s1.email, phone: s1.phone }));
    expect(rRetry.outcome).toBe('pending');

    // 3) Existing company legal card ICE and existing account email/phone block
    const co = await seedCompany(t, 'Existing Legal Co');
    const existingIce = validMod97Ice(99991);
    await sql(`INSERT INTO public.company_legal_details (company_id, ice) VALUES ($1, $2)`, [co.companyId, existingIce]);
    expect((await submit(uniqueSignup({ ice: existingIce }))).reason).toBe('ice_taken');

    const existingEmail = 'existing.owner@mosaid.test';
    const existingPhone = '+212699887766';
    await sql(`INSERT INTO auth.credentials (user_id, email, email_verified_at, phone_e164) VALUES ($1, $2, now(), $3)`, [
      co.userIds.owner, existingEmail, existingPhone,
    ]);
    expect((await submit(uniqueSignup({ email: existingEmail }))).reason).toBe('email_taken');
    expect((await submit(uniqueSignup({ phone: existingPhone }))).reason).toBe('phone_taken');
  });

  it('dailyMax counts verified companies (junk pending submits do not exhaust it); pendingMax caps pending submissions separately', async () => {
    // Even with multiple pending rows today, verified count is 0 -> dailyMax = 1 still allows submit!
    const ok = await submit(uniqueSignup({ dailyMax: 1, pendingMax: 5000 }));
    expect(ok.outcome).toBe('pending');

    // pendingMax = 1 blocks new pending submissions
    const pendingCapped = await submit(uniqueSignup({ dailyMax: 500, pendingMax: 1 }));
    expect(pendingCapped).toEqual({ outcome: 'daily_limit', reason: 'pending_max_reached', signup_id: null, dedupe_key: null });
  });
});

describe('verification, 1380 activation outbox, VERIFY_URL scrub, and 1457 lifecycle events', () => {
  it('verifies once, creates company in 30-day trial, queues 1380 activation_outbox, scrubs VERIFY_URL on done, and fires 1457 lifecycle events', async () => {
    const s = uniqueSignup({ lang: 'ar', trade: 'atelier' });
    const sub = await submit(s);
    expect(sub.outcome).toBe('pending');

    // Check signup_verify outbox row has VERIFY_URL while pending
    const vOut = await sql<{ id: string; event: string; recipient: string; lang: string; params: Record<string, unknown> }>(
      `SELECT id::text, event, recipient, lang, params FROM app.lifecycle_event_outbox WHERE dedupe_key = $1`,
      [sub.dedupe_key],
    );
    expect(vOut).toHaveLength(1);
    expect(vOut[0]!.params.VERIFY_URL).toBe(s.verifyUrl);

    // Claim + finish as app_mailer -> VERIFY_URL is scrubbed from params
    await asRole('app_mailer', `SELECT * FROM app.lifecycle_claim(20, ARRAY['signup_verify'])`);
    await asRole('app_mailer', `SELECT app.lifecycle_finish($1::uuid, true, NULL, true)`, [vOut[0]!.id]);
    const scrubbed = await sql<{ status: string; params: Record<string, unknown> }>(
      `SELECT status, params FROM app.lifecycle_event_outbox WHERE id = $1`,
      [vOut[0]!.id],
    );
    expect(scrubbed[0]!.status).toBe('done');
    expect(scrubbed[0]!.params.VERIFY_URL).toBeUndefined();
    expect(scrubbed[0]!.params.COMPANY_NAME).toBe(s.company);

    // Verify token -> creates company + owner + activation link + 1380 activation_outbox + self_signup outbox event
    const actHash = sha256(randomBytes(32).toString('base64url'));
    const ver = await verify(s.tokenHash, actHash, FAKE_SEALED, 7);
    expect(ver.outcome).toBe('verified');
    expect(ver.company_id).toBeTruthy();

    // Single use: second verify returns 'invalid'
    expect((await verify(s.tokenHash)).outcome).toBe('invalid');

    // Company is in 30-day trial (0060) with sector 'fabrication'
    const coRow = await sql<{ plan_state: string; days_diff: number }>(
      `SELECT plan_state::text, (trial_ends_on - app._casablanca_day(now()))::int AS days_diff FROM public.companies WHERE id = $1`,
      [ver.company_id],
    );
    expect(coRow[0]).toEqual({ plan_state: 'trial', days_diff: 30 });

    const sectors = await sql<{ sector: string }>(`SELECT sector FROM public.company_sectors WHERE company_id = $1`, [ver.company_id]);
    expect(sectors.map((x) => x.sector)).toContain('fabrication');

    // 1380 activation_outbox row exists with sealed token
    const outboxAct = await sql<{ kind: string; sealed_token: string | null }>(
      `SELECT o.kind, o.sealed_token FROM auth.activation_outbox o
         JOIN auth.activation_links l ON l.id = o.link_id WHERE l.token_hash = $1`,
      [actHash],
    );
    expect(outboxAct).toEqual([{ kind: 'link', sealed_token: FAKE_SEALED }]);

    // Existing 1457 lifecycle events (welcome_first_login, trial_started) fire on first session
    const devId = (await sql<{ id: string }>(
      `INSERT INTO public.enrolled_devices (company_id, label, user_id, enrolled_by) VALUES ($1, 'Navigateur', $2, $2) RETURNING id::text AS id`,
      [ver.company_id, ver.owner_user_id],
    ))[0]!.id;
    await sql(
      `INSERT INTO auth.sessions (token_hash, user_id, company_id, device_id, expires_at)
       VALUES (encode(sha256(convert_to(gen_random_uuid()::text, 'UTF8')), 'hex'), $1, $2, $3, now() + interval '1 hour')`,
      [ver.owner_user_id, ver.company_id, devId],
    );
    await asRole('app_mailer', `SELECT app.lifecycle_promote(1000)`);
    const fired = await sql<{ event: string }>(
      `SELECT event FROM app.lifecycle_event_outbox WHERE company_id = $1 ORDER BY event`,
      [ver.company_id],
    );
    expect(fired.map((x) => x.event)).toEqual(['self_signup', 'trial_started', 'welcome_first_login']);

    // Verified daily cap now blocks when dailyMax = 1 (we have >= 1 verified company today)
    const verCapped = await submit(uniqueSignup({ dailyMax: 1, pendingMax: 5000 }));
    expect(verCapped).toEqual({ outcome: 'daily_limit', reason: 'daily_max_reached', signup_id: null, dedupe_key: null });
  });

  it('refuses expired verification token (> 24h) and marks row expired', async () => {
    const s = uniqueSignup();
    const sub = await submit(s);
    await sql(`UPDATE auth.self_signups SET created_at = now() - interval '25 hours', expires_at = now() - interval '1 hour' WHERE id = $1`, [sub.signup_id]);
    const ver = await verify(s.tokenHash);
    expect(ver.outcome).toBe('expired');
    const st = await sql<{ status: string }>(`SELECT status FROM auth.self_signups WHERE id = $1`, [sub.signup_id]);
    expect(st[0]!.status).toBe('expired');
  });
});

describe('ICE mod-97 soft review (to_review) + staff approve_signup_once / reject_signup_once', () => {
  it('routes mod-97 failing ICE to to_review -> verify queues self_signup with review:true (no company) -> staff approve creates company + activation outbox', async () => {
    const badModIce = '001561191000065'; // 15 digits, fails mod-97
    const s = uniqueSignup({ ice: badModIce });
    const sub = await submit(s);
    expect(sub.outcome).toBe('pending'); // neutral

    const row = await sql<{ status: string }>(`SELECT status FROM auth.self_signups WHERE id = $1`, [sub.signup_id]);
    expect(row[0]!.status).toBe('to_review');

    // Verify e-mail -> neutral outcome 'verified', NO company created yet, self_signup queued with review:true
    const ver = await verify(s.tokenHash);
    expect(ver.outcome).toBe('verified');
    expect(ver.company_id).toBeNull();

    // Replay of verify token is refused
    expect((await verify(s.tokenHash)).outcome).toBe('invalid');

    const out = await sql<{ company_id: string | null; params: Record<string, unknown> }>(
      `SELECT company_id::text, params FROM app.lifecycle_event_outbox WHERE dedupe_key = $1`,
      [`self_signup:${sub.signup_id}`],
    );
    expect(out).toHaveLength(1);
    expect(out[0]!.company_id).toBeNull();
    expect(out[0]!.params).toMatchObject({
      source: 'self_signup',
      ice: badModIce,
      verified: true,
      review: true,
    });

    // Staff lecture cannot approve; exploitation can approve (creates company + activation outbox)
    const lectureTok = await makeStaffSession('lecture');
    const explTok = await makeStaffSession('exploitation');
    const actHash = sha256(randomBytes(32).toString('base64url'));

    await expect(
      asRole('app_staff', `SELECT staff.approve_signup_once($1, $2, $3, $4, $5, $6, 7)`, [
        lectureTok, randomUUID(), sub.signup_id, 'Verified ICE certificate', actHash, FAKE_SEALED,
      ]),
    ).rejects.toThrow();

    const ev = randomUUID();
    const app1 = await asRole<{ r: { status: string; companyId: string; replay: boolean } }>(
      'app_staff',
      `SELECT staff.approve_signup_once($1, $2, $3, $4, $5, $6, 7) AS r`,
      [explTok, ev, sub.signup_id, 'Verified ICE certificate', actHash, FAKE_SEALED],
    );
    expect(app1[0]!.r).toMatchObject({ status: 'verified', replay: false });
    expect(app1[0]!.r.companyId).toBeTruthy();

    // Idempotent replay
    const app2 = await asRole<{ r: { status: string; replay: boolean } }>(
      'app_staff',
      `SELECT staff.approve_signup_once($1, $2, $3, $4, $5, $6, 7) AS r`,
      [explTok, ev, sub.signup_id, 'Verified ICE certificate', actHash, FAKE_SEALED],
    );
    expect(app2[0]!.r).toMatchObject({ status: 'verified', replay: true });

    // Activation outbox row was created for the approved company
    const outboxAct = await sql<{ kind: string }>(`SELECT o.kind FROM auth.activation_outbox o JOIN auth.activation_links l ON l.id = o.link_id WHERE l.token_hash = $1`, [actHash]);
    expect(outboxAct).toEqual([{ kind: 'link' }]);
  });

  it('staff reject_signup_once rejects a to_review signup and creates no company', async () => {
    const s = uniqueSignup({ ice: '003282850000049' }); // fails mod-97
    const sub = await submit(s);
    await verify(s.tokenHash);
    const explTok = await makeStaffSession('exploitation');

    const rej = await asRole<{ r: { status: string; replay: boolean } }>(
      'app_staff',
      `SELECT staff.reject_signup_once($1, $2, $3, $4) AS r`,
      [explTok, randomUUID(), sub.signup_id, 'Invalid ICE document'],
    );
    expect(rej[0]!.r).toMatchObject({ status: 'rejected', replay: false });
    const row = await sql<{ status: string; company_id: string | null }>(`SELECT status, company_id::text FROM auth.self_signups WHERE id = $1`, [sub.signup_id]);
    expect(row[0]).toEqual({ status: 'rejected', company_id: null });
  });
});

describe('staff list, block, purge, and RLS isolation', () => {
  it('staff lecture can list sign-ups; exploitation can block one and prevent verification', async () => {
    const s = uniqueSignup();
    const sub = await submit(s);
    const lectureTok = await makeStaffSession('lecture');
    const explTok = await makeStaffSession('exploitation');

    const list = await asRole<{ id: string; status: string }>(
      'app_staff',
      `SELECT id::text, status FROM staff.self_signup_list($1, 'pending', 1)`,
      [lectureTok],
    );
    expect(list.some((r) => r.id === sub.signup_id)).toBe(true);

    await expect(
      asRole('app_staff', `SELECT staff.self_signup_block_once($1, $2, $3, $4)`, [lectureTok, randomUUID(), sub.signup_id, 'Suspicious ICE']),
    ).rejects.toThrow();

    const ev = randomUUID();
    const b1 = await asRole<{ r: { status: string; replay: boolean } }>(
      'app_staff',
      `SELECT staff.self_signup_block_once($1, $2, $3, $4) AS r`,
      [explTok, ev, sub.signup_id, 'Suspicious ICE'],
    );
    expect(b1[0]!.r).toMatchObject({ status: 'blocked', replay: false });

    const b2 = await asRole<{ r: { status: string; replay: boolean } }>(
      'app_staff',
      `SELECT staff.self_signup_block_once($1, $2, $3, $4) AS r`,
      [explTok, ev, sub.signup_id, 'Suspicious ICE'],
    );
    expect(b2[0]!.r).toMatchObject({ status: 'blocked', replay: true });

    expect((await verify(s.tokenHash)).outcome).toBe('invalid');
  });

  it('app.purge_pending_self_signups purges unverified sign-ups older than 7 days and keeps recent or verified ones', async () => {
    const oldPending = uniqueSignup();
    const rOld = await submit(oldPending);
    await sql(`UPDATE auth.self_signups SET created_at = now() - interval '8 days', expires_at = now() - interval '7 days' WHERE id = $1`, [rOld.signup_id]);

    const recentPending = uniqueSignup();
    const rRecent = await submit(recentPending);

    const oldVerified = uniqueSignup();
    const rVer = await submit(oldVerified);
    await verify(oldVerified.tokenHash);
    await sql(`UPDATE auth.self_signups SET created_at = now() - interval '10 days' WHERE id = $1`, [rVer.signup_id]);

    const dry = await sql<{ n: number }>(`SELECT app.purge_pending_self_signups(true, now()) AS n`);
    expect(dry[0]!.n).toBeGreaterThanOrEqual(1);

    const purged = await sql<{ n: number }>(`SELECT app.purge_pending_self_signups(false, now()) AS n`);
    expect(purged[0]!.n).toBe(dry[0]!.n);

    const remaining = await sql<{ id: string }>(`SELECT id::text FROM auth.self_signups WHERE id IN ($1, $2, $3)`, [
      rOld.signup_id, rRecent.signup_id, rVer.signup_id,
    ]);
    const ids = remaining.map((x) => x.id);
    expect(ids).not.toContain(rOld.signup_id);
    expect(ids).toContain(rRecent.signup_id);
    expect(ids).toContain(rVer.signup_id);
  });

  it('blocked and rejected sign-ups block a resubmit of the same ICE / e-mail / phone for 90 days, then stop', async () => {
    const explTok = await makeStaffSession('exploitation');
    const blockedS = uniqueSignup();
    const rb = await submit(blockedS);
    expect(rb.outcome).toBe('pending');
    await asRole('app_staff', `SELECT staff.self_signup_block_once($1, $2, $3, $4)`, [explTok, randomUUID(), rb.signup_id, 'Abuse repeated spam']);
    const rejS = uniqueSignup({ ice: badModIce(9001) });
    const rr = await submit(rejS);
    await verify(rejS.tokenHash);
    await asRole('app_staff', `SELECT staff.reject_signup_once($1, $2, $3, $4)`, [explTok, randomUUID(), rr.signup_id, 'Invalid ICE document']);

    for (const [orig, id] of [[blockedS, rb.signup_id], [rejS, rr.signup_id]] as const) {
      const byIce = await submit(uniqueSignup({ ice: orig.ice }));
      expect([byIce.outcome, byIce.reason]).toEqual(['duplicate', 'ice_taken']);
      const byMail = await submit(uniqueSignup({ email: orig.email }));
      expect([byMail.outcome, byMail.reason]).toEqual(['duplicate', 'email_taken']);
      const byPhone = await submit(uniqueSignup({ phone: orig.phone }));
      expect([byPhone.outcome, byPhone.reason]).toEqual(['duplicate', 'phone_taken']);
      // after 90 days the block ends
      await sql(`UPDATE auth.self_signups SET blocked_at = now() - interval '91 days' WHERE id = $1`, [id]);
      expect((await submit(uniqueSignup({ ice: orig.ice }))).outcome).toBe('pending');
    }
  });

  it('purge removes blocked/rejected rows after 90 days and verified-but-undecided to_review rows after 30 days', async () => {
    const mk = async (over: Parameters<typeof uniqueSignup>[0] = {}) => {
      const s = uniqueSignup(over);
      return { s, r: await submit(s) };
    };
    const explTok = await makeStaffSession('exploitation');
    const blockedOld = await mk();
    const blockedNew = await mk();
    for (const x of [blockedOld, blockedNew]) {
      await asRole('app_staff', `SELECT staff.self_signup_block_once($1, $2, $3, $4)`, [explTok, randomUUID(), x.r.signup_id, 'Abuse repeated spam']);
    }
    await sql(`UPDATE auth.self_signups SET blocked_at = now() - interval '91 days' WHERE id = $1`, [blockedOld.r.signup_id]);
    await sql(`UPDATE auth.self_signups SET blocked_at = now() - interval '89 days' WHERE id = $1`, [blockedNew.r.signup_id]);

    const reviewOld = await mk({ ice: badModIce(9002) });
    await verify(reviewOld.s.tokenHash);
    await sql(`UPDATE auth.self_signups SET verified_at = now() - interval '31 days' WHERE id = $1`, [reviewOld.r.signup_id]);
    const reviewNew = await mk({ ice: badModIce(9003) });
    await verify(reviewNew.s.tokenHash);
    await sql(`UPDATE auth.self_signups SET verified_at = now() - interval '29 days' WHERE id = $1`, [reviewNew.r.signup_id]);

    const ids = [blockedOld, blockedNew, reviewOld, reviewNew].map((x) => x.r.signup_id);
    const dry = await sql<{ n: number }>(`SELECT app.purge_pending_self_signups(true, now()) AS n`);
    expect(dry[0]!.n).toBeGreaterThanOrEqual(2);
    const purged = await sql<{ n: number }>(`SELECT app.purge_pending_self_signups(false, now()) AS n`);
    expect(purged[0]!.n).toBe(dry[0]!.n);
    const left = (await sql<{ id: string }>(`SELECT id::text FROM auth.self_signups WHERE id = ANY($1::uuid[])`, [ids])).map((x) => x.id);
    expect(left.sort()).toEqual([blockedNew.r.signup_id, reviewNew.r.signup_id].sort());
  });

  it('RLS: app_user cannot read or write auth.self_signups or call auth/purge functions', async () => {
    await expect(asRole('app_user', `SELECT * FROM auth.self_signups`)).rejects.toThrow();
    await expect(asRole('app_user', `DELETE FROM auth.self_signups`)).rejects.toThrow();
    await expect(asRole('app_user', `SELECT app.purge_pending_self_signups(false, now())`)).rejects.toThrow();
    await expect(asRole('app_auth', `SELECT app.purge_pending_self_signups(false, now())`)).rejects.toThrow();
  });
});

describe('1522: Mosaid IA text chat on at sign-up, ai_data acceptance ticked on the form', () => {
  const aiText = (lang: string, v: number) =>
    JSON.stringify({ title: `IA ${lang} v${v}`, summary: 'Résumé.', checkbox: "J'accepte.", popup: 'Activer ?', body: `Texte ${v}.` });
  const company = async (id: string) =>
    (await sql<{ text_chat: boolean; text_chat_notice: string | null; text_chat_by: string | null; voice_chat: boolean; voice_chat_notice: string | null }>(
      `SELECT text_chat, text_chat_notice, text_chat_by::text, voice_chat, voice_chat_notice FROM public.companies WHERE id = $1`,
      [id],
    ))[0]!;
  const wallOpen = async (id: string) => (await sql<{ ok: boolean }>(`SELECT app._terms_ai_data_ok($1) AS ok`, [id]))[0]!.ok;
  const IP = sha256('ip-test');
  // The calculator's Mosaid IA help (calc_lines, 1440): the switch row, what the calculator page reads, a real run.
  const calcSwitch = async (id: string) =>
    sql<{ doc_type: string; enabled: boolean; model: string; pack_version: string; sector: string; set_by: string | null }>(
      `SELECT doc_type, enabled, model, pack_version, sector, set_by::text FROM public.ai_doc_switches WHERE company_id = $1 ORDER BY doc_type`,
      [id],
    );
  const owner = (companyId: string, userId: string) => ({ companyId, userId });
  const calcState = (companyId: string, userId: string) =>
    t.asUser(owner(companyId, userId), (q) => q<{ v: { suggest: boolean; prices: boolean } }>(`SELECT app.calc_ai_state() AS v`)).then((r) => r[0]!.v);
  const calcRun = (companyId: string, userId: string) =>
    t.asUser(owner(companyId, userId), (q) =>
      q<{ v: { runId: string; model: string } }>(`SELECT app.calc_ai_begin($1, 'suggest', 'Hangar en charpente métallique', NULL, NULL, NULL) AS v`, [randomUUID()]),
    ).then((r) => r[0]!.v);

  it('no ai_data text published: page text empty, box may not be claimed, nothing accepted, text chat / voice / calculator help OFF, wall closed', async () => {
    // The template has the seed's fixture text and texts are immutable: hide them inside one rolled-back transaction.
    const s = uniqueSignup({ aiVersion: null });
    await t.db.exec('BEGIN');
    try {
      await t.db.exec(`SET LOCAL session_replication_role = replica`);
      await t.db.exec(`DELETE FROM public.terms_acceptances WHERE kind = 'ai_data'`);
      await t.db.exec(`DELETE FROM public.terms_documents WHERE kind = 'ai_data'`);
      await t.db.exec(`SET LOCAL session_replication_role = origin`);
      await t.db.exec('SET LOCAL ROLE app_auth');
      expect(await t.db.query(`SELECT * FROM auth.signup_ai_data_text()`)).toEqual([]);
      await t.db.exec('SAVEPOINT claim');
      await expect(
        t.db.query(`SELECT * FROM auth.submit_self_signup($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, 1, 'fr', $14, NULL)`,
          [s.company, s.ice, s.trade, s.city, s.owner, s.email, s.phone, s.lang, s.cgu, s.tokenHash, s.verifyUrl, s.dailyMax, s.pendingMax, 'a'.repeat(64)]),
      ).rejects.toThrow('terms_outdated');
      await t.db.exec('ROLLBACK TO SAVEPOINT claim');
      const sub = await t.db.query<SubmitRow>(
        `SELECT outcome FROM auth.submit_self_signup($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, NULL, NULL, NULL, NULL)`,
        [s.company, s.ice, s.trade, s.city, s.owner, s.email, s.phone, s.lang, s.cgu, s.tokenHash, s.verifyUrl, s.dailyMax, s.pendingMax],
      );
      expect(sub[0]!.outcome).toBe('pending');
      const ver = (await t.db.query<VerifyRow>(
        `SELECT outcome, company_id::text, owner_user_id::text FROM auth.verify_self_signup($1, $2, $3, 7, 500)`,
        [s.tokenHash, sha256(randomBytes(32).toString('base64url')), FAKE_SEALED],
      ))[0]!;
      await t.db.exec('RESET ROLE');
      expect(ver.outcome).toBe('verified');
      // no acceptance written -> text chat stays off, exactly as for any company today (lead 2026-12-14)
      expect(await company(ver.company_id!)).toEqual({
        text_chat: false, text_chat_notice: null, text_chat_by: null, voice_chat: false, voice_chat_notice: null,
      });
      expect(await sql(`SELECT 1 FROM public.terms_acceptances WHERE company_id = $1`, [ver.company_id])).toEqual([]);
      expect(await wallOpen(ver.company_id!)).toBe(false);
      // no acceptance written -> the calculator help stays off (no switch row at all)
      expect(await calcSwitch(ver.company_id!)).toEqual([]);
    } finally {
      await t.db.exec('ROLLBACK');
    }
    expect(await latestAiData()).not.toBeNull();
  });

  it('the 1480 13-argument submit is gone for app_auth (renamed internal helper, not callable)', async () => {
    const s = uniqueSignup();
    const args = [s.company, s.ice, s.trade, s.city, s.owner, s.email, s.phone, s.lang, s.cgu, s.tokenHash, s.verifyUrl, s.dailyMax, s.pendingMax];
    await expect(
      asRole('app_auth', `SELECT * FROM auth.submit_self_signup($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`, args),
    ).rejects.toThrow(/does not exist/);
    await expect(
      asRole('app_auth', `SELECT * FROM auth._submit_self_signup_1480($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`, args),
    ).rejects.toThrow(/permission denied/);
  });

  it('companies created any other way keep text chat off (no backfill, no default change)', async () => {
    const co = await seedCompany(t, 'Staff Made Co 1522');
    expect((await company(co.companyId)).text_chat).toBe(false);
    expect(await calcSwitch(co.companyId)).toEqual([]);
    // nobody else got a calc_lines switch from 1522: every row there belongs to a self sign-up company
    const strays = await sql<{ n: number }>(
      `SELECT count(*)::int AS n FROM public.ai_doc_switches s
        WHERE s.doc_type = 'calc_lines' AND NOT EXISTS (SELECT 1 FROM auth.self_signups ss WHERE ss.company_id = s.company_id)`,
    );
    expect(strays[0]!.n).toBe(0);
    const cols = await sql<{ d: string | null }>(
      `SELECT column_default AS d FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'companies' AND column_name = 'text_chat'`,
    );
    expect(cols[0]!.d).toBe('false');
  });

  it('text published: the page gets all of it, the box is optional (1523), the exact latest text only when ticked, nothing stored on refusal', async () => {
    const fr = (await latestAiData('fr'))!;
    const ar = (await latestAiData('ar'))!;
    const page = await asRole<{ version: number; lang: string; title: string; summary: string; checkbox_label: string; popup: string; body: string; body_sha256: string; draft: boolean }>(
      'app_auth',
      `SELECT * FROM auth.signup_ai_data_text()`,
    );
    expect(page.map((r) => [r.version, r.lang, r.body_sha256])).toEqual([[fr.version, 'fr', fr.sha], [ar.version, 'ar', ar.sha]]);
    // The hash covers everything the page shows (1130): title, summary, checkbox, pop-up, body.
    const p = page[0]!;
    expect(sha256([p.title, p.summary, p.checkbox_label, p.popup, p.body].join('\n\n'))).toBe(fr.sha);

    // 1523: unticked is no longer refused (was ai_data_required in 1522); an incomplete tick is malformed.
    const none = uniqueSignup({ aiVersion: null });
    expect((await submit(none)).outcome).toBe('pending');
    const partial = uniqueSignup({ aiVersion: fr.version, aiLang: 'fr' });
    await expect(submit(partial)).rejects.toThrow('invalid_input');
    await expect(submit(uniqueSignup({ aiVersion: fr.version, aiLang: 'fr', aiSha: 'b'.repeat(64) }))).rejects.toThrow('terms_outdated');
    await expect(submit(uniqueSignup({ aiVersion: fr.version, aiLang: 'ar', aiSha: fr.sha }))).rejects.toThrow('terms_outdated');
    await expect(submit(uniqueSignup({ aiVersion: fr.version + 1, aiLang: 'fr', aiSha: fr.sha }))).rejects.toThrow('terms_outdated');
    await expect(submit(uniqueSignup({ aiVersion: fr.version, aiLang: 'fr', aiSha: fr.sha, ipHash: 'not-a-hash' }))).rejects.toThrow('invalid_input');
    const stale = uniqueSignup({ aiVersion: fr.version, aiLang: 'fr', aiSha: 'c'.repeat(64) });
    await expect(submit(stale)).rejects.toThrow('terms_outdated');
    for (const refused of [partial, stale]) {
      expect((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM auth.self_signups WHERE owner_email = $1`, [refused.email]))[0]!.n).toBe(0);
    }
    // the unticked one is stored with no acceptance at all
    expect((await sql<{ v: number | null; l: string | null; s: string | null; at: string | null; ip: string | null }>(
      `SELECT ai_data_version AS v, ai_data_lang AS l, ai_data_sha256 AS s, ai_data_accepted_at::text AS at, ai_data_ip_hash AS ip
         FROM auth.self_signups WHERE owner_email = $1`,
      [none.email],
    ))).toEqual([{ v: null, l: null, s: null, at: null, ip: null }]);
  });

  it('1523: unticked box with a text published -> company created, no acceptance, text chat / calculator help OFF, wall closed', async () => {
    expect(await latestAiData('fr')).not.toBeNull();
    // An IP hash sent without a ticked box is ignored (never stored on its own).
    const s = uniqueSignup({ aiVersion: null, ipHash: IP });
    const sub = await submit(s);
    expect(sub.outcome).toBe('pending');
    expect((await sql<{ v: number | null; ip: string | null }>(
      `SELECT ai_data_version AS v, ai_data_ip_hash AS ip FROM auth.self_signups WHERE id = $1`, [sub.signup_id],
    ))).toEqual([{ v: null, ip: null }]);
    const ver = await verify(s.tokenHash);
    expect(ver.outcome).toBe('verified');
    expect(await company(ver.company_id!)).toEqual({
      text_chat: false, text_chat_notice: null, text_chat_by: null, voice_chat: false, voice_chat_notice: null,
    });
    expect(await sql(`SELECT 1 FROM public.terms_acceptances WHERE company_id = $1 AND kind = 'ai_data'`, [ver.company_id])).toEqual([]);
    expect(await wallOpen(ver.company_id!)).toBe(false);
    expect(await calcSwitch(ver.company_id!)).toEqual([]);
    expect(await calcState(ver.company_id!, ver.owner_user_id!)).toMatchObject({ suggest: false });
    // The owner can accept later in the app, exactly like any company: then the wall opens.
    const fr = (await latestAiData('fr'))!;
    await t.asUser(owner(ver.company_id!, ver.owner_user_id!), (q) =>
      q(`SELECT app.terms_accept('ai_data', $1, 'fr', $2, NULL)`, [fr.version, fr.sha]));
    expect(await wallOpen(ver.company_id!)).toBe(true);
  });

  it('1523: unticked box on a reviewed sign-up approved by staff -> no switch, no acceptance', async () => {
    const s = uniqueSignup({ ice: badModIce(9200), aiVersion: null });
    const sub = await submit(s);
    await verify(s.tokenHash);
    const explTok = await makeStaffSession('exploitation');
    const r = await asRole<{ r: { companyId: string } }>(
      'app_staff',
      `SELECT staff.approve_signup_once($1, $2, $3, $4, $5, $6, 7) AS r`,
      [explTok, randomUUID(), sub.signup_id, 'Verified ICE certificate', sha256(randomBytes(32).toString('base64url')), FAKE_SEALED],
    );
    const id = r[0]!.r.companyId;
    expect((await company(id)).text_chat).toBe(false);
    expect(await wallOpen(id)).toBe(false);
    expect(await calcSwitch(id)).toEqual([]);
  });

  it('1523 replays safely: same function, owner, grants, definer, search_path; unticked still goes through', async () => {
    await t.db.exec(readFileSync(new URL('../migrations/1523_signup_ai_data_optional.sql', import.meta.url), 'utf8'));
    const fn = await sql<{ owner: string; definer: boolean; config: string[]; auth_exec: boolean; public_exec: boolean; user_exec: boolean }>(
      `SELECT pg_get_userbyid(p.proowner) AS owner, p.prosecdef AS definer, p.proconfig AS config,
              has_function_privilege('app_auth', p.oid, 'EXECUTE') AS auth_exec,
              has_function_privilege('app_user', p.oid, 'EXECUTE') AS user_exec,
              EXISTS (SELECT 1 FROM aclexplode(p.proacl) a WHERE a.grantee = 0) AS public_exec
         FROM pg_proc p WHERE p.oid = 'auth.submit_self_signup(text, text, text, text, text, text, text, text, boolean, text, text, integer, integer, integer, text, text, text)'::regprocedure`,
    );
    expect(fn).toEqual([{ owner: 'app_owner', definer: true, config: ['search_path=auth, app, public, pg_temp'], auth_exec: true, public_exec: false, user_exec: false }]);
    expect(await sql(`SELECT 1 FROM pg_proc WHERE proname = 'submit_self_signup' AND pronamespace = 'auth'::regnamespace`)).toHaveLength(1);
    expect((await submit(uniqueSignup({ aiVersion: null }))).outcome).toBe('pending');
  });

  it('ticked box: stored on the sign-up, written for the owner at creation (audited as the owner), wall open, voice still off', async () => {
    const ar = (await latestAiData('ar'))!;
    const s = uniqueSignup({ lang: 'ar', aiVersion: ar.version, aiLang: 'ar', aiSha: ar.sha, ipHash: IP });
    const sub = await submit(s);
    const stored = (await sql<{ v: number; l: string; s: string; at: string | null; ip: string }>(
      `SELECT ai_data_version AS v, ai_data_lang AS l, ai_data_sha256 AS s, ai_data_accepted_at::text AS at, ai_data_ip_hash AS ip FROM auth.self_signups WHERE id = $1`,
      [sub.signup_id],
    ))[0]!;
    expect(stored).toMatchObject({ v: ar.version, l: 'ar', s: ar.sha, ip: IP });
    expect(stored.at).toBeTruthy();

    const ver = await verify(s.tokenHash);
    const acc = await sql<{ user_id: string; version: number; lang: string; text_sha256: string; device_id: string | null; ip_hash: string; same_at: boolean }>(
      `SELECT a.user_id::text, a.version, a.lang, a.text_sha256, a.device_id::text, a.ip_hash, a.accepted_at = ss.ai_data_accepted_at AS same_at
         FROM public.terms_acceptances a JOIN auth.self_signups ss ON ss.company_id = a.company_id
        WHERE a.company_id = $1 AND a.kind = 'ai_data'`,
      [ver.company_id],
    );
    expect(acc).toEqual([{ user_id: ver.owner_user_id, version: ar.version, lang: 'ar', text_sha256: ar.sha, device_id: null, ip_hash: IP, same_at: true }]);
    const audit = await sql<{ user_id: string | null }>(
      `SELECT user_id::text FROM public.audit_log WHERE company_id = $1 AND table_name = 'terms_acceptances' AND action = 'insert'`,
      [ver.company_id],
    );
    expect(audit).toEqual([{ user_id: ver.owner_user_id }]);
    expect(await wallOpen(ver.company_id!)).toBe(true);
    expect(await company(ver.company_id!)).toEqual({
      text_chat: true, text_chat_notice: 'signup', text_chat_by: ver.owner_user_id, voice_chat: false, voice_chat_notice: null,
    });

    // The calculator help: calc_lines ON with Haiku, written like the CLI (same writer), by the owner; calc_prices off.
    expect(await calcSwitch(ver.company_id!)).toEqual([
      { doc_type: 'calc_lines', enabled: true, model: 'claude-haiku-5-5', pack_version: 'calc-ai-1', sector: 'commun', set_by: ver.owner_user_id },
    ]);
    const swAudit = await sql<{ user_id: string | null }>(
      `SELECT user_id::text FROM public.audit_log WHERE company_id = $1 AND table_name = 'ai_doc_switches' AND action = 'insert'`,
      [ver.company_id],
    );
    expect(swAudit).toEqual([{ user_id: ver.owner_user_id }]);
    expect(await calcState(ver.company_id!, ver.owner_user_id!)).toMatchObject({ suggest: true, prices: false });

    // A real run goes through: switch, plan quota, budget, wall -> a run on Haiku.
    expect((await calcRun(ver.company_id!, ver.owner_user_id!)).model).toBe('claude-haiku-5-5');
    // The monthly AI budget still applies: budget 0 -> refused.
    await sql(`SELECT app.admin_set_ai_budget($1, 0)`, [ver.company_id]);
    await expect(calcRun(ver.company_id!, ver.owner_user_id!)).rejects.toThrow(/ai_budget_exceeded/);
  });

  it('reviewed sign-up approved by staff gets the same switch and acceptance', async () => {
    const s = uniqueSignup({ ice: badModIce(9100), ipHash: IP });
    const sub = await submit(s);
    await verify(s.tokenHash);
    const explTok = await makeStaffSession('exploitation');
    const r = await asRole<{ r: { companyId: string } }>(
      'app_staff',
      `SELECT staff.approve_signup_once($1, $2, $3, $4, $5, $6, 7) AS r`,
      [explTok, randomUUID(), sub.signup_id, 'Verified ICE certificate', sha256(randomBytes(32).toString('base64url')), FAKE_SEALED],
    );
    const id = r[0]!.r.companyId;
    const c = await company(id);
    expect([c.text_chat, c.voice_chat]).toEqual([true, false]);
    expect(await wallOpen(id)).toBe(true);
    expect((await calcSwitch(id)).map((x) => [x.doc_type, x.enabled, x.model])).toEqual([['calc_lines', true, 'claude-haiku-5-5']]);
  });

  it('a new text published during the 24 h window: the accepted version is recorded, the wall stays closed (last: publishes)', async () => {
    const fr = (await latestAiData('fr'))!;
    const s = uniqueSignup();
    await submit(s);
    await sql(`SELECT app.admin_publish_terms('ai_data', $1, 'owner', false, $2::jsonb, $3::jsonb)`, [fr.version + 1, aiText('fr', fr.version + 1), aiText('ar', fr.version + 1)]);
    const ver = await verify(s.tokenHash);
    const acc = await sql<{ version: number }>(`SELECT version FROM public.terms_acceptances WHERE company_id = $1 AND kind = 'ai_data'`, [ver.company_id]);
    expect(acc).toEqual([{ version: fr.version }]);
    expect(await wallOpen(ver.company_id!)).toBe(false);
    expect((await company(ver.company_id!)).text_chat).toBe(true);
    // The switch is on (the acceptance was written), but the 'ai_data' wall still stops every calculator run.
    expect((await calcSwitch(ver.company_id!)).map((x) => x.enabled)).toEqual([true]);
    await expect(calcRun(ver.company_id!, ver.owner_user_id!)).rejects.toThrow(/ai_data_not_accepted/);
  });
});
