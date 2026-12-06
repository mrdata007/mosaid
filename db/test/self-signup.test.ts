// 1480: Self-service company sign-up DB tests.
// Covers: validation, ICE hook, one trial per ICE/e-mail/phone, daily cap, single-use + 24h token expiry,
// company creation via admin_create_company_one_seat (30-day trial + activation link), outbox allowlists,
// 1457 lifecycle events firing on self-signup companies, 7-day purge, RLS isolation, and staff list/block.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';

let t: TestDb;
const sql = <T extends object>(text: string, params: unknown[] = []) => t.db.query<T>(text, params);
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');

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

let seq = 0;
function uniqueSignup(over: Partial<{
  company: string; ice: string; trade: string; city: string;
  owner: string; email: string; phone: string; lang: string;
  cgu: boolean; tokenHash: string; verifyUrl: string; dailyMax: number;
}> = {}) {
  seq += 1;
  const n = String(seq).padStart(6, '0');
  const token = randomBytes(32).toString('base64url');
  return {
    company: `Atelier Test ${n} SARL`,
    ice: `001234567${n}`,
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
    ...over,
  };
}

interface SubmitRow {
  outcome: string;
  reason: string | null;
  signup_id: string | null;
  dedupe_key: string | null;
}

function submit(s: ReturnType<typeof uniqueSignup>) {
  return asRole<SubmitRow>(
    'app_auth',
    `SELECT outcome, reason, signup_id::text, dedupe_key
       FROM auth.submit_self_signup($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12)`,
    [s.company, s.ice, s.trade, s.city, s.owner, s.email, s.phone, s.lang, s.cgu, s.tokenHash, s.verifyUrl, s.dailyMax],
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

function verify(tokenHash: string, activationHash = sha256(randomBytes(32).toString('base64url')), days = 7) {
  return asRole<VerifyRow>(
    'app_auth',
    `SELECT outcome, company_id::text, owner_user_id::text, company_name, owner_name, owner_email, lang,
            trial_ends_on::text, activation_expires_at::text
       FROM auth.verify_self_signup($1, $2, $3)`,
    [tokenHash, activationHash, days],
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

describe('ICE hook and field validation', () => {
  it('app.is_valid_ice checks 15 digits, non-repeated digits, and calls app._ice_checksum_ok', async () => {
    const ok = await sql<{ ok: boolean }>(`SELECT app.is_valid_ice('001234567000089') AS ok`);
    expect(ok[0]!.ok).toBe(true);
    const rep = await sql<{ ok: boolean }>(`SELECT app.is_valid_ice('000000000000000') AS ok`);
    expect(rep[0]!.ok).toBe(false);
    const short = await sql<{ ok: boolean }>(`SELECT app.is_valid_ice('00123456700008') AS ok`);
    expect(short[0]!.ok).toBe(false);
    const hook = await sql<{ ok: boolean }>(`SELECT app._ice_checksum_ok('001234567000089') AS ok`);
    expect(hook[0]!.ok).toBe(true);
  });

  it('refuses invalid inputs (bad ICE, non-+212 phone, unchecked CGU, bad trade, control chars)', async () => {
    await expect(submit(uniqueSignup({ ice: '111111111111111' }))).rejects.toThrow('invalid_input');
    await expect(submit(uniqueSignup({ phone: '+33612345678' }))).rejects.toThrow('invalid_input');
    await expect(submit(uniqueSignup({ cgu: false }))).rejects.toThrow('invalid_input');
    await expect(submit(uniqueSignup({ trade: 'unknown' }))).rejects.toThrow('invalid_input');
    await expect(submit(uniqueSignup({ company: 'A' }))).rejects.toThrow('invalid_input');
    await expect(submit(uniqueSignup({ lang: 'en' }))).rejects.toThrow('invalid_input');
    await expect(submit(uniqueSignup({ company: 'Bad\nName' }))).rejects.toThrow('invalid_input');
  });
});

describe('one trial per ICE / e-mail / phone and daily cap', () => {
  it('refuses ICE already on an existing company legal card, converted demo request, or recent sign-up (90 days)', async () => {
    // 1) Recent self-signup ICE
    const s1 = uniqueSignup();
    const r1 = await submit(s1);
    expect(r1.outcome).toBe('pending');

    const dupIce = await submit(uniqueSignup({ ice: s1.ice }));
    expect(dupIce).toEqual({ outcome: 'duplicate', reason: 'ice_taken', signup_id: null, dedupe_key: null });

    // 2) Same e-mail (case-insensitive)
    const dupEmail = await submit(uniqueSignup({ email: s1.email.toUpperCase() }));
    expect(dupEmail).toEqual({ outcome: 'duplicate', reason: 'email_taken', signup_id: null, dedupe_key: null });

    // 3) Same phone
    const dupPhone = await submit(uniqueSignup({ phone: s1.phone }));
    expect(dupPhone).toEqual({ outcome: 'duplicate', reason: 'phone_taken', signup_id: null, dedupe_key: null });

    // 4) Existing company legal card ICE
    const co = await seedCompany(t, 'Existing Legal Co');
    const existingIce = '009876543000012';
    await sql(`INSERT INTO public.company_legal_details (company_id, ice) VALUES ($1, $2)`, [co.companyId, existingIce]);
    const dupLegal = await submit(uniqueSignup({ ice: existingIce }));
    expect(dupLegal).toEqual({ outcome: 'duplicate', reason: 'ice_taken', signup_id: null, dedupe_key: null });

    // 5) Existing account email and phone in auth.credentials
    const existingEmail = 'existing.owner@mosaid.test';
    const existingPhone = '+212699887766';
    await sql(`INSERT INTO auth.credentials (user_id, email, email_verified_at, phone_e164) VALUES ($1, $2, now(), $3)`, [
      co.userIds.owner, existingEmail, existingPhone,
    ]);
    expect((await submit(uniqueSignup({ email: existingEmail }))).reason).toBe('email_taken');
    expect((await submit(uniqueSignup({ phone: existingPhone }))).reason).toBe('phone_taken');

    // 6) Unverified sign-up older than 90 days does NOT block the ICE anymore
    const old = uniqueSignup();
    const rOld = await submit(old);
    await sql(`UPDATE auth.self_signups SET created_at = now() - interval '91 days', expires_at = now() - interval '90 days', status = 'expired' WHERE id = $1`, [rOld.signup_id]);
    const retryAfter90 = await submit(uniqueSignup({ ice: old.ice }));
    expect(retryAfter90.outcome).toBe('pending');
  });

  it('enforces global daily cap (Casablanca day)', async () => {
    // Pass dailyMax = 1 (we already have >= 1 signup created today)
    const capped = await submit(uniqueSignup({ dailyMax: 1 }));
    expect(capped).toEqual({ outcome: 'daily_limit', reason: 'daily_max_reached', signup_id: null, dedupe_key: null });
  });
});

describe('verification, single-use token, 24h expiry, company creation, outbox & 1457 lifecycle events', () => {
  it('verifies once, creates company in 30-day trial via existing path, mints activation link, enqueues outbox events, and fires 1457 lifecycle events', async () => {
    const s = uniqueSignup({ lang: 'ar', trade: 'atelier' });
    const sub = await submit(s);
    expect(sub.outcome).toBe('pending');
    expect(sub.signup_id).toBeTruthy();

    // Check signup_verify outbox row
    const vOut = await sql<{ event: string; recipient: string; lang: string; params: Record<string, unknown> }>(
      `SELECT event, recipient, lang, params FROM app.lifecycle_event_outbox WHERE dedupe_key = $1`,
      [sub.dedupe_key],
    );
    expect(vOut).toHaveLength(1);
    expect(vOut[0]).toMatchObject({
      event: 'signup_verify',
      recipient: s.email,
      lang: 'ar',
      params: { LANG: 'ar', OWNER_NAME: s.owner, COMPANY_NAME: s.company, VERIFY_URL: s.verifyUrl },
    });

    // Verify token -> creates company + owner + activation link + self_signup outbox event
    const actHash = sha256(randomBytes(32).toString('base64url'));
    const ver = await verify(s.tokenHash, actHash, 7);
    expect(ver.outcome).toBe('verified');
    expect(ver.company_id).toBeTruthy();
    expect(ver.owner_user_id).toBeTruthy();
    expect(ver.lang).toBe('ar');

    // Single use: second verify returns 'invalid'
    const replay = await verify(s.tokenHash);
    expect(replay.outcome).toBe('invalid');

    // Company is in 30-day trial (0060 rules) with sector 'fabrication' (atelier -> fabrication)
    const coRow = await sql<{ plan_state: string; days_diff: number }>(
      `SELECT plan_state::text, (trial_ends_on - app._casablanca_day(now()))::int AS days_diff FROM public.companies WHERE id = $1`,
      [ver.company_id],
    );
    expect(coRow[0]).toEqual({ plan_state: 'trial', days_diff: 30 });

    const sectors = await sql<{ sector: string }>(`SELECT sector FROM public.company_sectors WHERE company_id = $1`, [ver.company_id]);
    expect(sectors.map((x) => x.sector)).toContain('fabrication');

    // Owner has preferred_language = 'ar', verified e-mail, and a live activation link
    const ownerRow = await sql<{ preferred_language: string; email: string; verified: boolean }>(
      `SELECT u.preferred_language, c.email, (c.email_verified_at IS NOT NULL) AS verified
         FROM public.users u JOIN auth.credentials c ON c.user_id = u.id WHERE u.id = $1`,
      [ver.owner_user_id],
    );
    expect(ownerRow[0]).toEqual({ preferred_language: 'ar', email: s.email, verified: true });

    const peek = await asRole<{ live: boolean; company_name: string }>(
      'app_auth',
      `SELECT live, company_name FROM auth.activation_peek($1)`,
      [actHash],
    );
    expect(peek[0]).toEqual({ live: true, company_name: s.company });

    // self_signup outbox row has allow-listed params only
    const ssOut = await sql<{ company_id: string; user_id: string; params: Record<string, unknown> }>(
      `SELECT company_id::text, user_id::text, params FROM app.lifecycle_event_outbox WHERE dedupe_key = $1`,
      [`self_signup:${sub.signup_id}`],
    );
    expect(ssOut).toHaveLength(1);
    expect(ssOut[0]!.company_id).toBe(ver.company_id);
    expect(ssOut[0]!.params).toMatchObject({
      request_id: sub.signup_id,
      company: s.company,
      name: s.owner,
      phone: s.phone,
      email: s.email,
      city: s.city,
      trade: s.trade,
      source: 'self_signup',
      ice: s.ice,
      verified: true,
      company_id: ver.company_id,
    });
    expect(Object.keys(ssOut[0]!.params).sort()).toEqual([
      'city', 'company', 'company_id', 'created_at', 'email', 'ice', 'name', 'phone', 'request_id', 'source', 'trade', 'verified',
    ]);

    // Existing 1457 lifecycle events (welcome_first_login, trial_started) fire on first session, with no duplicates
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

describe('staff list, block, purge, and RLS isolation', () => {
  it('staff lecture can list pending sign-ups; exploitation can block one and prevent verification', async () => {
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

    // Lecture cannot block
    await expect(
      asRole('app_staff', `SELECT staff.self_signup_block_once($1, $2, $3, $4)`, [lectureTok, randomUUID(), sub.signup_id, 'Suspicious ICE']),
    ).rejects.toThrow();

    // Exploitation can block (and replay is idempotent)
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

    // Blocked sign-up cannot verify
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

  it('RLS: app_user cannot read or write auth.self_signups or call auth/purge functions', async () => {
    await expect(asRole('app_user', `SELECT * FROM auth.self_signups`)).rejects.toThrow();
    await expect(asRole('app_user', `DELETE FROM auth.self_signups`)).rejects.toThrow();
    await expect(asRole('app_user', `SELECT app.purge_pending_self_signups(false, now())`)).rejects.toThrow();
    await expect(asRole('app_auth', `SELECT app.purge_pending_self_signups(false, now())`)).rejects.toThrow();
  });
});
