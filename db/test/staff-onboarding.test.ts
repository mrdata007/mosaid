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

describe('1360 one-click demo conversion: one person, the file, the warnings', () => {
  const createOne = (ev: string, o: { name?: string; owner?: Seat; demo?: string | null; reason?: string } = {}) =>
    asStaff((q) =>
      q<{ r: Row }>('SELECT staff.create_company_once($1, $2, $3, $4, NULL, $5, 7, $6, $7) AS r', [
        adm, ev, o.name ?? 'Seul Maître SARL', JSON.stringify(o.owner ?? { name: 'Omar Seul', phone: phone() }), pwHash(), o.demo ?? null, o.reason ?? REASON,
      ]),
    ).then((r) => r[0]!.r);
  async function fileProspect(first: string, extra: Record<string, unknown>): Promise<string> {
    const id = await prospect(first);
    const sets = Object.keys(extra).map((k, i) => `${k} = $${i + 2}`).join(', ');
    await t.db.query(`UPDATE public.demo_requests SET ${sets} WHERE id = $1`, [id, ...Object.values(extra)]);
    return id;
  }
  const review = (id: string, th = adm) => asStaff((q) => q<{ r: Row }>('SELECT staff.demo_review($1, $2) AS r', [th, id])).then((r) => r[0]!.r);

  it('one person: ONE user, owner role, his own sheet at once; request converted in the same transaction; journal row', async () => {
    const tel = phone();
    const id = await fileProspect('Omar', { phone: tel, trade: 'atelier', lang: 'ar', setup_self: true });
    const ev = randomUUID();
    const r = await createOne(ev, { name: 'Seul Maître SARL', owner: { name: 'Omar Seul', phone: tel }, demo: id });
    expect(r).toMatchObject({ replay: false, login: tel, demoRequestId: id });
    expect(r.adminUserId).toBe(r.ownerUserId);
    const members = await t.db.query<{ user_id: string; is_owner: boolean }>(
      'SELECT m.user_id::text AS user_id, r.is_owner FROM public.memberships m JOIN public.company_roles r ON r.id = m.role_id WHERE m.company_id = $1',
      [r.companyId],
    );
    expect(members).toEqual([{ user_id: r.ownerUserId, is_owner: true }]);
    const c = await cred(String(r.ownerUserId));
    expect(c.phone_e164).toBe(tel);
    expect(c.pw_temporary).toBe(true);
    expect(c.pw_hash).toMatch(/^argon2id\$/);
    const d = (await t.db.query<Row>('SELECT status, company_id::text AS company_id FROM public.demo_requests WHERE id = $1', [id]))[0]!;
    expect(d).toEqual({ status: 'converted', company_id: r.companyId });
    // the file's trade and language: atelier -> sector fabrication, the owner's language ar
    expect((await t.db.query<{ s: string }>('SELECT sector AS s FROM public.company_sectors WHERE company_id = $1', [r.companyId])).map((x) => x.s)).toEqual(['fabrication']);
    expect((await t.db.query<{ l: string }>('SELECT preferred_language AS l FROM public.users WHERE id = $1', [r.ownerUserId]))[0]!.l).toBe('ar');
    const [a] = await auditRows(ev);
    expect(a).toMatchObject({ action: 'company.create', target: id, after: { onePerson: true, sector: 'fabrication', language: 'ar', adminUserId: r.ownerUserId } });
    for (const secret of [tel, tel.slice(-8), 'Omar Seul', 'argon2id']) expect(a!.txt, secret).not.toContain(secret);
    const ev2 = (await eventRows(ev))[0]!;
    expect(ev2.txt).not.toContain(tel);
    // replay: the first ids, no identifier, nothing more made; a second convert -> already_converted
    const again = await createOne(ev, { name: 'Seul Maître SARL', owner: { name: 'Omar Seul', phone: tel }, demo: id });
    expect(again).toMatchObject({ replay: true, companyId: r.companyId });
    expect(again.login).toBeUndefined();
    expect(await codeOf(createOne(randomUUID(), { name: 'Seul Deux', demo: id }))).toBe('already_converted');
    expect(await companiesNamed('Seul Deux')).toBe(0);
  });

  it('one person: refusals keep their codes (phone_taken, invalid_phone, invalid_input) and roles (admin only), nothing made', async () => {
    const taken = phone();
    await createOne(randomUUID(), { name: 'Prend Le Numéro', owner: { name: 'Premier', phone: taken } });
    expect(await codeOf(createOne(randomUUID(), { name: 'Seul Pris', owner: { name: 'Second', phone: taken } }))).toBe('phone_taken');
    expect(await codeOf(createOne(randomUUID(), { name: 'Seul Faux', owner: { name: 'Second', phone: '0612' } }))).toBe('invalid_phone');
    expect(await codeOf(createOne(randomUUID(), { name: 'Seul Vide', owner: { name: ' ', phone: phone() } }))).toBe('invalid_input');
    expect(await codeOf(createOne(randomUUID(), { name: 'Seul Raison', reason: 'court' }))).toBe('invalid_input');
    for (const n of ['Seul Pris', 'Seul Faux', 'Seul Vide', 'Seul Raison']) expect(await companiesNamed(n)).toBe(0);
    for (const th of [lect, expl]) {
      const code = await codeOf(
        asStaff((q) =>
          q('SELECT staff.create_company_once($1, $2, $3, $4, NULL, $5, 7, NULL, $6)', [th, randomUUID(), 'Seul Role', JSON.stringify({ name: 'R', phone: phone() }), pwHash(), REASON]),
        ),
      );
      expect(code).toBe('forbidden_role');
    }
    expect(await companiesNamed('Seul Role')).toBe(0);
  });

  it('a one-person and a two-person request with the same event never replay each other', async () => {
    const ev = randomUUID();
    const owner = { name: 'Karim Proprio', phone: phone() };
    await createOne(ev, { name: 'Rejeu Croisé', owner });
    expect(await codeOf(create(adm, ev, { name: 'Rejeu Croisé', owner }))).toBe('invalid_event');
  });

  it('two-person path from a demo request unchanged: owner asleep, admin with the sheet, no onePerson in the journal', async () => {
    const id = await fileProspect('Rachid', { phone: phone(), setup_self: false, setup_name: 'Aide Rachid', setup_phone: phone() });
    const ev = randomUUID();
    const r = await create(adm, ev, { name: 'Deux Personnes SARL', demo: id });
    expect(r.adminUserId).not.toBe(r.ownerUserId);
    expect((await cred(String(r.ownerUserId))).pw_hash).toBeNull();
    const [a] = await auditRows(ev);
    expect(a!.after).not.toHaveProperty('onePerson');
  });

  it('warnings: an ICE already converted or an e-mail already on an account needs the reason to say so', async () => {
    const first = await prospect('Iceberg');
    const dupIce = (await t.db.query<{ ice: string }>('SELECT ice FROM public.demo_requests WHERE id = $1', [first]))[0]!.ice;
    await createOne(randomUUID(), { name: 'Iceberg Un', demo: first });
    const second = await fileProspect('Iceberg', { ice: dupIce });
    expect(await codeOf(createOne(randomUUID(), { name: 'Iceberg Deux', demo: second }))).toBe('reason_must_mention');
    expect(await companiesNamed('Iceberg Deux')).toBe(0);
    const ok = await createOne(randomUUID(), { name: 'Iceberg Deux', demo: second, reason: 'même ICE que Iceberg Un : filiale, vérifié au téléphone' });
    expect(ok.companyId).toBeTruthy();

    const mailer = await prospect('Mailer');
    const email = (await t.db.query<{ email: string }>('SELECT email FROM public.demo_requests WHERE id = $1', [mailer]))[0]!.email;
    const other = await createOne(randomUUID(), { name: 'Compte Existant' });
    await t.db.query('UPDATE auth.credentials SET email = $1 WHERE user_id = $2', [email, other.ownerUserId]);
    expect(await codeOf(createOne(randomUUID(), { name: 'Mailer SARL', demo: mailer }))).toBe('reason_must_mention');
    const ok2 = await createOne(randomUUID(), { name: 'Mailer SARL', demo: mailer, reason: 'e-mail déjà sur un compte : même gérant, vérifié' });
    expect(ok2.companyId).toBeTruthy();
  });

  it('demo_review (admin only): phone taken (company + masked), ICE converted, e-mail on account, sibling requests', async () => {
    const tel = phone();
    await createOne(randomUUID(), { name: 'Déjà Client', owner: { name: 'Client', phone: tel } });
    const a = await fileProspect('Revue', { phone: tel });
    const rIce = (await t.db.query<{ ice: string }>('SELECT ice FROM public.demo_requests WHERE id = $1', [a]))[0]!.ice;
    const sib = await fileProspect('Revue', { ice: rIce, email: `autre${rIce}@exemple.test` });
    const r = await review(a);
    expect(r.phoneTaken).toEqual({ companyName: 'Déjà Client', phoneMasked: expect.any(String) });
    expect(String((r.phoneTaken as Row).phoneMasked)).not.toContain(tel.slice(-6));
    expect(r.setupPhoneTaken).toBeNull();
    expect(r.iceConverted).toEqual([]);
    expect(r.emailOnAccount).toBe(false);
    expect(r.siblings).toEqual([expect.objectContaining({ id: sib, status: 'new', sameIce: true, sameEmail: false, samePhone: false })]);
    for (const th of [lect, expl]) expect(await codeOf(review(a, th))).toBe('forbidden_role');
    expect(await codeOf(review(randomUUID()))).toBe('not_found');
  });
});

