// Admin program: staff login (e-mail + password, D1-bis), session, password change, lock-out, rate
// limits, journal, staff CLI (plan T4, T6, T10–T13, T15). Real database (PGlite, migrated), real
// admin server through inject(), staff made by the CLI functions.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { createStaff, disableStaff, enableStaff, parseStaffArgs, resetStaff, secretSheet } from '../src/cli/staff.js';
import type { DbPool } from '../src/db.js';
import { poolFor } from './helpers.js';
import { grantPin, markPinTyped } from './admin-sec-helpers.js';
import { adminApp, call, login, loginCall, newStaff, sessionCookie, staffEmail, testHasher, type AdminApp, type Staff } from './admin-helpers.js';

let t: TestDb;
let pool: DbPool;
let A: AdminApp;
let admin: Staff;
let lecteur: Staff;
let fresh: Staff;

/** Every secret-ish string seen in this file; none may appear in a log line or in the journal (T15). */
const secrets: string[] = [];
const keep = <T extends string>(s: T): T => {
  secrets.push(s);
  return s;
};

beforeAll(async () => {
  t = await createTestDb();
  pool = poolFor(t);
  A = await adminApp(pool, {}, 'trace');
  admin = await newStaff(t, 'ali', 'admin', { temporary: false });
  lecteur = await newStaff(t, 'lea', 'lecture', { temporary: false });
  fresh = await newStaff(t, 'nouveau', 'admin');
  for (const s of [admin, lecteur, fresh]) keep(s.password);
});

afterAll(async () => {
  await A.app.close();
  await pool.end();
  await t.db.close();
});

const kept = async (s: Staff, c?: string) => {
  const cookie = c ?? (await login(A.app, t, s));
  keep(cookie.split('=')[1]!);
  return cookie;
};

const lockStaff = async (s: Staff, app = A.app) => {
  for (let i = 0; i < 5; i++) expect((await loginCall(app, s.email, 'mauvais-mot-de-passe')).status).toBe(401);
};

