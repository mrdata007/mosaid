// 0209: staff onboarding — create a company with its two seats (T32), a new access sheet for a person (the
// owner seat included), convert a demo request in the same transaction (T35), the sleeping owners list;
// no password hash in audit_log / admin_events (T33), a replay never gives the identifier again (T34),
// roles, reasons, the wall. Routes and the real password: api/test/admin-onboarding.test.ts. Invented
// people and numbers only.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../src/db.js';
import { createTestDb, type TestDb } from '../src/testing.js';

let t: TestDb;

const hex = (n: number) => randomBytes(n).toString('hex');
const staffHash = () => `scrypt$1024$8$1$${hex(32)}`;
/** The shape auth._pw_hash_ok accepts (0193); the real argon2 is tested over HTTP. */
const pwHash = () => `argon2id$19456$2$1$${hex(16)}$${hex(32)}`;
const tokenHash = () => createHash('sha256').update(randomBytes(32)).digest('hex');
const mail = (name: string) => `${name.replace(/_/g, '-')}@mosaid.test`;
const REASON = 'bon de commande signé, propriétaire rappelé';

const asStaff = <T>(fn: (q: Db['query']) => Promise<T>) =>
  t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_staff');
    return fn(q);
  });
const codeOf = async (p: Promise<unknown>): Promise<string> => {
  try {
    await p;
    return 'ok';
  } catch (e) {
    return String((e as Error).message);
  }
};

async function createStaff(login: string, role: 'lecture' | 'exploitation' | 'admin'): Promise<string> {
  const r = await t.db.query<{ id: string }>('SELECT staff.create_staff($1, $2, $3, $4, $5) AS id', [mail(login), `Nom ${login}`, role, staffHash(), hex(16)]);
  await t.db.query('UPDATE staff.staff_users SET pw_temporary = false WHERE id = $1', [r[0]!.id]);
  return r[0]!.id;
}
async function login(name: string): Promise<string> {
  const th = tokenHash();
  await asStaff(async (q) => {
    await q('SELECT state FROM staff.begin_login($1, $2)', [mail(name), '10.0.0.9']);
    return q('SELECT * FROM staff.finish_login($1, true, $2, $3)', [mail(name), th, '10.0.0.9']);
  });
  return th;
}

let phoneSeq = 61_000_000;
const phone = () => `+2126${String(phoneSeq++).padStart(8, '0')}`;
let ice = 300_000_000_000_000;
async function prospect(first: string): Promise<string> {
  ice++;
  const r = await t.db.query<{ id: string }>(
    `INSERT INTO public.demo_requests (first_name, last_name, email, company_size, company_name, ice)
     VALUES ($1, 'Testeur', $2, '1-10', $3, $4) RETURNING id::text AS id`,
    [first, `${first.toLowerCase()}${ice}@exemple.test`, `Société ${first}`, String(ice)],
  );
  return r[0]!.id;
}

type Row = Record<string, unknown>;
interface Seat {
  name: string;
  phone: string;
}
const create = (th: string, ev: string, o: { name?: string; owner?: unknown; admin?: unknown; hash?: string; days?: number | null; demo?: string | null; reason?: string | null } = {}) =>
  asStaff((q) =>
    q<{ r: Row }>('SELECT staff.create_company_once($1, $2, $3, $4, $5, $6, $7, $8, $9) AS r', [
      th,
      ev,
      o.name ?? 'Atelier Onboarding',
      JSON.stringify(o.owner ?? { name: 'Karim Proprio', phone: phone() }),
      JSON.stringify(o.admin ?? { name: 'Sara Employée', phone: phone() }),
      o.hash ?? pwHash(),
      o.days === undefined ? 7 : o.days,
      o.demo ?? null,
      o.reason === undefined ? REASON : o.reason,
    ]),
  ).then((r) => r[0]!.r);