describe('1360 review fixes (Fable F1, F3, F6)', () => {
  const createOne = (ev: string, o: { name?: string; owner?: Seat; demo?: string | null; reason?: string } = {}) =>
    asStaff((q) =>
      q<{ r: Row }>('SELECT staff.create_company_once($1, $2, $3, $4, NULL, $5, 7, $6, $7) AS r', [
        adm, ev, o.name ?? 'Seul Revue SARL', JSON.stringify(o.owner ?? { name: 'Omar Revue', phone: phone() }), pwHash(), o.demo ?? null, o.reason ?? REASON,
      ]),
    ).then((r) => r[0]!.r);
  const setFile = (id: string, extra: Record<string, unknown>) =>
    t.db.query(`UPDATE public.demo_requests SET ${Object.keys(extra).map((k, i) => `${k} = $${i + 2}`).join(', ')} WHERE id = $1`, [id, ...Object.values(extra)]);

  it('F1: a company name holding "ice" / "mail" inside a word never satisfies the guard; the whole word does', async () => {
    const first = await prospect('Atlas');
    await createOne(randomUUID(), { name: 'Atlas Un', demo: first });
    const ice = (await t.db.query<{ ice: string }>('SELECT ice FROM public.demo_requests WHERE id = $1', [first]))[0]!.ice;
    const second = await prospect('AtlasBis');
    await setFile(second, { ice, company_name: 'Atlas Services SARL' });
    for (const reason of ['Demande de démo du 05/12/2026 (Atlas Services SARL)', 'Demande de démo du 05/12/2026 (Office Justice Iceberg)']) {
      expect(await codeOf(createOne(randomUUID(), { name: 'Atlas Services SARL', demo: second, reason })), reason).toBe('reason_must_mention');
    }
    expect(await companiesNamed('Atlas Services SARL')).toBe(0);

    const mailer = await prospect('Courrier');
    const email = (await t.db.query<{ email: string }>('SELECT email FROM public.demo_requests WHERE id = $1', [mailer]))[0]!.email;
    const other = await createOne(randomUUID(), { name: 'Compte Courrier' });
    await t.db.query('UPDATE auth.credentials SET email = $1 WHERE user_id = $2', [email, other.ownerUserId]);
    const bad = 'Demande de démo du 05/12/2026 (Office Mailing SARL)';
    expect(await codeOf(createOne(randomUUID(), { name: 'Office Mailing SARL', demo: mailer, reason: bad }))).toBe('reason_must_mention');
    const good = await createOne(randomUUID(), { name: 'Office Mailing SARL', demo: mailer, reason: `${bad} : email déjà sur un compte, même gérant` });
    expect(good.companyId).toBeTruthy();
  });

  it('F3: the form language goes to the set-up person when the requester is not the owner', async () => {
    const id = await prospect('Employe');
    await setFile(id, { lang: 'ar', requester_is_owner: false });
    const r = await create(adm, randomUUID(), { name: 'Langue Employé SARL', demo: id });
    const langOf = async (u: unknown) => (await t.db.query<{ l: string | null }>('SELECT preferred_language AS l FROM public.users WHERE id = $1', [u]))[0]!.l;
    expect(await langOf(r.adminUserId)).toBe('ar');
    expect(await langOf(r.ownerUserId)).toBeNull();
  });

  it('F6: the one-person owner is on the not-activated list and owner recovery refuses him until he activates; then it works', async () => {
    const tel = phone();
    const r = await createOne(randomUUID(), { name: 'Seul Recup SARL', owner: { name: 'Omar Recup', phone: tel } });
    const sleeping = async () =>
      (await asStaff((q) => q<{ owner_user_id: string }>('SELECT owner_user_id::text AS owner_user_id FROM staff.owners_not_activated($1, 0)', [adm]))).map((x) => x.owner_user_id);
    const recover = () =>
      t.db.query<{ channel: string }>('SELECT channel FROM auth.start_owner_recovery($1, $2, $3, true)', [tel, tokenHash(), tokenHash()]);
    await t.db.query(`UPDATE auth.credentials SET recovery_channel = 'sms' WHERE user_id = $1`, [r.ownerUserId]);
    expect(await sleeping()).toContain(r.ownerUserId);
    expect(await recover()).toEqual([]);
    // activation = what his first sign-in leaves (0194 app._seat_activated: a device, a PIN or an e-mail): his PIN
    await t.db.query(`UPDATE auth.credentials SET pin_hash = 'scrypt$h', pin_salt = 's', pin_set_at = now() WHERE user_id = $1`, [r.ownerUserId]);
    expect(await sleeping()).not.toContain(r.ownerUserId);
    expect(await recover()).toEqual([{ channel: 'sms' }]);
  });
});
