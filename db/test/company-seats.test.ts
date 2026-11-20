// 0194 (credential onboarding S3, plan §6, T11) at the database: a company made with two seats in one
// transaction (the owner asleep: no device, no password; the set-up person as admin with his access
// sheet through 0193's core), its refusals (same_phone, invalid_phone, phone_taken, empty names) leaving
// nothing behind, the sleeping-owner reads, and the owner's first-connection list of admins. Hashes are
// placeholders in the API's format; no password reaches the database. Invented data only.
import { createHash, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPg, type Db } from '../src/db.js';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const rnd = () => randomBytes(32).toString('hex');
const pwHash = () => `argon2id$19456$2$1$${randomBytes(16).toString('hex')}$${randomBytes(32).toString('hex')}`;
let phoneSeq = 71_000_000;
const newPhone = () => `+2126${String(phoneSeq++).padStart(8, '0')}`;
const sql = <T = Record<string, unknown>>(text: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(text, params));
const auth = <T = Record<string, unknown>>(text: string, params: unknown[] = []) =>
  t.asAdmin(async (q: Db['query']) => {
    await q('SET LOCAL ROLE app_auth');
    return q<T>(text, params);
  });
const as = <T = Record<string, unknown>>(c: UserCtx, text: string, params: unknown[] = []) => t.asUser(c, (q) => q<T>(text, params));
const errOf = async (p: Promise<unknown>) => {
  try {
    await p;
    return 'ok';
  } catch (e) {
    return (e as Error).message;
  }
};

interface Made {
  company_id: string;
  owner_user_id: string;
  admin_user_id: string;
  admin_login: string;
  days: number;
  trial: string | null;
}
const CREATE = `SELECT company_id::text AS company_id, owner_user_id::text AS owner_user_id, admin_user_id::text AS admin_user_id,
                       admin_login, round(extract(epoch FROM (expires_at - now())) / 86400)::int AS days, trial_ends_on::text AS trial
                  FROM app.admin_create_company_with_seats($1, $2, $3, $4, $5, $6, $7)`;
const create = async (o: { name?: string; owner?: string; ownerPhone?: string; admin?: string; adminPhone?: string; hash?: string; days?: number } = {}) =>
  (
    await sql<Made>(CREATE, [
      o.name ?? 'Menuiserie Essai',
      o.owner ?? 'Proprietaire Essai',
      o.ownerPhone ?? newPhone(),
      o.admin ?? 'Employe Essai',
      o.adminPhone ?? newPhone(),
      o.hash ?? pwHash(),
      o.days ?? 7,
    ])
  )[0]!;
const companies = async () => (await sql<{ n: number }>('SELECT count(*)::int AS n FROM companies'))[0]!.n;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
});
afterAll(async () => {
  await t.db.close();
});