const sheet = (th: string, ev: string, company: string, user: string, o: { hash?: string; days?: number; reason?: string } = {}) =>
  asStaff((q) =>
    q<{ r: Row }>('SELECT staff.issue_sheet_once($1, $2, $3, $4, $5, $6, $7) AS r', [th, ev, company, user, o.hash ?? pwHash(), o.days ?? 7, o.reason ?? REASON]),
  ).then((r) => r[0]!.r);
const auditRows = (ev: string) =>
  t.db.query<{ action: string; company_id: string | null; target: string | null; before: unknown; after: unknown; txt: string }>(
    'SELECT action, company_id::text AS company_id, target, before, after, to_jsonb(a)::text AS txt FROM staff.audit_log a WHERE client_event_id = $1',
    [ev],
  );
const eventRows = (ev: string) => t.db.query<{ result: Row; txt: string }>('SELECT result, to_jsonb(e)::text AS txt FROM staff.admin_events e WHERE client_event_id = $1', [ev]);
const companiesNamed = async (name: string) => (await t.db.query<{ n: number }>('SELECT count(*)::int AS n FROM public.companies WHERE name = $1', [name]))[0]!.n;
const cred = (user: string) =>
  t.db
    .query<{ phone_e164: string; pw_hash: string | null; pw_temporary: boolean | null }>('SELECT phone_e164, pw_hash, pw_temporary FROM auth.credentials WHERE user_id = $1', [user])
    .then((r) => r[0]!);

let lect = '';
let expl = '';
let adm = '';

beforeAll(async () => {
  t = await createTestDb();
  await createStaff('o_lect', 'lecture');
  await createStaff('o_expl', 'exploitation');
  await createStaff('o_adm', 'admin');
  lect = await login('o_lect');
  expl = await login('o_expl');
  adm = await login('o_adm');
});
afterAll(async () => {
  await t.db.close();
});

const FNS = ['create_company_once', 'issue_sheet_once', 'owners_not_activated'];

describe('wall', () => {
  it('app_staff may EXECUTE the three; app_user / app_auth / PUBLIC none; definer, search_path pinned, owner app_owner, _require first', async () => {
    const rows = await t.db.query<{ fn: string; staff: boolean; usr: boolean; auth: boolean; pub: boolean; definer: boolean; pinned: boolean; owner: string; src: string }>(
      `SELECT p.proname AS fn, has_function_privilege('app_staff', p.oid, 'EXECUTE') AS staff,
              has_function_privilege('app_user', p.oid, 'EXECUTE') AS usr, has_function_privilege('app_auth', p.oid, 'EXECUTE') AS auth,
              EXISTS (SELECT 1 FROM aclexplode(coalesce(p.proacl, acldefault('f', p.proowner))) a WHERE a.grantee = 0) AS pub,
              p.prosecdef AS definer, EXISTS (SELECT 1 FROM unnest(p.proconfig) c WHERE c LIKE 'search_path=%') AS pinned,
              pg_get_userbyid(p.proowner) AS owner, p.prosrc AS src
         FROM pg_proc p WHERE p.pronamespace = 'staff'::regnamespace AND p.proname = ANY($1) ORDER BY 1`,
      [FNS],
    );
    expect(rows.map((r) => r.fn).sort()).toEqual([...FNS].sort());
    for (const r of rows) {
      expect({ fn: r.fn, staff: r.staff, usr: r.usr, auth: r.auth, pub: r.pub, definer: r.definer, pinned: r.pinned, owner: r.owner }).toEqual({
        fn: r.fn, staff: true, usr: false, auth: false, pub: false, definer: true, pinned: true, owner: 'app_owner',
      });
      // the first statement: the session and the role
      expect(r.src.trim().split('\n').find((l) => l.includes(':='))?.trim(), r.fn).toMatch(/^v uuid := staff\._require\(p_token_hash, '(admin|lecture)'\);$/);
    }
    for (const fn of ['create_company_once', 'issue_sheet_once']) {
      const src = rows.find((r) => r.fn === fn)!.src;
      for (const s of ['staff._audit(', 'staff._event_begin(', 'staff._event_done(']) expect(src, fn).toContain(s);
    }
  });

  it('roles: create and sheet = admin (exploitation / lecture refused, nothing made); the sleeping list = lecture', async () => {
    for (const th of [lect, expl]) {
      const ev = randomUUID();
      expect(await codeOf(create(th, ev, { name: 'Refusée SARL' }))).toBe('forbidden_role');
      expect(await eventRows(ev)).toHaveLength(0);
    }
    expect(await companiesNamed('Refusée SARL')).toBe(0);
    expect(await codeOf(create('f'.repeat(64), randomUUID()))).toBe('no_session');
    expect(await codeOf(sheet(expl, randomUUID(), randomUUID(), randomUUID()))).toBe('forbidden_role');
    expect(await codeOf(asStaff((q) => q('SELECT * FROM staff.owners_not_activated($1, NULL)', [lect]))) ).toBe('ok');
  });
});

