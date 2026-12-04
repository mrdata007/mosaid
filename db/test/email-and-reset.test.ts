// 0194 S4 at the database (T14): every person's own e-mail (app.set_my_email, the code check opened to
// everyone, "a confirmed claim beats an unconfirmed one"), change password counted on the password
// counters, password reset by a CONFIRMED e-mail only (same shape and SHARED limits as owner recovery,
// 0156), and the STOP 2 constraint: no S4 path ever gives a sleeping owner seat an e-mail. Hashes are
// placeholders in the API's format; no password ever reaches the database. Invented test data only.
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
const pwHash = () => `argon2id$19456$2$1$${randomBytes(16).toString('hex')}$${randomBytes(32).toString('hex')}`;
let phoneSeq = 71_000_000;
const newPhone = () => `+2126${String(phoneSeq++).padStart(8, '0')}`;
let mailSeq = 0;
const newMail = (p = 'p') => `${p}.${mailSeq++}@example.test`;
const sql = <T = Record<string, unknown>>(text: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(text, params));
const auth = <T = Record<string, unknown>>(text: string, params: unknown[] = []) =>
  t.asAdmin(async (q) => {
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

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier Courriel');
  B = await seedCompany(t, 'Atelier Remise');
});
afterAll(async () => {
  await t.db.close();
});

interface Person {
  id: string;
  co: SeededCompany;
  phone: string;
  ctx: UserCtx;
}

/** A person of `co` with a phone and a PIN (placeholder hash). */
async function person(co: SeededCompany, role: Role = 'worker', name = 'Personne Courriel'): Promise<Person> {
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
  const phone = newPhone();
  await sql(`INSERT INTO auth.credentials (user_id, phone_e164, pin_hash, pin_salt, pin_set_at) VALUES ($1, $2, 'scrypt$h', 's', now())`, [id, phone]);
  return { id, co, phone, ctx: { userId: id, companyId: co.companyId, deviceId: co.deviceId } };
}

/** A confirmed personal device of p and a session on it (token returned). */
async function signedIn(p: Person, o: { confirmUntil?: string } = {}): Promise<{ token: string; device: string }> {
  const enrol = rnd();
  await sql(
    `INSERT INTO auth.enrolments (company_id, code_hash, for_user_id, is_shop, device_label, created_by, expires_at)
     VALUES ($1, $2, $3, false, 'tel', $3, now() + interval '10 minutes')`,
    [p.co.companyId, sha(enrol), p.id],
  );
  const dev = await auth<{ device_id: string }>('SELECT device_id::text AS device_id FROM auth.redeem_enrolment($1, $2)', [sha(enrol), sha(rnd())]);
  const device = dev[0]!.device_id;
  if (o.confirmUntil) await sql(`UPDATE auth.device_secrets SET confirm_until = now() + $2::interval WHERE device_id = $1`, [device, o.confirmUntil]);
  const token = rnd();
  await sql(
    `INSERT INTO auth.sessions (token_hash, user_id, company_id, device_id, expires_at, pin_verified_at) VALUES ($1, $2, $3, $4, now() + interval '1 hour', now())`,
    [sha(token), p.id, p.co.companyId, device],
  );
  return { token, device };
}

const creds = async (id: string) =>
  (
    await sql<{
      email: string | null;
      verified: boolean;
      email_claim: string | null;
      pw_hash: string | null;
      pw_temporary: boolean;
      pw_failed_count: number;
      pw_locked: boolean;
      pw_lock_count: number;
      pin_hash: string | null;
      failed_count: number;
      locked_at: string | null;
      recovery_channel: string;
    }>(
      `SELECT email, email_verified_at IS NOT NULL AS verified, email_claim, pw_hash, pw_temporary, pw_failed_count,
              coalesce(pw_locked_until > now(), false) AS pw_locked, pw_lock_count, pin_hash, failed_count, locked_at, recovery_channel
         FROM auth.credentials WHERE user_id = $1`,
      [id],
    )
  )[0]!;

const setMail = (p: Person, mail: string) => as<{ r: string }>(p.ctx, 'SELECT app.set_my_email($1) AS r', [mail]).then((r) => r[0]!.r);
const startCheck = (token: string, code: string) =>
  auth<{ destination: string }>('SELECT destination FROM auth.start_email_check($1, $2)', [sha(token), sha(`${token}:${code}`)]);
const finishCheck = async (token: string, code: string) =>
  (await auth<{ ok: boolean }>('SELECT auth.finish_email_check($1, $2) AS ok', [sha(token), sha(`${token}:${code}`)]))[0]!.ok;
/** p's own e-mail, confirmed by the code check (signed in). */
async function confirmed(p: Person, mail = newMail()): Promise<string> {
  const s = await signedIn(p);
  expect(await setMail(p, mail)).toBe('recorded');
  expect(await startCheck(s.token, '424242')).toEqual([{ destination: mail }]);
  expect(await finishCheck(s.token, '424242')).toBe(true);
  return mail;
}