describe('app.admin_create_company_with_seats (T11)', () => {
  it('two people: owner asleep (no device, no password, no PIN), admin with the admin template and his sheet', async () => {
    const ownerPhone = newPhone();
    const adminPhone = newPhone();
    const h = pwHash();
    const m = await create({ name: '  Menuiserie Deux Places ', ownerPhone, adminPhone, hash: h });
    expect(m.admin_login).toBe(adminPhone);
    expect(m.days).toBe(7);
    expect(m.trial).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    const co = await sql<{ name: string; roles: number }>(
      `SELECT name, (SELECT count(*)::int FROM company_roles r WHERE r.company_id = c.id) AS roles FROM companies c WHERE id = $1`,
      [m.company_id],
    );
    expect(co[0]).toEqual({ name: 'Menuiserie Deux Places', roles: 13 });
    const seats = await sql<{ id: string; is_owner: boolean; template_key: string | null; manage: boolean; phone: string; pw_hash: string | null; pw_temporary: boolean; pin_hash: string | null; devices: number }>(
      `SELECT m.user_id::text AS id, r.is_owner, r.template_key,
              EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.company_id = r.company_id AND rp.role_id = r.id AND rp.permission_code = 'users.manage') AS manage,
              c.phone_e164 AS phone, c.pw_hash, c.pw_temporary, c.pin_hash,
              (SELECT count(*)::int FROM enrolled_devices d WHERE d.user_id = m.user_id) AS devices
         FROM memberships m JOIN company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
         JOIN auth.credentials c ON c.user_id = m.user_id
        WHERE m.company_id = $1 ORDER BY r.is_owner DESC`,
      [m.company_id],
    );
    expect(seats).toEqual([
      { id: m.owner_user_id, is_owner: true, template_key: 'owner', manage: false, phone: ownerPhone, pw_hash: null, pw_temporary: false, pin_hash: null, devices: 0 },
      { id: m.admin_user_id, is_owner: false, template_key: 'admin', manage: true, phone: adminPhone, pw_hash: h, pw_temporary: true, pin_hash: null, devices: 0 },
    ]);
    // No enrolment either: the owner's seat sleeps until Mosaid gives him his own sheet.
    expect(await sql('SELECT 1 FROM auth.enrolments WHERE company_id = $1', [m.company_id])).toEqual([]);
    const ev = await sql<{ user_id: string; kind: string; by: string | null }>(
      `SELECT user_id::text AS user_id, kind, by_user_id::text AS by FROM auth.events WHERE company_id = $1 ORDER BY id`,
      [m.company_id],
    );
    expect(ev).toEqual([
      { user_id: m.owner_user_id, kind: 'member_created', by: null },
      { user_id: m.admin_user_id, kind: 'member_created', by: null },
      { user_id: m.admin_user_id, kind: 'credentials_issued', by: null },
    ]);
  });

  it('the admin sheet logs in (setup); the owner has no password to log in with', async () => {
    const m = await create();
    const b = (await auth<{ usable: boolean; pw_hash: string }>('SELECT usable, pw_hash FROM auth.begin_password_login($1)', [m.admin_login]))[0]!;
    expect(b.usable).toBe(true);
    const f = await auth<{ next_step: string }>('SELECT next_step FROM auth.finish_password_login($1, true, $2, $3)', [m.admin_login, b.pw_hash, sha(rnd())]);
    expect(f[0]?.next_step).toBe('setup');
    const ownerPhone = (await sql<{ p: string }>('SELECT phone_e164 AS p FROM auth.credentials WHERE user_id = $1', [m.owner_user_id]))[0]!.p;
    const o = await auth<{ usable: boolean }>('SELECT usable FROM auth.begin_password_login($1)', [ownerPhone]);
    expect(o[0]?.usable ?? false).toBe(false);
  });

  it('refusals leave nothing: same_phone, invalid_phone, phone_taken, empty / long names, bad hash, days', async () => {
    const before = await companies();
    const p = newPhone();
    expect(await errOf(create({ ownerPhone: p, adminPhone: p }))).toBe('same_phone');
    expect(await errOf(create({ ownerPhone: '0612345678' }))).toBe('invalid_phone');
    expect(await errOf(create({ adminPhone: '+212 6 12' }))).toBe('invalid_phone');
    // A number already used: the owner's, the admin's, or one of company A.
    const taken = (await sql<{ p: string }>(`SELECT phone_e164 AS p FROM auth.credentials WHERE phone_e164 IS NOT NULL LIMIT 1`))[0];
    const used = taken?.p ?? (await create()).admin_login;
    const mid = await companies();
    expect(await errOf(create({ ownerPhone: used }))).toBe('phone_taken');
    expect(await errOf(create({ adminPhone: used }))).toBe('phone_taken');
    expect(await errOf(create({ name: '   ' }))).toBe('invalid_event');
    expect(await errOf(create({ owner: '' }))).toBe('invalid_event');
    expect(await errOf(create({ admin: 'x'.repeat(81) }))).toBe('invalid_event');
    expect(await errOf(create({ hash: 'en-clair-123456' }))).toBe('invalid_event');
    expect(await errOf(create({ days: 8 }))).toBe('invalid_event');
    expect(await errOf(create({ days: 0 }))).toBe('invalid_event');
    // Control characters (a newline, a tab) in any name (REVIEW STOP 2).
    expect(await errOf(create({ name: 'Menuiserie\nFausse ligne' }))).toBe('invalid_event');
    expect(await errOf(create({ owner: 'Proprietaire\nEssai' }))).toBe('invalid_event');
    expect(await errOf(create({ admin: 'Employe\tEssai' }))).toBe('invalid_event');
    expect(await companies()).toBe(mid);
    expect(mid - before).toBeLessThanOrEqual(1);
  });

  it('granted to nobody: app_user and app_auth refused; admin_owners_not_activated and seed_default_vat_rates too', async () => {
    const owner: UserCtx = { userId: A.userIds.owner, companyId: A.companyId, deviceId: A.deviceId };
    const args = ['X', 'Y', newPhone(), 'Z', newPhone(), pwHash(), 7];
    expect(await errOf(as(owner, 'SELECT * FROM app.admin_create_company_with_seats($1, $2, $3, $4, $5, $6, $7)', args))).toMatch(/permission denied/);
    expect(await errOf(auth('SELECT * FROM app.admin_create_company_with_seats($1, $2, $3, $4, $5, $6, $7)', args))).toMatch(/permission denied/);
    expect(await errOf(as(owner, 'SELECT * FROM app.admin_owners_not_activated(30)'))).toMatch(/permission denied/);
    expect(await errOf(auth('SELECT * FROM app.admin_owners_not_activated(30)'))).toMatch(/permission denied/);
    expect(await errOf(as(owner, 'SELECT app._seat_activated($1, $2)', [A.companyId, A.userIds.owner]))).toMatch(/permission denied/);
    expect(await errOf(as(owner, 'SELECT app.seed_default_vat_rates($1)', [A.companyId]))).toMatch(/permission denied/);
    expect(await errOf(auth('SELECT app.seed_default_vat_rates($1)', [A.companyId]))).toMatch(/permission denied/);
  });

  it('seeds the 5 Moroccan VAT rates active on new companies and seed_default_vat_rates is idempotent (T24-001)', async () => {
    const m = await create({ name: 'Atelier TVA Defaut' });
    const rates = await sql<{ rate_bp: number; label: string; active: boolean }>(
      `SELECT rate_bp, label, active FROM vat_rates WHERE company_id = $1 ORDER BY rate_bp DESC`,
      [m.company_id],
    );
    expect(rates).toEqual([
      { rate_bp: 2000, label: 'TVA 20 %', active: true },
      { rate_bp: 1400, label: 'TVA 14 %', active: true },
      { rate_bp: 1000, label: 'TVA 10 %', active: true },
      { rate_bp: 700, label: 'TVA 7 %', active: true },
      { rate_bp: 0, label: 'Exonéré 0 %', active: true },
    ]);
    // Customising a rate and re-running seed_default_vat_rates does not overwrite or fail.
    await sql(`UPDATE vat_rates SET label = 'TVA personnalisée', active = false WHERE company_id = $1 AND rate_bp = 700`, [m.company_id]);
    await sql(`SELECT app.seed_default_vat_rates($1)`, [m.company_id]);
    const after = await sql<{ rate_bp: number; label: string; active: boolean }>(
      `SELECT rate_bp, label, active FROM vat_rates WHERE company_id = $1 AND rate_bp = 700`,
      [m.company_id],
    );
    expect(after).toEqual([{ rate_bp: 700, label: 'TVA personnalisée', active: false }]);
  });
});