describe('T32 create a company with its two seats', () => {
  it('owner asleep (owner role, phone, no password), set-up person = admin with his sheet; the answer carries his identifier once', async () => {
    const ev = randomUUID();
    const owner = { name: 'Youssef Proprio', phone: phone() };
    const admin = { name: 'Nadia Installe', phone: phone() };
    const hash = pwHash();
    const r = await create(adm, ev, { name: 'Menuiserie T32', owner, admin, hash });
    expect(r).toMatchObject({ login: admin.phone, replay: false, demoRequestId: null });
    expect(typeof r.expiresAt).toBe('string');
    const seats = await t.db.query<{ user_id: string; is_owner: boolean; template_key: string | null }>(
      `SELECT m.user_id::text AS user_id, r.is_owner, r.template_key FROM public.memberships m
         JOIN public.company_roles r ON r.company_id = m.company_id AND r.id = m.role_id WHERE m.company_id = $1 ORDER BY r.is_owner DESC`,
      [r.companyId],
    );
    expect(seats).toHaveLength(2);
    expect(seats[0]).toMatchObject({ user_id: r.ownerUserId, is_owner: true });
    expect(seats[1]).toEqual({ user_id: r.adminUserId, is_owner: false, template_key: 'admin' });
    expect(await cred(r.ownerUserId as string)).toMatchObject({ phone_e164: owner.phone, pw_hash: null });
    expect(await cred(r.adminUserId as string)).toMatchObject({ phone_e164: admin.phone, pw_hash: hash, pw_temporary: true });
    // T33: journal and replay row: ids and dates, never a phone, a person's name or the hash
    const a = await auditRows(ev);
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ action: 'company.create', company_id: r.companyId, after: { name: 'Menuiserie T32', ownerUserId: r.ownerUserId, adminUserId: r.adminUserId } });
    const e = await eventRows(ev);
    expect(e[0]!.result).toEqual({ companyId: r.companyId, ownerUserId: r.ownerUserId, adminUserId: r.adminUserId, trialEndsOn: r.trialEndsOn, demoRequestId: null });
    for (const txt of [a[0]!.txt, e[0]!.txt]) {
      for (const secret of [hash, hash.split('$')[5]!, owner.phone, admin.phone, owner.phone.slice(-8), admin.phone.slice(-8), 'Youssef', 'Nadia', 'argon2id']) {
        expect(txt).not.toContain(secret);
      }
    }
  });

  it('T34 replay: same event + same content (a NEW hash, as a retry makes) -> the first ids, replay true, no identifier, nothing more made', async () => {
    const ev = randomUUID();
    const owner = { name: 'Omar Rejeu', phone: phone() };
    const admin = { name: 'Lina Rejeu', phone: phone() };
    const first = await create(adm, ev, { name: 'Rejeu Onboarding', owner, admin });
    const firstHash = (await cred(first.adminUserId as string)).pw_hash;
    const again = await create(adm, ev, { name: 'Rejeu Onboarding', owner, admin, hash: pwHash() });
    expect(again).toEqual({ companyId: first.companyId, ownerUserId: first.ownerUserId, adminUserId: first.adminUserId, trialEndsOn: first.trialEndsOn, demoRequestId: null, replay: true });
    expect(again).not.toHaveProperty('login');
    expect(await companiesNamed('Rejeu Onboarding')).toBe(1);
    expect((await cred(first.adminUserId as string)).pw_hash).toBe(firstHash); // the replay's hash went nowhere
    expect(await auditRows(ev)).toHaveLength(1);
    // other content with the same id -> invalid_event; another admin replaying -> invalid_event
    expect(await codeOf(create(adm, ev, { name: 'Rejeu Autre', owner, admin }))).toBe('invalid_event');
  });

  it('refusals keep their codes and leave nothing: same_phone, phone_taken, invalid_phone; a bad name / hash / days -> invalid_input; bad reason rolls everything back', async () => {
    const p = phone();
    const cases: [NonNullable<Parameters<typeof create>[2]>, string][] = [
      [{ owner: { name: 'A', phone: p }, admin: { name: 'B', phone: p } }, 'same_phone'],
      [{ owner: { name: 'A', phone: '0612345678' } }, 'invalid_phone'],
      [{ name: '' }, 'invalid_input'],
      [{ name: 'Nom\navec retour' }, 'invalid_input'],
      [{ hash: 'pas-un-hash' }, 'invalid_input'],
      [{ days: 8 }, 'invalid_input'],
      [{ days: null }, 'invalid_input'],
      [{ owner: { name: 'A' } }, 'invalid_input'],
      [{ owner: ['A', p] }, 'invalid_input'],
      [{ admin: { name: 'B', phone: 612345678 } }, 'invalid_input'],
      [{ reason: 'court' }, 'invalid_input'],
      [{ reason: null }, 'invalid_input'],
    ];
    for (const [o, code] of cases) {
      const ev = randomUUID();
      const name = `Refus ${code} ${ev.slice(0, 8)}`;
      expect(await codeOf(create(adm, ev, { name: o.name ?? name, ...o })), JSON.stringify(o)).toBe(code);
      expect(await companiesNamed(o.name ?? name)).toBe(0);
      expect(await eventRows(ev)).toHaveLength(0);
      expect(await auditRows(ev)).toHaveLength(0);
    }
    const taken = phone();
    await create(adm, randomUUID(), { name: 'Premier Numéro', owner: { name: 'X', phone: taken } });
    expect(await codeOf(create(adm, randomUUID(), { name: 'Second Numéro', admin: { name: 'Y', phone: taken } }))).toBe('phone_taken');
    expect(await companiesNamed('Second Numéro')).toBe(0);
  });
});

