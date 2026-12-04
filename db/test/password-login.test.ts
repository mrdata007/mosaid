// 0193 at the database: access sheets (app.issue_credentials and its limits), password login counted
// before compared with its own counters (never the PIN's), the timed scale for everybody, the device a
// right password makes (unconfirmed 15 min / sheet 24 h, at most 3), must_setup blocking PIN and
// session, the set-up, and the restated functions. Hashes here are placeholders in the API's format;
// no password ever reaches the database. Invented test data only.
import { createHash, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPg, type Db } from '../src/db.js';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const rnd = () => randomBytes(32).toString('hex');
/** A placeholder in the API's argon2id format (never a real password's hash). */
const pwHash = () => `argon2id$19456$2$1$${randomBytes(16).toString('hex')}$${randomBytes(32).toString('hex')}`;
let phoneSeq = 50_000_000;
const newPhone = () => `+2126${String(phoneSeq++).padStart(8, '0')}`;
const sql = <T = Record<string, unknown>>(text: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(text, params));
const asAuth = <T>(fn: (q: Db['query']) => Promise<T>) =>
  t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_auth');
    return fn(q);
  });
const auth = <T = Record<string, unknown>>(text: string, params: unknown[] = []) => asAuth((q) => q<T>(text, params));
const ctx = (c: SeededCompany, role: Role): UserCtx => ({ userId: c.userIds[role], companyId: c.companyId, deviceId: c.deviceId });
const as = <T = Record<string, unknown>>(c: UserCtx, text: string, params: unknown[] = []) => t.asUser(c, (q) => q<T>(text, params));
const errOf = async (p: Promise<unknown>) => {
  try {
    await p;
    return 'ok';
  } catch (e) {
    return (e as Error).message;
  }
};

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  B = await seedCompany(t, 'Atelier B');
});
afterAll(async () => {
  await t.db.close();
});

interface Person {
  id: string;
  phone: string;
}