describe('the sleeping owner (plan §6: a reminder after 30 days, nothing taken away)', () => {
  it('owner_not_activated for the admin; admin_owners_not_activated for Mosaid; gone once he has a device', async () => {
    const m = await create({ name: 'Atelier Endormi' });
    const admin: UserCtx = { userId: m.admin_user_id, companyId: m.company_id };
    const mine = () => as<{ owner_user_id: string }>(admin, 'SELECT owner_user_id::text AS owner_user_id FROM app.owner_not_activated()');
    const staff = async () =>
      (await sql<{ owner_user_id: string }>('SELECT owner_user_id::text AS owner_user_id FROM app.admin_owners_not_activated(30)')).map((r) => r.owner_user_id);
    expect(await mine()).toEqual([]);
    expect(await staff()).not.toContain(m.owner_user_id);
    await sql(`UPDATE memberships SET created_at = now() - interval '31 days' WHERE company_id = $1`, [m.company_id]);
    expect(await mine()).toEqual([{ owner_user_id: m.owner_user_id }]);
    expect(await staff()).toContain(m.owner_user_id);
    // A worker of that company sees nothing.
    const w = (await sql<{ id: string }>(`INSERT INTO users (display_name) VALUES ('Ouvrier Essai') RETURNING id::text AS id`))[0]!.id;
    await sql(
      `INSERT INTO memberships (company_id, user_id, role_id) SELECT $1, $2, id FROM company_roles WHERE company_id = $1 AND template_key = 'worker'`,
      [m.company_id, w],
    );
    expect(await as(({ userId: w, companyId: m.company_id }), 'SELECT * FROM app.owner_not_activated()')).toEqual([]);
    // He activates (Mosaid's sheet, after a call-back): no longer asleep.
    const ownerPhone = (await sql<{ p: string }>('SELECT phone_e164 AS p FROM auth.credentials WHERE user_id = $1', [m.owner_user_id]))[0]!.p;
    const h = pwHash();
    await sql('SELECT * FROM app.admin_issue_credentials($1, $2, $3, 7)', [m.company_id, m.owner_user_id, h]);
    expect(await mine()).toEqual([{ owner_user_id: m.owner_user_id }]); // a sheet alone is not an activation
    await auth('SELECT * FROM auth.begin_password_login($1)', [ownerPhone]);
    await auth('SELECT * FROM auth.finish_password_login($1, true, $2, $3)', [ownerPhone, h, sha(rnd())]);
    expect(await mine()).toEqual([]);
    expect(await staff()).not.toContain(m.owner_user_id);
  });
});