describe('login (T10, T11, T6)', () => {
  it('T10: the session cookie is __Host-mo_adm, HttpOnly, Secure, SameSite=Strict, Path=/, no Domain, 7 days; never in the body', async () => {
    const r = await loginCall(A.app, admin.email, admin.password);
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ mustChangePassword: false, expiresInSeconds: 7 * 24 * 3600 });
    const sc = String(r.headers['set-cookie']);
    expect(sc).toMatch(/^__Host-mo_adm=[A-Za-z0-9_-]{43}; Max-Age=604800; Path=\/; HttpOnly; Secure; SameSite=Strict$/);
    expect(sc).not.toMatch(/domain/i);
    const token = keep(sessionCookie(r)!.split('=')[1]!);
    expect(r.raw).not.toContain(token);
    const s = await call(A.app, 'GET', '/admin/v1/session', { cookie: sessionCookie(r)! });
    expect(s.status).toBe(200);
    expect(s.body).toMatchObject({ email: 'ali@mosaid.test', role: 'admin', mustChangePassword: false });
    expect(Object.keys(s.body).sort()).toEqual(['activationMail', 'displayName', 'email', 'expiresAt', 'mustChangePassword', 'onboarding', 'role', 'staffId']); // A8: + onboarding (PIN_PEPPER set); 1380: + activationMail
    expect(s.raw).not.toContain(token);
  });

  it('the e-mail is matched whatever its case and spaces', async () => {
    expect((await loginCall(A.app, '  ALI@Mosaid.Test ', admin.password)).status).toBe(200);
  });

  it('T11: unknown e-mail / wrong password / locked account -> identical answers, each with exactly one scrypt run', async () => {
    const locked = await newStaff(t, 'verrou', 'admin', { temporary: false });
    keep(locked.password);
    await lockStaff(locked);
    const tries: [string, string][] = [
      ['personne@mosaid.test', admin.password],
      [admin.email, 'pas-le-bon-mot-de-passe'],
      [locked.email, locked.password],
    ];
    const answers: unknown[] = [];
    for (const [email, password] of tries) {
      const before = A.hasher.verifies + A.hasher.dummies;
      const r = await loginCall(A.app, email, password);
      expect(A.hasher.verifies + A.hasher.dummies - before).toBe(1);
      const { date: _d, 'x-request-id': _x, ...headers } = r.headers;
      answers.push({ status: r.status, raw: r.raw, headers: Object.keys(headers).sort(), cookie: headers['set-cookie'] ?? null });
    }
    expect(answers[0]).toEqual({ status: 401, raw: '{"code":"bad_credentials"}', headers: expect.any(Array), cookie: null });
    expect(answers[1]).toEqual(answers[0]);
    expect(answers[2]).toEqual(answers[0]);
    // reset the counter for the next tests
    await login(A.app, t, admin);
  });

  it('T6: 5 wrong passwords lock (15 min, capped 1 h); the right password then fails with dummy work only', async () => {
    const s = await newStaff(t, 'bloque', 'lecture', { temporary: false });
    keep(s.password);
    await lockStaff(s);
    const v = A.hasher.verifies;
    const d = A.hasher.dummies;
    expect(await loginCall(A.app, s.email, s.password)).toMatchObject({ status: 401, body: { code: 'bad_credentials' } });
    expect([A.hasher.verifies - v, A.hasher.dummies - d]).toEqual([0, 1]);
    const u = await t.db.query<{ mins: number }>('SELECT round(extract(epoch FROM locked_until - now()) / 60)::int AS mins FROM staff.staff_users WHERE id = $1', [s.id]);
    expect(u[0]!.mins).toBe(15);
    // doubling, capped at 1 h
    for (const want of [30, 60, 60]) {
      await t.db.query(`UPDATE staff.staff_users SET locked_until = now() - interval '1 second' WHERE id = $1`, [s.id]);
      await lockStaff(s);
      const w = await t.db.query<{ mins: number }>('SELECT round(extract(epoch FROM locked_until - now()) / 60)::int AS mins FROM staff.staff_users WHERE id = $1', [s.id]);
      expect(w[0]!.mins).toBe(want);
    }
  });

  it('an anonymous lock leaves an open session usable (reads and writes)', async () => {
    const s = await newStaff(t, 'ouvert', 'admin', { temporary: false });
    keep(s.password);
    const c = await kept(s);
    await grantPin(t, s, c);
    await lockStaff(s);
    expect((await loginCall(A.app, s.email, s.password)).status).toBe(401);
    expect((await call(A.app, 'GET', '/admin/v1/session', { cookie: c })).status).toBe(200);
    const victim = await newStaff(t, 'cible', 'lecture', { temporary: false });
    const w = await call(A.app, 'POST', `/admin/v1/staff/${victim.id}/disable`, { cookie: c, body: { clientEventId: randomUUID(), reason: 'fin de mission du collaborateur' } });
    expect(w.status).toBe(200);
  });

  it('T12: a new login ends the previous session', async () => {
    const c1 = await kept(lecteur);
    const c2 = await kept(lecteur);
    expect((await call(A.app, 'GET', '/admin/v1/session', { cookie: c1 })).body).toEqual({ code: 'no_session' });
    expect((await call(A.app, 'GET', '/admin/v1/session', { cookie: c2 })).status).toBe(200);
  });

  it('logout ends the session and clears the cookie; idle 12 h -> no_session; 7 days -> no_session', async () => {
    const c = await kept(lecteur);
    const out = await call(A.app, 'POST', '/admin/v1/logout', { cookie: c });
    expect(out.status).toBe(200);
    expect(String(out.headers['set-cookie'])).toMatch(/^__Host-mo_adm=; Max-Age=0; Path=\/; Expires=[^;]+; HttpOnly; Secure; SameSite=Strict$/);
    expect((await call(A.app, 'GET', '/admin/v1/session', { cookie: c })).status).toBe(401);
    const live = `UPDATE staff.sessions SET %s WHERE revoked_at IS NULL AND staff_id = $1`;
    const c2 = await kept(lecteur);
    await t.db.query(live.replace('%s', `last_seen_at = now() - interval '11 hours 59 minutes'`), [lecteur.id]);
    expect((await call(A.app, 'GET', '/admin/v1/session', { cookie: c2 })).status).toBe(200);
    await t.db.query(live.replace('%s', `last_seen_at = now() - interval '12 hours 1 second'`), [lecteur.id]);
    expect((await call(A.app, 'GET', '/admin/v1/session', { cookie: c2 })).body).toEqual({ code: 'no_session' });
    const c3 = await kept(lecteur);
    await t.db.query(live.replace('%s', `expires_at = now() - interval '1 second'`), [lecteur.id]);
    expect((await call(A.app, 'GET', '/admin/v1/session', { cookie: c3 })).body).toEqual({ code: 'no_session' });
    expect((await call(A.app, 'GET', '/admin/v1/session')).body).toEqual({ code: 'no_session' });
  });

  it('a malformed body -> 400 invalid_input; there is no step-up route any more', async () => {
    for (const body of [{ email: 'sans-arobase', password: 'x' }, { email: admin.email }, { email: admin.email, password: 'x', code: '123456' }, { login: 'ali', password: 'x' }]) {
      expect((await call(A.app, 'POST', '/admin/v1/login', { body })).body).toEqual({ code: 'invalid_input' });
    }
    expect((await call(A.app, 'POST', '/admin/v1/step-up', { body: { code: '123456' } })).status).toBe(404);
  });
});