/** A person of `co` in `role`, with a phone; `pin`: a PIN hash already chosen. */
async function person(co: SeededCompany, role: Role = 'worker', o: { pin?: boolean; name?: string } = {}): Promise<Person> {
  const u = await sql<{ id: string }>(`INSERT INTO users (display_name) VALUES ($1) RETURNING id::text AS id`, [o.name ?? 'Personne Test']);
  const id = u[0]!.id;
  if (role === 'owner') {
    await sql('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [co.companyId, id, co.roleIds.office]);
    await sql(
      `UPDATE memberships
          SET role_id = CASE WHEN user_id = $2 THEN $3::uuid ELSE $4::uuid END
        WHERE company_id = $1 AND (user_id = $2 OR role_id = $3::uuid)`,
      [co.companyId, id, co.roleIds.owner, co.roleIds.office],
    );
    (co.userIds as Record<string, string>).owner = id;
  } else {
    await sql('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [co.companyId, id, co.roleIds[role]]);
  }
  const phone = newPhone();
  await sql(
    o.pin
      ? `INSERT INTO auth.credentials (user_id, phone_e164, pin_hash, pin_salt, pin_set_at) VALUES ($1, $2, 'scrypt$h', 's', now())`
      : `INSERT INTO auth.credentials (user_id, phone_e164) VALUES ($1, $2)`,
    [id, phone],
  );
  return { id, phone };
}

/** The admin of A issues a sheet for p (hash given); returns the stored hash. */
async function sheet(p: Person, co: SeededCompany = A, by: Role = 'admin', days = 7): Promise<string> {
  const h = pwHash();
  await as(ctx(co, by), 'SELECT * FROM app.issue_credentials($1, $2, $3)', [p.id, h, days]);
  return h;
}

interface Begin {
  user_id: string;
  pw_hash: string;
  temporary: boolean;
  usable: boolean;
}
const begin = async (login: string) => (await auth<Begin>('SELECT user_id::text AS user_id, pw_hash, temporary, usable FROM auth.begin_password_login($1)', [login]))[0];
const finish = async (login: string, ok: boolean, hash: string | null, secret: string) =>
  (await auth<{ next_step: string; device_id: string | null }>(
    'SELECT next_step, device_id::text AS device_id FROM auth.finish_password_login($1, $2, $3, $4)',
    [login, ok, hash, sha(secret)],
  ))[0];
/** One try in the API's order; `ok` = what the comparison would say. */
async function tryLogin(login: string, ok: boolean, secret = rnd()) {
  const b = await begin(login);
  if (!b || !b.usable) return { begin: b, finish: undefined, secret };
  return { begin: b, finish: await finish(login, ok, b.pw_hash, secret), secret };
}
const creds = async (id: string) =>
  (
    await sql<{
      pw_failed_count: number;
      pw_locked: boolean;
      minutes: number | null;
      pw_lock_count: number;
      failed_count: number;
      locked_at: string | null;
      pw_temporary: boolean;
      pw_hash: string | null;
      email: string | null;
    }>(
      `SELECT pw_failed_count, pw_locked_until > now() AS pw_locked,
              round(extract(epoch FROM (pw_locked_until - now())) / 60)::int AS minutes,
              pw_lock_count, failed_count, locked_at, pw_temporary, pw_hash, email
         FROM auth.credentials WHERE user_id = $1`,
      [id],
    )
  )[0]!;
/** Active owners / admins of the company (people), but `except`: who gets an admin notice. */
const admins = async (co: SeededCompany, except: string) =>
  (
    await sql<{ id: string }>(
      `SELECT m.user_id::text AS id FROM memberships m JOIN users u ON u.id = m.user_id
        WHERE m.company_id = $1 AND m.active AND u.active AND NOT u.is_shop_account AND m.user_id <> $2
          AND auth._is_admin(m.company_id, m.user_id)`,
      [co.companyId, except],
    )
  ).map((r) => r.id).sort();
const webState = async (secret: string) => (await auth<{ state: string }>('SELECT state FROM auth.web_state($1, NULL)', [sha(secret)]))[0]?.state ?? 'no_device';
const device = async (secret: string) =>
  (
    await sql<{ must_setup: boolean; confirm_minutes: number | null; may_set_pin: boolean; kind: string; revoked: boolean }>(
      `SELECT ds.must_setup, round(extract(epoch FROM (ds.confirm_until - now())) / 60)::int AS confirm_minutes, ds.may_set_pin,
              d.kind, d.revoked_at IS NOT NULL AS revoked
         FROM auth.device_secrets ds JOIN enrolled_devices d ON d.id = ds.device_id WHERE ds.secret_hash = $1`,
      [sha(secret)],
    )
  )[0];

// ---------------------------------------------------------------------------------------------------

describe('app.issue_credentials: who may make a sheet (T6)', () => {
  it('the admin makes a sheet for a worker: identifier = his phone, 7 days, event without any hash', async () => {
    const p = await person(A);
    const h = pwHash();
    const r = await as<{ phone_e164: string; days: number }>(
      ctx(A, 'admin'),
      `SELECT phone_e164, round(extract(epoch FROM (expires_at - now())) / 86400)::int AS days FROM app.issue_credentials($1, $2, 7)`,
      [p.id, h],
    );
    expect(r).toEqual([{ phone_e164: p.phone, days: 7 }]);
    const c = await creds(p.id);
    expect([c.pw_temporary, c.pw_hash, c.pw_failed_count]).toEqual([true, h, 0]);
    const ev = await sql<{ kind: string; by_user_id: string }>(`SELECT kind, by_user_id::text AS by_user_id FROM auth.events WHERE user_id = $1`, [p.id]);
    expect(ev).toEqual([{ kind: 'credentials_issued', by_user_id: A.userIds.admin }]);
  });

  it('another company -> not_found; an owner -> forbidden_role (even for an owner); a stronger role -> forbidden_role', async () => {
    const pb = await person(B);
    expect(await errOf(sheet(pb, A))).toBe('not_found');
    expect(await errOf(as(ctx(A, 'admin'), 'SELECT * FROM app.issue_credentials($1, $2, 7)', [A.userIds.owner, pwHash()]))).toBe('forbidden_role');
    // Owner seat, the owner calling: Mosaid makes owners' sheets, never the company.
    expect(await errOf(as(ctx(A, 'owner'), 'SELECT * FROM app.issue_credentials($1, $2, 7)', [A.userIds.owner, pwHash()]))).toBe('forbidden_role');
    // A role holding a code the admin template lacks.
    const lack = await sql<{ code: string }>(
      `SELECT p.code FROM permissions p WHERE p.code NOT IN (
         SELECT rp.permission_code FROM role_permissions rp WHERE rp.company_id = $1 AND rp.role_id = $2) ORDER BY p.code LIMIT 1`,
      [A.companyId, A.roleIds.admin],
    );
    expect(lack.length).toBe(1);
    const role = await sql<{ id: string }>(`INSERT INTO company_roles (company_id, name) VALUES ($1, 'Plus fort') RETURNING id::text AS id`, [A.companyId]);
    await sql('INSERT INTO role_permissions (company_id, role_id, permission_code) VALUES ($1, $2, $3)', [A.companyId, role[0]!.id, lack[0]!.code]);
    const strong = await person(A);
    await sql('UPDATE memberships SET role_id = $3 WHERE company_id = $1 AND user_id = $2', [A.companyId, strong.id, role[0]!.id]);
    expect(await errOf(sheet(strong, A, 'admin'))).toBe('forbidden_role');
    // The owner may (he covers every role but the owner one).
    expect(await errOf(sheet(strong, A, 'owner'))).toBe('ok');
  });

  it('shop account -> invalid_event; two companies -> other_company; no phone -> phone_missing; a worker -> forbidden_role', async () => {
    const shop = await sql<{ id: string }>(`INSERT INTO users (display_name, is_shop_account) VALUES ('Tablette', true) RETURNING id::text AS id`);
    await sql('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [A.companyId, shop[0]!.id, A.roleIds.worker]);
    expect(await errOf(as(ctx(A, 'admin'), 'SELECT * FROM app.issue_credentials($1, $2, 7)', [shop[0]!.id, pwHash()]))).toBe('invalid_event');
    const both = await person(A);
    await sql('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [B.companyId, both.id, B.roleIds.worker]);
    expect(await errOf(sheet(both))).toBe('other_company');
    const nophone = await person(A);
    await sql('UPDATE auth.credentials SET phone_e164 = NULL WHERE user_id = $1', [nophone.id]);
    expect(await errOf(sheet(nophone))).toBe('phone_missing');
    const p = await person(A);
    expect(await errOf(sheet(p, A, 'worker'))).toBe('forbidden_role');
  });

  it('only the API format is stored; days 1..7 only; inactive person -> not_found', async () => {
    const p = await person(A);
    for (const bad of ['MotDePasse-En-Clair-12', 'argon2id$19456$2$1$zz$00', `${pwHash()}x`, '']) {
      expect(await errOf(as(ctx(A, 'admin'), 'SELECT * FROM app.issue_credentials($1, $2, 7)', [p.id, bad]))).toBe('invalid_event');
    }
    expect(await errOf(sheet(p, A, 'admin', 8))).toBe('invalid_event');
    expect(await errOf(sheet(p, A, 'admin', 0))).toBe('invalid_event');
    // The column itself refuses anything else (a clear password can never land there).
    expect(await errOf(sql(`UPDATE auth.credentials SET pw_hash = 'MotDePasse-En-Clair-12' WHERE user_id = $1`, [p.id]))).toMatch(/check/i);
    await sql('UPDATE memberships SET active = false WHERE company_id = $1 AND user_id = $2', [A.companyId, p.id]);
    expect(await errOf(sheet(p))).toBe('not_found');
  });

  it('app_user and app_auth cannot read the hash; app_user cannot call the login functions', async () => {
    expect(await errOf(as(ctx(A, 'owner'), 'SELECT pw_hash FROM auth.credentials'))).toMatch(/permission denied/);
    expect(await errOf(as(ctx(A, 'owner'), `SELECT * FROM auth.begin_password_login('+212600000000')`))).toMatch(/permission denied/);
    expect(await errOf(auth('SELECT pw_hash FROM auth.credentials'))).toMatch(/permission denied/);
    expect(await errOf(auth(`SELECT * FROM app.issue_credentials(gen_random_uuid(), 'x', 7)`))).toMatch(/permission denied/);
  });
});

describe('STOP 1 fixes at the database', () => {
  it('who may EXECUTE each new function (app_user / app_auth / importer only where granted)', async () => {
    const want: Record<string, string[]> = {
      'auth._pw_hash_ok(text)': [],
      'auth._personal_device_any(text)': [],
      'auth._password_person(text)': [],
      'auth._apply_pw_lock(auth.credentials, uuid)': [],
      'auth.begin_password_login(text)': ['app_auth'],
      'auth.finish_password_login(text, boolean, text, text)': ['app_auth'],
      'auth.setup_context(text)': ['app_auth'],
      'auth.finish_setup(text, text, text)': ['app_auth'],
      'auth.revoke_web_device(text)': ['app_auth'],
      'app._issue_credentials(uuid, uuid, text, integer, uuid)': [],
      'app.issue_credentials(uuid, text, integer)': ['app_user'],
      'app.admin_issue_credentials(uuid, uuid, text, integer)': [],
      'app.list_members()': ['app_user'],
    };
    const roles = (await sql<{ r: string }>(`SELECT rolname AS r FROM pg_roles WHERE rolname IN ('app_user', 'app_auth', 'app_notice_importer') ORDER BY 1`)).map((x) => x.r);
    for (const [f, who] of Object.entries(want)) {
      const got: string[] = [];
      for (const r of roles) {
        const ok = await sql<{ ok: boolean }>(`SELECT has_function_privilege($1, $2, 'EXECUTE') AS ok`, [r, f]);
        if (ok[0]!.ok) got.push(r);
      }
      expect([f, got]).toEqual([f, who]);
    }
  });

  it('the hash rule is exactly the API one: memory 19456-65536, passes 2-10, parallelism 1', async () => {
    const salt = 'ab'.repeat(16);
    const tag = 'cd'.repeat(32);
    const h = (m: string, t: string, p: string, s = salt) => ['argon2id', m, t, p, s, tag].join('$');
    const cases: [string, boolean][] = [
      [h('19456', '2', '1'), true],
      [h('65536', '10', '1'), true],
      [h('8192', '2', '1'), false],
      [h('19455', '2', '1'), false],
      [h('65537', '2', '1'), false],
      [h('99999', '2', '1'), false],
      [h('19456', '1', '1'), false],
      [h('19456', '11', '1'), false],
      [h('19456', '2', '2'), false],
      [h('019456', '2', '1'), false],
      [h('19456', '2', '1', `${salt}0`), false],
      ['mot de passe en clair', false],
    ];
    const p = await person(A);
    for (const [x, ok] of cases) {
      expect([x, (await sql<{ ok: boolean }>('SELECT auth._pw_hash_ok($1) AS ok', [x]))[0]!.ok]).toEqual([x, ok]);
      const col = await errOf(sql('UPDATE auth.credentials SET pw_hash = $2 WHERE user_id = $1', [p.id, x]));
      expect([x, col === 'ok']).toEqual([x, ok]);
    }
  });

  it('revoke_web_device also ends an unconfirmed device past its time (the browser signs in again)', async () => {
    const p = await person(A, 'worker', { pin: true });
    await sql('UPDATE auth.credentials SET pw_hash = $2 WHERE user_id = $1', [p.id, pwHash()]);
    const r = await tryLogin(p.phone, true);
    await sql(`UPDATE auth.device_secrets SET confirm_until = now() - interval '1 second' WHERE secret_hash = $1`, [sha(r.secret)]);
    expect(await webState(r.secret)).toBe('no_device');
    expect((await auth<{ ok: boolean }>('SELECT auth.revoke_web_device($1) AS ok', [sha(r.secret)]))[0]!.ok).toBe(true);
    expect((await device(r.secret))?.revoked).toBe(true);
    expect((await auth<{ ok: boolean }>('SELECT auth.revoke_web_device($1) AS ok', [rnd()]))[0]!.ok).toBe(false);
  });
});

describe('app.admin_issue_credentials: the Mosaid staff path (no session)', () => {
  const adminIssue = (co: string, user: string, h = pwHash(), days = 7) =>
    sql<{ phone_e164: string; days: number }>(
      `SELECT phone_e164, round(extract(epoch FROM (expires_at - now())) / 86400)::int AS days FROM app.admin_issue_credentials($1, $2, $3, $4)`,
      [co, user, h, days],
    );

  it('works on the owner seat; event by NULL; the sheet logs in (setup) with activation notices', async () => {
    const o = await person(A, 'owner', { name: 'Proprietaire Essai' });
    expect(await adminIssue(A.companyId, o.id)).toEqual([{ phone_e164: o.phone, days: 7 }]);
    const ev = await sql<{ kind: string; by: string | null }>(`SELECT kind, by_user_id::text AS by FROM auth.events WHERE user_id = $1`, [o.id]);
    expect(ev).toEqual([{ kind: 'credentials_issued', by: null }]);
    const r = await tryLogin(o.phone, true);
    expect(r.finish?.next_step).toBe('setup');
    const n = await sql(`SELECT 1 FROM auth.account_notices WHERE subject_user_id = $1 AND kind = 'account_activated'`, [o.id]);
    expect(n.length).toBeGreaterThan(0);
    // A second sheet kills the first one's set-up browser, as on the session path.
    await adminIssue(A.companyId, o.id);
    expect(await webState(r.secret)).toBe('no_device');
  });

  it('wrong company -> not_found; shop account -> invalid_event; two companies -> other_company; bad hash / days -> invalid_event', async () => {
    const p = await person(A);
    expect(await errOf(adminIssue(B.companyId, p.id))).toBe('not_found');
    const shop = await sql<{ id: string }>(`INSERT INTO users (display_name, is_shop_account) VALUES ('Tablette', true) RETURNING id::text AS id`);
    await sql('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [A.companyId, shop[0]!.id, A.roleIds.worker]);
    expect(await errOf(adminIssue(A.companyId, shop[0]!.id))).toBe('invalid_event');
    const both = await person(A);
    await sql('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [B.companyId, both.id, B.roleIds.worker]);
    expect(await errOf(adminIssue(A.companyId, both.id))).toBe('other_company');
    expect(await errOf(adminIssue(A.companyId, p.id, 'en-clair-123456'))).toBe('invalid_event');
    expect(await errOf(adminIssue(A.companyId, p.id, pwHash(), 8))).toBe('invalid_event');
    expect((await creds(p.id)).pw_hash).toBeNull();
  });

  it('granted to nobody: app_user, app_auth refused; the core is not callable either', async () => {
    const p = await person(A);
    expect(await errOf(as(ctx(A, 'owner'), 'SELECT * FROM app.admin_issue_credentials($1, $2, $3, 7)', [A.companyId, p.id, pwHash()]))).toMatch(/permission denied/);
    expect(await errOf(auth('SELECT * FROM app.admin_issue_credentials($1, $2, $3, 7)', [A.companyId, p.id, pwHash()]))).toMatch(/permission denied/);
    expect(await errOf(as(ctx(A, 'owner'), 'SELECT * FROM app._issue_credentials($1, $2, $3, 7, NULL)', [A.companyId, p.id, pwHash()]))).toMatch(/permission denied/);
  });
});

describe('counted before compared, its own counters, the timed scale (T1, T2)', () => {
  it('5 wrong -> locked 15 min; the 6th is refused even when right; PIN counters untouched; notice to the admins', async () => {
    const p = await person(A, 'worker', { pin: true, name: 'Karim Essai' });
    await sql('UPDATE auth.credentials SET pw_hash = $2, pw_set_at = now() WHERE user_id = $1', [p.id, pwHash()]);
    for (let i = 0; i < 5; i++) {
      const r = await tryLogin(p.phone, false);
      expect(r.begin?.usable).toBe(true);
      expect(r.finish).toBeUndefined();
    }
    let c = await creds(p.id);
    expect([c.pw_failed_count, c.pw_locked, c.minutes, c.pw_lock_count]).toEqual([5, true, 15, 1]);
    // The PIN's counters never moved.
    expect([c.failed_count, c.locked_at]).toEqual([0, null]);
    const sixth = await tryLogin(p.phone, true);
    expect(sixth.begin?.usable).toBe(false);
    expect(sixth.finish).toBeUndefined();
    // Even a forged "ok" from a caller that skipped the comparison gets nothing while locked.
    expect(await finish(p.phone, true, c.pw_hash, rnd())).toBeUndefined();
    const n = await sql<{ user_id: string; lock_minutes: number }>(
      `SELECT user_id::text AS user_id, lock_minutes FROM auth.account_notices WHERE subject_user_id = $1 AND kind = 'password_locked' ORDER BY user_id`,
      [p.id],
    );
    expect(n.map((x) => x.user_id).sort()).toEqual(await admins(A, p.id));
    expect(n.map((x) => x.user_id)).toContain(A.userIds.admin);
    expect(n.every((x) => x.lock_minutes === 15)).toBe(true);
    // Lock over: a fresh count of 5; 5 more wrong -> 30 minutes.
    await sql(`UPDATE auth.credentials SET pw_locked_until = now() - interval '1 second' WHERE user_id = $1`, [p.id]);
    for (let i = 0; i < 5; i++) await tryLogin(p.phone, false);
    c = await creds(p.id);
    expect([c.pw_locked, c.minutes, c.pw_lock_count]).toEqual([true, 30, 2]);
    expect([c.failed_count, c.locked_at]).toEqual([0, null]);
  });

  it('the owner too is locked for a time only (never until unlocked); a right password starts the scale again', async () => {
    const o = await person(A, 'owner', { pin: true });
    const h = pwHash();
    await sql('UPDATE auth.credentials SET pw_hash = $2, pw_lock_count = 3 WHERE user_id = $1', [o.id, h]);
    for (let i = 0; i < 5; i++) await tryLogin(o.phone, false);
    let c = await creds(o.id);
    expect([c.pw_locked, c.minutes, c.pw_lock_count]).toEqual([true, 120, 4]);
    expect(c.locked_at).toBeNull();
    await sql(`UPDATE auth.credentials SET pw_locked_until = now() - interval '1 second' WHERE user_id = $1`, [o.id]);
    const ok = await tryLogin(o.phone, true);
    expect(ok.finish?.next_step).toBe('pin');
    c = await creds(o.id);
    expect([c.pw_failed_count, c.pw_lock_count]).toEqual([0, 0]);
  });

  it('at most 24 hours', async () => {
    const r = await sql<{ m: number }>('SELECT auth._lock_minutes(30) AS m');
    expect(r[0]!.m).toBe(1440);
  });

  it('a right comparison against a hash that changed meanwhile (new sheet) opens nothing', async () => {
    const p = await person(A);
    await sheet(p);
    const b = await begin(p.phone);
    await sheet(p); // the admin prints a new sheet while the old one is being compared
    expect(await finish(p.phone, true, b!.pw_hash, rnd())).toBeUndefined();
  });

  it('a success needs a counted try (finish alone gives nothing)', async () => {
    const p = await person(A, 'worker', { pin: true });
    const h = pwHash();
    await sql('UPDATE auth.credentials SET pw_hash = $2 WHERE user_id = $1', [p.id, h]);
    expect(await finish(p.phone, true, h, rnd())).toBeUndefined();
  });

  it('unknown login, two companies, shop account, inactive, no password: no row and nothing counted', async () => {
    expect(await begin('+212699999999')).toBeUndefined();
    expect(await begin('personne@exemple.ma')).toBeUndefined();
    const both = await person(A, 'worker', { pin: true });
    await sql('UPDATE auth.credentials SET pw_hash = $2 WHERE user_id = $1', [both.id, pwHash()]);
    await sql('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [B.companyId, both.id, B.roleIds.worker]);
    expect(await begin(both.phone)).toBeUndefined();
    expect((await creds(both.id)).pw_failed_count).toBe(0);
    const off = await person(A, 'worker', { pin: true });
    await sql('UPDATE auth.credentials SET pw_hash = $2 WHERE user_id = $1', [off.id, pwHash()]);
    await sql('UPDATE users SET active = false WHERE id = $1', [off.id]);
    expect(await begin(off.phone)).toBeUndefined();
    const nopw = await person(A, 'worker', { pin: true });
    expect(await begin(nopw.phone)).toBeUndefined();
  });

  it('the e-mail works as the login too', async () => {
    const p = await person(A, 'worker', { pin: true });
    await sql(`UPDATE auth.credentials SET pw_hash = $2, email = 'karim.essai@exemple.ma' WHERE user_id = $1`, [p.id, pwHash()]);
    const r = await tryLogin('karim.essai@exemple.ma', true);
    expect(r.finish?.next_step).toBe('pin');
  });
});

describe('the device a right password makes (T4, T5, plan §5)', () => {
  it('a permanent password: a web device, unconfirmed 15 minutes, no PIN right; dead after 15 minutes', async () => {
    const p = await person(A, 'worker', { pin: true });
    await sql('UPDATE auth.credentials SET pw_hash = $2 WHERE user_id = $1', [p.id, pwHash()]);
    const r = await tryLogin(p.phone, true);
    expect(r.finish?.next_step).toBe('pin');
    expect(await device(r.secret)).toEqual({ must_setup: false, confirm_minutes: 15, may_set_pin: false, kind: 'web', revoked: false });
    expect(await webState(r.secret)).toBe('signed_out');
    const ev = await sql<{ kind: string }>(`SELECT kind FROM auth.events WHERE user_id = $1 ORDER BY id`, [p.id]);
    expect(ev.map((e) => e.kind)).toEqual(['device_enrolled', 'web_device_by_password']);
    await sql(`UPDATE auth.device_secrets SET confirm_until = now() - interval '1 second' WHERE secret_hash = $1`, [sha(r.secret)]);
    expect(await webState(r.secret)).toBe('no_device');
    expect(await auth('SELECT * FROM auth.begin_login($1)', [sha(r.secret)])).toEqual([]);
  });

  it('the first right PIN confirms the device: confirm_until cleared, new_browser for the person and the admins', async () => {
    const p = await person(A, 'worker', { pin: true });
    await sql('UPDATE auth.credentials SET pw_hash = $2 WHERE user_id = $1', [p.id, pwHash()]);
    const r = await tryLogin(p.phone, true);
    const b = await auth<{ pin_hash: string }>('SELECT pin_hash FROM auth.begin_login($1)', [sha(r.secret)]);
    expect(b[0]?.pin_hash).toBe('scrypt$h');
    const s = await auth<{ id: string | null }>('SELECT auth.finish_login($1, true, $2)::text AS id', [sha(r.secret), rnd()]);
    expect(s[0]?.id).toBeTruthy();
    expect((await device(r.secret))?.confirm_minutes).toBeNull();
    const n = await sql<{ user_id: string }>(`SELECT user_id::text AS user_id FROM auth.account_notices WHERE subject_user_id = $1 AND kind = 'new_browser'`, [p.id]);
    expect(n.map((x) => x.user_id).sort()).toEqual([p.id, ...(await admins(A, p.id))].sort());
    // A second login on the same device: no second notice.
    await auth('SELECT * FROM auth.begin_login($1)', [sha(r.secret)]);
    await auth('SELECT auth.finish_login($1, true, $2)', [sha(r.secret), rnd()]);
    expect((await sql(`SELECT 1 FROM auth.account_notices WHERE subject_user_id = $1 AND kind = 'new_browser'`, [p.id])).length).toBe(n.length);
  });

  it('at most 3 unconfirmed devices per person -> too_many (and no 4th device)', async () => {
    const p = await person(A, 'worker', { pin: true });
    await sql('UPDATE auth.credentials SET pw_hash = $2 WHERE user_id = $1', [p.id, pwHash()]);
    for (let i = 0; i < 3; i++) expect((await tryLogin(p.phone, true)).finish?.next_step).toBe('pin');
    const fourth = await tryLogin(p.phone, true);
    expect(fourth.finish).toEqual({ next_step: 'too_many', device_id: null });
    expect(await device(fourth.secret)).toBeUndefined();
  });

  it('a permanent password and no PIN: no_pin, no device (the password never sets a PIN)', async () => {
    const p = await person(A);
    await sql('UPDATE auth.credentials SET pw_hash = $2 WHERE user_id = $1', [p.id, pwHash()]);
    const r = await tryLogin(p.phone, true);
    expect(r.finish).toEqual({ next_step: 'no_pin', device_id: null });
    expect(await device(r.secret)).toBeUndefined();
  });
});

describe('the access sheet: once, 7 days, must_setup, the set-up (T3, T4, T5)', () => {
  it('first use: setup, must_setup, 24 h, PIN right (no PIN yet); notice account_activated; second use refused', async () => {
    const p = await person(A, 'worker', { name: 'Samira Essai' });
    await sheet(p);
    const r = await tryLogin(p.phone, true);
    expect(r.finish?.next_step).toBe('setup');
    expect(await device(r.secret)).toEqual({ must_setup: true, confirm_minutes: 24 * 60, may_set_pin: true, kind: 'web', revoked: false });
    const n = await sql<{ user_id: string }>(`SELECT user_id::text AS user_id FROM auth.account_notices WHERE subject_user_id = $1 AND kind = 'account_activated'`, [p.id]);
    expect(n.map((x) => x.user_id).sort()).toEqual(await admins(A, p.id));
    // Used once: the second try is counted and refused, the hash is not even handed out as usable.
    const again = await tryLogin(p.phone, true);
    expect(again.begin?.usable).toBe(false);
    expect((await creds(p.id)).pw_failed_count).toBe(1);
  });

  it('must_setup: web_state needs_setup; no PIN context, set_pin false, begin_login nothing, finish_login NULL, no session', async () => {
    const p = await person(A);
    await sheet(p);
    const r = await tryLogin(p.phone, true);
    const s = sha(r.secret);
    expect(await webState(r.secret)).toBe('needs_setup');
    expect(await auth('SELECT * FROM auth.pin_context($1)', [s])).toEqual([]);
    expect((await auth<{ ok: boolean }>(`SELECT auth.set_pin($1, 'scrypt$x', 'salt') AS ok`, [s]))[0]?.ok).toBe(false);
    expect(await auth('SELECT * FROM auth.begin_login($1)', [s])).toEqual([]);
    // Even with a PIN on the credential, a forged finish gets no session.
    await sql(`UPDATE auth.credentials SET pin_hash = 'scrypt$h', pin_salt = 's', failed_count = 1 WHERE user_id = $1`, [p.id]);
    expect((await auth<{ id: string | null }>('SELECT auth.finish_login($1, true, $2)::text AS id', [s, rnd()]))[0]?.id).toBeNull();
    expect(await sql('SELECT 1 FROM auth.sessions WHERE user_id = $1', [p.id])).toEqual([]);
  });

  it('BUG-001 (retest 2026-11-26): a new sheet for a person who already has a PIN clears it, so he chooses his own PIN at first sign-in', async () => {
    const p = await person(A, 'worker', { pin: true });
    await sql(`UPDATE auth.credentials SET failed_count = 3, lock_count = 1, locked_at = now(), locked_until = now() + interval '1 hour' WHERE user_id = $1`, [p.id]);
    expect((await sql<{ pin_hash: string | null }>('SELECT pin_hash FROM auth.credentials WHERE user_id = $1', [p.id]))[0]!.pin_hash).not.toBeNull();
    await sheet(p);
    expect(await sql('SELECT pin_hash, pin_salt, pin_set_at, failed_count, lock_count, locked_at, locked_until FROM auth.credentials WHERE user_id = $1', [p.id])).toEqual([
      { pin_hash: null, pin_salt: null, pin_set_at: null, failed_count: 0, lock_count: 0, locked_at: null, locked_until: null },
    ]);
    const r = await tryLogin(p.phone, true);
    expect(r.finish?.next_step).toBe('setup');
    // the PIN right of a first sign-in (before the fix: false, so he was asked for the old code)
    expect((await device(r.secret))?.may_set_pin).toBe(true);
  });

  it('a new sheet signs the person out everywhere, PIN-confirmed phones included (Ali 2026-11-26)', async () => {
    const p = await person(A, 'worker', { pin: true });
    // An enrolled phone with a PIN-confirmed session (as email-and-reset.test.ts signedIn()).
    const enrol = rnd();
    await sql(
      `INSERT INTO auth.enrolments (company_id, code_hash, for_user_id, is_shop, device_label, created_by, expires_at)
       VALUES ($1, $2, $3, false, 'tel', $3, now() + interval '10 minutes')`,
      [A.companyId, sha(enrol), p.id],
    );
    const dev = await auth<{ device_id: string }>('SELECT device_id::text AS device_id FROM auth.redeem_enrolment($1, $2)', [sha(enrol), sha(rnd())]);
    await sql(
      `INSERT INTO auth.sessions (token_hash, user_id, company_id, device_id, expires_at, pin_verified_at) VALUES ($1, $2, $3, $4, now() + interval '1 hour', now())`,
      [sha(rnd()), p.id, A.companyId, dev[0]!.device_id],
    );
    expect(await sql('SELECT 1 FROM auth.sessions WHERE user_id = $1 AND revoked_at IS NULL', [p.id])).toHaveLength(1);
    await sheet(p);
    expect(await sql('SELECT 1 FROM auth.sessions WHERE user_id = $1 AND revoked_at IS NULL', [p.id])).toEqual([]);
  });

  it('day 8: refused and counted; a new sheet works; a new sheet kills the old one and the old set-up browser', async () => {
    const p = await person(A);
    await sheet(p);
    await sql(`UPDATE auth.credentials SET pw_expires_at = now() - interval '1 second' WHERE user_id = $1`, [p.id]);
    const late = await tryLogin(p.phone, true);
    expect(late.begin?.usable).toBe(false);
    expect((await creds(p.id)).pw_failed_count).toBe(1);
    const old = await sheet(p);
    const first = await tryLogin(p.phone, true);
    expect(first.finish?.next_step).toBe('setup');
    // New sheet: the old hash is gone, the browser of the old sheet is revoked.
    const fresh = await sheet(p);
    expect((await creds(p.id)).pw_hash).toBe(fresh);
    expect(fresh).not.toBe(old);
    expect((await device(first.secret))?.revoked).toBe(true);
    expect(await webState(first.secret)).toBe('no_device');
    expect((await tryLogin(p.phone, true)).finish?.next_step).toBe('setup');
  });

  it('set-up right not used in 24 h = dead', async () => {
    const p = await person(A);
    await sheet(p);
    const r = await tryLogin(p.phone, true);
    await sql(`UPDATE auth.device_secrets SET confirm_until = now() - interval '1 second' WHERE secret_hash = $1`, [sha(r.secret)]);
    expect(await webState(r.secret)).toBe('no_device');
    expect(await auth('SELECT * FROM auth.setup_context($1)', [sha(r.secret)])).toEqual([]);
    expect(await auth('SELECT * FROM auth.finish_setup($1, $2, $3)', [sha(r.secret), 'x@exemple.ma', pwHash()])).toEqual([]);
  });

  it('setup_context gives the rule inputs and the used sheet hash; finish_setup writes e-mail + password, once', async () => {
    const p = await person(A, 'worker', { name: 'Nadia Essai' });
    const temp = await sheet(p);
    const r = await tryLogin(p.phone, true);
    const s = sha(r.secret);
    const c = await auth<{ display_name: string; phone_e164: string; company_name: string; temp_hash: string }>(
      'SELECT display_name, phone_e164, company_name, temp_hash FROM auth.setup_context($1)',
      [s],
    );
    expect(c).toEqual([{ display_name: 'Nadia Essai', phone_e164: p.phone, company_name: 'Atelier A', temp_hash: temp }]);
    // Bad e-mail or a non-hash -> invalid_event.
    expect(await errOf(auth('SELECT * FROM auth.finish_setup($1, $2, $3)', [s, 'pas-un-email', pwHash()]))).toBe('invalid_event');
    expect(await errOf(auth('SELECT * FROM auth.finish_setup($1, $2, $3)', [s, 'nadia@exemple.ma', 'mot-de-passe-en-clair']))).toBe('invalid_event');
    // Another person's CONFIRMED address -> email_taken (0194 STOP 3: an unconfirmed one becomes a claim,
    // db/test/email-and-reset.test.ts).
    const other = await person(A);
    await sql(`UPDATE auth.credentials SET email = 'pris@exemple.ma', email_verified_at = now() WHERE user_id = $1`, [other.id]);
    expect(await errOf(auth('SELECT * FROM auth.finish_setup($1, $2, $3)', [s, 'Pris@Exemple.ma', pwHash()]))).toBe('email_taken');
    const mine = pwHash();
    const done = await auth<{ needs_pin: boolean }>('SELECT needs_pin FROM auth.finish_setup($1, $2, $3)', [s, ' Nadia.Essai@Exemple.MA ', mine]);
    expect(done).toEqual([{ needs_pin: true }]);
    const after = await creds(p.id);
    expect([after.email, after.pw_hash, after.pw_temporary, after.pw_failed_count]).toEqual(['nadia.essai@exemple.ma', mine, false, 0]);
    const ver = await sql<{ v: string | null }>('SELECT email_verified_at AS v FROM auth.credentials WHERE user_id = $1', [p.id]);
    expect(ver[0]!.v).toBeNull();
    expect(await webState(r.secret)).toBe('needs_pin');
    // Twice: refused (no row), nothing changes.
    expect(await auth('SELECT * FROM auth.finish_setup($1, $2, $3)', [s, 'autre@exemple.ma', pwHash()])).toEqual([]);
    expect((await creds(p.id)).pw_hash).toBe(mine);
    // Then the PIN, then the code -> a session; the device is confirmed.
    expect((await auth<{ ok: boolean }>(`SELECT auth.set_pin($1, 'scrypt$n', 'salt') AS ok`, [s]))[0]?.ok).toBe(true);
    expect((await auth('SELECT * FROM auth.begin_login($1)', [s])).length).toBe(1);
    expect((await auth<{ id: string | null }>('SELECT auth.finish_login($1, true, $2)::text AS id', [s, rnd()]))[0]?.id).toBeTruthy();
    expect((await device(r.secret))?.confirm_minutes).toBeNull();
    // The old sheet no longer works, the new password does (by e-mail too).
    expect((await tryLogin('nadia.essai@exemple.ma', true)).finish?.next_step).toBe('pin');
    const ev = await sql<{ kind: string }>(`SELECT kind FROM auth.events WHERE user_id = $1 ORDER BY id`, [p.id]);
    expect(ev.map((e) => e.kind)).toEqual(['credentials_issued', 'device_enrolled', 'web_device_by_password', 'account_activated', 'password_set', 'pin_set', 'device_enrolled', 'web_device_by_password']);
  });

  it('list_members: invited_until while a sheet is open, has_password after the set-up', async () => {
    const p = await person(A);
    const list = async () =>
      (
        await as<{ has_password: boolean; invited: boolean }>(
          ctx(A, 'admin'),
          'SELECT has_password, invited_until IS NOT NULL AS invited FROM app.list_members() WHERE user_id = $1',
          [p.id],
        )
      )[0];
    expect(await list()).toEqual({ has_password: false, invited: false });
    await sheet(p);
    expect(await list()).toEqual({ has_password: false, invited: true });
    const r = await tryLogin(p.phone, true);
    expect(await list()).toEqual({ has_password: false, invited: false });
    await auth('SELECT * FROM auth.finish_setup($1, $2, $3)', [sha(r.secret), `p${p.phone.slice(-6)}@exemple.ma`, pwHash()]);
    expect(await list()).toEqual({ has_password: true, invited: false });
  });

  it('notice kinds of 0193 are accepted; lock minutes only on lock notices', async () => {
    const p = await person(A);
    for (const k of ['account_activated', 'new_browser', 'password_changed']) {
      await sql('INSERT INTO auth.account_notices (company_id, user_id, kind, subject_user_id) VALUES ($1, $2, $3, $2)', [A.companyId, p.id, k]);
    }
    expect(await errOf(sql(`INSERT INTO auth.account_notices (company_id, user_id, kind, subject_user_id, lock_minutes) VALUES ($1, $2, 'new_browser', $2, 5)`, [A.companyId, p.id]))).toMatch(/check/i);
  });
});

// T1 race: 20 callers at once on the same login make at most 5 usable answers (real row locks).
describe.skipIf(!process.env.TEST_DATABASE_URL)('20 parallel password tries (real Postgres)', () => {
  const conns: Db[] = [];
  beforeAll(async () => {
    for (let i = 0; i < 20; i++) conns.push(await openPg(t.url as string));
  });
  afterAll(async () => {
    await Promise.all(conns.map((c) => c.close()));
  });

  it('at most 5 comparisons, then locked', async () => {
    const p = await person(A, 'worker', { pin: true });
    await sql('UPDATE auth.credentials SET pw_hash = $2 WHERE user_id = $1', [p.id, pwHash()]);
    await Promise.all(
      conns.map(async (c) => {
        await c.exec('BEGIN');
        await c.exec('SET LOCAL ROLE app_auth');
      }),
    );
    const got = await Promise.all(
      conns.map(async (c) => {
        try {
          return (await c.query<{ usable: boolean }>('SELECT usable FROM auth.begin_password_login($1)', [p.phone]))[0]?.usable ?? false;
        } finally {
          await c.exec('COMMIT');
        }
      }),
    );
    expect(got.filter(Boolean).length).toBe(5);
    const c = await creds(p.id);
    expect([c.pw_failed_count, c.pw_locked]).toEqual([20, true]);
  });
});

describe('0210 app.unlock_password_now ("Débloquer le mot de passe")', () => {
  const unlock = (c: UserCtx, id: string) => as<{ u: boolean }>(c, 'SELECT app.unlock_password_now($1) AS u', [id]).then((r) => r[0]!.u);
  const pwLeft = async (c: UserCtx, id: string) =>
    (await as<{ user_id: string; m: number | null }>(c, 'SELECT user_id::text AS user_id, pw_lock_minutes_left AS m FROM app.list_members()')).find(
      (r) => r.user_id === id,
    )?.m;

  it('an admin ends a running password lock; password, PIN and scale kept; event; the next right password works', async () => {
    const p = await person(A, 'worker', { pin: true, name: 'Nadia Verrou' });
    const h = pwHash();
    await sql('UPDATE auth.credentials SET pw_hash = $2, pw_set_at = now() WHERE user_id = $1', [p.id, h]);
    for (let i = 0; i < 5; i++) await tryLogin(p.phone, false);
    expect(await pwLeft(ctx(A, 'admin'), p.id)).toBe(15);
    expect(await unlock(ctx(A, 'admin'), p.id)).toBe(true);
    const c = await creds(p.id);
    expect([c.pw_failed_count, c.pw_locked, c.pw_lock_count]).toEqual([0, null, 1]);
    expect(c.pw_hash).toBe(h);
    expect((await sql<{ h: string }>('SELECT pin_hash AS h FROM auth.credentials WHERE user_id = $1', [p.id]))[0]!.h).toBe('scrypt$h');
    expect(await pwLeft(ctx(A, 'admin'), p.id)).toBeNull();
    const ev = await sql<{ by: string }>(`SELECT by_user_id::text AS by FROM auth.events WHERE user_id = $1 AND kind = 'password_unlocked'`, [p.id]);
    expect(ev).toEqual([{ by: A.userIds.admin }]);
    expect((await tryLogin(p.phone, true)).finish?.next_step).toBeTruthy();
    // Nothing running -> false, no event.
    expect(await unlock(ctx(A, 'admin'), p.id)).toBe(false);
    // 5 wrong again -> 30 minutes (the scale was kept).
    await sql('UPDATE auth.credentials SET pw_lock_count = 1 WHERE user_id = $1', [p.id]);
    for (let i = 0; i < 5; i++) await tryLogin(p.phone, false);
    expect((await creds(p.id)).minutes).toBe(30);
  });

  it('limits: a worker may not; another company may not; an admin may not unlock the owner; two companies -> other_company', async () => {
    const p = await person(A, 'worker', { pin: true });
    await sql(`UPDATE auth.credentials SET pw_hash = $2, pw_locked_until = now() + interval '15 minutes' WHERE user_id = $1`, [p.id, pwHash()]);
    expect(await errOf(unlock(ctx(A, 'worker'), p.id))).toMatch(/forbidden|permission|not_allowed/);
    expect(await errOf(unlock(ctx(B, 'owner'), p.id))).toMatch('not_found');
    await sql(`UPDATE auth.credentials SET pw_locked_until = now() + interval '15 minutes' WHERE user_id = $1`, [A.userIds.owner]);
    expect(await errOf(unlock(ctx(A, 'admin'), A.userIds.owner))).toMatch('forbidden_role');
    await sql(`UPDATE auth.credentials SET pw_locked_until = NULL WHERE user_id = $1`, [A.userIds.owner]);
    await sql('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [B.companyId, p.id, B.roleIds.worker]);
    expect(await errOf(unlock(ctx(A, 'admin'), p.id))).toMatch('other_company');
    expect((await creds(p.id)).pw_locked).toBe(true);
  });

  it('false for a shop account, a person without credentials and an expired lock; the list then shows no minutes', async () => {
    const shop = await sql<{ id: string }>(`SELECT u.id::text AS id FROM users u JOIN memberships m ON m.user_id = u.id WHERE m.company_id = $1 AND u.is_shop_account LIMIT 1`, [A.companyId]);
    if (shop[0]) expect(await unlock(ctx(A, 'admin'), shop[0].id)).toBe(false);
    const u = await sql<{ id: string }>(`INSERT INTO users (display_name) VALUES ('Sans Identifiants') RETURNING id::text AS id`);
    await sql('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [A.companyId, u[0]!.id, A.roleIds.worker]);
    expect(await unlock(ctx(A, 'admin'), u[0]!.id)).toBe(false);
    expect(await pwLeft(ctx(A, 'admin'), u[0]!.id)).toBeNull();
    const p = await person(A, 'worker', { pin: true });
    await sql(`UPDATE auth.credentials SET pw_hash = $2, pw_locked_until = now() - interval '1 second' WHERE user_id = $1`, [p.id, pwHash()]);
    expect(await pwLeft(ctx(A, 'admin'), p.id)).toBeNull();
    expect(await unlock(ctx(A, 'admin'), p.id)).toBe(false);
    expect(await sql(`SELECT 1 FROM auth.events WHERE user_id = $1 AND kind = 'password_unlocked'`, [p.id])).toEqual([]);
  });

  it('owner app_owner, EXECUTE only for app_user', async () => {
    const g = await sql<{ owner: string; grantees: string[] }>(
      `SELECT pg_get_userbyid(p.proowner) AS owner,
              coalesce(array_agg(a.grantee::regrole::text ORDER BY a.grantee::regrole::text) FILTER (WHERE a.privilege_type = 'EXECUTE' AND a.grantee <> p.proowner), '{}') AS grantees
         FROM pg_proc p LEFT JOIN LATERAL aclexplode(p.proacl) a ON true
        WHERE p.oid = 'app.unlock_password_now(uuid)'::regprocedure GROUP BY p.proowner`,
    );
    expect(g).toEqual([{ owner: 'app_owner', grantees: ['app_user'] }]);
  });
});