describe("the owner's first-connection notice: who holds an admin role, and since when", () => {
  it('empty before he activates; after his sheet: the set-up admin (role, since); never for others; gone after 30 days', async () => {
    const m = await create({ name: 'Atelier Notice' });
    const owner: UserCtx = { userId: m.owner_user_id, companyId: m.company_id };
    const admin: UserCtx = { userId: m.admin_user_id, companyId: m.company_id };
    const notice = (c: UserCtx) =>
      as<{ user_id: string; role_name: string; is_owner: boolean; since_ok: boolean }>(
        c,
        `SELECT user_id::text AS user_id, role_name, is_owner, since > now() - interval '1 minute' AS since_ok FROM app.owner_admins_notice()`,
      );
    expect(await notice(owner)).toEqual([]);
    const ownerPhone = (await sql<{ p: string }>('SELECT phone_e164 AS p FROM auth.credentials WHERE user_id = $1', [m.owner_user_id]))[0]!.p;
    const h = pwHash();
    await sql('SELECT * FROM app.admin_issue_credentials($1, $2, $3, 7)', [m.company_id, m.owner_user_id, h]);
    await auth('SELECT * FROM auth.begin_password_login($1)', [ownerPhone]);
    expect((await auth<{ next_step: string }>('SELECT next_step FROM auth.finish_password_login($1, true, $2, $3)', [ownerPhone, h, sha(rnd())]))[0]?.next_step).toBe('setup');
    const role = (await sql<{ name: string }>(`SELECT name FROM company_roles WHERE company_id = $1 AND template_key = 'admin'`, [m.company_id]))[0]!.name;
    expect(await notice(owner)).toEqual([{ user_id: m.admin_user_id, role_name: role, is_owner: false, since_ok: true }]);
    // "Since when": the later of joining and the last role change.
    await sql(`UPDATE memberships SET created_at = now() - interval '10 days' WHERE company_id = $1 AND user_id = $2`, [m.company_id, m.admin_user_id]);
    const since = await as<{ d: number }>(owner, `SELECT round(extract(epoch FROM (now() - since)) / 86400)::int AS d FROM app.owner_admins_notice()`);
    expect(since).toEqual([{ d: 10 }]);
    await sql(`INSERT INTO auth.events (company_id, user_id, kind, at) VALUES ($1, $2, 'role_assigned', now() - interval '2 days')`, [m.company_id, m.admin_user_id]);
    expect(await as(owner, `SELECT round(extract(epoch FROM (now() - since)) / 86400)::int AS d FROM app.owner_admins_notice()`)).toEqual([{ d: 2 }]);
    // Not for the admin, nor for an owner of another company.
    expect(await notice(admin)).toEqual([]);
    expect(await notice({ userId: A.userIds.owner, companyId: A.companyId })).toEqual([]);
    // 30 days after his first activation: no more.
    // (auth.events refuses updates: the test turns its triggers off for this one transaction.)
    await t.asAdmin(async (q) => {
      await q(`SET LOCAL session_replication_role = replica`);
      await q(`UPDATE auth.events SET at = now() - interval '31 days' WHERE user_id = $1 AND kind = 'account_activated'`, [m.owner_user_id]);
    });
    expect(await notice(owner)).toEqual([]);
  });
});