describe('rate limits: per IP and per e-mail', () => {
  it('per IP: the (n+1)th login try in a minute -> 429 rate_limited', async () => {
    const B = await adminApp(pool, { loginIpMax: 3 });
    try {
      for (let i = 0; i < 3; i++) expect((await loginCall(B.app, `x${i}@mosaid.test`, 'mauvais-mot', { remoteAddress: '10.7.0.1' })).status).toBe(401);
      expect(await loginCall(B.app, 'x9@mosaid.test', 'mauvais-mot', { remoteAddress: '10.7.0.1' })).toMatchObject({ status: 429, body: { code: 'rate_limited' } });
      expect((await loginCall(B.app, 'x9@mosaid.test', 'mauvais-mot', { remoteAddress: '10.7.0.2' })).status).toBe(401);
    } finally {
      await B.app.close();
    }
  });

  it('per e-mail, whatever the IP (and whatever the case): 429; another e-mail still answers', async () => {
    const B = await adminApp(pool, { loginEmailMax: 3 });
    try {
      const target = await newStaff(t, 'visee', 'admin', { temporary: false });
      keep(target.password);
      for (let i = 0; i < 3; i++) expect((await loginCall(B.app, i === 1 ? target.email.toUpperCase() : target.email, 'mauvais-mot', { remoteAddress: `10.8.0.${i + 1}` })).status).toBe(401);
      const before = B.hasher.verifies + B.hasher.dummies;
      expect(await loginCall(B.app, target.email, target.password, { remoteAddress: '10.8.0.9' })).toMatchObject({ status: 429, body: { code: 'rate_limited' } });
      expect(B.hasher.verifies + B.hasher.dummies).toBe(before); // refused before any database call or hash
      expect((await loginCall(B.app, 'autre@mosaid.test', 'mauvais-mot', { remoteAddress: '10.8.0.9' })).status).toBe(401);
    } finally {
      await B.app.close();
    }
  });
});