/** The owner explicitly chose SMS (0221: a verified e-mail is otherwise his route). */
const smsChosen = (p: { id: string }) => sql(`UPDATE auth.credentials SET recovery_channel = 'sms' WHERE user_id = $1`, [p.id]);

// ---- password reset helpers (the API's order) -------------------------------------------------
const resetStart = (contact: string, req: string, code: string) =>
  auth<{ destination: string }>('SELECT destination FROM auth.start_password_reset($1, $2, $3)', [contact, sha(req), sha(`${req}:${code}`)]);
const resetCheck = (req: string, code: string) =>
  auth<{ display_name: string; phone_e164: string; email: string; company_name: string }>(
    'SELECT display_name, phone_e164, email, company_name FROM auth.check_password_reset($1, $2)',
    [sha(req), sha(`${req}:${code}`)],
  );
const resetFinish = async (req: string, code: string, hash: string) =>
  (await auth<{ ok: boolean }>('SELECT auth.finish_password_reset($1, $2, $3) AS ok', [sha(req), sha(`${req}:${code}`), hash]))[0]!.ok;
const ownerStart = (contact: string, req: string, code: string) =>
  auth<{ channel: string }>('SELECT channel FROM auth.start_owner_recovery($1, $2, $3)', [contact, sha(req), sha(`${req}:${code}`)]);