describe('T35 convert a demo request', () => {
  it('converted + company_id + status_by in the same transaction; a second convert -> already_converted', async () => {
    const id = await prospect('Hamza');
    const ev = randomUUID();
    const r = await create(adm, ev, { name: 'Converti SARL', demo: id });
    const d = (await t.db.query<Row>('SELECT status, company_id::text AS company_id, status_by IS NOT NULL AS by, status_note FROM public.demo_requests WHERE id = $1', [id]))[0]!;
    expect(d).toEqual({ status: 'converted', company_id: r.companyId, by: true, status_note: REASON });
    expect(r.demoRequestId).toBe(id);
    const a = (await auditRows(ev))[0]!;
    expect(a).toMatchObject({ target: id, before: { demoStatus: 'new' }, after: { demoRequestId: id } });
    expect(await codeOf(create(adm, randomUUID(), { name: 'Converti Deux', demo: id }))).toBe('already_converted');
    expect(await companiesNamed('Converti Deux')).toBe(0);
    expect(await codeOf(create(adm, randomUUID(), { name: 'Converti Trois', demo: randomUUID() }))).toBe('not_found');
  });

  it('atomic: a refused creation (phone taken) or a refused reason leaves the request as it was and no company', async () => {
    const id = await prospect('Imane');
    const taken = phone();
    await create(adm, randomUUID(), { name: 'Numéro Pris', owner: { name: 'X', phone: taken } });
    expect(await codeOf(create(adm, randomUUID(), { name: 'Atomique Un', demo: id, owner: { name: 'Y', phone: taken } }))).toBe('phone_taken');
    expect(await codeOf(create(adm, randomUUID(), { name: 'Atomique Deux', demo: id, reason: 'court' }))).toBe('invalid_input');
    expect(await companiesNamed('Atomique Un')).toBe(0);
    expect(await companiesNamed('Atomique Deux')).toBe(0);
    const d = (await t.db.query<Row>('SELECT status, company_id FROM public.demo_requests WHERE id = $1', [id]))[0]!;
    expect(d).toEqual({ status: 'new', company_id: null });
    // a staff status change can no longer move a converted + linked row (0208 rule kept)
  });
});