describe('T13: forced change after a temporary password; 12-128 characters (NFKC)', () => {
  let c = '';
  let current = '';

  it('login says so; nothing else answers until it is done', async () => {
    const r = await loginCall(A.app, fresh.email, fresh.password);
    expect(r.body).toEqual({ mustChangePassword: true, expiresInSeconds: 604800 });
    c = await kept(fresh, sessionCookie(r)!);
    current = fresh.password;
    expect((await call(A.app, 'GET', '/admin/v1/session', { cookie: c })).body).toMatchObject({ mustChangePassword: true });
    for (const url of ['/admin/v1/staff', '/admin/v1/audit', '/admin/v1/companies', '/admin/v1/health']) {
      expect(await call(A.app, 'GET', url, { cookie: c })).toMatchObject({ status: 403, body: { code: 'password_change_required' } });
    }
  });

  it('length after NFKC: 11 / 129 -> invalid_input, the same as the current one -> invalid_input; nothing counted', async () => {
    for (const next of ['a'.repeat(11), 'b'.repeat(129), current]) {
      expect((await call(A.app, 'POST', '/admin/v1/password', { cookie: c, body: { current, next } })).body).toEqual({ code: 'invalid_input' });
    }
    const tries = await t.db.query<{ n: number }>('SELECT pw_tries AS n FROM staff.sessions WHERE revoked_at IS NULL AND staff_id = $1', [fresh.id]);
    expect(tries[0]!.n).toBe(0);
  });

  it('wrong current password -> bad_credentials; 12 characters exactly -> changed; the dashboard answers', async () => {
    expect((await call(A.app, 'POST', '/admin/v1/password', { cookie: c, body: { current: 'pas-le-bon-mot-de-passe', next: 'x'.repeat(12) } })).body).toEqual({ code: 'bad_credentials' });
    const twelve = keep('douze-car-ok');
    expect(twelve).toHaveLength(12);
    expect(await call(A.app, 'POST', '/admin/v1/password', { cookie: c, body: { current, next: twelve } })).toMatchObject({ status: 200, body: { ok: true } });
    current = twelve;
    expect((await call(A.app, 'GET', '/admin/v1/staff', { cookie: c })).status).toBe(200);
  });

  it('128 characters exactly -> changed; the old password no longer logs in', async () => {
    const long = keep('L'.repeat(120) + '-2026-ok');
    expect(long).toHaveLength(128);
    expect((await call(A.app, 'POST', '/admin/v1/password', { cookie: c, body: { current, next: long } })).status).toBe(200);
    expect((await loginCall(A.app, fresh.email, current)).status).toBe(401);
    c = await kept(fresh, await login(A.app, t, fresh, long));
    current = long;
  });

  it('NFKC: a password typed in full-width letters is the same password', async () => {
    const wide = keep('ｍｏｔ－ｄｅ－ｐａｓｓｅ－２０２６');
    expect((await call(A.app, 'POST', '/admin/v1/password', { cookie: c, body: { current, next: wide } })).status).toBe(200);
    c = await kept(fresh, await login(A.app, t, fresh, keep('mot-de-passe-2026')));
    current = 'mot-de-passe-2026';
    const row = await t.db.query<{ pw_hash: string }>('SELECT pw_hash FROM staff.staff_users WHERE id = $1', [fresh.id]);
    expect(row[0]!.pw_hash).toMatch(/^scrypt\$/);
  });

  it('5 wrong current passwords lock the account and end the session', async () => {
    for (let i = 0; i < 5; i++) {
      expect((await call(A.app, 'POST', '/admin/v1/password', { cookie: c, body: { current: 'faux-mot-de-passe', next: 'nouveau-mot-de-passe' } })).body).toEqual({ code: 'bad_credentials' });
    }
    expect((await call(A.app, 'GET', '/admin/v1/session', { cookie: c })).body).toEqual({ code: 'no_session' });
    expect((await loginCall(A.app, fresh.email, current)).status).toBe(401);
  });
});