describe('owner recovery never wakes a sleeping seat (REVIEW STOP 2)', () => {
  const startRec = (contact: string, req = sha(rnd()), code = sha(rnd())) =>
    auth<{ channel: string }>('SELECT channel FROM auth.start_owner_recovery($1, $2, $3)', [contact, req, code]);

  it('sleeping seat: start answers as for an unknown contact (no row, nothing stored); finish refuses it too', async () => {
    const m = await create({ name: 'Atelier Recuperation' });
    const ownerPhone = (await sql<{ p: string }>('SELECT phone_e164 AS p FROM auth.credentials WHERE user_id = $1', [m.owner_user_id]))[0]!.p;
    expect(await startRec(ownerPhone)).toEqual([]);
    expect(await startRec('+212600000001')).toEqual([]); // unknown: the same answer
    expect(await sql('SELECT 1 FROM auth.recoveries WHERE user_id = $1', [m.owner_user_id])).toEqual([]);
    expect(await sql(`SELECT 1 FROM auth.events WHERE user_id = $1 AND kind = 'recovery_requested'`, [m.owner_user_id])).toEqual([]);
    // A recovery row made for such a seat (e.g. before 0194): its right code opens nothing.
    const req = sha(rnd());
    const code = sha(rnd());
    await sql(
      `INSERT INTO auth.recoveries (company_id, user_id, channel, request_hash, code_hash, expires_at) VALUES ($1, $2, 'sms', $3, $4, now() + interval '10 minutes')`,
      [m.company_id, m.owner_user_id, req, code],
    );
    expect(await auth('SELECT * FROM auth.finish_owner_recovery($1, $2, $3)', [req, code, sha(rnd())])).toEqual([]);
    expect((await sql<{ n: number }>('SELECT count(*)::int AS n FROM enrolled_devices WHERE user_id = $1', [m.owner_user_id]))[0]!.n).toBe(0);
    expect(await sql<{ a: boolean }>('SELECT app._seat_activated($1, $2) AS a', [m.company_id, m.owner_user_id])).toEqual([{ a: false }]);
  });

  it('once the owner has activated (a PIN), recovery works as before: code, then a device', async () => {
    const m = await create({ name: 'Atelier Reveille' });
    const ownerPhone = (await sql<{ p: string }>('SELECT phone_e164 AS p FROM auth.credentials WHERE user_id = $1', [m.owner_user_id]))[0]!.p;
    await sql(`UPDATE auth.credentials SET pin_hash = 'scrypt$h', pin_salt = 's', pin_set_at = now() WHERE user_id = $1`, [m.owner_user_id]);
    const req = sha(rnd());
    const code = sha(rnd());
    expect(await startRec(ownerPhone, req, code)).toEqual([{ channel: 'sms' }]);
    const f = await auth<{ needs_pin: boolean }>('SELECT needs_pin FROM auth.finish_owner_recovery($1, $2, $3)', [req, code, sha(rnd())]);
    expect(f).toEqual([{ needs_pin: true }]);
  });
});

describe('two creations at once with the same number (real Postgres)', () => {
  it.skipIf(!process.env.TEST_DATABASE_URL)('one company, the other phone_taken; nothing half-made', async () => {
    const p = newPhone();
    const a = await openPg(t.url!);
    const b = await openPg(t.url!);
    try {
      const run = (d: Db, n: string) =>
        d.query(CREATE, [`Course ${n}`, 'Proprietaire Course', p, 'Employe Course', newPhone(), pwHash(), 7]).then(
          () => 'ok',
          (e: Error) => e.message,
        );
      const res = await Promise.all([run(a, '1'), run(b, '2')]);
      expect(res.sort()).toEqual(['ok', 'phone_taken']);
      expect((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM companies WHERE name LIKE 'Course %'`))[0]!.n).toBe(1);
      expect((await sql<{ n: number }>('SELECT count(*)::int AS n FROM auth.credentials WHERE phone_e164 = $1', [p]))[0]!.n).toBe(1);
    } finally {
      await a.close();
      await b.close();
    }
  });
});