describe('a new access sheet', () => {
  it('the owner seat (after a call-back): his phone is the identifier, his hash stored, journal = seat owner; replay -> no identifier', async () => {
    const owner = { name: 'Rachid Rappel', phone: phone() };
    const c = await create(adm, randomUUID(), { name: 'Fiche Propriétaire', owner });
    const ev = randomUUID();
    const hash = pwHash();
    const s = await sheet(adm, ev, c.companyId as string, c.ownerUserId as string, { hash });
    expect(s).toMatchObject({ companyId: c.companyId, userId: c.ownerUserId, login: owner.phone, replay: false });
    expect(await cred(c.ownerUserId as string)).toMatchObject({ pw_hash: hash, pw_temporary: true });
    const a = await auditRows(ev);
    expect(a).toHaveLength(1);
    expect(a[0]).toMatchObject({ action: 'company.issue_sheet', company_id: c.companyId, target: c.ownerUserId, after: { seat: 'owner' } });
    const e = await eventRows(ev);
    for (const txt of [a[0]!.txt, e[0]!.txt]) for (const secret of [hash, owner.phone, owner.phone.slice(-8), 'Rachid']) expect(txt).not.toContain(secret);
    const again = await sheet(adm, ev, c.companyId as string, c.ownerUserId as string, { hash: pwHash() });
    expect(again).toEqual({ companyId: c.companyId, userId: c.ownerUserId, expiresAt: s.expiresAt, replay: true });
    expect((await cred(c.ownerUserId as string)).pw_hash).toBe(hash);
    expect(await auditRows(ev)).toHaveLength(1);
  });

  it('the admin seat: seat member; a person of another company / unknown -> not_found; bad hash or days -> invalid_input', async () => {
    const c = await create(adm, randomUUID(), { name: 'Fiche Membre' });
    const other = await create(adm, randomUUID(), { name: 'Fiche Autre' });
    const ev = randomUUID();
    await sheet(adm, ev, c.companyId as string, c.adminUserId as string);
    expect((await auditRows(ev))[0]).toMatchObject({ after: { seat: 'member' } });
    expect(await codeOf(sheet(adm, randomUUID(), c.companyId as string, other.ownerUserId as string))).toBe('not_found');
    expect(await codeOf(sheet(adm, randomUUID(), c.companyId as string, randomUUID()))).toBe('not_found');
    expect(await codeOf(sheet(adm, randomUUID(), c.companyId as string, c.adminUserId as string, { hash: 'x' }))).toBe('invalid_input');
    expect(await codeOf(sheet(adm, randomUUID(), c.companyId as string, c.adminUserId as string, { days: 0 }))).toBe('invalid_input');
    expect(await codeOf(sheet(adm, randomUUID(), c.companyId as string, c.adminUserId as string, { reason: '​'.repeat(12) }))).toBe('invalid_input');
  });
});

