// 1380: the activation LINK at the database. Created with the company (from a demo request, no sheet), bound to one
// seat, the token never stored (only its SHA-256), 7 days, single use; the phone typed on the page is counted BEFORE
// it is compared and 5 wrong = dead; peek consumes nothing; a right phone makes the browser the person's device with
// must_setup (the existing set-up then walks on); the e-mail of the request becomes the seat's verified e-mail;
// a re-send revokes the old link (5 a day at most); an access sheet revokes it too; a seat that finished its set-up
// is refused; the journal and admin_events hold no address, phone or token; the reminder job's four functions
// (48 h and 24 h before expiry keep the SAME deadline, the "expired" mail once). Hashes are placeholders in the API's
// format; the real argon2 and the HTTP flow are in api/test/activation-links.test.ts. Invented data only.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Db } from '../src/db.js';
import { createTestDb, type TestDb } from '../src/testing.js';

let t: TestDb;

const hex = (n: number) => randomBytes(n).toString('hex');
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const staffHash = () => `scrypt$1024$8$1$${hex(32)}`;
const pwHash = () => `argon2id$19456$2$1$${hex(16)}$${hex(32)}`;
const mail = (name: string) => `${name.replace(/_/g, '-')}@mosaid.test`;
const REASON = 'demande vérifiée, propriétaire joint par téléphone';

const asStaff = <T>(fn: (q: Db['query']) => Promise<T>) =>
  t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_staff');
    return fn(q);
  });
const asAuth = <T>(fn: (q: Db['query']) => Promise<T>) =>
  t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_auth');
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
const sql = <T = Record<string, unknown>>(text: string, params: unknown[] = []) => t.db.query<T>(text, params);

async function createStaff(login: string, role: 'lecture' | 'exploitation' | 'admin'): Promise<void> {
  const r = await sql<{ id: string }>('SELECT staff.create_staff($1, $2, $3, $4, $5) AS id', [mail(login), `Nom ${login}`, role, staffHash(), hex(16)]);
  await sql('UPDATE staff.staff_users SET pw_temporary = false WHERE id = $1', [r[0]!.id]);
}
async function login(name: string): Promise<string> {
  const th = sha(randomUUID());
  await asStaff(async (q) => {
    await q('SELECT state FROM staff.begin_login($1, $2)', [mail(name), '10.0.0.9']);
    return q('SELECT * FROM staff.finish_login($1, true, $2, $3)', [mail(name), th, '10.0.0.9']);
  });
  return th;
}

let phoneSeq = 71_000_000;
const phone = () => `+2126${String(phoneSeq++).padStart(8, '0')}`;
let iceSeq = 400_000_000_000_000;
let seq = 0;
async function prospect(o: { lang?: string | null; isOwner?: boolean | null } = {}): Promise<{ id: string; email: string }> {
  iceSeq++;
  seq++;
  const email = `demande${seq}.${iceSeq}@exemple.test`;
  const r = await sql<{ id: string }>(
    `INSERT INTO public.demo_requests (first_name, last_name, email, company_size, company_name, ice, lang, requester_is_owner)
     VALUES ('Karim', 'Testeur', $1, '1-10', $2, $3, $4, $5) RETURNING id::text AS id`,
    [email, `Société Lien ${seq}`, String(iceSeq), o.lang === undefined ? 'fr' : o.lang, o.isOwner === undefined ? true : o.isOwner],
  );
  return { id: r[0]!.id, email };
}

type Row = Record<string, unknown>;
interface Made {
  token: string;
  tokenHash: string;
  r: Row;
  companyId: string;
  ownerUserId: string;
  adminUserId: string;
  linkUser: string;
  ownerPhone: string;
  adminPhone: string | null;
  email: string;
  event: string;
}

const newToken = () => randomBytes(32).toString('base64url');
/** A sealed token as the admin program writes it (RSA-OAEP, base64): the database only checks its shape; the real seal is in api/test. */
const sealed = () => randomBytes(256).toString('base64');
/** The customer API's sender: claim what is due, answer each row (error null = the provider took it). */
async function senderPass(error: string | null = null, limit = 50): Promise<Row[]> {
  const rows = await asAuth((q) => q<Row>('SELECT * FROM auth.activation_outbox_claim($1)', [limit]));
  for (const r of rows) await asAuth((q) => q('SELECT auth.activation_outbox_done($1, $2)', [r.outbox_id, error]));
  return rows;
}
const outbox = (companyId: string) =>
  sql<Row>('SELECT o.* FROM auth.activation_outbox o JOIN auth.activation_links l ON l.id = o.link_id WHERE l.company_id = $1 ORDER BY o.created_at, o.id', [companyId]);

/** Create a company from a request in link mode (no sheet). */
async function createLinked(adm: string, o: { one?: boolean; to?: 'owner' | 'admin'; lang?: string | null; isOwner?: boolean | null; reason?: string } = {}): Promise<Made> {
  const p = await prospect({ lang: o.lang, isOwner: o.isOwner });
  const token = newToken();
  const ownerPhone = phone();
  const adminPhone = o.one === false ? phone() : null;
  const event = randomUUID();
  const r = (
    await asStaff((q) =>
      q<{ r: Row }>('SELECT staff.create_company_once($1, $2, $3, $4, $5, NULL, 7, $6, $7, false, $8, $9, $10) AS r', [
        adm,
        event,
        `Société Lien ${seq}`,
        JSON.stringify({ name: 'Karim Testeur', phone: ownerPhone }),
        adminPhone ? JSON.stringify({ name: 'Sara Employée', phone: adminPhone }) : null,
        p.id,
        o.reason ?? REASON,
        sha(token),
        o.to ?? 'owner',
        sealed(),
      ]),
    )
  )[0]!.r;
  const act = r.activation as Row;
  return {
    token,
    tokenHash: sha(token),
    r,
    companyId: String(r.companyId),
    ownerUserId: String(r.ownerUserId),
    adminUserId: String(r.adminUserId),
    linkUser: String(act.userId),
    ownerPhone,
    adminPhone,
    email: p.email,
    event,
  };
}

const peek = (tokenHash: string) => asAuth((q) => q<{ live: boolean; company_name: string | null }>('SELECT * FROM auth.activation_peek($1)', [tokenHash])).then((r) => r[0]!);
const redeem = (tokenHash: string, ph: string, secret = hex(32), temp = pwHash()) =>
  asAuth((q) => q<{ outcome: string; email: string | null }>('SELECT * FROM auth.redeem_activation($1, $2, $3, $4)', [tokenHash, ph, sha(secret), temp])).then((r) => ({ ...r[0]!, secret }));
const link = (tokenHash: string) => sql<Row>('SELECT * FROM auth.activation_links WHERE token_hash = $1', [tokenHash]).then((r) => r[0]!);
const statusOf = (th: string, company: string) =>
  asStaff((q) => q<Row>('SELECT * FROM staff.activation_statuses($1, $2::uuid[])', [th, [company]]));
const sheet = (th: string, company: string, user: string) =>
  asStaff((q) => q<{ r: Row }>('SELECT staff.issue_sheet_once($1, $2, $3, $4, $5, 7, $6) AS r', [th, randomUUID(), company, user, pwHash(), REASON])).then((r) => r[0]!.r);
const resend = (th: string, m: { companyId: string; linkUser: string }, o: { hash?: string; email?: string | null; event?: string; days?: number } = {}) =>
  asStaff((q) =>
    q<{ r: Row }>('SELECT staff.resend_activation_once($1, $2, $3, $4, $5, $6, $7, $8, $9) AS r', [
      th,
      o.event ?? randomUUID(),
      m.companyId,
      m.linkUser,
      o.hash ?? sha(newToken()),
      sealed(),
      o.days ?? 7,
      o.email ?? null,
      REASON,
    ]),
  ).then((r) => r[0]!.r);

let adm = '';
let lect = '';

beforeAll(async () => {
  t = await createTestDb();
  await createStaff('l_adm', 'admin');
  await createStaff('l_lect', 'lecture');
  adm = await login('l_adm');
  lect = await login('l_lect');
}, 600_000);
afterAll(async () => {
  await t.db.close();
});

