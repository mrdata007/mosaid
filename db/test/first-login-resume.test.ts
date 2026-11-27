// 0691 GA-02 at the database: a first activation whose browser was lost after the password (step 2) and before
// the PIN (step 3) resumes the PIN step on a right password, with nothing more than the right to choose the PIN
// (15 minutes, no session), never silently (event + notices). An admin-removed PIN, a PIN already chosen, no
// sheet at all, a sheet whose first use is 72 hours old, an inactive person or membership and a suspended
// company never get there ('no_pin', 'no_pin_owner' for an owner). Hashes are placeholders in the API's format.
// Invented test data only.
import { createHash, randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../src/db.js';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const rnd = () => randomBytes(32).toString('hex');
const pwHash = () => `argon2id$19456$2$1$${randomBytes(16).toString('hex')}$${randomBytes(32).toString('hex')}`;
let phoneSeq = 51_000_000;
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

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier Reprise');
});
afterAll(async () => {
  await t.db.close();
});

interface Person {
  id: string;
  phone: string;
}

async function person(role: Role = 'worker', co: SeededCompany = A): Promise<Person> {
  const u = await sql<{ id: string }>(`INSERT INTO users (display_name) VALUES ('Personne Reprise') RETURNING id::text AS id`);
  const id = u[0]!.id;
  await sql('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [co.companyId, id, co.roleIds[role]]);
  const phone = newPhone();
  await sql('INSERT INTO auth.credentials (user_id, phone_e164) VALUES ($1, $2)', [id, phone]);
  return { id, phone };
}

const sheet = async (p: Person, co: SeededCompany = A) => {
  await as(ctx(co, 'admin'), 'SELECT * FROM app.issue_credentials($1, $2, 7)', [p.id, pwHash()]);
};
/** One password try in the API's order (count, compare, report); `ok` = what argon2 would say. */
async function tryLogin(login: string, ok: boolean, secret = rnd()) {
  const b = (await auth<{ pw_hash: string; usable: boolean }>('SELECT pw_hash, usable FROM auth.begin_password_login($1)', [login]))[0];
  if (!b || !b.usable) return { finish: undefined, secret };
  const f = (
    await auth<{ next_step: string; device_id: string | null }>(
      'SELECT next_step, device_id::text AS device_id FROM auth.finish_password_login($1, $2, $3, $4)',
      [login, ok, b.pw_hash, sha(secret)],
    )
  )[0];
  return { finish: f, secret };
}
/** Steps 1-2 of a first activation (sheet, own password saved); the browser is then "lost". */
async function savedPasswordNoPin(p: Person, co: SeededCompany = A): Promise<{ secret: string; deviceId: string }> {
  await sheet(p, co);
  const r = await tryLogin(p.phone, true);
  expect(r.finish?.next_step).toBe('setup');
  const done = await auth<{ needs_pin: boolean }>('SELECT needs_pin FROM auth.finish_setup($1, $2, $3)', [sha(r.secret), `r${p.phone.slice(-8)}@exemple.ma`, pwHash()]);
  expect(done).toEqual([{ needs_pin: true }]);
  return { secret: r.secret, deviceId: r.finish!.device_id! };
}
const device = async (secret: string) =>
  (
    await sql<{ must_setup: boolean; confirm_minutes: number | null; may_set_pin: boolean; pin_minutes: number | null }>(
      `SELECT ds.must_setup, round(extract(epoch FROM (ds.confirm_until - now())) / 60)::int AS confirm_minutes, ds.may_set_pin,
              round(extract(epoch FROM (ds.may_set_pin_until - now())) / 60)::int AS pin_minutes
         FROM auth.device_secrets ds WHERE ds.secret_hash = $1`,
      [sha(secret)],
    )
  )[0];
const webState = async (secret: string) => (await auth<{ state: string }>('SELECT state FROM auth.web_state($1, NULL)', [sha(secret)]))[0]?.state ?? 'no_device';
const setPin = async (secret: string) => (await auth<{ ok: boolean }>(`SELECT auth.set_pin($1, 'scrypt$r', 'salt') AS ok`, [sha(secret)]))[0]?.ok;
/** The PIN typed right on this browser, in the API's order (counted, then reported): the session id or null. */
async function typePin(secret: string) {
  await auth('SELECT * FROM auth.begin_login($1)', [sha(secret)]);
  return (await auth<{ id: string | null }>('SELECT auth.finish_login($1, true, $2)::text AS id', [sha(secret), rnd()]))[0]?.id ?? null;
}
/** Moves this browser's clock: its life and its PIN right end `minutes` sooner (time passing). */
const later = (secret: string, minutes: number) =>
  sql(`UPDATE auth.device_secrets SET confirm_until = confirm_until - make_interval(mins => $2),
              may_set_pin_until = may_set_pin_until - make_interval(mins => $2) WHERE secret_hash = $1`, [sha(secret), minutes]);
/** auth.events is append-only; a test moves the activation back in time with its guard off. */
async function activatedAgo(id: string, ago: string) {
  await sql('ALTER TABLE auth.events DISABLE TRIGGER events_immutable');
  try {
    await sql(`UPDATE auth.events SET at = now() - $2::interval WHERE user_id = $1 AND kind = 'account_activated'`, [id, ago]);
  } finally {
    await sql('ALTER TABLE auth.events ENABLE TRIGGER events_immutable');
  }
}
const sessions = async (id: string) => (await sql('SELECT 1 FROM auth.sessions WHERE user_id = $1 AND revoked_at IS NULL', [id])).length;

describe('GA-02: first sign-in resumes the PIN step in a new browser', () => {
  it('a right password after step 2 -> setup_pin: a device that may only choose the PIN (15 min right, 20 min life)', async () => {
    const p = await person();
    await savedPasswordNoPin(p);
    const r = await tryLogin(p.phone, true);
    expect(r.finish?.next_step).toBe('setup_pin');
    expect(await device(r.secret)).toEqual({ must_setup: false, confirm_minutes: 20, may_set_pin: true, pin_minutes: 15 });
    expect(await webState(r.secret)).toBe('needs_pin');
    // No PIN yet: no login attempt, no session (so no op).
    expect(await auth('SELECT * FROM auth.begin_login($1)', [sha(r.secret)])).toEqual([]);
    expect((await auth<{ id: string | null }>('SELECT auth.finish_login($1, true, $2)::text AS id', [sha(r.secret), rnd()]))[0]?.id).toBeNull();
    expect(await sessions(p.id)).toBe(0);
    // The PIN, then the PIN typed: the session, the device confirmed.
    expect(await setPin(r.secret)).toBe(true);
    expect(await typePin(r.secret)).toBeTruthy();
    expect(await device(r.secret)).toMatchObject({ confirm_minutes: null, may_set_pin: false });
  });

  it('replay: once the PIN is chosen, the password asks for it (pin); other resumed browsers lose the right', async () => {
    const p = await person();
    await savedPasswordNoPin(p);
    const first = await tryLogin(p.phone, true);
    const second = await tryLogin(p.phone, true);
    expect([first.finish?.next_step, second.finish?.next_step]).toEqual(['setup_pin', 'setup_pin']);
    expect(await setPin(first.secret)).toBe(true);
    expect(await typePin(first.secret)).toBeTruthy();
    expect(await setPin(second.secret)).toBe(false);
    expect(await webState(second.secret)).toBe('signed_out');
    const again = await tryLogin(p.phone, true);
    expect(again.finish?.next_step).toBe('pin');
    expect(await device(again.secret)).toMatchObject({ may_set_pin: false });
  });

  it('wrong password: counted, nothing made; the lock scale still applies to a resumable account', async () => {
    const p = await person();
    await savedPasswordNoPin(p);
    const wrong = await tryLogin(p.phone, false);
    expect(wrong.finish).toBeUndefined();
    expect(await device(wrong.secret)).toBeUndefined();
    expect((await sql<{ n: number }>('SELECT pw_failed_count AS n FROM auth.credentials WHERE user_id = $1', [p.id]))[0]!.n).toBe(1);
    for (let i = 0; i < 4; i++) await tryLogin(p.phone, false);
    const locked = await tryLogin(p.phone, true);
    expect(locked.finish).toBeUndefined();
    expect(await device(locked.secret)).toBeUndefined();
  });

  it('at most 3 unconfirmed devices: the sheet browser + 2 resumed, then too_many', async () => {
    const p = await person();
    await savedPasswordNoPin(p);
    expect((await tryLogin(p.phone, true)).finish?.next_step).toBe('setup_pin');
    expect((await tryLogin(p.phone, true)).finish?.next_step).toBe('setup_pin');
    expect((await tryLogin(p.phone, true)).finish).toEqual({ next_step: 'too_many', device_id: null });
  });

  it('a PIN removed by an admin keeps no_pin (ask the admin), even right after the activation', async () => {
    const p = await person();
    const { secret, deviceId } = await savedPasswordNoPin(p);
    expect(await setPin(secret)).toBe(true);
    await as(ctx(A, 'admin'), 'SELECT app.reset_pin($1, $2)', [p.id, deviceId]);
    expect(await auth<{ ok: boolean }>('SELECT auth._pin_setup_pending($1, $2) AS ok', [p.id, A.companyId]).catch((e: Error) => e.message)).toMatch(/permission denied/);
    expect((await sql<{ ok: boolean }>('SELECT auth._pin_setup_pending($1, $2) AS ok', [p.id, A.companyId]))[0]!.ok).toBe(false);
    const r = await tryLogin(p.phone, true);
    expect(r.finish).toEqual({ next_step: 'no_pin', device_id: null });
    expect(await device(r.secret)).toBeUndefined();
  });

  it('a re-issued sheet (PIN cleared by the sheet, 0625) resumes again after its own step 2', async () => {
    const p = await person();
    const { secret } = await savedPasswordNoPin(p);
    expect(await setPin(secret)).toBe(true);
    await savedPasswordNoPin(p);
    expect((await tryLogin(p.phone, true)).finish?.next_step).toBe('setup_pin');
  });

  it('no sheet ever (a password put there otherwise): no_pin; activation 71 h ago resumes, 72 h ago no_pin', async () => {
    const bare = await person();
    await sql('UPDATE auth.credentials SET pw_hash = $2 WHERE user_id = $1', [bare.id, pwHash()]);
    expect((await tryLogin(bare.phone, true)).finish).toEqual({ next_step: 'no_pin', device_id: null });

    const recent = await person();
    await savedPasswordNoPin(recent);
    await activatedAgo(recent.id, '71 hours');
    expect((await tryLogin(recent.phone, true)).finish?.next_step).toBe('setup_pin');

    const old = await person();
    await savedPasswordNoPin(old);
    await activatedAgo(old.id, '72 hours 1 minute');
    expect((await tryLogin(old.phone, true)).finish).toEqual({ next_step: 'no_pin', device_id: null });
  });

  it('never silent: event pin_setup_resumed on the device; a notice to the person, the owner and the admins', async () => {
    const p = await person();
    await savedPasswordNoPin(p);
    const r = await tryLogin(p.phone, true);
    const ev = await sql<{ device_id: string }>(`SELECT device_id::text AS device_id FROM auth.events WHERE user_id = $1 AND kind = 'pin_setup_resumed'`, [p.id]);
    expect(ev).toEqual([{ device_id: r.finish!.device_id! }]);
    const got = await sql<{ user_id: string }>(
      `SELECT user_id::text AS user_id FROM auth.account_notices WHERE subject_user_id = $1 AND kind = 'pin_setup_resumed' ORDER BY 1`,
      [p.id],
    );
    const admins = await sql<{ id: string }>(
      `SELECT m.user_id::text AS id FROM memberships m JOIN users u ON u.id = m.user_id
        WHERE m.company_id = $1 AND m.active AND u.active AND NOT u.is_shop_account AND m.user_id <> $2
          AND auth._is_admin(m.company_id, m.user_id)`,
      [A.companyId, p.id],
    );
    expect(admins.map((x) => x.id)).toContain(A.userIds.owner);
    expect(got.map((x) => x.user_id)).toEqual([...admins.map((x) => x.id), p.id].sort());
    // once the PIN is there, a password login leaves no such event
    expect(await setPin(r.secret)).toBe(true);
    expect(await typePin(r.secret)).toBeTruthy();
    expect((await tryLogin(p.phone, true)).finish?.next_step).toBe('pin');
    expect((await sql(`SELECT 1 FROM auth.events WHERE user_id = $1 AND kind = 'pin_setup_resumed'`, [p.id])).length).toBe(1);
  });

  it('a PIN chosen at minute 14 can be typed at minute 16 (device lives 20 min); past minute 20 it is gone', async () => {
    const p = await person();
    await savedPasswordNoPin(p);
    const r = await tryLogin(p.phone, true);
    await later(r.secret, 14);
    expect(await setPin(r.secret)).toBe(true);
    await later(r.secret, 2);
    expect(await webState(r.secret)).toBe('signed_out');
    expect(await typePin(r.secret)).toBeTruthy();

    const q = await person();
    await savedPasswordNoPin(q);
    const s = await tryLogin(q.phone, true);
    await later(s.secret, 15);
    expect(await setPin(s.secret)).toBe(false); // the PIN right ends at minute 15
    const s2 = await tryLogin(q.phone, true);
    await later(s2.secret, 14);
    expect(await setPin(s2.secret)).toBe(true);
    await later(s2.secret, 7);
    expect(await webState(s2.secret)).toBe('no_device');
    expect(await typePin(s2.secret)).toBeNull();
  });

  it('an inactive person, an inactive membership and a suspended company never reach setup_pin', async () => {
    const off = await person();
    await savedPasswordNoPin(off);
    await sql('UPDATE users SET active = false WHERE id = $1', [off.id]);
    const a = await tryLogin(off.phone, true);
    expect([a.finish, await device(a.secret)]).toEqual([undefined, undefined]);

    const gone = await person();
    await savedPasswordNoPin(gone);
    await sql('UPDATE memberships SET active = false WHERE user_id = $1', [gone.id]);
    const b = await tryLogin(gone.phone, true);
    expect([b.finish, await device(b.secret)]).toEqual([undefined, undefined]);

    const S = await seedCompany(t, 'Atelier Suspendu');
    const held = await person('worker', S);
    await savedPasswordNoPin(held, S);
    await sql(`UPDATE companies SET plan_state = 'locked' WHERE id = $1`, [S.companyId]);
    const c = await tryLogin(held.phone, true);
    expect(c.finish).toEqual({ next_step: 'no_pin', device_id: null });
    expect(await device(c.secret)).toBeUndefined();
    await sql(`UPDATE companies SET plan_state = 'active' WHERE id = $1`, [S.companyId]);
    expect((await tryLogin(held.phone, true)).finish?.next_step).toBe('setup_pin');
  });

  it('an owner refused: no_pin_owner (no admin to ask), no device', async () => {
    const O = await seedCompany(t, 'Atelier Patron');
    const phone = newPhone();
    await sql(
      `INSERT INTO auth.credentials (user_id, phone_e164, pw_hash) VALUES ($1, $2, $3)
       ON CONFLICT (user_id) DO UPDATE SET phone_e164 = EXCLUDED.phone_e164, pw_hash = EXCLUDED.pw_hash`,
      [O.userIds.owner, phone, pwHash()],
    );
    const r = await tryLogin(phone, true);
    expect(r.finish).toEqual({ next_step: 'no_pin_owner', device_id: null });
    expect(await device(r.secret)).toBeUndefined();
  });

  it('who may EXECUTE: _pin_setup_pending nobody; finish_password_login still app_auth only', async () => {
    const want: Record<string, string[]> = {
      'auth._pin_setup_pending(uuid, uuid)': [],
      'auth.finish_password_login(text, boolean, text, text)': ['app_auth'],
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
});