describe('sleeping owners', () => {
  it('lists owners who never activated, phone masked; days 0..365', async () => {
    const owner = { name: 'Driss Dort', phone: phone() };
    const c = await create(adm, randomUUID(), { name: 'Dormeur SARL', owner });
    const rows = await asStaff((q) => q<Row>('SELECT company_id::text AS company_id, owner_name, owner_phone_masked FROM staff.owners_not_activated($1, 0)', [lect]));
    const mine = rows.find((r) => r.company_id === c.companyId);
    expect(mine).toMatchObject({ owner_name: 'Driss Dort' });
    expect(mine!.owner_phone_masked).not.toBe(owner.phone);
    expect(String(mine!.owner_phone_masked)).toContain('•');
    expect(String(mine!.owner_phone_masked).slice(-2)).toBe(owner.phone.slice(-2));
    // 30 days by default: a fresh owner is not listed yet
    const def = await asStaff((q) => q<Row>('SELECT company_id::text AS company_id FROM staff.owners_not_activated($1, NULL)', [lect]));
    expect(def.find((r) => r.company_id === c.companyId)).toBeUndefined();
    for (const d of [-1, 366]) expect(await codeOf(asStaff((q) => q('SELECT * FROM staff.owners_not_activated($1, $2)', [lect, d])))).toBe('invalid_input');
  });
});

describe('0759 "Hors TVA ?" at creation', () => {
  const basisOf = async (companyId: unknown) =>
    (await t.db.query<{ b: string }>('SELECT cost_basis::text AS b FROM public.companies WHERE id = $1', [companyId]))[0]!.b;
  const createVat = (ev: string, name: string, outside: boolean | null, owner = { name: 'Karim Proprio', phone: phone() }, admin = { name: 'Sara Employée', phone: phone() }) =>
    asStaff((q) =>
      q<{ r: Row }>('SELECT staff.create_company_once($1, $2, $3, $4, $5, $6, 7, NULL, $7, $8) AS r', [
        adm, ev, name, JSON.stringify(owner), JSON.stringify(admin), pwHash(), REASON, outside,
      ]),
    ).then((r) => r[0]!.r);

  it('yes -> cost basis ttc (audit says so); no / absent -> ht like every new company; the 9-argument call (default) stays ht', async () => {
    const yes = await createVat(crypto.randomUUID(), 'Auto Entrepreneur Hors TVA', true);
    expect(await basisOf(yes.companyId)).toBe('ttc');
    const no = await createVat(crypto.randomUUID(), 'Société Avec TVA', false);
    expect(await basisOf(no.companyId)).toBe('ht');
    const unset = await createVat(crypto.randomUUID(), 'Société TVA Null', null);
    expect(await basisOf(unset.companyId)).toBe('ht');
    const old = await create(adm, crypto.randomUUID(), { name: 'Société Ancien Appel' });
    expect(await basisOf(old.companyId)).toBe('ht');
    const ev = crypto.randomUUID();
    const again = await createVat(ev, 'Hors TVA Audit', true);
    const [a] = await auditRows(ev);
    expect(a!.after).toMatchObject({ companyId: again.companyId, costBasis: 'ttc' });
  });

  it('replay with the same answer returns the same company; the other answer is another request (refused, nothing made)', async () => {
    const ev = crypto.randomUUID();
    const owner = { name: 'Karim Proprio', phone: phone() };
    const admin = { name: 'Sara Employée', phone: phone() };
    const first = await createVat(ev, 'Hors TVA Rejeu', true, owner, admin);
    const replay = await createVat(ev, 'Hors TVA Rejeu', true, owner, admin);
    expect(replay.companyId).toBe(first.companyId);
    expect(replay.replay).toBe(true);
    expect(await codeOf(createVat(ev, 'Hors TVA Rejeu', false, owner, admin))).toBe('invalid_event');
    expect(await companiesNamed('Hors TVA Rejeu')).toBe(1);
    expect(await basisOf(first.companyId)).toBe('ttc');
  });
});