describe('role, reason, journal through HTTP (T4)', () => {
  let c = '';
  let target: Staff;
  beforeAll(async () => {
    c = await kept(admin);
    await grantPin(t, admin, c);
    target = await newStaff(t, 'partant', 'lecture', { temporary: false });
  });
  const disable = (id: string, ev: string, reason = 'fin de mission du collaborateur', cookie = c) =>
    call(A.app, 'POST', `/admin/v1/staff/${id}/disable`, { cookie, body: { clientEventId: ev, reason } });

  it('admin + reason: done at once (no step-up); replay gives the same answer; other content -> invalid_event', async () => {
    const ev = randomUUID();
    const r = await disable(target.id, ev);
    expect(r).toMatchObject({ status: 200, body: { data: { staffId: target.id, active: false } } });
    expect((await disable(target.id, ev)).body).toEqual(r.body);
    expect(await disable(target.id, ev, 'une autre raison bien longue')).toMatchObject({ status: 400, body: { code: 'invalid_event' } });
    const n = await t.db.query<{ n: number }>('SELECT count(*)::int AS n FROM staff.audit_log WHERE client_event_id = $1', [ev]);
    expect(n[0]!.n).toBe(1);
  });

  it('disabling a staff account without a fresh PIN -> 403 pin_required, nothing is done', async () => {
    const s = await newStaff(t, 'sanspin', 'admin', { temporary: false });
    keep(s.password);
    const sc = await kept(s);
    await grantPin(t, s, sc);
    await markPinTyped(t, s, sc, 120); // typed two hours ago: expired
    const victim = await newStaff(t, 'epargne', 'lecture', { temporary: false });
    const r = await call(A.app, 'POST', `/admin/v1/staff/${victim.id}/disable`, { cookie: sc, body: { clientEventId: randomUUID(), reason: 'fin de mission du collaborateur' } });
    expect(r).toMatchObject({ status: 403, body: { code: 'pin_required' } });
    const still = await t.db.query<{ active: boolean }>('SELECT active FROM staff.staff_users WHERE id = $1', [victim.id]);
    expect(still[0]!.active).toBe(true);
  });

  it('reason < 10 characters or no clientEventId -> 400 invalid_input', async () => {
    expect((await disable(target.id, randomUUID(), 'court')).body).toEqual({ code: 'invalid_input' });
    expect((await call(A.app, 'POST', `/admin/v1/staff/${target.id}/disable`, { cookie: c, body: { reason: 'une raison assez longue' } })).body).toEqual({ code: 'invalid_input' });
  });

  it('role lecture -> 403 forbidden_role on an admin write, recorded as refused; it can read the journal and the staff list', async () => {
    const lc = await kept(lecteur);
    const r = await disable(admin.id, randomUUID(), 'tentative non autorisée', lc);
    expect(r).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    const ev = await t.db.query(`SELECT 1 FROM staff.auth_events WHERE staff_id = $1 AND kind = 'refused' AND detail = 'forbidden_role'`, [lecteur.id]);
    expect(ev).toHaveLength(1);
    const audit = await call(A.app, 'GET', '/admin/v1/audit?action=staff.disable', { cookie: lc });
    expect(audit.status).toBe(200);
    expect((audit.body.rows as { action: string; reason: string; staffEmail: string }[]).find((x) => x.reason === 'fin de mission du collaborateur')).toMatchObject({
      action: 'staff.disable',
      staffEmail: 'ali@mosaid.test',
    });
    const list = await call(A.app, 'GET', '/admin/v1/staff', { cookie: lc });
    expect(list.status).toBe(200);
    expect(list.raw).not.toMatch(/scrypt/);
    expect((list.body.rows as { email: string; active: boolean }[]).find((x) => x.email === 'partant@mosaid.test')?.active).toBe(false);
  });

  it('audit query: bad values -> invalid_input', async () => {
    expect((await call(A.app, 'GET', '/admin/v1/audit?page=0', { cookie: c })).body).toEqual({ code: 'invalid_input' });
    expect((await call(A.app, 'GET', '/admin/v1/audit?staffId=nope', { cookie: c })).body).toEqual({ code: 'invalid_input' });
    expect((await call(A.app, 'GET', '/admin/v1/audit?evil=1', { cookie: c })).body).toEqual({ code: 'invalid_input' });
  });
});

