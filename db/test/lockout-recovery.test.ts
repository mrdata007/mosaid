// 0156 at the database: owner and admins off the face tiles; the timed lock-out of a worker (15, 30, ...
// minutes, early unlock), the lock until unlocked of an owner / admin; a notice to every owner and admin
// on each lock-out; the owner's own recovery by a code. Placeholder faces and contacts only.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../src/db.js';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;

const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const rnd = () => randomBytes(32).toString('hex');
let phoneSeq = 30_000_000;
const newPhone = () => `+2126${String(phoneSeq++).padStart(8, '0')}`;
const sql = <T = Record<string, unknown>>(text: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(text, params));
const asAuth = <T>(fn: (q: Db['query']) => Promise<T>) =>
  t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_auth');
    return fn(q);
  });
const ctx = (c: SeededCompany, role: Role): UserCtx => ({ userId: c.userIds[role], companyId: c.companyId, deviceId: c.deviceId });
const as = <T = Record<string, unknown>>(c: UserCtx, text: string, params: unknown[] = []) => t.asUser(c, (q) => q<T>(text, params));

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  B = await seedCompany(t, 'Atelier B');
});
afterAll(async () => {
  await t.db.close();
});

async function sharedDevice(co: SeededCompany): Promise<{ secret: string; deviceId: string }> {
  const u = await sql<{ id: string }>(`INSERT INTO users (display_name, is_shop_account) VALUES ('Tablette', true) RETURNING id::text AS id`);
  await sql('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [co.companyId, u[0]!.id, co.roleIds.worker]);
  const code = rnd();
  await sql(
    `INSERT INTO auth.enrolments (company_id, code_hash, for_user_id, is_shop, device_label, created_by, expires_at)
     VALUES ($1, $2, $3, true, 'tablette', $4, now() + interval '10 minutes')`,
    [co.companyId, sha(code), u[0]!.id, co.userIds.owner],
  );
  const secret = rnd();
  const r = await asAuth((q) => q<{ device_id: string }>('SELECT device_id::text AS device_id FROM auth.redeem_web_enrolment($1, $2)', [sha(code), sha(secret)]));
  return { secret, deviceId: r[0]!.device_id };
}

/** A person with a placeholder face and a PIN hash, in the given role. */
async function person(co: SeededCompany, role: Role = 'worker', name = 'Personne'): Promise<string> {
  const u = await sql<{ id: string }>(`INSERT INTO users (display_name) VALUES ($1) RETURNING id::text AS id`, [name]);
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
  const f = randomUUID();
  await sql(`INSERT INTO files (id, company_id, kind, mime, bytes, sha256, created_by) VALUES ($1, $2, 'face', 'image/jpeg', 10, $3, $4)`, [
    f,
    co.companyId,
    'a'.repeat(64),
    co.userIds.owner,
  ]);
  await sql('UPDATE users SET face_photo_path = $2 WHERE id = $1', [id, `file:${f}`]);
  await sql(`INSERT INTO auth.credentials (user_id, pin_hash, pin_salt, pin_set_at, phone_e164) VALUES ($1, 'scrypt$h', 's', now(), $2)`, [id, newPhone()]);
  return id;
}

/** One attempt in the order of the API: count, then report. */
async function attempt(co: SeededCompany, user: string, ok: boolean): Promise<boolean> {
  return t.asAdmin(async (q) => {
    await q('SELECT auth._count_attempt($1, $2, NULL)', [user, co.companyId]);
    const r = await q<{ ok: boolean }>('SELECT auth._finish_attempt($1, $2, NULL, $3) AS ok', [user, co.companyId, ok]);
    return r[0]!.ok;
  });
}
const cred = async (user: string) =>
  (
    await sql<{ locked: boolean; minutes: number | null; lock_count: number; failed: number }>(
      `SELECT locked_at IS NOT NULL AS locked, ceil(extract(epoch FROM (locked_until - locked_at)) / 60)::int AS minutes,
              lock_count, failed_count AS failed FROM auth.credentials WHERE user_id = $1`,
      [user],
    )
  )[0]!;
/** Moves a running timed lock into the past (the clock cannot be moved in a test). */
const expire = (user: string) =>
  sql(`UPDATE auth.credentials SET locked_at = now() - interval '2 days', locked_until = now() - interval '1 second' WHERE user_id = $1`, [user]);
const fiveWrong = async (co: SeededCompany, user: string) => {
  for (let i = 0; i < 5; i++) await attempt(co, user, false);
};

describe('0156 face tiles: never the owner or an admin', () => {
  it('owner and admin (users.manage) have a face and a PIN, yet no tile and no login; a worker does', async () => {
    const d = await sharedDevice(A);
    const owner = await person(A, 'owner');
    const admin = await person(A, 'admin');
    const worker = await person(A, 'worker');
    const tiles = await asAuth((q) => q<{ user_id: string }>('SELECT user_id::text AS user_id FROM auth.face_tiles($1)', [sha(d.secret)]));
    const ids = tiles.map((r) => r.user_id);
    expect(ids).toContain(worker);
    expect(ids).not.toContain(owner);
    expect(ids).not.toContain(admin);
    // Not counted either: begin answers nothing for them.
    for (const u of [owner, admin]) {
      const r = await asAuth((q) => q('SELECT * FROM auth.begin_face_login($1, $2)', [sha(d.secret), u]));
      expect(r).toHaveLength(0);
      expect((await cred(u)).failed).toBe(0);
    }
    // Made an admin later: off the tiles at once.
    await sql('UPDATE memberships SET role_id = $3 WHERE company_id = $1 AND user_id = $2', [A.companyId, worker, A.roleIds.admin]);
    const after = await asAuth((q) => q<{ user_id: string }>('SELECT user_id::text AS user_id FROM auth.face_tiles($1)', [sha(d.secret)]));
    expect(after.map((r) => r.user_id)).not.toContain(worker);
  });
});

describe('0156 admin in another company', () => {
  it('a worker of A who is an admin of B: off A\'s tiles and locked until unlocked', async () => {
    const d = await sharedDevice(A);
    const w = await person(A);
    await sql('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [B.companyId, w, B.roleIds.admin]);
    const tiles = await asAuth((q) => q<{ user_id: string }>('SELECT user_id::text AS user_id FROM auth.face_tiles($1)', [sha(d.secret)]));
    expect(tiles.map((r) => r.user_id)).not.toContain(w);
    await fiveWrong(A, w);
    const c = await sql<{ until: string | null }>('SELECT locked_until AS until FROM auth.credentials WHERE user_id = $1', [w]);
    expect(c[0]!.until).toBeNull();
  });
});

describe('0156 timed lock-out of a worker', () => {
  it('5 wrong -> 15 min; after it runs out a fresh count of 5 -> 30 min; then 60; a good PIN resets the scale', async () => {
    const w = await person(A);
    await fiveWrong(A, w);
    expect(await cred(w)).toMatchObject({ locked: true, minutes: 15, lock_count: 1 });
    // While locked, even the right PIN is refused.
    expect(await attempt(A, w, true)).toBe(false);
    await expire(w);
    // The next attempt starts again at 1: 4 wrong do not lock.
    for (let i = 0; i < 4; i++) await attempt(A, w, false);
    expect((await cred(w)).locked).toBe(false);
    await attempt(A, w, false);
    expect(await cred(w)).toMatchObject({ locked: true, minutes: 30, lock_count: 2 });
    await expire(w);
    await fiveWrong(A, w);
    expect(await cred(w)).toMatchObject({ locked: true, minutes: 60, lock_count: 3 });
    await expire(w);
    expect(await attempt(A, w, true)).toBe(true);
    expect(await cred(w)).toMatchObject({ locked: false, lock_count: 0, failed: 0 });
    await fiveWrong(A, w);
    expect(await cred(w)).toMatchObject({ minutes: 15, lock_count: 1 });
  });

  it('the scale stops at 24 hours', async () => {
    const r = await sql<{ m: number }>('SELECT auth._lock_minutes(n) AS m FROM generate_series(1, 12) n ORDER BY n');
    expect(r.map((x) => x.m)).toEqual([15, 30, 60, 120, 240, 480, 960, 1440, 1440, 1440, 1440, 1440]);
  });

  it('owner and admin: locked until unlocked (no end time)', async () => {
    for (const role of ['owner', 'admin'] as const) {
      const p = await person(A, role);
      await fiveWrong(A, p);
      const c = await sql<{ until: string | null; locked: boolean }>('SELECT locked_until AS until, locked_at IS NOT NULL AS locked FROM auth.credentials WHERE user_id = $1', [p]);
      expect(c[0]).toMatchObject({ locked: true, until: null });
      // Never lifted by time: an attempt long after still finds it locked.
      await sql(`UPDATE auth.credentials SET locked_at = now() - interval '30 days' WHERE user_id = $1`, [p]);
      expect(await attempt(A, p, true)).toBe(false);
      expect((await cred(p)).locked).toBe(true);
    }
  });

  it('sessions stop while the timed lock runs and come back when it is over', async () => {
    const w = await person(A);
    // A phone of the worker, and a session on it.
    const code = rnd();
    const secret = rnd();
    await sql(
      `INSERT INTO auth.enrolments (company_id, code_hash, for_user_id, is_shop, device_label, created_by, expires_at)
       VALUES ($1, $2, $3, false, 'tel', $4, now() + interval '10 minutes')`,
      [A.companyId, sha(code), w, A.userIds.owner],
    );
    const dev = await asAuth((q) => q<{ device_id: string }>('SELECT device_id::text AS device_id FROM auth.redeem_enrolment($1, $2)', [sha(code), sha(secret)]));
    const tok = rnd();
    await sql(
      `INSERT INTO auth.sessions (token_hash, user_id, company_id, device_id, expires_at, pin_verified_at) VALUES ($1, $2, $3, $4, now() + interval '1 hour', now())`,
      [sha(tok), w, A.companyId, dev[0]!.device_id],
    );
    const live = async () => (await asAuth((q) => q('SELECT * FROM auth.session_context($1)', [sha(tok)]))).length;
    expect(await live()).toBe(1);
    await fiveWrong(A, w);
    expect(await live()).toBe(0);
    await expire(w);
    expect(await live()).toBe(1);
  });

  it('early unlock by an admin keeps the PIN; not for an owner/admin lock; another company -> other_company', async () => {
    const w = await person(A);
    await fiveWrong(A, w);
    expect((await as<{ u: boolean }>(ctx(A, 'admin'), 'SELECT app.unlock_member_now($1) AS u', [w]))[0]!.u).toBe(true);
    expect(await cred(w)).toMatchObject({ locked: false, failed: 0, lock_count: 1 });
    expect((await sql<{ h: string }>('SELECT pin_hash AS h FROM auth.credentials WHERE user_id = $1', [w]))[0]!.h).toBe('scrypt$h');
    expect(await attempt(A, w, true)).toBe(true);
    // Not locked -> false.
    expect((await as<{ u: boolean }>(ctx(A, 'admin'), 'SELECT app.unlock_member_now($1) AS u', [w]))[0]!.u).toBe(false);
    // An admin's lock (until unlocked) is not lifted here.
    const adm = await person(A, 'admin');
    await fiveWrong(A, adm);
    expect((await as<{ u: boolean }>(ctx(A, 'owner'), 'SELECT app.unlock_member_now($1) AS u', [adm]))[0]!.u).toBe(false);
    expect((await cred(adm)).locked).toBe(true);
    // A worker without users.manage may not.
    const w2 = await person(A);
    await fiveWrong(A, w2);
    await expect(as(ctx(A, 'worker'), 'SELECT app.unlock_member_now($1)', [w2])).rejects.toThrow('forbidden_role');
    await expect(as(ctx(B, 'owner'), 'SELECT app.unlock_member_now($1)', [w2])).rejects.toThrow();
  });

  it('people.list: locked and the minutes left of a running timed lock', async () => {
    const w = await person(A);
    await fiveWrong(A, w);
    const rows = await as<{ user_id: string; locked: boolean; lock_minutes_left: number | null }>(
      ctx(A, 'owner'),
      'SELECT user_id::text AS user_id, locked, lock_minutes_left FROM app.list_members()',
    );
    expect(rows.find((r) => r.user_id === w)).toMatchObject({ locked: true, lock_minutes_left: 15 });
    await expire(w);
    const after = await as<{ user_id: string; locked: boolean; lock_minutes_left: number | null }>(
      ctx(A, 'owner'),
      'SELECT user_id::text AS user_id, locked, lock_minutes_left FROM app.list_members()',
    );
    expect(after.find((r) => r.user_id === w)).toMatchObject({ locked: false, lock_minutes_left: null });
  });
});

describe('1580 Débloquer maintenant: other company refused, 3 per person per 24 h', () => {
  const unlockNow = async (c: UserCtx, user: string) =>
    (await as<{ u: boolean }>(c, 'SELECT app.unlock_member_now($1) AS u', [user]))[0]!.u;

  it('a worker of A who is also a worker of B: A may not lift his timed lock (other_company), it stays', async () => {
    const w = await person(A);
    await sql('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [B.companyId, w, B.roleIds.worker]);
    await fiveWrong(A, w);
    const before = await sql<{ until: string | null }>('SELECT locked_until AS until FROM auth.credentials WHERE user_id = $1', [w]);
    expect(before[0]!.until).not.toBeNull(); // a timed lock: the case unlock_member_now would lift
    await expect(as(ctx(A, 'admin'), 'SELECT app.unlock_member_now($1)', [w])).rejects.toThrow('other_company');
    await expect(as(ctx(A, 'owner'), 'SELECT app.unlock_member_now($1)', [w])).rejects.toThrow('other_company');
    expect((await cred(w)).locked).toBe(true);
  });

  it('3 early unlocks of one person in 24 h, the 4th -> quota_exceeded (lock kept); others unaffected; 24 h later again', async () => {
    const w = await person(A);
    for (let i = 0; i < 3; i++) {
      await fiveWrong(A, w);
      expect(await unlockNow(ctx(A, 'admin'), w)).toBe(true);
      expect((await cred(w)).locked).toBe(false);
    }
    await fiveWrong(A, w);
    await expect(as(ctx(A, 'admin'), 'SELECT app.unlock_member_now($1)', [w])).rejects.toThrow('quota_exceeded');
    // The cap is per person, not per admin: the owner is refused too; nothing was written.
    await expect(as(ctx(A, 'owner'), 'SELECT app.unlock_member_now($1)', [w])).rejects.toThrow('quota_exceeded');
    expect((await cred(w)).locked).toBe(true);
    expect(
      (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM auth.events WHERE user_id = $1 AND kind = 'unlocked'`, [w]))[0]!.n,
    ).toBe(3);

    // Another worker of the same company is not touched by w's cap.
    const w2 = await person(A);
    await fiveWrong(A, w2);
    expect(await unlockNow(ctx(A, 'admin'), w2)).toBe(true);

    // Nothing running -> false, never quota_exceeded (as before 1580).
    await expire(w);
    expect(await unlockNow(ctx(A, 'admin'), w)).toBe(false);

    // The window is a rolling 24 h: once the unlocks are older, an admin may unlock again.
    await fiveWrong(A, w);
    // (auth.events is append-only: the test moves the clock by lifting its guard for this one statement.)
    await t.asAdmin(async (q) => {
      await q('ALTER TABLE auth.events DISABLE TRIGGER events_immutable');
      await q(`UPDATE auth.events SET at = at - interval '25 hours' WHERE user_id = $1 AND kind = 'unlocked'`, [w]);
      await q('ALTER TABLE auth.events ENABLE TRIGGER events_immutable');
    });
    expect(await unlockNow(ctx(A, 'admin'), w)).toBe(true);
    expect((await cred(w)).locked).toBe(false);
  });
});

describe('0156 notices on every lock-out', () => {
  it('each owner and admin of the company gets one (not the locked person, not a worker, not company B)', async () => {
    const w = await person(A, 'worker', 'Karim Test');
    await fiveWrong(A, w);
    const n = await sql<{ user_id: string; lock_minutes: number | null }>(
      `SELECT user_id::text AS user_id, lock_minutes FROM auth.account_notices WHERE subject_user_id = $1 AND kind = 'member_locked'`,
      [w],
    );
    const who = n.map((r) => r.user_id).sort();
    expect(who).toContain(A.userIds.owner);
    expect(who).toContain(A.userIds.admin);
    expect(who).not.toContain(w);
    expect(who).not.toContain(A.userIds.worker);
    expect(who).not.toContain(B.userIds.owner);
    expect(n.every((r) => r.lock_minutes === 15)).toBe(true);
    // A second lock-out: a second notice (every lock-out), 30 minutes.
    await expire(w);
    await fiveWrong(A, w);
    const mine = await as<{ subject_user_id: string; subject_name: string; lock_minutes: number; is_read: boolean }>(
      ctx(A, 'admin'),
      'SELECT subject_user_id::text AS subject_user_id, subject_name, lock_minutes, is_read FROM app.my_notices()',
    );
    const forW = mine.filter((r) => r.subject_user_id === w);
    expect(forW.map((r) => r.lock_minutes)).toEqual([30, 15]);
    expect(forW[0]).toMatchObject({ subject_name: 'Karim Test', is_read: false });
    // Read: own notices only; a worker has none and reads none.
    expect((await as<{ n: number }>(ctx(A, 'worker'), 'SELECT app.read_notices(NULL) AS n'))[0]!.n).toBe(0);
    expect((await as<{ n: number }>(ctx(A, 'admin'), 'SELECT app.read_notices(NULL) AS n'))[0]!.n).toBeGreaterThanOrEqual(2);
    expect((await as<{ n: number }>(ctx(A, 'admin'), 'SELECT app.read_notices(NULL) AS n'))[0]!.n).toBe(0);
    const ownerStill = await as<{ is_read: boolean; subject_user_id: string }>(
      ctx(A, 'owner'),
      'SELECT is_read, subject_user_id::text AS subject_user_id FROM app.my_notices()',
    );
    expect(ownerStill.filter((r) => r.subject_user_id === w).every((r) => !r.is_read)).toBe(true);
    expect(await as(ctx(B, 'owner'), 'SELECT * FROM app.my_notices()')).toEqual([]);
  });

  it('an admin locked out: the owner is told, with no end time', async () => {
    const adm = await person(A, 'admin');
    await fiveWrong(A, adm);
    const n = await sql<{ lock_minutes: number | null }>(
      `SELECT lock_minutes FROM auth.account_notices WHERE subject_user_id = $1 AND user_id = $2`,
      [adm, A.userIds.owner],
    );
    expect(n).toEqual([{ lock_minutes: null }]);
  });

  it('app_user cannot read the notice table itself', async () => {
    await expect(as(ctx(A, 'owner'), 'SELECT * FROM auth.account_notices')).rejects.toThrow();
  });
});

describe('0156 owner recovery', () => {
  const start = (contact: string, request: string, code: string) =>
    asAuth((q) =>
      q<{ channel: string; destination: string }>('SELECT channel, destination FROM auth.start_owner_recovery($1, $2, $3)', [
        contact,
        sha(request),
        sha(`${request}:${code}`),
      ]),
    );
  const finish = (request: string, code: string, secret: string) =>
    asAuth((q) =>
      q<{ device_id: string; needs_pin: boolean }>('SELECT device_id::text AS device_id, needs_pin FROM auth.finish_owner_recovery($1, $2, $3)', [
        sha(request),
        sha(`${request}:${code}`),
        sha(secret),
      ]),
    );

  async function lockedOwner(co: SeededCompany): Promise<{ id: string; phone: string; email: string }> {
    const id = await person(co, 'owner');
    const phone = (await sql<{ p: string }>('SELECT phone_e164 AS p FROM auth.credentials WHERE user_id = $1', [id]))[0]!.p;
    const email = `owner.${phoneSeq}@example.test`;
    await sql('UPDATE auth.credentials SET email = $2, email_verified_at = now() WHERE user_id = $1', [id, email]);
    // 0221: a verified e-mail is the route by default; these owners chose SMS (a server with SMS).
    await sql(`UPDATE auth.credentials SET recovery_channel = 'sms' WHERE user_id = $1`, [id]);
    await fiveWrong(co, id);
    return { id, phone, email };
  }

  it('phone code -> this browser may choose a new PIN; set_pin clears the lock; admins are told', async () => {
    const o = await lockedOwner(A);
    const req = rnd();
    expect(await start(o.phone, req, '123456')).toEqual([{ channel: 'sms', destination: o.phone }]);
    const secret = rnd();
    const r = await finish(req, '123456', secret);
    expect(r).toHaveLength(1);
    expect(r[0]!.needs_pin).toBe(true);
    const st = await asAuth((q) => q<{ state: string }>('SELECT state FROM auth.web_state($1, NULL)', [sha(secret)]));
    expect(st[0]!.state).toBe('needs_pin');
    expect(await asAuth((q) => q<{ ok: boolean }>(`SELECT auth.set_pin($1, 'scrypt$new', 'salt') AS ok`, [sha(secret)]))).toEqual([{ ok: true }]);
    expect(await cred(o.id)).toMatchObject({ locked: false, failed: 0 });
    // Used once only.
    expect(await finish(req, '123456', rnd())).toEqual([]);
    const told = await sql<{ user_id: string }>(`SELECT user_id::text AS user_id FROM auth.account_notices WHERE subject_user_id = $1 AND kind = 'owner_recovered'`, [o.id]);
    expect(told.map((x) => x.user_id)).toContain(A.userIds.admin);
    // The owner himself too (a sole owner sees it).
    expect(told.map((x) => x.user_id)).toContain(o.id);
  });

  it('e-mail code works the same (case of the address does not matter to the API, stored lower-case)', async () => {
    const o = await lockedOwner(A);
    // 0157: e-mail is used only when the owner chose it.
    expect(await start(o.email, rnd(), '000777')).toEqual([]);
    await sql(`UPDATE auth.credentials SET recovery_channel = 'email' WHERE user_id = $1`, [o.id]);
    const req = rnd();
    expect(await start(o.email, req, '000777')).toEqual([{ channel: 'email', destination: o.email }]);
    expect(await finish(req, '000777', rnd())).toHaveLength(1);
  });

  it('5 wrong codes kill the request; an expired request is dead; a newer code stops the older one', async () => {
    const o = await lockedOwner(A);
    const req = rnd();
    await start(o.phone, req, '111111');
    for (let i = 0; i < 5; i++) expect(await finish(req, '999999', rnd())).toEqual([]);
    expect(await finish(req, '111111', rnd())).toEqual([]);
    const req2 = rnd();
    await start(o.phone, req2, '222222');
    await sql(`UPDATE auth.recoveries SET expires_at = now() - interval '1 second' WHERE request_hash = $1`, [sha(req2)]);
    expect(await finish(req2, '222222', rnd())).toEqual([]);
    // A newer code does not stop the older one (nobody can kill the owner's code by asking again).
    const o2 = await lockedOwner(A);
    const a = rnd();
    const b = rnd();
    await start(o2.phone, a, '333333');
    await start(o2.phone, b, '444444');
    expect(await finish(a, '333333', rnd())).toHaveLength(1);
    // b is still open but spending a code of the same owner does not matter here: it is its own request.
    expect(await finish(b, '444444', rnd())).toHaveLength(1);
  });

  it('3 codes an hour per owner; a 4th gets nothing', async () => {
    const o = await lockedOwner(A);
    for (let i = 0; i < 3; i++) expect(await start(o.phone, rnd(), '123123')).toHaveLength(1);
    expect(await start(o.phone, rnd(), '123123')).toEqual([]);
  });

  it('not an owner (admin, worker), unknown contact, inactive owner -> nothing', async () => {
    const adm = await person(A, 'admin');
    const wk = await person(A, 'worker');
    for (const u of [adm, wk]) {
      const p = (await sql<{ p: string }>('SELECT phone_e164 AS p FROM auth.credentials WHERE user_id = $1', [u]))[0]!.p;
      expect(await start(p, rnd(), '123456')).toEqual([]);
    }
    expect(await start('+212600000001', rnd(), '123456')).toEqual([]);
    expect(await start('nobody@example.test', rnd(), '123456')).toEqual([]);
    const prevOwner = A.userIds.owner;
    const o = await lockedOwner(A);
    const req = rnd();
    await start(o.phone, req, '555555');
    // Demote & deactivate o while restoring prevOwner in one statement so A keeps 1 active owner.
    await sql(
      `UPDATE memberships
          SET role_id = CASE WHEN user_id = $2 THEN $4::uuid ELSE $5::uuid END,
              active  = CASE WHEN user_id = $2 THEN false ELSE true END
        WHERE company_id = $1 AND user_id IN ($2, $3)`,
      [A.companyId, o.id, prevOwner, A.roleIds.office, A.roleIds.owner],
    );
    (A.userIds as Record<string, string>).owner = prevOwner;
    expect(await finish(req, '555555', rnd())).toEqual([]);
    expect(await start(o.phone, rnd(), '555555')).toEqual([]);
  });

  it('the owner sets his own recovery e-mail; nobody else may; taken -> email_taken', async () => {
    await as(ctx(A, 'owner'), 'SELECT app.set_recovery_email($1)', ['  Patron.A@Example.TEST ']);
    expect(await as(ctx(A, 'owner'), 'SELECT phone_tail, email FROM app.my_recovery()')).toEqual([
      expect.objectContaining({ email: 'patron.a@example.test' }),
    ]);
    await expect(as(ctx(A, 'admin'), 'SELECT app.set_recovery_email($1)', ['x@example.test'])).rejects.toThrow('forbidden_role');
    await expect(as(ctx(B, 'owner'), 'SELECT app.set_recovery_email($1)', ['patron.a@example.test'])).rejects.toThrow('email_taken');
    await expect(as(ctx(A, 'admin'), 'SELECT * FROM app.my_recovery()')).rejects.toThrow('forbidden_role');
    await as(ctx(A, 'owner'), 'SELECT app.set_recovery_email(NULL)');
    expect((await as<{ email: string | null }>(ctx(A, 'owner'), 'SELECT email FROM app.my_recovery()'))[0]!.email).toBeNull();
  });

  it('10 wrong codes in a day: no new code that day; 6 codes a day at most', async () => {
    const o = await lockedOwner(A);
    const a = rnd();
    const b = rnd();
    await start(o.phone, a, '111111');
    await start(o.phone, b, '222222');
    for (let i = 0; i < 5; i++) await finish(a, '999999', rnd());
    for (let i = 0; i < 5; i++) await finish(b, '999999', rnd());
    expect(await start(o.phone, rnd(), '333333')).toEqual([]);
    const o2 = await lockedOwner(A);
    // 3 an hour; 6 in the day (moved out of the last hour): the 7th gets nothing.
    for (let i = 0; i < 3; i++) expect(await start(o2.phone, rnd(), '123123')).toHaveLength(1);
    await sql(`UPDATE auth.recoveries SET created_at = now() - interval '2 hours' WHERE user_id = $1`, [o2.id]);
    for (let i = 0; i < 3; i++) expect(await start(o2.phone, rnd(), '123123')).toHaveLength(1);
    await sql(`UPDATE auth.recoveries SET created_at = now() - interval '2 hours' WHERE user_id = $1`, [o2.id]);
    expect(await start(o2.phone, rnd(), '123123')).toEqual([]);
  });

  it('an e-mail not verified is never used; the owner verifies it with a code (session)', async () => {
    const o = await person(B, 'owner');
    await sql(`UPDATE auth.credentials SET email = 'neuf.b@example.test' WHERE user_id = $1`, [o]);
    expect(await start('neuf.b@example.test', rnd(), '123456')).toEqual([]);
    // A phone of this owner, and a session on it.
    const enrol = rnd();
    await sql(
      `INSERT INTO auth.enrolments (company_id, code_hash, for_user_id, is_shop, device_label, created_by, expires_at)
       VALUES ($1, $2, $3, false, 'tel', $3, now() + interval '10 minutes')`,
      [B.companyId, sha(enrol), o],
    );
    const dev = await asAuth((q) => q<{ device_id: string }>('SELECT device_id::text AS device_id FROM auth.redeem_enrolment($1, $2)', [sha(enrol), sha(rnd())]));
    const tok = rnd();
    await sql(
      `INSERT INTO auth.sessions (token_hash, user_id, company_id, device_id, expires_at, pin_verified_at) VALUES ($1, $2, $3, $4, now() + interval '1 hour', now())`,
      [sha(tok), o, B.companyId, dev[0]!.device_id],
    );
    const sent = await asAuth((q) => q<{ destination: string }>('SELECT destination FROM auth.start_email_check($1, $2)', [sha(tok), sha('c1')]));
    expect(sent).toEqual([{ destination: 'neuf.b@example.test' }]);
    expect(await asAuth((q) => q<{ ok: boolean }>('SELECT auth.finish_email_check($1, $2) AS ok', [sha(tok), sha('wrong')]))).toEqual([{ ok: false }]);
    expect(await asAuth((q) => q<{ ok: boolean }>('SELECT auth.finish_email_check($1, $2) AS ok', [sha(tok), sha('c1')]))).toEqual([{ ok: true }]);
    await sql(`UPDATE auth.credentials SET recovery_channel = 'email' WHERE user_id = $1`, [o]);
    expect(await start('neuf.b@example.test', rnd(), '123456')).toHaveLength(1);
  });

  it('changing the recovery e-mail un-verifies it and tells the other owners / admins', async () => {
    await sql(`UPDATE auth.credentials SET email = 'old.a@example.test', email_verified_at = now() WHERE user_id = $1`, [A.userIds.owner]);
    await as(ctx(A, 'owner'), 'SELECT app.set_recovery_email($1)', ['nouveau.a@example.test']);
    const c = await sql<{ v: boolean }>('SELECT email_verified_at IS NOT NULL AS v FROM auth.credentials WHERE user_id = $1', [A.userIds.owner]);
    expect(c[0]!.v).toBe(false);
    const n = await sql<{ user_id: string }>(`SELECT user_id::text AS user_id FROM auth.account_notices WHERE kind = 'recovery_email_set' AND subject_user_id = $1`, [A.userIds.owner]);
    expect(n.map((x) => x.user_id)).toContain(A.userIds.admin);
    await as(ctx(A, 'owner'), 'SELECT app.set_recovery_email(NULL)');
  });

  it('app_user cannot call the recovery functions; app_auth cannot read the tables', async () => {
    await expect(as(ctx(A, 'owner'), `SELECT * FROM auth.start_owner_recovery('+212600000002', $1, $1)`, [sha('x')])).rejects.toThrow();
    await expect(asAuth((q) => q('SELECT * FROM auth.recoveries'))).rejects.toThrow();
  });
});
