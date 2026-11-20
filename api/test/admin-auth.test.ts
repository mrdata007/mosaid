// Admin program: staff login, session, step-up, password, journal, staff CLI (plan T4–T6, T10–T13, T15).
// Real database (PGlite, migrated), real admin server through inject(), staff made by the CLI functions.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { parseStaffArgs, resetStaff, disableStaff, enableStaff, secretsSheet, createStaff } from '../src/cli/staff.js';
import { makeStaffHasher } from '../src/admin/secrets.js';
import type { DbPool } from '../src/db.js';
import { poolFor } from './helpers.js';
import {
  adminApp,
  call,
  clearStep,
  codeOf,
  login,
  newStaff,
  sessionCookie,
  STAFF_PEPPER,
  stepUp,
  TOTP_KEY,
  wrongCode,
  type AdminApp,
  type Staff,
} from './admin-helpers.js';

let t: TestDb;
let pool: DbPool;
let A: AdminApp;
let admin: Staff;
let lecteur: Staff;
let fresh: Staff;

/** Every secret-ish string seen in this file; none may appear in a log line (T15). */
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
  for (const s of [admin, lecteur, fresh]) {
    keep(s.passphrase);
    keep(s.secretB32);
  }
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

describe('login (T10, T11, T6)', () => {
  it('T10: the session cookie is __Host-mo_adm, HttpOnly, Secure, SameSite=Strict, Path=/, no Domain, 8 h; never in the body', async () => {
    await clearStep(t, admin.login);
    const r = await call(A.app, 'POST', '/admin/v1/login', { body: { login: admin.login, password: admin.passphrase, code: keep(codeOf(admin)) } });
    expect(r.status).toBe(200);
    expect(r.body).toEqual({ mustChangePassword: false, expiresInSeconds: 8 * 3600 });
    const sc = String(r.headers['set-cookie']);
    expect(sc).toMatch(/^__Host-mo_adm=[A-Za-z0-9_-]{43}; Max-Age=28800; Path=\/; HttpOnly; Secure; SameSite=Strict$/);
    expect(sc).not.toMatch(/domain/i);
    const token = sessionCookie(r)!.split('=')[1]!;
    keep(token);
    expect(r.raw).not.toContain(token);
    const s = await call(A.app, 'GET', '/admin/v1/session', { cookie: sessionCookie(r)! });
    expect(s.status).toBe(200);
    expect(s.body).toMatchObject({ login: 'ali', role: 'admin', mustChangePassword: false, stepUpFresh: true });
    expect(s.raw).not.toContain(token);
  });

  it('T11: wrong login / wrong passphrase / wrong code -> identical answers, each with exactly one scrypt run', async () => {
    const tries = [
      { login: 'personne', password: admin.passphrase, code: codeOf(admin) },
      { login: admin.login, password: 'not-the-passphrase-0000', code: codeOf(admin) },
      { login: admin.login, password: admin.passphrase, code: wrongCode(admin) },
    ];
    const answers: unknown[] = [];
    for (const b of tries) {
      await clearStep(t, admin.login);
      const before = A.hasher.verifies + A.hasher.dummies;
      const r = await call(A.app, 'POST', '/admin/v1/login', { body: b });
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

  it('T6: unknown login costs the same hash work (dummy), and the same code works once', async () => {
    const d = A.hasher.dummies;
    expect((await call(A.app, 'POST', '/admin/v1/login', { body: { login: 'inconnu', password: 'x', code: '000000' } })).status).toBe(401);
    expect(A.hasher.dummies).toBe(d + 1);
    await clearStep(t, lecteur.login);
    const code = codeOf(lecteur);
    const first = await call(A.app, 'POST', '/admin/v1/login', { body: { login: lecteur.login, password: lecteur.passphrase, code } });
    expect(first.status).toBe(200);
    keep(sessionCookie(first)!.split('=')[1]!);
    const again = await call(A.app, 'POST', '/admin/v1/login', { body: { login: lecteur.login, password: lecteur.passphrase, code } });
    expect(again).toMatchObject({ status: 401, body: { code: 'bad_credentials' } });
  });

  it('T6: 5 failures lock; the right answers then fail too (no comparison: dummy work)', async () => {
    const s = await newStaff(t, 'bloque', 'lecture', { temporary: false });
    keep(s.passphrase);
    for (let i = 0; i < 5; i++) {
      expect((await call(A.app, 'POST', '/admin/v1/login', { body: { login: s.login, password: 'mauvaise-phrase-0000', code: codeOf(s) } })).status).toBe(401);
    }
    await clearStep(t, s.login);
    const v = A.hasher.verifies;
    const d = A.hasher.dummies;
    const r = await call(A.app, 'POST', '/admin/v1/login', { body: { login: s.login, password: s.passphrase, code: codeOf(s) } });
    expect(r).toMatchObject({ status: 401, body: { code: 'bad_credentials' } });
    expect([A.hasher.verifies - v, A.hasher.dummies - d]).toEqual([0, 1]);
  });

  it('T12: a new login ends the previous session', async () => {
    const c1 = await kept(lecteur);
    const c2 = await kept(lecteur);
    expect((await call(A.app, 'GET', '/admin/v1/session', { cookie: c1 })).body).toEqual({ code: 'no_session' });
    expect((await call(A.app, 'GET', '/admin/v1/session', { cookie: c2 })).status).toBe(200);
  });

  it('logout ends the session and clears the cookie; idle 30 min -> no_session', async () => {
    const c = await kept(lecteur);
    const out = await call(A.app, 'POST', '/admin/v1/logout', { cookie: c });
    expect(out.status).toBe(200);
    expect(String(out.headers['set-cookie'])).toMatch(/^__Host-mo_adm=; Max-Age=0; Path=\/; Expires=[^;]+; HttpOnly; Secure; SameSite=Strict$/);
    expect((await call(A.app, 'GET', '/admin/v1/session', { cookie: c })).status).toBe(401);
    const c2 = await kept(lecteur);
    await t.db.query(`UPDATE staff.sessions SET last_seen_at = now() - interval '31 minutes' WHERE revoked_at IS NULL AND staff_id = $1`, [lecteur.id]);
    expect((await call(A.app, 'GET', '/admin/v1/session', { cookie: c2 })).body).toEqual({ code: 'no_session' });
    expect((await call(A.app, 'GET', '/admin/v1/session')).body).toEqual({ code: 'no_session' });
  });

  it('a malformed body -> 400 invalid_input (no try counted)', async () => {
    expect((await call(A.app, 'POST', '/admin/v1/login', { body: { login: admin.login, password: 'x', code: '12345' } })).body).toEqual({ code: 'invalid_input' });
    expect((await call(A.app, 'POST', '/admin/v1/login', { body: { login: admin.login, password: 'x', code: '123456', extra: 1 } })).body).toEqual({ code: 'invalid_input' });
  });
});

describe('T13: first login forces a new passphrase', () => {
  let c = '';
  const next = keep('une-phrase-tres-longue-2026');

  it('login says so; nothing else answers until it is done', async () => {
    await clearStep(t, fresh.login);
    const r = await call(A.app, 'POST', '/admin/v1/login', { body: { login: fresh.login, password: fresh.passphrase, code: keep(codeOf(fresh)) } });
    expect(r.body).toEqual({ mustChangePassword: true, expiresInSeconds: 28800 });
    c = await kept(fresh, sessionCookie(r)!);
    expect((await call(A.app, 'GET', '/admin/v1/session', { cookie: c })).body).toMatchObject({ mustChangePassword: true });
    expect(await call(A.app, 'GET', '/admin/v1/staff', { cookie: c })).toMatchObject({ status: 403, body: { code: 'password_change_required' } });
    expect(await call(A.app, 'GET', '/admin/v1/audit', { cookie: c })).toMatchObject({ status: 403, body: { code: 'password_change_required' } });
  });

  it('wrong current passphrase or wrong code -> bad_credentials; too short / same -> invalid_input', async () => {
    await clearStep(t, fresh.login);
    expect((await call(A.app, 'POST', '/admin/v1/password', { cookie: c, body: { current: 'pas-la-bonne-phrase', next, code: codeOf(fresh) } })).body).toEqual({ code: 'bad_credentials' });
    await clearStep(t, fresh.login);
    expect((await call(A.app, 'POST', '/admin/v1/password', { cookie: c, body: { current: fresh.passphrase, next, code: wrongCode(fresh) } })).body).toEqual({ code: 'bad_credentials' });
    expect((await call(A.app, 'POST', '/admin/v1/password', { cookie: c, body: { current: fresh.passphrase, next: 'court', code: codeOf(fresh) } })).body).toEqual({ code: 'invalid_input' });
    expect((await call(A.app, 'POST', '/admin/v1/password', { cookie: c, body: { current: fresh.passphrase, next: fresh.passphrase, code: codeOf(fresh) } })).body).toEqual({ code: 'invalid_input' });
  });

  it('right current + code -> changed; the dashboard answers; the new passphrase logs in, the old one no more', async () => {
    await clearStep(t, fresh.login);
    const r = await call(A.app, 'POST', '/admin/v1/password', { cookie: c, body: { current: fresh.passphrase, next, code: keep(codeOf(fresh)) } });
    expect(r).toMatchObject({ status: 200, body: { ok: true } });
    expect((await call(A.app, 'GET', '/admin/v1/staff', { cookie: c })).status).toBe(200);
    await kept(fresh, await login(A.app, t, fresh, next));
    await clearStep(t, fresh.login);
    expect((await call(A.app, 'POST', '/admin/v1/login', { body: { login: fresh.login, password: fresh.passphrase, code: codeOf(fresh) } })).status).toBe(401);
    const row = await t.db.query<{ pw_hash: string }>('SELECT pw_hash FROM staff.staff_users WHERE login = $1', [fresh.login]);
    expect(row[0]!.pw_hash).toMatch(/^scrypt\$/);
    expect(row[0]!.pw_hash).not.toContain(next);
  });
});

describe('step-up, role, journal through HTTP (T4, T5)', () => {
  let c = '';
  let target: Staff;
  beforeAll(async () => {
    c = await kept(admin);
    target = await newStaff(t, 'partant', 'lecture', { temporary: false });
  });
  const disable = (id: string, ev: string, reason = 'fin de mission du collaborateur') =>
    call(A.app, 'POST', `/admin/v1/staff/${id}/disable`, { cookie: c, body: { clientEventId: ev, reason } });

  it('T5: a high write without a single step-up -> 403 step_up_required, recorded as refused', async () => {
    const before = await t.db.query<{ n: number }>(`SELECT count(*)::int AS n FROM staff.auth_events WHERE staff_id = $1 AND kind = 'refused'`, [admin.id]);
    expect(await disable(target.id, randomUUID())).toMatchObject({ status: 403, body: { code: 'step_up_required' } });
    expect((await stepUp(A.app, t, admin, c, false)).status).toBe(200);
    expect(await disable(target.id, randomUUID())).toMatchObject({ status: 403, body: { code: 'step_up_required' } });
    const after = await t.db.query<{ n: number; detail: string }>(`SELECT count(*)::int AS n FROM staff.auth_events WHERE staff_id = $1 AND kind = 'refused' AND detail = 'step_up_required'`, [admin.id]);
    expect(after[0]!.n).toBe(before[0]!.n + 2);
  });

  it('wrong step-up code -> 401 bad_credentials, nothing opened', async () => {
    await clearStep(t, admin.login);
    expect(await call(A.app, 'POST', '/admin/v1/step-up', { cookie: c, body: { code: wrongCode(admin), single: true } })).toMatchObject({ status: 401, body: { code: 'bad_credentials' } });
    expect(await disable(target.id, randomUUID())).toMatchObject({ status: 403, body: { code: 'step_up_required' } });
  });

  it('T5: a single step-up opens one high write and is used up by it; replay gives the same answer', async () => {
    const ev = randomUUID();
    const other = await newStaff(t, 'autre', 'lecture', { temporary: false });
    expect((await stepUp(A.app, t, admin, c, true)).status).toBe(200);
    const r = await disable(target.id, ev);
    expect(r).toMatchObject({ status: 200, body: { data: { staffId: target.id, active: false } } });
    expect(await disable(other.id, randomUUID())).toMatchObject({ status: 403, body: { code: 'step_up_required' } });
    expect((await stepUp(A.app, t, admin, c, true)).status).toBe(200);
    expect((await disable(target.id, ev)).body).toEqual(r.body);
    expect((await stepUp(A.app, t, admin, c, true)).status).toBe(200);
    // a refused write rolls back, so it does not use the step-up up
    expect(await disable(target.id, ev, 'une autre raison bien longue')).toMatchObject({ status: 400, body: { code: 'invalid_event' } });
    expect((await disable(other.id, randomUUID())).status).toBe(200);
    const n = await t.db.query<{ n: number }>('SELECT count(*)::int AS n FROM staff.audit_log WHERE client_event_id = $1', [ev]);
    expect(n[0]!.n).toBe(1);
  });

  it('reason < 10 characters or no clientEventId -> 400 invalid_input (before any database call)', async () => {
    expect((await disable(target.id, randomUUID(), 'court')).body).toEqual({ code: 'invalid_input' });
    expect((await call(A.app, 'POST', `/admin/v1/staff/${target.id}/disable`, { cookie: c, body: { reason: 'une raison assez longue' } })).body).toEqual({ code: 'invalid_input' });
  });

  it('T4: role lecture -> 403 forbidden_role on an admin write, recorded as refused; it can read the journal and the staff list', async () => {
    const lc = await kept(lecteur);
    expect((await stepUp(A.app, t, lecteur, lc, true)).status).toBe(200);
    const r = await call(A.app, 'POST', `/admin/v1/staff/${admin.id}/disable`, { cookie: lc, body: { clientEventId: randomUUID(), reason: 'tentative non autorisée' } });
    expect(r).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    const ev = await t.db.query(`SELECT 1 FROM staff.auth_events WHERE staff_id = $1 AND kind = 'refused' AND detail = 'forbidden_role'`, [lecteur.id]);
    expect(ev).toHaveLength(1);
    const audit = await call(A.app, 'GET', '/admin/v1/audit?action=staff.disable', { cookie: lc });
    expect(audit.status).toBe(200);
    expect((audit.body.rows as { action: string; reason: string; staffLogin: string }[])[0]).toMatchObject({ action: 'staff.disable', reason: 'fin de mission du collaborateur', staffLogin: 'ali' });
    const list = await call(A.app, 'GET', '/admin/v1/staff', { cookie: lc });
    expect(list.status).toBe(200);
    expect(list.raw).not.toMatch(/scrypt|v1\./);
    expect((list.body.rows as { login: string; active: boolean }[]).find((x) => x.login === 'partant')?.active).toBe(false);
  });

  it('audit query: bad values -> invalid_input', async () => {
    expect((await call(A.app, 'GET', '/admin/v1/audit?page=0', { cookie: c })).body).toEqual({ code: 'invalid_input' });
    expect((await call(A.app, 'GET', '/admin/v1/audit?staffId=nope', { cookie: c })).body).toEqual({ code: 'invalid_input' });
    expect((await call(A.app, 'GET', '/admin/v1/audit?evil=1', { cookie: c })).body).toEqual({ code: 'invalid_input' });
  });
});

describe('staff CLI (A1)', () => {
  it('parses create / reset / disable; refuses anything else', () => {
    expect(parseStaffArgs(['create', '--login', 'Ali', '--name', 'Ali M', '--role', 'admin'])).toEqual({ cmd: 'create', login: 'ali', name: 'Ali M', role: 'admin' });
    expect(parseStaffArgs(['reset', '--login', 'ali'])).toEqual({ cmd: 'reset', login: 'ali' });
    expect(parseStaffArgs(['disable', '--login', 'ali', '--reason', 'départ de la société'])).toEqual({ cmd: 'disable', login: 'ali', reason: 'départ de la société' });
    expect(parseStaffArgs(['enable', '--login', 'ali', '--reason', 'retour dans la société'])).toEqual({ cmd: 'enable', login: 'ali', reason: 'retour dans la société' });
    for (const bad of [
      ['create', '--login', 'ali', '--name', 'A', '--role', 'root'],
      ['create', '--login', 'a', '--name', 'A', '--role', 'admin'],
      ['create', '--login', 'ali', '--role', 'admin'],
      ['disable', '--login', 'ali', '--reason', 'court'],
      ['enable', '--login', 'ali'],
      ['drop', '--login', 'ali'],
      [],
    ]) {
      expect(() => parseStaffArgs(bad)).toThrow('invalid_input');
    }
  });

  it('create: prints the two secrets once; the database holds neither in clear', async () => {
    const deps = { hasher: makeStaffHasher(STAFF_PEPPER, { cost: 1024 }), totpKey: TOTP_KEY };
    const s = await createStaff(t.db, deps, { login: 'cli1', name: 'Cli Un', role: 'exploitation' });
    keep(s.passphrase);
    keep(s.totpSecret);
    const sheet = secretsSheet(s);
    expect(sheet).toContain(s.passphrase);
    expect(sheet.replace(/ /g, '')).toContain(s.totpSecret);
    const row = await t.db.query<Record<string, unknown>>('SELECT * FROM staff.staff_users WHERE login = $1', ['cli1']);
    const dump = JSON.stringify(row);
    expect(dump).not.toContain(s.passphrase);
    expect(dump).not.toContain(s.totpSecret);
    expect(row[0]).toMatchObject({ role: 'exploitation', pw_temporary: true });
  });

  it('reset: new secrets work, old ones no more; disable: no login', async () => {
    const deps = { hasher: makeStaffHasher(STAFF_PEPPER, { cost: 1024 }), totpKey: TOTP_KEY };
    const s = await newStaff(t, 'cli2', 'lecture');
    keep(s.passphrase);
    const r = await resetStaff(t.db, deps, 'cli2');
    keep(r.passphrase);
    keep(r.totpSecret);
    const { base32Decode } = await import('../src/admin/totp.js');
    const s2: Staff = { id: r.id, login: 'cli2', passphrase: r.passphrase, secret: base32Decode(r.totpSecret), secretB32: r.totpSecret };
    await clearStep(t, 'cli2');
    expect((await call(A.app, 'POST', '/admin/v1/login', { body: { login: 'cli2', password: s.passphrase, code: codeOf(s) } })).status).toBe(401);
    await kept(s2, await login(A.app, t, s2));
    await disableStaff(t.db, 'cli2', 'fin du test de la commande');
    await clearStep(t, 'cli2');
    expect((await call(A.app, 'POST', '/admin/v1/login', { body: { login: 'cli2', password: s2.passphrase, code: codeOf(s2) } })).status).toBe(401);
    // F7: a reset keeps it disabled; only enable opens it again
    const r3 = await resetStaff(t.db, deps, 'cli2');
    keep(r3.passphrase);
    keep(r3.totpSecret);
    const s3: Staff = { id: r3.id, login: 'cli2', passphrase: r3.passphrase, secret: base32Decode(r3.totpSecret), secretB32: r3.totpSecret };
    await clearStep(t, 'cli2');
    expect((await call(A.app, 'POST', '/admin/v1/login', { body: { login: 'cli2', password: s3.passphrase, code: codeOf(s3) } })).status).toBe(401);
    await enableStaff(t.db, 'cli2', 'retour après la réinitialisation');
    await kept(s3, await login(A.app, t, s3));
  });
});

describe('T15: no secret in any log line', () => {
  it('the captured trace log holds no passphrase, code, token or TOTP secret, and no encrypted secret either', async () => {
    expect(A.logs.length).toBeGreaterThan(20);
    const all = A.logs.join('\n');
    expect(all).toContain('/admin/v1/login'); // the log is really capturing requests
    const enc = await t.db.query<{ totp_enc: string; pw_hash: string }>('SELECT totp_enc, pw_hash FROM staff.staff_users');
    // A 6-digit code is looked for as a whole number (log lines hold timestamps full of digits).
    const found = (s: string) => (/^[0-9]{6}$/.test(s) ? new RegExp(`(?<![0-9])${s}(?![0-9])`).test(all) : all.includes(s));
    const leaks = [...secrets, ...enc.flatMap((r) => [r.totp_enc, r.pw_hash.slice(-64)])].filter((s) => s.length >= 6 && found(s));
    expect(leaks).toEqual([]);
    expect(all).not.toMatch(/__Host-mo_adm=[A-Za-z0-9_-]{43}/);
  });
});