describe('every person sets his own e-mail (app.set_my_email)', () => {
  it('a worker records his own address, unconfirmed; bad address -> invalid_event; event email_set', async () => {
    const w = await person(A);
    const mail = newMail('ouvrier');
    expect(await setMail(w, `  ${mail.toUpperCase()} `)).toBe('recorded');
    expect(await creds(w.id)).toMatchObject({ email: mail, verified: false, email_claim: null, recovery_channel: 'sms' });
    expect(await setMail(w, mail)).toBe('same');
    expect(await errOf(setMail(w, 'bob<v@y.co>'))).toMatch('invalid_event');
    expect(await errOf(setMail(w, 'pas-une-adresse'))).toMatch('invalid_event');
    const ev = await sql(`SELECT 1 FROM auth.events WHERE user_id = $1 AND kind = 'email_set'`, [w.id]);
    expect(ev.length).toBe(1);
  });

  it('an address held CONFIRMED by another account -> email_taken (nothing changes)', async () => {
    const a = await person(A);
    const mail = await confirmed(a);
    const b = await person(A);
    expect(await errOf(setMail(b, mail))).toMatch('email_taken');
    expect(await creds(b.id)).toMatchObject({ email: null, email_claim: null });
  });

  it('the code check is open to every person now (a worker, not only the owner)', async () => {
    const w = await person(A);
    const s = await signedIn(w);
    const mail = newMail('verif');
    await setMail(w, mail);
    expect(await startCheck(s.token, '111222')).toEqual([{ destination: mail }]);
    expect(await finishCheck(s.token, '999999')).toBe(false);
    expect(await finishCheck(s.token, '111222')).toBe(true);
    // 0221: a newly verified e-mail is the recovery route.
    expect(await creds(w.id)).toMatchObject({ email: mail, verified: true, recovery_channel: 'email' });
    // Confirmed already: no more code.
    expect(await startCheck(s.token, '111333')).toEqual([]);
  });

  it('confirmed beats unconfirmed: the claim takes the address, the other copy is only CLEARED, its holder told', async () => {
    const squatter = await person(A, 'worker', 'Occupant Faux');
    const real = await person(A, 'worker', 'Vrai Titulaire');
    const mail = newMail('disputee');
    expect(await setMail(squatter, mail)).toBe('recorded');
    const before = await setMail(real, newMail('ancienne'));
    expect(before).toBe('recorded');
    const realOld = (await creds(real.id)).email;
    // The real holder types it: a claim on HIS row; nothing changes for the other account yet.
    expect(await setMail(real, mail)).toBe('claim');
    expect(await creds(real.id)).toMatchObject({ email: realOld, email_claim: mail });
    expect(await creds(squatter.id)).toMatchObject({ email: mail, verified: false });
    // The code goes to the claimed address; typed back -> his, confirmed.
    const s = await signedIn(real);
    expect(await startCheck(s.token, '765432')).toEqual([{ destination: mail }]);
    expect(await finishCheck(s.token, '765432')).toBe(true);
    expect(await creds(real.id)).toMatchObject({ email: mail, verified: true, email_claim: null });
    // Only cleared, never set to anything else.
    expect(await creds(squatter.id)).toMatchObject({ email: null, verified: false, email_claim: null });
    const n = await as<{ kind: string; subject_user_id: string }>(squatter.ctx, 'SELECT kind, subject_user_id::text AS subject_user_id FROM app.my_notices()');
    expect(n).toEqual([{ kind: 'email_cleared', subject_user_id: squatter.id }]);
    // Nobody else was told about his address (the notice is his own).
    expect((await sql(`SELECT user_id FROM auth.account_notices WHERE kind = 'email_cleared' AND subject_user_id = $1`, [squatter.id])).length).toBe(1);
  });

  it('a claim whose address got confirmed by its holder meanwhile ends (false), the holder keeps it', async () => {
    const holder = await person(A);
    const claimer = await person(A);
    const mail = newMail('course');
    await setMail(holder, mail);
    expect(await setMail(claimer, mail)).toBe('claim');
    const sc = await signedIn(claimer);
    expect(await startCheck(sc.token, '123123')).toEqual([{ destination: mail }]);
    // The holder confirms first.
    const sh = await signedIn(holder);
    await startCheck(sh.token, '321321');
    expect(await finishCheck(sh.token, '321321')).toBe(true);
    expect(await finishCheck(sc.token, '123123')).toBe(false);
    expect(await creds(claimer.id)).toMatchObject({ email: null, email_claim: null });
    expect(await creds(holder.id)).toMatchObject({ email: mail, verified: true });
  });

  it('a shop account cannot; app_auth cannot call it; my_account answers the caller only', async () => {
    const shop = await sql<{ id: string }>(`INSERT INTO users (display_name, is_shop_account) VALUES ('Boutique', true) RETURNING id::text AS id`);
    await sql('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [A.companyId, shop[0]!.id, A.roleIds.worker]);
    expect(await errOf(as({ userId: shop[0]!.id, companyId: A.companyId, deviceId: A.deviceId }, 'SELECT app.set_my_email($1)', [newMail()]))).toMatch(
      'forbidden_role',
    );
    expect(await errOf(auth('SELECT app.set_my_email($1)', [newMail()]))).toMatch(/permission denied/);
    const w = await person(A);
    const mail = newMail('compte');
    await setMail(w, mail);
    expect(await as(w.ctx, 'SELECT email, email_verified, email_claim, has_password FROM app.my_account()')).toEqual([
      { email: mail, email_verified: false, email_claim: null, has_password: false },
    ]);
  });
});

describe('STOP 2 constraint: a sleeping owner seat never gets an e-mail through S4', () => {
  it('every S4 path the set-up admin can call leaves the owner seat with no e-mail, asleep', async () => {
    const ownerPhone = newPhone();
    const adminPhone = newPhone();
    const r = await sql<{ company_id: string; owner_user_id: string; admin_user_id: string }>(
      `SELECT company_id::text AS company_id, owner_user_id::text AS owner_user_id, admin_user_id::text AS admin_user_id
         FROM app.admin_create_company_with_seats('Societe Dormante', 'Patron Dormant', $1, 'Admin Eveille', $2, $3, 7)`,
      [ownerPhone, adminPhone, pwHash()],
    );
    const c = r[0]!;
    const asleep = async () => (await sql<{ a: boolean }>('SELECT app._seat_activated($1, $2) AS a', [c.company_id, c.owner_user_id]))[0]!.a;
    expect(await asleep()).toBe(false);
    const dev = await sql<{ id: string }>(`INSERT INTO enrolled_devices (company_id, label, enrolled_by) VALUES ($1, 'x', $2) RETURNING id::text AS id`, [
      c.company_id,
      c.admin_user_id,
    ]);
    const admin: UserCtx = { userId: c.admin_user_id, companyId: c.company_id, deviceId: dev[0]!.id };
    // set_my_email has no "person" parameter: the admin can only write his own row.
    const ownerish = newMail('patron');
    expect(await as<{ r: string }>(admin, 'SELECT app.set_my_email($1) AS r', [ownerish])).toEqual([{ r: 'recorded' }]);
    expect(await as(admin, 'SELECT email FROM app.my_account()')).toEqual([{ email: ownerish }]);
    await as(admin, 'SELECT * FROM app.owner_not_activated()');
    await as(admin, 'SELECT * FROM app.owner_admins_notice()');
    // The reset flow never writes an e-mail: the owner's phone and any address give nothing.
    expect(await resetStart(ownerPhone, rnd(), '000000')).toEqual([]);
    expect(await resetStart(ownerish, rnd(), '000000')).toEqual([]); // the admin's address, unconfirmed
    expect(await auth('SELECT * FROM auth.begin_password_change($1)', [sha(rnd())])).toEqual([]);
    expect(await creds(c.owner_user_id)).toMatchObject({ email: null, email_claim: null, pw_hash: null, pin_hash: null });
    expect(await asleep()).toBe(false);
    expect(await ownerStart(ownerPhone, rnd(), '123456')).toEqual([]);
  });
});

describe('change password, signed in (counted on the password counters)', () => {
  const begin = (token: string) => auth<{ pw_hash: string; usable: boolean }>('SELECT pw_hash, usable FROM auth.begin_password_change($1)', [sha(token)]);
  const context = (token: string) =>
    auth<{ display_name: string; phone_e164: string; company_name: string; has_password: boolean }>(
      'SELECT display_name, phone_e164, company_name, has_password FROM auth.password_change_context($1)',
      [sha(token)],
    );
  const change = async (token: string, ok: boolean, oldHash: string | null, newHash: string) =>
    (await auth<{ ok: boolean }>('SELECT auth.change_password($1, $2, $3, $4) AS ok', [sha(token), ok, oldHash, newHash]))[0]!.ok;

  it('right current password: the new hash, counters cleared; unconfirmed browsers end; confirmed devices and sessions stay; notice', async () => {
    const p = await person(A, 'worker', 'Change Mdp');
    const old = pwHash();
    await sql('UPDATE auth.credentials SET pw_hash = $2, pw_set_at = now() WHERE user_id = $1', [p.id, old]);
    const s = await signedIn(p);
    const other = await signedIn(p); // a second confirmed device
    const pending = await signedIn(p, { confirmUntil: '15 minutes' }); // waiting for its PIN
    // The rules' context: nothing counted.
    expect(await context(s.token)).toEqual([{ display_name: 'Change Mdp', phone_e164: p.phone, company_name: 'Atelier Courriel', has_password: true }]);
    expect((await creds(p.id)).pw_failed_count).toBe(0);
    const b = await begin(s.token);
    expect(b).toEqual([{ pw_hash: old, usable: true }]);
    const next = pwHash();
    expect(await change(s.token, true, old, next)).toBe(true);
    const c = await creds(p.id);
    expect([c.pw_hash, c.pw_failed_count, c.pw_lock_count, c.pw_locked]).toEqual([next, 0, 0, false]);
    expect(c.pin_hash).toBe('scrypt$h');
    const revoked = async (d: string) => (await sql<{ r: boolean }>('SELECT revoked_at IS NOT NULL AS r FROM enrolled_devices WHERE id = $1', [d]))[0]!.r;
    expect([await revoked(s.device), await revoked(other.device), await revoked(pending.device)]).toEqual([false, false, true]);
    expect(await auth('SELECT user_id FROM auth.session_context($1)', [sha(other.token)])).toHaveLength(1);
    expect(await auth('SELECT user_id FROM auth.session_context($1)', [sha(pending.token)])).toHaveLength(0);
    const n = await as<{ kind: string }>(p.ctx, 'SELECT kind FROM app.my_notices()');
    expect(n).toEqual([{ kind: 'password_changed' }]);
    // The old password no longer works: a new try compares against the new hash.
    expect((await begin(s.token))[0]!.pw_hash).toBe(next);
    expect(await change(s.token, true, old, pwHash())).toBe(false);
  });

  it('wrong current password is counted on pw counters (never the PIN): 5 wrong -> locked, the 6th even right refused', async () => {
    const p = await person(A);
    const h = pwHash();
    await sql('UPDATE auth.credentials SET pw_hash = $2 WHERE user_id = $1', [p.id, h]);
    const s = await signedIn(p);
    for (let i = 0; i < 5; i++) {
      expect((await begin(s.token))[0]!.usable).toBe(true);
      expect(await change(s.token, false, null, pwHash())).toBe(false);
    }
    let c = await creds(p.id);
    expect([c.pw_failed_count, c.pw_locked, c.failed_count, c.locked_at]).toEqual([5, true, 0, null]);
    expect((await begin(s.token))[0]!.usable).toBe(false);
    expect(await change(s.token, true, h, pwHash())).toBe(false);
    c = await creds(p.id);
    expect(c.pw_hash).toBe(h);
    expect(await sql(`SELECT 1 FROM auth.account_notices WHERE kind = 'password_locked' AND subject_user_id = $1`, [p.id])).not.toHaveLength(0);
    // The session itself keeps working (a password lock only stops new browsers).
    expect(await auth('SELECT user_id FROM auth.session_context($1)', [sha(s.token)])).toHaveLength(1);
  });

  it('refused: no counted try first, only a sheet, a bad new hash, no session, a shop / shared session, no password', async () => {
    const p = await person(A);
    const h = pwHash();
    await sql('UPDATE auth.credentials SET pw_hash = $2 WHERE user_id = $1', [p.id, h]);
    const s = await signedIn(p);
    // Not counted first.
    expect(await change(s.token, true, h, pwHash())).toBe(false);
    await begin(s.token);
    expect(await errOf(change(s.token, true, h, 'clair-texte'))).toMatch('invalid_event');
    // An access sheet only: not "his own password".
    await sql(`UPDATE auth.credentials SET pw_temporary = true, pw_expires_at = now() + interval '1 day', pw_failed_count = 0 WHERE user_id = $1`, [p.id]);
    expect((await begin(s.token))[0]!.usable).toBe(false);
    expect(await change(s.token, true, h, pwHash())).toBe(false);
    // Unknown token; a shared session; no password at all.
    expect(await begin(rnd())).toEqual([]);
    await sql('UPDATE auth.sessions SET shared = true WHERE token_hash = $1', [sha(s.token)]);
    expect(await begin(s.token)).toEqual([]);
    const q = await person(A);
    const sq = await signedIn(q);
    expect(await begin(sq.token)).toEqual([]);
    expect(await change(sq.token, true, null, pwHash())).toBe(false);
    expect(await context(sq.token)).toEqual([expect.objectContaining({ has_password: false })]);
    expect(await context(s.token)).toEqual([]); // the shared session
  });
});

describe('password reset by a confirmed e-mail (T14)', () => {
  it('only a CONFIRMED e-mail gets a code: unknown, unconfirmed, a phone, two companies -> no row (same answer)', async () => {
    const p = await person(A);
    const unconf = newMail('nonconf');
    await setMail(p, unconf);
    expect(await resetStart(unconf, rnd(), '111111')).toEqual([]);
    expect(await resetStart(p.phone, rnd(), '111111')).toEqual([]);
    expect(await resetStart('inconnu@example.test', rnd(), '111111')).toEqual([]);
    const q = await person(A);
    const mail = await confirmed(q);
    // In a second company: no password login, no reset.
    await sql('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [B.companyId, q.id, B.roleIds.worker]);
    expect(await resetStart(mail, rnd(), '111111')).toEqual([]);
    await sql('DELETE FROM memberships WHERE company_id = $1 AND user_id = $2', [B.companyId, q.id]);
    expect(await resetStart(mail, rnd(), '111111')).toEqual([{ destination: mail }]);
    expect(await errOf(auth('SELECT * FROM auth.start_password_reset($1, $2, $3)', [mail, 'nothex', sha('x')]))).toMatch('invalid_event');
  });

  it('right code from the same request: new password; counters cleared; unconfirmed browsers end; PIN, devices, sessions untouched; notices', async () => {
    const p = await person(A, 'worker', 'Remise Mdp');
    const mail = await confirmed(p);
    const old = pwHash();
    await sql(`UPDATE auth.credentials SET pw_hash = $2, pw_failed_count = 3, pw_locked_until = now() + interval '10 minutes', pw_lock_count = 2,
                      failed_count = 2 WHERE user_id = $1`, [p.id, old]);
    const s = await signedIn(p);
    const pending = await signedIn(p, { confirmUntil: '15 minutes' });
    const req = rnd();
    expect(await resetStart(mail, req, '246810')).toEqual([{ destination: mail }]);
    // Bound to the browser's request: the right code from another request opens nothing.
    expect(await resetCheck(rnd(), '246810')).toEqual([]);
    // Finish needs a checked request.
    expect(await resetFinish(req, '246810', pwHash())).toBe(false);
    expect(await resetCheck(req, '000000')).toEqual([]);
    expect(await resetCheck(req, '246810')).toEqual([{ display_name: 'Remise Mdp', phone_e164: p.phone, email: mail, company_name: 'Atelier Courriel' }]);
    expect(await resetFinish(req, '135791', pwHash())).toBe(false); // not the checked code
    expect(await errOf(resetFinish(req, '246810', 'clair'))).toMatch('invalid_event');
    const next = pwHash();
    expect(await resetFinish(req, '246810', next)).toBe(true);
    const c = await creds(p.id);
    expect([c.pw_hash, c.pw_temporary, c.pw_failed_count, c.pw_locked, c.pw_lock_count]).toEqual([next, false, 0, false, 0]);
    // The PIN, its counters, the confirmed device and its session: untouched.
    expect([c.pin_hash, c.failed_count, c.locked_at]).toEqual(['scrypt$h', 2, null]);
    const revoked = async (d: string) => (await sql<{ r: boolean }>('SELECT revoked_at IS NOT NULL AS r FROM enrolled_devices WHERE id = $1', [d]))[0]!.r;
    expect([await revoked(s.device), await revoked(pending.device)]).toEqual([false, true]);
    expect(await auth('SELECT user_id FROM auth.session_context($1)', [sha(s.token)])).toHaveLength(1);
    // No device, no session made by the reset.
    expect(await sql(`SELECT 1 FROM auth.recoveries WHERE request_hash = $1 AND device_id IS NOT NULL`, [sha(req)])).toEqual([]);
    // Used once.
    expect(await resetFinish(req, '246810', pwHash())).toBe(false);
    expect(await resetCheck(req, '246810')).toEqual([]);
    const told = await sql<{ user_id: string }>(`SELECT user_id::text AS user_id FROM auth.account_notices WHERE kind = 'password_changed' AND subject_user_id = $1`, [p.id]);
    expect(told.map((x) => x.user_id)).toEqual(expect.arrayContaining([p.id, A.userIds.owner, A.userIds.admin]));
    expect(await sql(`SELECT 1 FROM auth.events WHERE user_id = $1 AND kind = 'password_reset'`, [p.id])).toHaveLength(1);
  });

  it('5 tries per code (then even the right one fails), 10 minutes; other open codes end after a reset', async () => {
    const p = await person(A);
    const mail = await confirmed(p);
    const req = rnd();
    await resetStart(mail, req, '555555');
    for (let i = 0; i < 5; i++) expect(await resetCheck(req, '000001')).toEqual([]);
    expect(await resetCheck(req, '555555')).toEqual([]);
    const late = rnd();
    await resetStart(mail, late, '666666');
    await sql(`UPDATE auth.recoveries SET expires_at = now() - interval '1 second' WHERE request_hash = $1`, [sha(late)]);
    expect(await resetCheck(late, '666666')).toEqual([]);
    const r1 = rnd();
    const r2 = rnd();
    await resetStart(mail, r1, '777777');
    await sql(`UPDATE auth.recoveries SET created_at = now() - interval '2 hours' WHERE user_id = $1`, [p.id]);
    await resetStart(mail, r2, '888888');
    expect(await resetCheck(r1, '777777')).toHaveLength(1);
    expect(await resetFinish(r1, '777777', pwHash())).toBe(true);
    expect(await resetCheck(r2, '888888')).toEqual([]);
  });

  it('limits are SHARED with owner recovery: 3 an hour, 6 a day, none after 10 wrong in a day', async () => {
    const o = await person(B, 'owner', 'Patron Partage');
    const mail = await confirmed(o);
    await smsChosen(o); // 0221: a verified e-mail is the default route; this owner chose SMS
    // 3 owner-recovery codes this hour -> no reset code.
    for (let i = 0; i < 3; i++) expect(await ownerStart(o.phone, rnd(), '123456')).toHaveLength(1);
    expect(await resetStart(mail, rnd(), '123456')).toEqual([]);
    await sql(`UPDATE auth.recoveries SET created_at = now() - interval '2 hours' WHERE user_id = $1`, [o.id]);
    // 3 reset codes this hour -> no owner-recovery code.
    for (let i = 0; i < 3; i++) expect(await resetStart(mail, rnd(), '123456')).toHaveLength(1);
    expect(await ownerStart(o.phone, rnd(), '123456')).toEqual([]);
    await sql(`UPDATE auth.recoveries SET created_at = now() - interval '2 hours' WHERE user_id = $1`, [o.id]);
    // 6 in the day already.
    expect(await resetStart(mail, rnd(), '123456')).toEqual([]);
    expect(await ownerStart(o.phone, rnd(), '123456')).toEqual([]);
    // 10 wrong in a day (fresh person): two reset requests x 5 wrong -> no more code of either kind.
    const q = await person(B, 'owner', 'Patron Dix');
    const qm = await confirmed(q);
    const a = rnd();
    const b = rnd();
    await resetStart(qm, a, '111111');
    await resetStart(qm, b, '222222');
    for (let i = 0; i < 5; i++) await resetCheck(a, '999999');
    for (let i = 0; i < 5; i++) await resetCheck(b, '999999');
    expect(await resetStart(qm, rnd(), '333333')).toEqual([]);
    expect(await ownerStart(q.phone, rnd(), '333333')).toEqual([]);
  });

  it('purposes never cross: a reset code never finishes an owner recovery, an owner code never a reset', async () => {
    const o = await person(B, 'owner', 'Patron Croise');
    const mail = await confirmed(o);
    await smsChosen(o); // 0221: a verified e-mail is the default route; this owner chose SMS
    const req = rnd();
    await resetStart(mail, req, '414141');
    const viaOwner = await auth('SELECT device_id FROM auth.finish_owner_recovery($1, $2, $3)', [sha(req), sha(`${req}:414141`), sha(rnd())]);
    expect(viaOwner).toEqual([]);
    const oreq = rnd();
    expect(await ownerStart(o.phone, oreq, '525252')).toHaveLength(1);
    expect(await resetCheck(oreq, '525252')).toEqual([]);
    expect(await resetFinish(oreq, '525252', pwHash())).toBe(false);
    expect(await sql(`SELECT purpose FROM auth.recoveries WHERE request_hash IN ($1, $2) ORDER BY purpose`, [sha(oreq), sha(req)])).toEqual([
      { purpose: 'owner_pin' },
      { purpose: 'password' },
    ]);
  });

  it('a person no longer eligible at finish (left, unconfirmed e-mail) -> refused', async () => {
    const p = await person(A);
    const mail = await confirmed(p);
    const req = rnd();
    await resetStart(mail, req, '919191');
    expect(await resetCheck(req, '919191')).toHaveLength(1);
    await sql('UPDATE memberships SET active = false WHERE company_id = $1 AND user_id = $2', [A.companyId, p.id]);
    expect(await resetFinish(req, '919191', pwHash())).toBe(false);
    expect((await creds(p.id)).pw_hash).toBeNull();
  });

  it('grants: app_user cannot call the reset / change functions; app_auth cannot read the tables', async () => {
    const w = await person(A);
    for (const f of [
      `SELECT * FROM auth.start_password_reset('a@b.co', $1, $1)`,
      `SELECT * FROM auth.check_password_reset($1, $1)`,
      `SELECT auth.finish_password_reset($1, $1, $1)`,
      `SELECT * FROM auth.begin_password_change($1)`,
      `SELECT * FROM auth.password_change_context($1)`,
      `SELECT auth.change_password($1, true, $1, $1)`,
      `SELECT auth._end_unconfirmed(gen_random_uuid())`,
    ]) {
      expect(await errOf(as(w.ctx, f, [sha('x')]))).toMatch(/permission denied/);
    }
    expect(await errOf(auth('SELECT auth._end_unconfirmed(gen_random_uuid())'))).toMatch(/permission denied/);
    expect(await errOf(auth('SELECT * FROM auth._personal_session($1)', [sha('x')]))).toMatch(/permission denied/);
    expect(await errOf(auth('SELECT * FROM auth.recoveries'))).toMatch(/permission denied/);
  });
});

describe('REVIEW STOP 3 fixes', () => {
  /** A sheet for p (as Mosaid staff), used by password login: the must_setup browser's secret. */
  async function setupBrowser(p: Person): Promise<string> {
    const h = pwHash();
    await sql('SELECT * FROM app.admin_issue_credentials($1, $2, $3, 7)', [p.co.companyId, p.id, h]);
    const b = await auth<{ usable: boolean }>('SELECT usable FROM auth.begin_password_login($1)', [p.phone]);
    expect(b[0]?.usable).toBe(true);
    const secret = rnd();
    const f = await auth<{ next_step: string }>('SELECT next_step FROM auth.finish_password_login($1, true, $2, $3)', [p.phone, h, sha(secret)]);
    expect(f[0]?.next_step).toBe('setup');
    return secret;
  }
  const finishSetup = (secret: string, mail: string) =>
    auth<{ needs_pin: boolean }>('SELECT needs_pin FROM auth.finish_setup($1, $2, $3)', [sha(secret), mail, pwHash()]);

  it('fix 1: 30 codes a day per company (resets + e-mail checks); over it no reset / check code, owner recovery still works', async () => {
    const C = await seedCompany(t, 'Atelier Plafond');
    const o = await person(C, 'owner', 'Patron Plafond');
    const mail = await confirmed(o); // 1 e-mail check code
    await smsChosen(o); // 0221: a verified e-mail is the default route; this owner chose SMS
    const w = await person(C);
    const ws = await signedIn(w);
    await setMail(w, newMail('plafond'));
    // 29 more codes of the company (e-mail check events of other people), reaching 30.
    for (let i = 0; i < 29; i++) {
      await sql(`INSERT INTO auth.events (company_id, user_id, kind) VALUES ($1, $2, 'recovery_email_code')`, [C.companyId, C.userIds.worker]);
    }
    // The owner already had a code today (his e-mail check): capped.
    expect(await resetStart(mail, rnd(), '111111')).toEqual([]);
    // 0210: w had no code today: his FIRST one is never blocked by the cap; his second is.
    expect(await startCheck(ws.token, '222222')).toHaveLength(1);
    expect(await startCheck(ws.token, '333333')).toEqual([]);
    // Owner recovery is never blocked by the cap (nor counted in it).
    expect(await ownerStart(o.phone, rnd(), '111111')).toHaveLength(1);
    expect(await resetStart(mail, rnd(), '111111')).toEqual([]);
    // Another company is not affected.
    const a = await person(A);
    const am = await confirmed(a);
    expect(await resetStart(am, rnd(), '111111')).toHaveLength(1);
  });

  it('0210: a stranger who used up the cap cannot block the first reset code of a person of the day', async () => {
    const C = await seedCompany(t, 'Atelier Premier Code');
    const v = await person(C);
    // His e-mail was confirmed days ago (no code of today).
    const vm = newMail('premier');
    await sql(`UPDATE auth.credentials SET email = $2, email_verified_at = now() - interval '2 days' WHERE user_id = $1`, [v.id, vm]);
    // The company's 30 codes of the day are used up (codes asked for other people).
    for (let i = 0; i < 30; i++) {
      await sql(`INSERT INTO auth.events (company_id, user_id, kind) VALUES ($1, $2, 'recovery_email_code')`, [C.companyId, C.userIds.worker]);
    }
    expect(await sql(`SELECT auth._company_code_cap($1) AS c`, [C.companyId])).toEqual([{ c: true }]);
    // He still gets his first code ...
    expect(await resetStart(vm, rnd(), '111111')).toHaveLength(1);
    // ... but not a second one while the company is at its cap.
    expect(await resetStart(vm, rnd(), '111111')).toEqual([]);
  });

  it('fix 3: set-up with an address held UNCONFIRMED elsewhere -> a claim on his own row, set-up done; CONFIRMED elsewhere -> email_taken', async () => {
    const holder = await person(A, 'worker', 'Occupant Setup');
    const held = newMail('occupee');
    await setMail(holder, held);
    const p = await person(A, 'worker', 'Nouveau Setup');
    const secret = await setupBrowser(p);
    expect(await finishSetup(secret, held)).toEqual([{ needs_pin: true }]); // a re-issued sheet clears his PIN (0625): he chooses a new one
    expect(await creds(p.id)).toMatchObject({ email: null, email_claim: held, pw_temporary: false });
    // The holder's row is not touched (never an e-mail on another person's row).
    expect(await creds(holder.id)).toMatchObject({ email: held, verified: false, email_claim: null });
    const q = await person(A, 'worker', 'Second Setup');
    const conf = await confirmed(await person(A));
    const s2 = await setupBrowser(q);
    expect(await errOf(finishSetup(s2, conf))).toMatch('email_taken');
    expect(await creds(q.id)).toMatchObject({ email: null, email_claim: null, pw_temporary: true });
    // A free address: his e-mail as before (claim cleared).
    const free = newMail('libre');
    expect(await finishSetup(s2, free)).toEqual([{ needs_pin: true }]);
    expect(await creds(q.id)).toMatchObject({ email: free, email_claim: null });
  });

  it('fix 4: a right reset code is not a wrong try (retries after weak_password cost nothing)', async () => {
    const p = await person(A);
    const mail = await confirmed(p);
    const req = rnd();
    await resetStart(mail, req, '454545');
    for (let i = 0; i < 4; i++) expect(await resetCheck(req, '000002')).toEqual([]);
    for (let i = 0; i < 6; i++) expect(await resetCheck(req, '454545')).toHaveLength(1);
    expect(await sql(`SELECT attempts FROM auth.recoveries WHERE request_hash = $1`, [sha(req)])).toEqual([{ attempts: 4 }]);
    expect(await resetFinish(req, '454545', pwHash())).toBe(true);
    // The used request counts its 4 wrong tries, not 3.
    const wrong = await sql<{ n: number }>(
      `SELECT sum(CASE WHEN used_at IS NULL OR purpose = 'password' THEN attempts ELSE attempts - 1 END)::int AS n FROM auth.recoveries WHERE user_id = $1`,
      [p.id],
    );
    expect(wrong[0]!.n).toBe(4);
  });

  it('fix 6: the owner setting a new recovery address drops an open claim', async () => {
    const o = await person(B, 'owner', 'Patron Claim');
    const holder = await person(B);
    const held = newMail('tenue');
    await setMail(holder, held);
    expect(await setMail(o, held)).toBe('claim');
    await as(o.ctx, 'SELECT app.set_recovery_email($1)', [newMail('nouvelle')]);
    expect((await creds(o.id)).email_claim).toBeNull();
  });
});

describe.skipIf(!process.env.TEST_DATABASE_URL)('STOP 3 fix 5: two crossed claims confirmed at once (real Postgres)', () => {
  it('no deadlock: both finish, each gets the address he claimed', async () => {
    const a = await person(A);
    const b = await person(A);
    const ma = newMail('croise-a');
    const mb = newMail('croise-b');
    await setMail(a, ma);
    await setMail(b, mb);
    expect(await setMail(a, mb)).toBe('claim');
    expect(await setMail(b, ma)).toBe('claim');
    const sa = await signedIn(a);
    const sb = await signedIn(b);
    await startCheck(sa.token, '101010');
    await startCheck(sb.token, '202020');
    const c1 = await openPg(t.url as string);
    const c2 = await openPg(t.url as string);
    try {
      for (const c of [c1, c2]) {
        await c.exec('BEGIN');
        await c.exec('SET LOCAL ROLE app_auth');
      }
      const run = async (c: Db, token: string, code: string) => {
        try {
          return (await c.query<{ ok: boolean }>('SELECT auth.finish_email_check($1, $2) AS ok', [sha(token), sha(`${token}:${code}`)]))[0]!.ok;
        } finally {
          await c.exec('COMMIT');
        }
      };
      const got = await Promise.all([run(c1, sa.token, '101010'), run(c2, sb.token, '202020')]);
      expect(got).toEqual([true, true]);
    } finally {
      await c1.close();
      await c2.close();
    }
    expect(await creds(a.id)).toMatchObject({ email: mb, verified: true });
    expect(await creds(b.id)).toMatchObject({ email: ma, verified: true });
  });
});

// Real row locks: 20 parallel checks of one reset request make at most 5 counted comparisons.
describe.skipIf(!process.env.TEST_DATABASE_URL)('20 parallel reset-code tries (real Postgres)', () => {
  const conns: Db[] = [];
  beforeAll(async () => {
    for (let i = 0; i < 20; i++) conns.push(await openPg(t.url as string));
  });
  afterAll(async () => {
    await Promise.all(conns.map((c) => c.close()));
  });

  it('at most 5 attempts are ever counted; the right code after that fails', async () => {
    const p = await person(A);
    const mail = await confirmed(p);
    const req = rnd();
    await resetStart(mail, req, '303030');
    await Promise.all(
      conns.map(async (c) => {
        await c.exec('BEGIN');
        await c.exec('SET LOCAL ROLE app_auth');
      }),
    );
    await Promise.all(
      conns.map(async (c) => {
        try {
          await c.query('SELECT * FROM auth.check_password_reset($1, $2)', [sha(req), sha(`${req}:000000`)]);
        } finally {
          await c.exec('COMMIT');
        }
      }),
    );
    expect(await sql(`SELECT attempts FROM auth.recoveries WHERE request_hash = $1`, [sha(req)])).toEqual([{ attempts: 5 }]);
    expect(await resetCheck(req, '303030')).toEqual([]);
  });
});