describe('1380 the link is made with the company, bound to one seat, token never stored', () => {
  it('one person: no sheet, the owner seat holds a phone and nothing else; one link row, only the SHA-256 of the token', async () => {
    const m = await createLinked(adm, { one: true });
    expect(m.linkUser).toBe(m.ownerUserId);
    expect(m.adminUserId).toBe(m.ownerUserId);
    const cred = (await sql<Row>('SELECT phone_e164, pw_hash, pin_hash, email FROM auth.credentials WHERE user_id = $1', [m.ownerUserId]))[0]!;
    expect(cred).toMatchObject({ phone_e164: m.ownerPhone, pw_hash: null, pin_hash: null, email: null });
    const rows = await sql<Row>('SELECT * FROM auth.activation_links WHERE company_id = $1', [m.companyId]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ kind: 'first', user_id: m.ownerUserId, email: m.email, token_hash: m.tokenHash, used_at: null, revoked_at: null, wrong_tries: 0 });
    // 7 days, as an access sheet
    const days = (new Date(String(rows[0]!.expires_at)).getTime() - new Date(String(rows[0]!.created_at)).getTime()) / 86_400_000;
    expect(days).toBeCloseTo(7, 1);
    // the clear token is nowhere in the row (a column holding it would show up here)
    expect(JSON.stringify(rows[0])).not.toContain(m.token);
    // the request is converted in the same transaction
    expect((await sql<Row>('SELECT status, company_id::text AS c FROM public.demo_requests WHERE email = $1', [m.email]))[0]).toMatchObject({ status: 'converted', c: m.companyId });
  });

  it('the answer says who the link is for (address MASKED); admin_events and the journal hold no address, phone, name or token', async () => {
    const m = await createLinked(adm, { one: true });
    expect(m.r.activation).toMatchObject({ emailMasked: `${m.email[0]}***@exemple.test`, userId: m.ownerUserId });
    expect(JSON.stringify(m.r)).not.toContain(m.email);
    // one outbox row waits with a sealed token, and holds no address, name or company
    const q = await outbox(m.companyId);
    expect(q).toHaveLength(1);
    expect(q[0]).toMatchObject({ kind: 'link', done_at: null, claimed_at: null });
    expect(String(q[0]!.sealed_token)).toMatch(/^[A-Za-z0-9+/]{300,}={0,2}$/);
    expect(JSON.stringify(q[0])).not.toContain(m.email);
    expect(JSON.stringify(q[0])).not.toContain('Karim');
    const ev = (await sql<{ txt: string }>('SELECT to_jsonb(e)::text AS txt FROM staff.admin_events e WHERE client_event_id = $1', [m.event]))[0]!.txt;
    const au = (await sql<{ txt: string }>('SELECT to_jsonb(a)::text AS txt FROM staff.audit_log a WHERE client_event_id = $1', [m.event]))[0]!.txt;
    for (const txt of [ev, au]) {
      expect(txt).not.toContain(m.email);
      expect(txt).not.toContain(m.ownerPhone);
      expect(txt).not.toContain(m.token);
      expect(txt).not.toContain(m.tokenHash);
      expect(txt).not.toContain('Karim');
    }
    expect(au).toContain('activationLinkId');
    // a replay of the same click answers no recipient (and makes no second link, no second outbox row)
    const reqId = (await sql<{ id: string }>('SELECT id::text AS id FROM public.demo_requests WHERE email = $1', [m.email]))[0]!.id;
    const again = (
      await asStaff((q) =>
        q<{ r: Row }>('SELECT staff.create_company_once($1, $2, $3, $4, $5, NULL, 7, $6, $7, false, $8, $9, $10) AS r', [
          adm, m.event, `Société Lien ${seq}`, JSON.stringify({ name: 'Karim Testeur', phone: m.ownerPhone }), null, reqId, REASON, m.tokenHash, 'owner', sealed(),
        ]),
      )
    )[0]!.r;
    expect(again).toMatchObject({ replay: true });
    expect(again.activation).toBeUndefined();
    expect(await sql('SELECT 1 FROM auth.activation_links WHERE company_id = $1', [m.companyId])).toHaveLength(1);
    expect(await outbox(m.companyId)).toHaveLength(1);
  });

  it('two people: the link goes to the seat named (case C: the set-up person; case B: the owner), the other seat sleeps', async () => {
    const c = await createLinked(adm, { one: false, to: 'admin', isOwner: false });
    expect(c.linkUser).toBe(c.adminUserId);
    expect(c.linkUser).not.toBe(c.ownerUserId);
    expect((await sql<Row>('SELECT pw_hash FROM auth.credentials WHERE user_id = ANY($1::uuid[])', [[c.ownerUserId, c.adminUserId]])).every((x) => x.pw_hash === null)).toBe(true);
    const b = await createLinked(adm, { one: false, to: 'owner', isOwner: true });
    expect(b.linkUser).toBe(b.ownerUserId);
    // the owner of case C is still asleep: owner recovery refuses him (never activated)
    expect((await sql<{ a: boolean }>('SELECT app._seat_activated($1, $2) AS a', [c.companyId, c.ownerUserId]))[0]!.a).toBe(false);
  });

  it('without a link a sheet is mandatory (a NULL hash alone creates nothing); the link mode needs a request, no sheet, a well-formed hash', async () => {
    const p = await prospect();
    const call = (args: unknown[]) =>
      codeOf(asStaff((q) => q('SELECT staff.create_company_once($1, $2, $3, $4, $5, $6, 7, $7, $8, false, $9, $10, $11)', args)));
    const owner = JSON.stringify({ name: 'Karim', phone: phone() });
    // no hash, no link
    expect(await call([adm, randomUUID(), 'Sans Rien', owner, null, null, p.id, REASON, null, null, null])).toBe('invalid_input');
    // a link with a sheet
    expect(await call([adm, randomUUID(), 'Les Deux', owner, null, pwHash(), p.id, REASON, sha('x'), 'owner', sealed()])).toBe('invalid_input');
    // a link without a request
    expect(await call([adm, randomUUID(), 'Sans Demande', owner, null, null, null, REASON, sha('x'), 'owner', sealed()])).toBe('invalid_input');
    // a bad hash, a bad seat
    expect(await call([adm, randomUUID(), 'Mauvais Hash', owner, null, null, p.id, REASON, 'abc', 'owner', sealed()])).toBe('invalid_input');
    expect(await call([adm, randomUUID(), 'Mauvais Siege', owner, null, null, p.id, REASON, sha('x'), 'boss', sealed()])).toBe('invalid_input');
    // the link needs its sealed token, in the right shape; a sealed token without a link is refused too
    expect(await call([adm, randomUUID(), 'Sans Scelle', owner, null, null, p.id, REASON, sha('x'), 'owner', null])).toBe('invalid_input');
    expect(await call([adm, randomUUID(), 'Scelle Court', owner, null, null, p.id, REASON, sha('x'), 'owner', 'abc'])).toBe('invalid_input');
    expect(await call([adm, randomUUID(), 'Scelle Seul', owner, null, pwHash(), p.id, REASON, null, null, sealed()])).toBe('invalid_input');
    expect((await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.companies WHERE name IN ('Sans Rien', 'Les Deux', 'Sans Demande', 'Mauvais Hash', 'Mauvais Siege', 'Sans Scelle', 'Scelle Court', 'Scelle Seul')`))[0]!.n).toBe(0);
    // a lecture session cannot create
    expect(await codeOf(asStaff((q) => q('SELECT staff.create_company_once($1, $2, $3, $4, NULL, NULL, 7, $5, $6, false, $7, $8, $9)', [lect, randomUUID(), 'Lecture', owner, p.id, REASON, sha('y'), 'owner', sealed()])))).toBe('forbidden_role');
  });
});

describe('1380 peek consumes nothing; the phone is counted before it is compared', () => {
  it('peek: live + company name, marks opened_at once, changes nothing else; unknown token = not live', async () => {
    const m = await createLinked(adm, { one: true });
    expect(await peek(m.tokenHash)).toMatchObject({ live: true, company_name: expect.stringContaining('Société Lien') });
    const first = await link(m.tokenHash);
    expect(first.opened_at).not.toBeNull();
    expect(first).toMatchObject({ used_at: null, wrong_tries: 0, revoked_at: null });
    await peek(m.tokenHash);
    expect((await link(m.tokenHash)).opened_at).toEqual(first.opened_at);
    expect(await peek(sha('inconnu'))).toEqual({ live: false, company_name: null });
    // 20 page loads later: still redeemable
    for (let i = 0; i < 20; i++) await peek(m.tokenHash);
    expect((await redeem(m.tokenHash, m.ownerPhone)).outcome).toBe('ok');
  });

  it('wrong phone x4 then the right one works; five wrong = dead for good (even with the right phone)', async () => {
    const m = await createLinked(adm, { one: true });
    for (let i = 0; i < 4; i++) expect((await redeem(m.tokenHash, phone())).outcome).toBe('wrong_phone');
    expect((await link(m.tokenHash)).wrong_tries).toBe(4);
    const n = await createLinked(adm, { one: true });
    for (let i = 0; i < 4; i++) expect((await redeem(n.tokenHash, phone())).outcome).toBe('wrong_phone');
    expect((await redeem(n.tokenHash, phone())).outcome).toBe('dead'); // the 5th wrong try kills it
    expect(await link(n.tokenHash)).toMatchObject({ wrong_tries: 5, revoked_reason: 'tries' });
    expect((await redeem(n.tokenHash, n.ownerPhone)).outcome).toBe('dead');
    expect((await peek(n.tokenHash)).live).toBe(false);
    // the seat got nothing: no password, no device
    expect((await sql<Row>('SELECT pw_hash FROM auth.credentials WHERE user_id = $1', [n.ownerUserId]))[0]!.pw_hash).toBeNull();
    expect(await sql('SELECT 1 FROM public.enrolled_devices WHERE user_id = $1', [n.ownerUserId])).toHaveLength(0);
    // the right phone on the 5th try still opens the first link of the other test
    expect((await redeem(m.tokenHash, m.ownerPhone)).outcome).toBe('ok');
  });

  it("another seat's phone (the owner's, on the set-up person's link) is a wrong phone", async () => {
    const m = await createLinked(adm, { one: false, to: 'admin', isOwner: false });
    expect((await redeem(m.tokenHash, m.ownerPhone)).outcome).toBe('wrong_phone');
    expect((await redeem(m.tokenHash, m.adminPhone!)).outcome).toBe('ok');
  });

  it('a malformed argument raises (the API never sends one), and a wrong try raises nothing: the counter commits', async () => {
    expect(await codeOf(asAuth((q) => q('SELECT * FROM auth.redeem_activation($1, $2, $3, $4)', ['x', phone(), sha('s'), pwHash()])))).toBe('invalid_event');
    expect(await codeOf(asAuth((q) => q('SELECT * FROM auth.redeem_activation($1, $2, $3, $4)', [sha('x'), phone(), 'nothex', pwHash()])))).toBe('invalid_event');
    expect(await codeOf(asAuth((q) => q('SELECT * FROM auth.redeem_activation($1, $2, $3, $4)', [sha('x'), phone(), sha('s'), 'not-a-hash'])))).toBe('invalid_event');
    expect(await codeOf(asAuth((q) => q('SELECT * FROM auth.activation_peek($1)', ['x'])))).toBe('invalid_event');
  });
});

describe('1380 a right phone: the single use, the device, the set-up', () => {
  it('ok once: this browser is the person\'s device with must_setup and 24 h; the request address is the seat\'s verified e-mail; second use dead', async () => {
    const m = await createLinked(adm, { one: true });
    const r = await redeem(m.tokenHash, m.ownerPhone);
    expect(r).toMatchObject({ outcome: 'ok', email: m.email });
    const dev = (
      await sql<Row>(
        `SELECT ds.must_setup, ds.may_set_pin, round(extract(epoch FROM (ds.confirm_until - now())) / 3600)::int AS hours
           FROM auth.device_secrets ds JOIN public.enrolled_devices d ON d.id = ds.device_id WHERE d.user_id = $1 AND d.revoked_at IS NULL`,
        [m.ownerUserId],
      )
    )[0]!;
    expect(dev).toMatchObject({ must_setup: true, may_set_pin: true, hours: 24 });
    const cred = (await sql<Row>('SELECT email, email_verified_at, pw_temporary, pw_expires_at <= now() AS consumed FROM auth.credentials WHERE user_id = $1', [m.ownerUserId]))[0]!;
    expect(cred).toMatchObject({ email: m.email, pw_temporary: true, consumed: true });
    expect(cred.email_verified_at).not.toBeNull();
    expect((await link(m.tokenHash)).used_at).not.toBeNull();
    // events as after a sheet
    const kinds = (await sql<{ kind: string }>('SELECT kind FROM auth.events WHERE user_id = $1 ORDER BY id', [m.ownerUserId])).map((e) => e.kind);
    expect(kinds).toEqual(expect.arrayContaining(['member_created', 'credentials_issued', 'web_device_by_password', 'account_activated']));
    // replay: dead, the same answer as an unknown token, nothing more is made
    expect((await redeem(m.tokenHash, m.ownerPhone)).outcome).toBe('dead');
    expect((await redeem(sha('inconnu'), m.ownerPhone)).outcome).toBe('dead');
    expect((await peek(m.tokenHash)).live).toBe(false);
    expect(await sql('SELECT 1 FROM public.enrolled_devices WHERE user_id = $1', [m.ownerUserId])).toHaveLength(1);
  });

  it('the existing set-up walks on from this browser: setup_context, finish_setup (e-mail kept verified when unchanged), then the PIN', async () => {
    const m = await createLinked(adm, { one: true });
    const r = await redeem(m.tokenHash, m.ownerPhone);
    const ctx = await asAuth((q) => q<Row>('SELECT display_name, phone_e164, email, company_name FROM auth.setup_context($1)', [sha(r.secret)]));
    expect(ctx[0]).toMatchObject({ display_name: 'Karim Testeur', phone_e164: m.ownerPhone, email: m.email });
    const done = await asAuth((q) => q<{ needs_pin: boolean }>('SELECT needs_pin FROM auth.finish_setup($1, $2, $3)', [sha(r.secret), m.email, pwHash()]));
    expect(done).toEqual([{ needs_pin: true }]);
    const cred = (await sql<Row>('SELECT email, email_verified_at, pw_temporary FROM auth.credentials WHERE user_id = $1', [m.ownerUserId]))[0]!;
    expect(cred).toMatchObject({ email: m.email, pw_temporary: false });
    expect(cred.email_verified_at).not.toBeNull(); // the same address: still verified
    // the seat is activated now (owner recovery works, he leaves the not-activated list)
    expect((await sql<{ a: boolean }>('SELECT app._seat_activated($1, $2) AS a', [m.companyId, m.ownerUserId]))[0]!.a).toBe(true);
    // another address typed in the set-up is NOT verified (finish_setup's own rule)
    const o = await createLinked(adm, { one: true });
    const r2 = await redeem(o.tokenHash, o.ownerPhone);
    await asAuth((q) => q('SELECT needs_pin FROM auth.finish_setup($1, $2, $3)', [sha(r2.secret), 'autre.adresse@exemple.test', pwHash()]));
    const c2 = (await sql<Row>('SELECT email, email_verified_at FROM auth.credentials WHERE user_id = $1', [o.ownerUserId]))[0]!;
    expect(c2).toMatchObject({ email: 'autre.adresse@exemple.test', email_verified_at: null });
  });

  it('the temporary password the redeem leaves is consumed: it cannot log in (begin_password_login says not usable)', async () => {
    const m = await createLinked(adm, { one: true });
    await redeem(m.tokenHash, m.ownerPhone);
    const b = await asAuth((q) => q<{ usable: boolean }>('SELECT usable FROM auth.begin_password_login($1)', [m.ownerPhone]));
    expect(b).toEqual([{ usable: false }]);
  });

  it('expired: not live, redeem is dead with the right phone; a revoked link and an inactive person too', async () => {
    const m = await createLinked(adm, { one: true });
    await sql(`UPDATE auth.activation_links SET created_at = now() - interval '8 days', expires_at = now() - interval '1 day' WHERE token_hash = $1`, [m.tokenHash]);
    expect((await peek(m.tokenHash)).live).toBe(false);
    expect((await redeem(m.tokenHash, m.ownerPhone)).outcome).toBe('dead');
    expect((await link(m.tokenHash)).wrong_tries).toBe(0); // a dead link counts nothing
    // an inactive person (the owner of a one-person company cannot be switched off: last_owner), so a set-up seat
    const n = await createLinked(adm, { one: false, to: 'admin', isOwner: false });
    await sql(`UPDATE public.users SET active = false WHERE id = $1`, [n.adminUserId]);
    expect((await redeem(n.tokenHash, n.adminPhone!)).outcome).toBe('dead');
  });

  it('first activation only: a seat with a PIN or a permanent password is refused (the link gives no right over them)', async () => {
    const m = await createLinked(adm, { one: true });
    const r = await redeem(m.tokenHash, m.ownerPhone);
    await asAuth((q) => q('SELECT needs_pin FROM auth.finish_setup($1, $2, $3)', [sha(r.secret), m.email, pwHash()]));
    // a link forced onto the finished seat (what a bug or a hand-made row would do) is dead
    const forced = sha(newToken());
    await sql(`INSERT INTO auth.activation_links (id, chain_id, kind, token_hash, company_id, user_id, email, expires_at)
               VALUES ($1, $1, 'first', $2, $3, $4, $5, now() + interval '7 days')`, [randomUUID(), forced, m.companyId, m.ownerUserId, m.email]);
    expect((await peek(forced)).live).toBe(false);
    expect((await redeem(forced, m.ownerPhone)).outcome).toBe('dead');
    // ... and a re-send refuses it
    expect(await codeOf(resend(adm, m))).toBe('already_activated');
  });

  it('a link used but a set-up never finished: the seat is still open, "Renvoyer le lien" works and the lost browser ends', async () => {
    const m = await createLinked(adm, { one: true });
    const first = await redeem(m.tokenHash, m.ownerPhone);
    const re = await resend(adm, m);
    const t2 = String((re.activation as Row).linkId);
    expect(t2).toBeTruthy();
    const again = await sql<{ token_hash: string }>(`SELECT token_hash FROM auth.activation_links WHERE id = $1`, [t2]);
    const second = await redeem(again[0]!.token_hash, m.ownerPhone);
    expect(second.outcome).toBe('ok');
    // the browser of the first try is not a device any more
    const ctx = await asAuth((q) => q<Row>('SELECT 1 FROM auth.setup_context($1)', [sha(first.secret)]));
    expect(ctx).toHaveLength(0);
    expect(await asAuth((q) => q<Row>('SELECT 1 FROM auth.setup_context($1)', [sha(second.secret)]))).toHaveLength(1);
  });
});

describe('1380 re-send, sheet, statuses', () => {
  it('re-send revokes the old link and makes a new one for the same seat; the old one is dead; the journal has ids only', async () => {
    const m = await createLinked(adm, { one: true });
    const ev = randomUUID();
    const r = await resend(adm, m, { event: ev });
    const act = r.activation as Row;
    expect(act).toMatchObject({ userId: m.ownerUserId, emailMasked: `${m.email[0]}***@exemple.test` });
    expect(JSON.stringify(r)).not.toContain(m.email);
    expect(await link(m.tokenHash)).toMatchObject({ revoked_reason: 'replaced' });
    expect((await peek(m.tokenHash)).live).toBe(false);
    expect((await redeem(m.tokenHash, m.ownerPhone)).outcome).toBe('dead');
    const live = await sql<Row>('SELECT * FROM auth.activation_links WHERE user_id = $1 AND used_at IS NULL AND revoked_at IS NULL', [m.ownerUserId]);
    expect(live).toHaveLength(1);
    expect(live[0]).toMatchObject({ kind: 'resend', id: act.linkId });
    const au = (await sql<{ txt: string }>('SELECT to_jsonb(a)::text AS txt FROM staff.audit_log a WHERE client_event_id = $1', [ev]))[0]!.txt;
    const evt = (await sql<{ txt: string }>('SELECT to_jsonb(e)::text AS txt FROM staff.admin_events e WHERE client_event_id = $1', [ev]))[0]!.txt;
    for (const txt of [au, evt]) {
      expect(txt).not.toContain(m.email);
      expect(txt).not.toContain(m.ownerPhone);
    }
    expect(au).toContain('company.activation_resend');
  });

  it('a corrected address is used for the new link (the old one is kept for the record); a bad one is invalid_input', async () => {
    const m = await createLinked(adm, { one: true });
    const r = await resend(adm, m, { email: 'Corrige.Moi@Exemple.test' });
    expect((r.activation as Row).emailMasked).toBe('c***@exemple.test');
    expect((await sql<Row>('SELECT email FROM auth.activation_links WHERE id = $1', [(r.activation as Row).linkId]))[0]!.email).toBe('corrige.moi@exemple.test');
    expect(await codeOf(resend(adm, m, { email: 'pas une adresse' }))).toBe('invalid_input');
    expect(await codeOf(resend(adm, m, { days: 8 }))).toBe('invalid_input');
  });

  it('at most 5 manual re-sends per seat per 24 hours; reminders do not count', async () => {
    const m = await createLinked(adm, { one: true });
    for (let i = 0; i < 5; i++) await resend(adm, m);
    expect(await codeOf(resend(adm, m))).toBe('resend_limit');
    // a day later it works again
    await sql(`UPDATE auth.activation_links SET created_at = now() - interval '25 hours', expires_at = now() + interval '5 days' WHERE user_id = $1 AND kind = 'resend' AND revoked_at IS NOT NULL`, [m.ownerUserId]);
    await resend(adm, m);
  });

  it('a replayed re-send (same event) answers no recipient and makes nothing; roles: lecture refused; unknown seat not_found', async () => {
    const m = await createLinked(adm, { one: true });
    const ev = randomUUID();
    const hash = sha(newToken());
    await resend(adm, m, { event: ev, hash });
    const again = await resend(adm, m, { event: ev, hash: sha(newToken()) });
    expect(again).toMatchObject({ replay: true });
    expect(again.activation).toBeUndefined();
    expect(await sql('SELECT 1 FROM auth.activation_links WHERE user_id = $1', [m.ownerUserId])).toHaveLength(2);
    expect(await codeOf(resend(lect, m))).toBe('forbidden_role');
    expect(await codeOf(resend(adm, { companyId: m.companyId, linkUser: randomUUID() }))).toBe('not_found');
  });

  it('an access sheet for the seat revokes the live link (one way in at a time) and the link is then dead; a live sheet blocks a re-send', async () => {
    const m = await createLinked(adm, { one: true });
    await sheet(adm, m.companyId, m.ownerUserId);
    expect(await link(m.tokenHash)).toMatchObject({ revoked_reason: 'sheet' });
    expect((await redeem(m.tokenHash, m.ownerPhone)).outcome).toBe('dead');
    expect(await codeOf(resend(adm, m))).toBe('already_activated'); // a sheet is valid: use it
    const st = await statusOf(adm, m.companyId);
    expect(st[0]).toMatchObject({ status: 'sheet' });
  });

  it('statuses: queued -> sent -> opened -> activated; expired; masked address; lecture may read, a bad call is refused', async () => {
    const m = await createLinked(adm, { one: true });
    let st = (await statusOf(lect, m.companyId))[0]!;
    expect(st).toMatchObject({ status: 'queued', company_id: m.companyId, user_id: m.ownerUserId, is_owner: true, resends_today: 0, send_failed: false });
    expect(String(st.email_masked)).toBe(`${m.email[0]}***@exemple.test`);
    expect(JSON.stringify(st)).not.toContain(m.email);
    expect(JSON.stringify(st)).not.toContain(m.token);
    expect((await senderPass(null)).filter((r) => r.token_hash === m.tokenHash)).toHaveLength(1);
    st = (await statusOf(lect, m.companyId))[0]!;
    expect(st.status).toBe('sent');
    await peek(m.tokenHash);
    expect((await statusOf(lect, m.companyId))[0]!.status).toBe('opened');
    await redeem(m.tokenHash, m.ownerPhone);
    st = (await statusOf(lect, m.companyId))[0]!;
    expect(st).toMatchObject({ status: 'activated', setup_done: false });
    const e = await createLinked(adm, { one: true });
    await sql(`UPDATE auth.activation_links SET created_at = now() - interval '8 days', expires_at = now() - interval '1 day' WHERE token_hash = $1`, [e.tokenHash]);
    expect((await statusOf(lect, e.companyId))[0]!.status).toBe('expired');
    expect(await codeOf(asStaff((q) => q('SELECT * FROM staff.activation_statuses($1, NULL::uuid[])', [lect])))).toBe('invalid_input');
    expect(await codeOf(asStaff((q) => q('SELECT * FROM staff.activation_statuses($1, ARRAY[]::uuid[])', [sha('inconnu')])))).toBe('no_session');
  });

  it('the sender\'s answer: sent erases the sealed token; a refusal is retried 3 times then "non envoyé"; any other failure is final; a text with an address is neutralised', async () => {
    // sent
    const m = await createLinked(adm, { one: true });
    const claimed = await asAuth((q) => q<Row>('SELECT * FROM auth.activation_outbox_claim(10)'));
    const lid = (await link(m.tokenHash)).id;
    const mine = claimed.find((r) => r.link_id === lid)!;
    expect(mine).toMatchObject({ kind: 'link', email: m.email, person_name: 'Karim Testeur', lang: 'fr', token_hash: m.tokenHash });
    expect(String(mine.sealed_token).length).toBeGreaterThan(100);
    // claimed rows are not handed out twice
    expect((await asAuth((q) => q<Row>('SELECT * FROM auth.activation_outbox_claim(10)'))).filter((r) => r.outbox_id === mine.outbox_id)).toHaveLength(0);
    for (const r of claimed) if (r.outbox_id !== mine.outbox_id) await asAuth((q) => q('SELECT auth.activation_outbox_done($1, NULL)', [r.outbox_id]));
    expect((await asAuth((q) => q<{ r: string }>('SELECT auth.activation_outbox_done($1, NULL) AS r', [mine.outbox_id])))[0]!.r).toBe('sent');
    expect((await outbox(m.companyId))[0]).toMatchObject({ outcome: 'sent', sealed_token: null, attempts: 1 });
    expect((await link(m.tokenHash)).sent_at).not.toBeNull();
    // answering twice, or for an id never claimed, changes nothing
    expect((await asAuth((q) => q<{ r: string }>('SELECT auth.activation_outbox_done($1, NULL) AS r', [mine.outbox_id])))[0]!.r).toBe('none');
    expect((await asAuth((q) => q<{ r: string }>('SELECT auth.activation_outbox_done($1, NULL) AS r', [randomUUID()])))[0]!.r).toBe('none');
    // a refusal: retried (the token stays sealed), the third one gives up
    const n = await createLinked(adm, { one: true });
    for (const expected of ['retry', 'retry', 'failed']) {
      await sql(`UPDATE auth.activation_outbox o SET next_try_at = now() - interval '1 minute' FROM auth.activation_links l WHERE l.id = o.link_id AND l.company_id = $1`, [n.companyId]);
      const got = (await asAuth((q) => q<Row>('SELECT * FROM auth.activation_outbox_claim(50)'))).filter((r) => r.token_hash === n.tokenHash);
      expect(got).toHaveLength(1);
      expect((await asAuth((q) => q<{ r: string }>('SELECT auth.activation_outbox_done($1, $2) AS r', [got[0]!.outbox_id, 'mail_send_status:429'])))[0]!.r).toBe(expected);
      if (expected === 'retry') expect((await outbox(n.companyId))[0]!.sealed_token).not.toBeNull();
    }
    expect((await outbox(n.companyId))[0]).toMatchObject({ attempts: 3, outcome: 'mail_send_status:429', sealed_token: null });
    expect((await link(n.tokenHash)).send_error).toBe('mail_send_status:429');
    expect((await statusOf(adm, n.companyId))[0]).toMatchObject({ status: 'not_sent', send_failed: true });
    // another failure is final at once; an address in the text is replaced by a neutral code
    const o = await createLinked(adm, { one: true });
    await senderPass(`refused for ${o.email}`);
    expect((await link(o.tokenHash)).send_error).toBe('send_failed');
    expect((await outbox(o.companyId))[0]).toMatchObject({ outcome: 'send_failed', sealed_token: null });
    // bounds
    expect(await codeOf(asAuth((q) => q('SELECT * FROM auth.activation_outbox_claim(0)')))).toBe('invalid_event');
    expect(await codeOf(asAuth((q) => q('SELECT * FROM auth.activation_outbox_claim(51)')))).toBe('invalid_event');
  });

  it('what must not be sent is closed, never sent: a replaced / used / revoked link is "skipped", a claim left behind is "unknown", a row a day old is stale', async () => {
    const a = await createLinked(adm, { one: true });
    await resend(adm, a); // the first link is replaced before it went out
    const b = await createLinked(adm, { one: true });
    await redeem(b.tokenHash, b.ownerPhone); // used before it went out
    const c = await createLinked(adm, { one: true });
    await sql(`UPDATE auth.activation_outbox o SET claimed_at = now() - interval '11 minutes', attempts = 1 FROM auth.activation_links l WHERE l.id = o.link_id AND l.company_id = $1`, [c.companyId]);
    const d = await createLinked(adm, { one: true });
    await sql(`UPDATE auth.activation_outbox o SET created_at = now() - interval '2 days' FROM auth.activation_links l WHERE l.id = o.link_id AND l.company_id = $1`, [d.companyId]);
    const claimed = await senderPass(null);
    const tokens = claimed.map((r) => r.token_hash);
    expect(tokens).not.toContain(a.tokenHash);
    expect(tokens).not.toContain(b.tokenHash);
    expect(tokens).not.toContain(c.tokenHash);
    expect(tokens).not.toContain(d.tokenHash);
    expect((await outbox(a.companyId)).map((r) => r.outcome).sort()).toEqual(['sent', 'skipped']);
    expect((await outbox(b.companyId))[0]).toMatchObject({ outcome: 'skipped', sealed_token: null });
    expect((await outbox(c.companyId))[0]).toMatchObject({ outcome: 'mail_send_unknown', sealed_token: null });
    expect((await link(c.tokenHash)).send_error).toBe('mail_send_unknown');
    expect((await outbox(d.companyId))[0]).toMatchObject({ outcome: 'stale_queue', sealed_token: null });
    expect((await link(d.tokenHash)).send_error).toBe('stale_queue');
    // a queued row older than 30 minutes reads "non envoyé", not "en attente"
    const e = await createLinked(adm, { one: true });
    await sql(`UPDATE auth.activation_outbox o SET created_at = now() - interval '40 minutes' FROM auth.activation_links l WHERE l.id = o.link_id AND l.company_id = $1`, [e.companyId]);
    expect((await statusOf(adm, e.companyId))[0]).toMatchObject({ status: 'not_sent' });
  });

  it('the sealed token never outlives its send, and the table has no way to read it back for the admin side', async () => {
    const m = await createLinked(adm, { one: true });
    expect(String((await outbox(m.companyId))[0]!.sealed_token).length).toBeGreaterThan(100);
    await senderPass(null);
    expect(await sql('SELECT 1 FROM auth.activation_outbox WHERE done_at IS NOT NULL AND sealed_token IS NOT NULL')).toHaveLength(0);
    // CHECKs: a finished row cannot keep a token, an "expired" row has none, a link row waits with one
    await expect(sql(`UPDATE auth.activation_outbox SET sealed_token = 'AAAA' WHERE link_id = $1`, [(await link(m.tokenHash)).id])).rejects.toThrow();
    await expect(sql(`INSERT INTO auth.activation_outbox (kind, link_id, sealed_token) VALUES ('expired', $1, $2)`, [(await link(m.tokenHash)).id, sealed()])).rejects.toThrow();
    await expect(sql(`INSERT INTO auth.activation_outbox (kind, link_id) VALUES ('link', $1)`, [(await link(m.tokenHash)).id])).rejects.toThrow();
  });
});

describe('1380 the reminder job: 48 h and 24 h before expiry, same deadline, once; the expired mail once', () => {
  const due = () => asStaff((q) => q<Row>('SELECT * FROM staff.activation_job_due()'));
  const dueFor = async (company: string) => (await due()).filter((d) => d.company_name === company);
  /** The link expires in `expiresIn` from now (a 7-day link made 7 days minus that ago). */
  const age = (m: Made, o: { expiresIn: string }) =>
    sql(`UPDATE auth.activation_links SET expires_at = now() + interval '${o.expiresIn}', created_at = now() + interval '${o.expiresIn}' - interval '7 days' WHERE token_hash = $1`, [m.tokenHash]);
  const sent = (m: Made) => sql(`UPDATE auth.activation_links SET sent_at = created_at WHERE token_hash = $1`, [m.tokenHash]);
  const name = async (m: Made) => (await sql<{ name: string }>('SELECT name FROM public.companies WHERE id = $1', [m.companyId]))[0]!.name;
  const remind = (id: string, kind: string, hash = sha(newToken())) => asStaff((q) => q<Row>('SELECT * FROM staff.activation_job_remind($1, $2, $3, $4)', [id, kind, hash, sealed()]));

  it('nothing is due on a fresh link or on a link that never went out ("non envoyé")', async () => {
    const m = await createLinked(adm, { one: true });
    expect(await dueFor(await name(m))).toEqual([]);
    await age(m, { expiresIn: '40 hours' });
    expect(await dueFor(await name(m))).toEqual([]); // never sent: no reminder for a mail that did not leave
  });

  it('r1 from 48 h before expiry (not before), r2 from 24 h before, the later one only when both are due', async () => {
    const m = await createLinked(adm, { one: true });
    await sent(m);
    const co = await name(m);
    await age(m, { expiresIn: '50 hours' });
    expect(await dueFor(co)).toEqual([]);
    await age(m, { expiresIn: '47 hours' });
    expect((await dueFor(co)).map((d) => d.kind)).toEqual(['r1']);
    await age(m, { expiresIn: '23 hours' });
    expect((await dueFor(co)).map((d) => d.kind)).toEqual(['r2']); // the job was down: only the later reminder
    await age(m, { expiresIn: '90 minutes' });
    expect(await dueFor(co)).toEqual([]); // too close to the end for a reminder
  });

  it('a reminder makes a NEW link of the same chain with the SAME expiry; the old one is dead; a second run makes nothing', async () => {
    const m = await createLinked(adm, { one: true });
    await sent(m);
    await age(m, { expiresIn: '47 hours' });
    const before = await link(m.tokenHash);
    const d = (await dueFor(await name(m)))[0]!;
    const hash = sha(newToken());
    const r = await remind(String(d.link_id), 'r1', hash);
    expect(r).toHaveLength(1);
    const fresh = await link(hash);
    expect(String(r[0]!.link_id)).toBe(String(fresh.id));
    // the reminder's sealed token waits in the outbox for the sender
    expect((await outbox(m.companyId)).filter((o) => o.link_id === fresh.id)).toMatchObject([{ kind: 'reminder', done_at: null }]);
    expect(fresh).toMatchObject({ kind: 'r1', chain_id: before.chain_id, user_id: m.ownerUserId, sent_at: null });
    expect(new Date(String(fresh.expires_at)).getTime()).toBe(new Date(String(before.expires_at)).getTime());
    expect(await link(m.tokenHash)).toMatchObject({ revoked_reason: 'replaced' });
    // the old token is dead, the new one redeems
    expect((await redeem(m.tokenHash, m.ownerPhone)).outcome).toBe('dead');
    // a second run: nothing due, and the claim of the same link again returns nothing
    expect(await dueFor(await name(m))).toEqual([]);
    expect(await remind(String(d.link_id), 'r1')).toEqual([]);
    expect(await sql('SELECT 1 FROM auth.activation_links WHERE chain_id = $1 AND kind = $2', [before.chain_id, 'r1'])).toHaveLength(1);
    // the chain went out once (the first link), so r2 comes in its time, from the reminder's own row
    await sql(`UPDATE auth.activation_links SET sent_at = now() WHERE token_hash = $1`, [hash]);
    await sql(`UPDATE auth.activation_links SET expires_at = now() + interval '23 hours', created_at = now() - interval '2 hours' WHERE token_hash = $1`, [hash]);
    const d2 = (await dueFor(await name(m)))[0]!;
    expect(d2.kind).toBe('r2');
    expect((await remind(String(d2.link_id), 'r2')).length).toBe(1);
    expect(await dueFor(await name(m))).toEqual([]);
    // a bad kind or hash is refused
    expect(await codeOf(remind(String(d2.link_id), 'r3'))).toBe('invalid_input');
    expect(await codeOf(remind(String(d2.link_id), 'r1', 'abc'))).toBe('invalid_input');
  });

  it('a link used, re-sent by hand, or whose seat finished its set-up is never reminded', async () => {
    const a = await createLinked(adm, { one: true });
    await sent(a);
    await age(a, { expiresIn: '47 hours' });
    await redeem(a.tokenHash, a.ownerPhone);
    expect(await dueFor(await name(a))).toEqual([]);
    const b = await createLinked(adm, { one: true });
    await sent(b);
    await age(b, { expiresIn: '47 hours' });
    await resend(adm, b); // a fresh link: 7 days, nothing due
    expect(await dueFor(await name(b))).toEqual([]);
  });

  it('expired mail: once, from the expiry to 3 days after, claimed before it is sent; a re-sent link is not "expired"', async () => {
    const m = await createLinked(adm, { one: true });
    await sent(m);
    const co = await name(m);
    await age(m, { expiresIn: '-1 hours' });
    const d = (await dueFor(co))[0]!;
    expect(d.kind).toBe('expired');
    const claim = await asStaff((q) => q<Row>('SELECT * FROM staff.activation_job_expired($1)', [String(d.link_id)]));
    expect(claim).toHaveLength(1);
    // written to the outbox in the same transaction: no token, once
    expect((await outbox(m.companyId)).filter((o) => o.kind === 'expired')).toMatchObject([{ sealed_token: null, done_at: null }]);
    expect(await dueFor(co)).toEqual([]);
    expect(await asStaff((q) => q<Row>('SELECT * FROM staff.activation_job_expired($1)', [String(d.link_id)]))).toEqual([]);
    // 4 days after: too late, nothing
    const n = await createLinked(adm, { one: true });
    await sent(n);
    await age(n, { expiresIn: '-4 days' });
    expect(await dueFor(await name(n))).toEqual([]);
    // Ali re-sent before the end: a live link, not an expired one
    const o = await createLinked(adm, { one: true });
    await sent(o);
    await resend(adm, o);
    expect(await dueFor(await name(o))).toEqual([]);
  });
});

describe('1380 the wall', () => {
  it('app_user, PUBLIC and app_staff cannot read or write the table; app_auth and app_staff cannot read it directly either', async () => {
    for (const who of ['app_user', 'app_auth', 'app_staff']) {
      const r = await sql<{ s: boolean; i: boolean; u: boolean; d: boolean }>(
        `SELECT has_table_privilege($1, 'auth.activation_links', 'SELECT') AS s, has_table_privilege($1, 'auth.activation_links', 'INSERT') AS i,
                has_table_privilege($1, 'auth.activation_links', 'UPDATE') AS u, has_table_privilege($1, 'auth.activation_links', 'DELETE') AS d`,
        [who],
      );
      expect(r[0], who).toEqual({ s: false, i: false, u: false, d: false });
    }
    expect(await codeOf(asAuth((q) => q('SELECT * FROM auth.activation_links')))).toMatch(/permission denied/);
    expect(await codeOf(asStaff((q) => q('SELECT * FROM auth.activation_links')))).toMatch(/permission denied/);
    const meta = (await sql<Row>(`SELECT pg_get_userbyid(relowner) AS owner, relrowsecurity AS rls FROM pg_class WHERE oid = 'auth.activation_links'::regclass`))[0]!;
    expect(meta).toMatchObject({ owner: 'app_owner', rls: true });
  });

  it('app_auth runs only peek and redeem; the helpers are nobody\'s; app_staff gets the five new staff functions and nothing in auth', async () => {
    const rows = await sql<{ sig: string; auth: boolean; staff: boolean; user: boolean }>(
      `SELECT p.oid::regprocedure::text AS sig, has_function_privilege('app_auth', p.oid, 'EXECUTE') AS auth,
              has_function_privilege('app_staff', p.oid, 'EXECUTE') AS staff, has_function_privilege('app_user', p.oid, 'EXECUTE') AS user
         FROM pg_proc p WHERE p.proname ~ 'activation' AND p.pronamespace IN ('auth'::regnamespace, 'staff'::regnamespace)`,
    );
    const by = (s: string) => rows.find((r) => r.sig.startsWith(s))!;
    expect(by('auth.activation_peek(')).toMatchObject({ auth: true, staff: false, user: false });
    expect(by('auth.redeem_activation(')).toMatchObject({ auth: true, staff: false, user: false });
    // 1380 outbox: the sender (customer API, app_auth) claims and answers; the admin login cannot
    expect(by('auth.activation_outbox_claim(')).toMatchObject({ auth: true, staff: false, user: false });
    expect(by('auth.activation_outbox_done(')).toMatchObject({ auth: true, staff: false, user: false });
    expect(by('staff.activation_job_sent(')).toBeUndefined();
    for (const h of ['auth._activation_seat_open(', 'auth._activation_live(', 'staff._activation_due(']) expect(by(h)).toMatchObject({ auth: false, staff: false, user: false });
    for (const f of ['staff.resend_activation_once(', 'staff.activation_statuses(', 'staff.activation_job_due(', 'staff.activation_job_remind(', 'staff.activation_job_expired(']) {
      expect(by(f), f).toMatchObject({ auth: false, staff: true, user: false });
    }
    // every one is a definer with a pinned search_path
    const pins = await sql<{ n: string; definer: boolean; pinned: boolean }>(
      `SELECT p.proname AS n, p.prosecdef AS definer, EXISTS (SELECT 1 FROM unnest(p.proconfig) c WHERE c LIKE 'search_path=%') AS pinned
         FROM pg_proc p WHERE p.proname ~ 'activation' AND p.pronamespace IN ('auth'::regnamespace, 'staff'::regnamespace)`,
    );
    expect(pins.every((p) => p.definer && p.pinned)).toBe(true);
  });

  it('a person of two companies, or a shop account, gets a dead link', async () => {
    const m = await createLinked(adm, { one: false, to: 'admin', isOwner: false });
    const other = await createLinked(adm, { one: true });
    await sql(`INSERT INTO public.memberships (company_id, user_id, role_id)
               SELECT $1, $2, (SELECT id FROM public.company_roles WHERE company_id = $1 AND template_key = 'admin')`, [other.companyId, m.adminUserId]);
    expect((await peek(m.tokenHash)).live).toBe(false);
    expect((await redeem(m.tokenHash, m.adminPhone!)).outcome).toBe('dead');
  });
});

describe('1380 Fable review fixes', () => {
  const sheetByCli = (companyId: string, userId: string) => sql('SELECT * FROM app.admin_issue_credentials($1, $2, $3, 7)', [companyId, userId, pwHash()]);
  const pendingToken = async (companyId: string) => (await outbox(companyId)).filter((o) => o.done_at === null && o.sealed_token !== null).length;

  it('F1: a sheet made OUTSIDE the staff screen (Paramètres, the CLI: app._issue_credentials) kills the live link, and it stays dead once the sheet is used', async () => {
    const m = await createLinked(adm, { one: false, to: 'admin', isOwner: false });
    expect(await pendingToken(m.companyId)).toBe(1);
    await sheetByCli(m.companyId, m.adminUserId);
    expect(await link(m.tokenHash)).toMatchObject({ revoked_reason: 'sheet' });
    expect((await redeem(m.tokenHash, m.adminPhone!)).outcome).toBe('dead');
    // F3 too: its pending mail is closed and the sealed token erased with it
    expect(await pendingToken(m.companyId)).toBe(0);
    expect((await outbox(m.companyId))[0]).toMatchObject({ outcome: 'skipped', sealed_token: null });
    // the sheet is used (consumed, PIN still NULL): the seat is "open" again, but the old link does not come back to life
    await sql(`UPDATE auth.credentials SET pw_expires_at = now() WHERE user_id = $1`, [m.adminUserId]);
    expect((await peek(m.tokenHash)).live).toBe(false);
    expect((await redeem(m.tokenHash, m.adminPhone!)).outcome).toBe('dead');
    // the other seat's link is untouched
    const n = await createLinked(adm, { one: false, to: 'owner', isOwner: true });
    await sheetByCli(n.companyId, n.adminUserId);
    expect((await link(n.tokenHash)).revoked_at).toBeNull();
    expect((await redeem(n.tokenHash, n.ownerPhone)).outcome).toBe('ok');
  });

  it('F2: a re-send takes the reminder job\'s lock first, and a re-send right after a reminder works (the revoke sees the reminder)', async () => {
    const src = (await sql<{ src: string }>(`SELECT prosrc AS src FROM pg_proc WHERE proname = 'resend_activation_once' AND pronamespace = 'staff'::regnamespace`))[0]!.src;
    expect(src).toContain("pg_advisory_xact_lock(hashtextextended('activation_job', 1380))");
    const m = await createLinked(adm, { one: true });
    await sql(`UPDATE auth.activation_links SET sent_at = created_at, expires_at = now() + interval '47 hours', created_at = now() + interval '47 hours' - interval '7 days' WHERE token_hash = $1`, [m.tokenHash]);
    const d = (await asStaff((q) => q<Row>('SELECT * FROM staff.activation_job_due()'))).find((x) => x.company_name === `Société Lien ${seq}`)!;
    const made = await asStaff((q) => q<Row>('SELECT * FROM staff.activation_job_remind($1, $2, $3, $4)', [String(d.link_id), 'r1', sha(newToken()), sealed()]));
    expect(made).toHaveLength(1);
    const r = await resend(adm, m);
    expect(String((r.activation as Row).linkId)).not.toBe(String(made[0]!.link_id));
    expect(await sql('SELECT 1 FROM auth.activation_links WHERE user_id = $1 AND used_at IS NULL AND revoked_at IS NULL', [m.ownerUserId])).toHaveLength(1);
  });

  it('F3: wherever a link dies its pending outbox row is closed and the sealed token erased: redeem, re-send, 5 wrong tries, a reminder replacing it, its expiry', async () => {
    const a = await createLinked(adm, { one: true }); // used
    expect(await pendingToken(a.companyId)).toBe(1);
    await redeem(a.tokenHash, a.ownerPhone);
    expect(await pendingToken(a.companyId)).toBe(0);
    expect((await outbox(a.companyId))[0]).toMatchObject({ outcome: 'skipped', sealed_token: null });
    const b = await createLinked(adm, { one: true }); // re-sent: the first row closes, the new one waits
    await resend(adm, b);
    expect((await outbox(b.companyId)).map((o) => [o.outcome, o.sealed_token === null])).toEqual([['skipped', true], [null, false]]);
    const c = await createLinked(adm, { one: true }); // five wrong numbers
    for (let i = 0; i < 5; i++) await redeem(c.tokenHash, phone());
    expect(await pendingToken(c.companyId)).toBe(0);
    const d = await createLinked(adm, { one: true }); // replaced by a reminder
    await sql(`UPDATE auth.activation_links SET sent_at = created_at, expires_at = now() + interval '47 hours', created_at = now() + interval '47 hours' - interval '7 days' WHERE token_hash = $1`, [d.tokenHash]);
    const dd = (await asStaff((q) => q<Row>('SELECT * FROM staff.activation_job_due()'))).find((x) => x.company_name === `Société Lien ${seq}`)!;
    await asStaff((q) => q('SELECT * FROM staff.activation_job_remind($1, $2, $3, $4)', [String(dd.link_id), 'r1', sha(newToken()), sealed()]));
    expect((await outbox(d.companyId)).map((o) => [o.kind, o.outcome, o.sealed_token === null])).toEqual([['link', 'skipped', true], ['reminder', null, false]]);
    const e = await createLinked(adm, { one: true }); // expired while the sender was off
    await sql(`UPDATE auth.activation_links SET created_at = now() - interval '8 days', expires_at = now() - interval '1 day' WHERE token_hash = $1`, [e.tokenHash]);
    expect(await pendingToken(e.companyId)).toBe(1);
    await asStaff((q) => q('SELECT * FROM staff.activation_job_due()')); // the job's sweep (the sender's claim does it too)
    expect(await pendingToken(e.companyId)).toBe(0);
    expect((await outbox(e.companyId))[0]).toMatchObject({ outcome: 'skipped', sealed_token: null });
  });

  it('F4: the re-send audit row names the seat (owner / member), still without address or phone', async () => {
    const o = await createLinked(adm, { one: true });
    const ev = randomUUID();
    await resend(adm, o, { event: ev });
    const mem = await createLinked(adm, { one: false, to: 'admin', isOwner: false });
    const ev2 = randomUUID();
    await resend(adm, mem, { event: ev2 });
    const after = async (e: string) => (await sql<{ after: Row }>('SELECT after FROM staff.audit_log WHERE client_event_id = $1', [e]))[0]!.after;
    expect(await after(ev)).toMatchObject({ seat: 'owner' });
    expect(await after(ev2)).toMatchObject({ seat: 'member' });
    expect(JSON.stringify(await after(ev))).not.toContain(o.email);
  });

  it('Q1: the database refuses an owner link when the request says requester_is_owner = false, and a set-up-person link when it says true; nothing is made', async () => {
    const fail = async (o: { one: boolean; to: 'owner' | 'admin'; isOwner: boolean }) => {
      const pr = await prospect({ isOwner: o.isOwner });
      const before = (await sql<{ n: number }>('SELECT count(*)::int AS n FROM public.companies'))[0]!.n;
      const code = await codeOf(
        asStaff((q) =>
          q('SELECT staff.create_company_once($1, $2, $3, $4, $5, NULL, 7, $6, $7, false, $8, $9, $10)', [
            adm, randomUUID(), 'Refusee Q1 ' + seq, JSON.stringify({ name: 'K', phone: phone() }), o.one ? null : JSON.stringify({ name: 'S', phone: phone() }),
            pr.id, REASON, sha(newToken()), o.to, sealed(),
          ]),
        ),
      );
      expect((await sql<{ n: number }>('SELECT count(*)::int AS n FROM public.companies'))[0]!.n).toBe(before);
      expect((await sql<{ s: string }>('SELECT status AS s FROM public.demo_requests WHERE id = $1', [pr.id]))[0]!.s).toBe('new');
      return code;
    };
    // the requester is NOT the owner: no owner link (neither one-person nor "owner" of two), the sheet after the call-back is the way
    expect(await fail({ one: true, to: 'owner', isOwner: false })).toBe('owner_link_refused');
    expect(await fail({ one: false, to: 'owner', isOwner: false })).toBe('owner_link_refused');
    // the requester IS the owner: no link to a set-up person's seat at his mailbox
    expect(await fail({ one: false, to: 'admin', isOwner: true })).toBe('owner_link_refused');
  });

  it('Q1: a request that never said gets Ali\'s screen choice RECORDED in the same transaction (yes for an owner link, no for a set-up-person link), journalled', async () => {
    const yes = await createLinked(adm, { one: true, isOwner: null });
    expect((await sql<{ v: boolean | null }>('SELECT requester_is_owner AS v FROM public.demo_requests WHERE email = $1', [yes.email]))[0]!.v).toBe(true);
    const no = await createLinked(adm, { one: false, to: 'admin', isOwner: null });
    expect((await sql<{ v: boolean | null }>('SELECT requester_is_owner AS v FROM public.demo_requests WHERE email = $1', [no.email]))[0]!.v).toBe(false);
    const au = async (e: string) => (await sql<{ after: Row }>('SELECT after FROM staff.audit_log WHERE client_event_id = $1', [e]))[0]!.after;
    expect(await au(yes.event)).toMatchObject({ requesterIsOwnerRecorded: true });
    expect(await au(no.event)).toMatchObject({ requesterIsOwnerRecorded: false });
    // a request that already said: nothing recorded
    const said = await createLinked(adm, { one: true, isOwner: true });
    expect(await au(said.event)).not.toHaveProperty('requesterIsOwnerRecorded');
    // the language goes to the right person after a recorded "no" (the set-up person): the request had lang fr, so the seat has it
    expect((await sql<{ l: string | null }>('SELECT preferred_language AS l FROM public.users WHERE id = $1', [no.adminUserId]))[0]!.l).toBe('fr');
    // a request that is refused records nothing
    const refused = await prospect({ isOwner: false });
    await codeOf(asStaff((q) => q('SELECT staff.create_company_once($1, $2, $3, $4, NULL, NULL, 7, $5, $6, false, $7, $8, $9)', [adm, randomUUID(), 'Refusee Q1', JSON.stringify({ name: 'K', phone: phone() }), refused.id, REASON, sha(newToken()), 'owner', sealed()])));
    expect((await sql<{ v: boolean | null }>('SELECT requester_is_owner AS v FROM public.demo_requests WHERE id = $1', [refused.id]))[0]!.v).toBe(false);
  });

  it('a re-send is refused (not_found) for a sleeping seat that never had a link (the owner of a sheet-made company), even with an address: a first link only comes from create_company_once', async () => {
    const pr = await prospect();
    const made = (await asStaff((q) =>
      q<{ r: Row }>('SELECT staff.create_company_once($1, $2, $3, $4, $5, $6, 7, $7, $8) AS r', [
        adm, randomUUID(), 'Fiche Sans Lien ' + seq, JSON.stringify({ name: 'K', phone: phone() }), JSON.stringify({ name: 'S', phone: phone() }), pwHash(), pr.id, REASON,
      ]),
    ))[0]!.r;
    const m = { companyId: String(made.companyId), linkUser: String(made.ownerUserId) };
    expect(await sql('SELECT 1 FROM auth.activation_links WHERE company_id = $1', [m.companyId])).toHaveLength(0);
    expect(await codeOf(resend(adm, m, { email: 'quelquun@exemple.test' }))).toBe('not_found');
    expect(await codeOf(resend(adm, m))).toBe('not_found');
    expect(await sql('SELECT 1 FROM auth.activation_links WHERE company_id = $1', [m.companyId])).toHaveLength(0);
    expect(await outbox(m.companyId)).toHaveLength(0);
  });

  it('plan test: case C, the sleeping owner: owner recovery refuses him (never activated), also after the set-up person activated by link', async () => {
    const c = await createLinked(adm, { one: false, to: 'admin', isOwner: false });
    const start = (contact: string) => asAuth((q) => q<{ channel: string }>('SELECT channel FROM auth.start_owner_recovery($1, $2, $3)', [contact, sha(hex(8)), sha(hex(8))]));
    expect(await start(c.ownerPhone)).toEqual([]);
    expect(await redeem(c.tokenHash, c.adminPhone!)).toMatchObject({ outcome: 'ok' }); // the set-up person comes in by his link
    expect(await start(c.ownerPhone)).toEqual([]); // the owner still sleeps: nothing is sent to him
    expect(await sql('SELECT 1 FROM auth.recoveries WHERE user_id = $1', [c.ownerUserId])).toEqual([]);
    expect((await sql<{ a: boolean }>('SELECT app._seat_activated($1, $2) AS a', [c.companyId, c.ownerUserId]))[0]!.a).toBe(false);
    // he is on the not-activated list (staff call him back)
    expect((await sql<{ n: number }>('SELECT count(*)::int AS n FROM app.admin_owners_not_activated(0) x WHERE x.owner_user_id = $1', [c.ownerUserId]))[0]!.n).toBe(1);
  });

  it('plan test: an owner activated by link can recover (by the e-mail the link verified, also on an e-mail-only server) and leaves the not-activated list', async () => {
    const m = await createLinked(adm, { one: true });
    const start = (contact: string, smsOn?: boolean) =>
      asAuth((q) =>
        smsOn === undefined
          ? q<{ channel: string; destination: string }>('SELECT channel, destination FROM auth.start_owner_recovery($1, $2, $3)', [contact, sha(hex(8)), sha(hex(8))])
          : q<{ channel: string; destination: string }>('SELECT channel, destination FROM auth.start_owner_recovery($1, $2, $3, $4)', [contact, sha(hex(8)), sha(hex(8)), smsOn]),
      );
    expect(await start(m.ownerPhone)).toEqual([]); // asleep
    expect((await sql<{ n: number }>('SELECT count(*)::int AS n FROM app.admin_owners_not_activated(0) x WHERE x.owner_user_id = $1', [m.ownerUserId]))[0]!.n).toBe(1);
    await redeem(m.tokenHash, m.ownerPhone); // the link alone activates him (lead decision), no call-back
    // 0221: a verified e-mail is the route (the link's address, verified at redeem); the phone is no longer one
    expect(await start(m.email)).toEqual([{ channel: 'email', destination: m.email }]);
    expect(await start(m.email, false)).toEqual([{ channel: 'email', destination: m.email }]); // an e-mail-only server too
    expect(await start(m.ownerPhone)).toEqual([]);
    expect((await sql<{ n: number }>('SELECT count(*)::int AS n FROM app.admin_owners_not_activated(0) x WHERE x.owner_user_id = $1', [m.ownerUserId]))[0]!.n).toBe(0);
  });
});