describe('staff CLI', () => {
  it('parses create / reset / disable / enable with --email; refuses anything else', () => {
    expect(parseStaffArgs(['create', '--email', ' Ali@Mosaid.MA ', '--name', 'Ali M', '--role', 'admin'])).toEqual({ cmd: 'create', email: 'ali@mosaid.ma', name: 'Ali M', role: 'admin' });
    expect(parseStaffArgs(['reset', '--email', 'ali@mosaid.ma'])).toEqual({ cmd: 'reset', email: 'ali@mosaid.ma' });
    expect(parseStaffArgs(['disable', '--email', 'ali@mosaid.ma', '--reason', 'départ de la société'])).toEqual({ cmd: 'disable', email: 'ali@mosaid.ma', reason: 'départ de la société' });
    expect(parseStaffArgs(['enable', '--email', 'ali@mosaid.ma', '--reason', 'retour dans la société'])).toEqual({ cmd: 'enable', email: 'ali@mosaid.ma', reason: 'retour dans la société' });
    for (const bad of [
      ['create', '--email', 'ali@mosaid.ma', '--name', 'A', '--role', 'root'],
      ['create', '--email', 'ali', '--name', 'A', '--role', 'admin'],
      ['create', '--login', 'ali', '--name', 'A', '--role', 'admin'],
      ['create', '--email', 'ali@mosaid.ma', '--role', 'admin'],
      ['disable', '--email', 'ali@mosaid.ma', '--reason', 'court'],
      ['enable', '--email', 'ali@mosaid.ma'],
      ['drop', '--email', 'ali@mosaid.ma'],
      [],
    ]) {
      expect(() => parseStaffArgs(bad)).toThrow('invalid_input');
    }
  });

  it('create: prints the temporary password once; the database holds only its hash', async () => {
    const s = await createStaff(t.db, testHasher(), { email: 'cli1@mosaid.test', name: 'Cli Un', role: 'exploitation' });
    keep(s.temporaryPassword);
    expect(s.temporaryPassword.length).toBeGreaterThanOrEqual(12);
    expect(secretSheet(s)).toContain(s.temporaryPassword);
    const row = await t.db.query<Record<string, unknown>>('SELECT * FROM staff.staff_users WHERE email = $1', ['cli1@mosaid.test']);
    expect(JSON.stringify(row)).not.toContain(s.temporaryPassword);
    expect(row[0]).toMatchObject({ role: 'exploitation', pw_temporary: true });
  });

  it('reset: the new temporary password works, the old one no more; disable / reset keep it shut; enable opens it', async () => {
    const s = await newStaff(t, 'cli2', 'lecture');
    keep(s.password);
    const r = await resetStaff(t.db, testHasher(), staffEmail('cli2'));
    keep(r.temporaryPassword);
    expect((await loginCall(A.app, s.email, s.password)).status).toBe(401);
    await kept(s, await login(A.app, t, s, r.temporaryPassword));
    await disableStaff(t.db, s.email, 'fin du test de la commande');
    expect((await loginCall(A.app, s.email, r.temporaryPassword)).status).toBe(401);
    const r3 = await resetStaff(t.db, testHasher(), s.email);
    keep(r3.temporaryPassword);
    expect((await loginCall(A.app, s.email, r3.temporaryPassword)).status).toBe(401);
    await enableStaff(t.db, s.email, 'retour après la réinitialisation');
    await kept(s, await login(A.app, t, s, r3.temporaryPassword));
  });
});

describe('T15: no password, token or hash in any log line or in the journal', () => {
  it('the captured trace log holds none of them', async () => {
    expect(A.logs.length).toBeGreaterThan(20);
    const all = A.logs.join('\n');
    expect(all).toContain('/admin/v1/login'); // the log is really capturing requests
    const hashes = await t.db.query<{ pw_hash: string }>('SELECT pw_hash FROM staff.staff_users');
    const leaks = [...secrets, ...hashes.map((r) => r.pw_hash.slice(-64))].filter((s) => s.length >= 8 && all.includes(s));
    expect(leaks).toEqual([]);
    expect(all).not.toMatch(/__Host-mo_adm=[A-Za-z0-9_-]{43}/);
  });

  it('the journal, the auth events and the replay table hold none of them', async () => {
    const dump = JSON.stringify(
      await t.db.query(`SELECT (SELECT json_agg(a) FROM staff.audit_log a) AS audit, (SELECT json_agg(e) FROM staff.auth_events e) AS events, (SELECT json_agg(x) FROM staff.admin_events x) AS replay`),
    );
    expect(dump.length).toBeGreaterThan(1000);
    const hashes = await t.db.query<{ pw_hash: string }>('SELECT pw_hash FROM staff.staff_users');
    expect([...secrets, ...hashes.map((r) => r.pw_hash)].filter((s) => s.length >= 8 && dump.includes(s))).toEqual([]);
  });
});
