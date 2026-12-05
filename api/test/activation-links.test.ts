// 1380 over HTTP: Ali's review creates the account and the person gets an e-mailed activation LINK (no sheet).
// Admin program: "Créer le compte" with `activation: { to }` (the mail leaves after the commit, a failed mail leaves
// the company and "non envoyé"), "Renvoyer le lien" (old link dies, 5 a day), the statuses, the reminder job (48 h and
// 24 h before expiry, same deadline, a new link each time, never at night, never twice). Customer API: peek consumes
// nothing, the phone (Arabic digits too) is counted before it is compared, five wrong = dead, one answer for every dead
// link, 20 parallel redeems = one device, then the existing set-up -> PIN -> signed in. The token is never in the
// database, the journal, an answer or a log line. Invented people and numbers only.
import { randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { runActivationJob, inSendingHours } from '../src/admin/activation-job.js';
import { brevoBody, httpActivationMailer, plainText, recordingActivationMailer } from '../src/admin/activation-mail.js';
import { activationUrl, maskEmail, mintToken } from '../src/admin/activation.js';
import { loadAdminConfig } from '../src/admin/config.js';
import { makePasswordHasher } from '../src/auth/password.js';
import { makePinHasher } from '../src/auth/pin.js';
import { sha256hex } from '../src/auth/session.js';
import type { DbPool } from '../src/db.js';
import { buildServer } from '../src/server.js';
import { adminApp, call, login, newStaff, STAFF_PEPPER, type AdminApp } from './admin-helpers.js';
import { PEPPER } from './auth-helpers.js';
import { poolFor, testConfig } from './helpers.js';

const ORIGIN = 'https://app.test.ma';
const REASON = 'demande relue, le numéro du gérant a été vérifié par téléphone';

let t: TestDb;
let pool: DbPool;
let A: AdminApp;
let noMail: AdminApp;
let customer: FastifyInstance;
const mailer = recordingActivationMailer();
/** What the customer API logged (the token and the phone must never be in it). */
const customerLogs: string[] = [];
let admC = '';
let lectC = '';
let noMailC = '';

beforeAll(async () => {
  t = await createTestDb();
  pool = poolFor(t, 4);
  A = await adminApp(pool, { pinPepper: PEPPER }, 'trace', { activationMailer: mailer });
  noMail = await adminApp(pool, { pinPepper: PEPPER });
  customer = buildServer({
    db: pool,
    config: testConfig({ pinPepper: PEPPER, passwordIpMax: 10_000, logLevel: 'trace' }),
    pins: makePinHasher(PEPPER, { cost: 1024 }),
    passwords: makePasswordHasher(PEPPER),
    logStream: new Writable({
      write(chunk, _enc, cb) {
        customerLogs.push(String(chunk));
        cb();
      },
    }),
  });
  await customer.ready();
  admC = await login(A.app, t, await newStaff(t, 'act_adm', 'admin', { temporary: false }));
  lectC = await login(A.app, t, await newStaff(t, 'act_lect', 'lecture', { temporary: false }));
  noMailC = await login(noMail.app, t, await newStaff(t, 'act_adm2', 'admin', { temporary: false }));
}, 600_000);

afterAll(async () => {
  await A.app.close();
  await noMail.app.close();
  await customer.close();
  await pool.end();
  await t.db.close();
});

// ---- a tiny browser on the CUSTOMER API (cookie jar) ----------------------------------------------------------------
class Browser {
  jar = new Map<string, string>();
  async post(url: string, payload: object = {}, extra: Record<string, string> = {}) {
    const headers: Record<string, string> = { 'x-mosaid-web': '1', origin: ORIGIN, ...extra };
    if (this.jar.size > 0) headers.cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await customer.inject({ method: 'POST', url, headers, payload });
    if (res.statusCode === 500) console.error('500 on', url, customerLogs.filter((l) => /error/i.test(l)).slice(-2).join(String.fromCharCode(10)));
    const raw = res.headers['set-cookie'];
    for (const r of raw === undefined ? [] : Array.isArray(raw) ? raw : [String(raw)]) {
      const first = r.split(';')[0]!;
      const i = first.indexOf('=');
      if (/Max-Age=0\b/i.test(r)) this.jar.delete(first.slice(0, i));
      else this.jar.set(first.slice(0, i), first.slice(i + 1));
    }
    let body: Record<string, unknown> = {};
    try {
      body = res.json() as Record<string, unknown>;
    } catch {
      body = {};
    }
    return { status: res.statusCode, body, raw: res.body };
  }
  async get(url: string) {
    const headers: Record<string, string> = { 'x-mosaid-web': '1', origin: ORIGIN };
    if (this.jar.size > 0) headers.cookie = [...this.jar].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await customer.inject({ method: 'GET', url, headers });
    return { status: res.statusCode, body: res.json() as Record<string, unknown> };
  }
}

let phoneSeq = 73_000_000;
const phone = () => `+2126${String(phoneSeq++).padStart(8, '0')}`;
let iceSeq = 500_000_000_000_000;
let seq = 0;
const sql = <T = Record<string, unknown>>(text: string, params: unknown[] = []) => t.db.query<T>(text, params);

interface Req {
  id: string;
  email: string;
  phone: string;
  company: string;
}
/** A demo request as the site stores it (the whole file; the requester is the owner). */
async function request(o: { lang?: string; isOwner?: boolean | null; setupSelf?: boolean; name?: string } = {}): Promise<Req> {
  iceSeq++;
  seq++;
  const email = `demande${seq}.${randomUUID().slice(0, 8)}@exemple.test`;
  const tel = phone();
  const company = o.name ?? `Société Lien HTTP ${seq}`;
  const r = await sql<{ id: string }>(
    `INSERT INTO public.demo_requests (first_name, last_name, email, company_size, company_name, ice, lang, phone, requester_is_owner, setup_self)
     VALUES ('Karim', 'Testeur', $1, '1-10', $2, $3, $4, $5, $6, $7) RETURNING id::text AS id`,
    [email, company, String(iceSeq), o.lang ?? 'fr', tel, o.isOwner === undefined ? true : o.isOwner, o.setupSelf ?? true],
  );
  return { id: r[0]!.id, email, phone: tel, company };
}

interface Made {
  status: number;
  body: Record<string, unknown>;
  data: Record<string, unknown>;
  req: Req;
  event: string;
}
const convert = async (req: Req, o: { cookie?: string; app?: FastifyInstance; to?: 'owner' | 'admin' | null; admin?: object | null; reason?: string; event?: string } = {}): Promise<Made> => {
  const event = o.event ?? randomUUID();
  const r = await call(o.app ?? A.app, 'POST', `/admin/v1/demo-requests/${req.id}/convert`, {
    cookie: o.cookie ?? admC,
    body: {
      clientEventId: event,
      reason: o.reason ?? REASON,
      companyName: req.company,
      owner: { name: 'Karim Testeur', phone: req.phone },
      admin: o.admin === undefined ? null : o.admin,
      ...(o.to === null ? {} : { activation: { to: o.to ?? 'owner' } }),
    },
  });
  return { status: r.status, body: r.body, data: (r.body.data ?? {}) as Record<string, unknown>, req, event };
};

/** The links the recording mailer was given for a recipient, newest last. */
const mailsTo = (email: string) => mailer.sent.filter((m) => m.to === email);
const tokenOf = (url: string | undefined): string => new URL(url!).hash.replace(/^#t=/, '');
const lastToken = (email: string) => tokenOf(mailsTo(email).at(-1)!.url);
const dbText = async (sqlText: string, params: unknown[] = []) => (await sql<{ x: string }>(sqlText, params)).map((r) => r.x).join('\n');
const linkRow = async (token: string) => (await sql<Record<string, unknown>>('SELECT * FROM auth.activation_links WHERE token_hash = $1', [sha256hex(token)]))[0]!;
const statuses = (companyId: string, cookie = lectC) => call(A.app, 'GET', `/admin/v1/activation?companies=${companyId}`, { cookie });
const resend = (companyId: string, userId: string, o: { cookie?: string; email?: string; event?: string; app?: FastifyInstance } = {}) =>
  call(o.app ?? A.app, 'POST', `/admin/v1/companies/${companyId}/activation/resend`, {
    cookie: o.cookie ?? admC,
    body: { clientEventId: o.event ?? randomUUID(), reason: REASON, userId, ...(o.email ? { email: o.email } : {}) },
  });

describe('creating the account in link mode', () => {
  it('one person: no sheet, one mail with the link, the answer says "sent" and never carries the token', async () => {
    const req = await request();
    const before = mailer.sent.length;
    const m = await convert(req);
    expect(m.status, JSON.stringify(m.body)).toBe(200);
    expect(m.data.sheet).toBeNull();
    expect(m.data.activation).toMatchObject({ status: 'sent', emailMasked: maskEmail(req.email) });
    expect(mailer.sent.length).toBe(before + 1);
    const mail = mailsTo(req.email)[0]!;
    expect(mail).toMatchObject({ kind: 'link', to: req.email, name: 'Karim Testeur', company: req.company, lang: 'fr' });
    expect(mail.url).toMatch(/^https:\/\/app\.test\.ma\/activer#t=[A-Za-z0-9_-]{43}$/);
    expect(mail.expiresAt!.getTime()).toBeGreaterThan(Date.now() + 6.9 * 86_400_000);
    const token = tokenOf(mail.url);
    // never in an answer, the database, the journal or a log line
    expect(JSON.stringify(m.body)).not.toContain(token);
    expect(JSON.stringify(m.body)).not.toContain(req.email);
    expect(await dbText('SELECT to_jsonb(l)::text AS x FROM auth.activation_links l')).not.toContain(token);
    expect(await dbText('SELECT to_jsonb(a)::text AS x FROM staff.audit_log a')).not.toContain(token);
    expect(await dbText('SELECT to_jsonb(e)::text AS x FROM staff.admin_events e')).not.toContain(token);
    expect(A.logs.join('\n')).not.toContain(token);
    // the mail's outcome is recorded
    const l = await linkRow(token);
    expect(l.sent_at).not.toBeNull();
    expect(l.send_error).toBeNull();
    // the seat sleeps: a phone and nothing else
    const c = (await sql<Record<string, unknown>>('SELECT pw_hash, pin_hash FROM auth.credentials WHERE phone_e164 = $1', [req.phone]))[0]!;
    expect(c).toEqual({ pw_hash: null, pin_hash: null });
  });

  it('the mail carries only the name, the company, the link and its end: no password, phone or ICE (plain-text fallback too)', async () => {
    const req = await request({ lang: 'ar' });
    await convert(req);
    const mail = mailsTo(req.email)[0]!;
    expect(mail.lang).toBe('ar');
    const body = JSON.stringify(brevoBody({ provider: { url: 'https://x.test', key: 'k', authHeader: 'api-key', authValue: '{{key}}', body: '', from: 'no-reply@exemple.test', format: 'json' }, }, mail));
    for (const secret of [req.phone, req.phone.slice(4), String(iceSeq), 'password', 'mot de passe temporaire']) expect(body).not.toContain(secret);
    expect(plainText(mail).text).toContain(mail.url!);
    expect(plainText(mail).text).toContain('PIN');
  });

  it('a failed mail leaves the company and "non envoyé"; "Renvoyer le lien" sends it (and a corrected address)', async () => {
    const req = await request();
    mailer.failWith = 'mail_send_status:503';
    const m = await convert(req);
    mailer.failWith = null;
    expect(m.status).toBe(200);
    expect(m.data.activation).toMatchObject({ status: 'not_sent', sentAt: null });
    expect(m.data.sheet).toBeNull();
    const companyId = String(m.data.companyId);
    const st = (await statuses(companyId)).body.rows as Record<string, unknown>[];
    expect(st).toHaveLength(1);
    expect(st[0]).toMatchObject({ status: 'not_sent', sendFailed: true, canResend: true, isOwner: true });
    expect(await dbText('SELECT send_error AS x FROM auth.activation_links WHERE company_id = $1', [companyId])).toBe('mail_send_status:503');
    // a typo in the address is cured by the re-send
    const before = mailer.sent.length;
    const r = await resend(companyId, String(st[0]!.userId), { email: 'Bonne.Adresse@Exemple.test' });
    expect(r.status, r.raw).toBe(200);
    expect(r.body.data).toMatchObject({ activation: { status: 'sent', emailMasked: 'b***@exemple.test' } });
    expect(mailer.sent.length).toBe(before + 1);
    expect(mailer.sent.at(-1)).toMatchObject({ to: 'bonne.adresse@exemple.test', kind: 'link' });
  });

  it('no mail provider: link mode answers 409 mail_unavailable and makes nothing; the sheet path is unchanged; the session says so', async () => {
    const req = await request();
    const m = await convert(req, { cookie: noMailC, app: noMail.app });
    expect(m.status).toBe(409);
    expect(m.body).toEqual({ code: 'mail_unavailable' });
    expect((await sql('SELECT 1 FROM public.companies WHERE name = $1', [req.company])).length).toBe(0);
    const sheet = await convert(req, { cookie: noMailC, app: noMail.app, to: null });
    expect(sheet.status, JSON.stringify(sheet.body)).toBe(200);
    expect(sheet.data.sheet).toMatchObject({ login: req.phone });
    expect(sheet.data.activation).toBeUndefined();
    expect((await call(noMail.app, 'GET', '/admin/v1/session', { cookie: noMailC })).body).toMatchObject({ activationMail: false });
    expect((await call(A.app, 'GET', '/admin/v1/session', { cookie: admC })).body).toMatchObject({ activationMail: true });
  });

  it('a plain create (no request) cannot ask for a link; a lecture session cannot create; roles of the resend route', async () => {
    const r = await call(A.app, 'POST', '/admin/v1/companies', {
      cookie: admC,
      body: { clientEventId: randomUUID(), reason: REASON, companyName: 'Sans Demande', owner: { name: 'Karim', phone: phone() }, admin: null, activation: { to: 'owner' } },
    });
    expect(r.status).toBe(400);
    expect((await sql('SELECT 1 FROM public.companies WHERE name = $1', ['Sans Demande'])).length).toBe(0);
    const req = await request();
    expect((await convert(req, { cookie: lectC })).status).toBe(403);
    const m = await convert(req);
    const st = (await statuses(String(m.data.companyId))).body.rows as Record<string, unknown>[];
    expect((await resend(String(m.data.companyId), String(st[0]!.userId), { cookie: lectC })).status).toBe(403);
    expect((await call(A.app, 'GET', `/admin/v1/activation?companies=${m.data.companyId}`, {})).status).toBe(401);
  });

  it('a replay of the same click makes no second company, no second mail and answers activation: null', async () => {
    const req = await request();
    const first = await convert(req);
    const sent = mailer.sent.length;
    const again = await convert(req, { event: first.event });
    expect(again.status).toBe(200);
    expect(again.data).toMatchObject({ companyId: first.data.companyId, sheet: null, activation: null });
    expect(mailer.sent.length).toBe(sent);
  });

  it('two people: the link goes to the set-up person (case C) or to the owner (case B); the other seat sleeps', async () => {
    const c = await request({ isOwner: false });
    const adminPhone = phone();
    const cm = await convert(c, { to: 'admin', admin: { name: 'Sara Employée', phone: adminPhone } });
    expect(cm.status, JSON.stringify(cm.body)).toBe(200);
    expect(cm.data.activation).toMatchObject({ userId: cm.data.adminUserId });
    const b = await request();
    const bm = await convert(b, { to: 'owner', admin: { name: 'Sara Employée', phone: phone() } });
    expect(bm.status, JSON.stringify(bm.body)).toBe(200);
    expect(bm.data.activation).toMatchObject({ userId: bm.data.ownerUserId });
    // case C: the owner's seat has no link and no credentials: asleep
    const links = await sql<{ user_id: string }>('SELECT user_id::text FROM auth.activation_links WHERE company_id = $1', [cm.data.companyId]);
    expect(links.map((x) => x.user_id)).toEqual([cm.data.adminUserId]);
  });
});

describe('the person opens the link: peek, phone, set-up, PIN', () => {
  it('peek consumes nothing and marks it opened; the phone typed with Arabic digits works; then set-up -> PIN -> signed in; the link is spent', async () => {
    const req = await request();
    const m = await convert(req);
    const token = lastToken(req.email);
    const b = new Browser();
    // 9 page loads: nothing is consumed, the answer is the same, "opened" is marked
    for (let i = 0; i < 9; i++) expect(await b.post('/v1/web/activate/peek', { token })).toMatchObject({ status: 200, body: { live: true, company: req.company } }); // its own budget: the person's tries below are not eaten
    expect((await linkRow(token)).opened_at).not.toBeNull();
    expect((await linkRow(token)).used_at).toBeNull();
    const st = (await statuses(String(m.data.companyId))).body.rows as Record<string, unknown>[];
    expect(st[0]).toMatchObject({ status: 'opened' });
    // a wrong number first (counted), then the right one typed in Arabic-Indic digits
    expect(await b.post('/v1/web/activate', { token, phone: '0612345678' })).toMatchObject({ status: 401, body: { code: 'wrong_phone' } });
    expect((await linkRow(token)).wrong_tries).toBe(1);
    const arabic = '0' + req.phone.slice(4).replace(/[0-9]/g, (d) => String.fromCharCode(0x0660 + Number(d)));
    const ok = await b.post('/v1/web/activate', { token, phone: arabic });
    expect(ok, JSON.stringify(ok.body)).toMatchObject({ status: 200, body: { email: req.email, name: 'Karim Testeur' } });
    expect(b.jar.size).toBe(1); // the device cookie
    // the browser is now in the set-up state; the password and PIN steps are the existing ones
    expect((await b.get('/v1/web/session')).body.state).toBe('needs_setup');
    expect(await b.post('/v1/web/setup', { email: req.email, password: 'Trois mots faciles karim soleil-vert' })).toMatchObject({ status: 200, body: { needsPin: true } });
    expect((await b.post('/v1/web/pin', { pin: '274813' })).status).toBe(200);
    expect((await b.post('/v1/web/login', { pin: '274813' })).status).toBe(200);
    expect((await b.get('/v1/web/session')).body.state).toBe('signed_in');
    // the e-mail of the request is the person's verified e-mail
    const c = (await sql<Record<string, unknown>>('SELECT email, email_verified_at IS NOT NULL AS verified FROM auth.credentials WHERE phone_e164 = $1', [req.phone]))[0]!;
    expect(c).toEqual({ email: req.email, verified: true });
    // the status now reads "activé", set-up done; a second use is dead
    const done = (await statuses(String(m.data.companyId))).body.rows as Record<string, unknown>[];
    expect(done[0]).toMatchObject({ status: 'activated', setupDone: true, canResend: false });
    expect(await new Browser().post('/v1/web/activate', { token, phone: req.phone })).toMatchObject({ status: 401, body: { code: 'activation_invalid' } });
    // ... and the owner who activated this way is an activated seat (owner recovery can serve him)
    expect((await sql<{ a: boolean }>('SELECT app._seat_activated($1, $2) AS a', [m.data.companyId, m.data.ownerUserId]))[0]!.a).toBe(true);
  });

  it('every dead link gives the same answer: unknown, malformed, used, revoked, expired, five wrong numbers', async () => {
    const dead = { status: 401, body: { code: 'activation_invalid' } };
    const peekDead = { status: 200, body: { live: false, company: null } };
    const reqs = await Promise.all([request(), request(), request(), request()]);
    const [used, revoked, expired, tries] = await Promise.all(reqs.map((r) => convert(r)));
    const tok = (r: Req) => lastToken(r.email);
    const revokedToken = tok(reqs[1]!); // before the re-send makes a newer one
    // used
    const b = new Browser();
    expect((await b.post('/v1/web/activate', { token: tok(reqs[0]!), phone: reqs[0]!.phone })).status).toBe(200);
    // revoked (re-sent)
    const st = (await statuses(String(revoked!.data.companyId))).body.rows as Record<string, unknown>[];
    await resend(String(revoked!.data.companyId), String(st[0]!.userId));
    // expired
    await sql(`UPDATE auth.activation_links SET created_at = now() - interval '8 days', expires_at = now() - interval '1 day' WHERE token_hash = $1`, [sha256hex(tok(reqs[2]!))]);
    // five wrong numbers
    const tb = new Browser();
    for (let i = 0; i < 4; i++) expect(await tb.post('/v1/web/activate', { token: tok(reqs[3]!), phone: phone() })).toMatchObject({ status: 401, body: { code: 'wrong_phone' } });
    expect(await tb.post('/v1/web/activate', { token: tok(reqs[3]!), phone: phone() })).toMatchObject(dead); // the 5th kills it
    const tokens = {
      unknown: mintToken().token,
      malformed: 'pas-un-jeton',
      used: tok(reqs[0]!),
      revoked: revokedToken,
      expired: tok(reqs[2]!),
      tries: tok(reqs[3]!),
    };
    void used;
    void expired;
    void tries;
    for (const [name, token] of Object.entries(tokens)) {
      const br = new Browser();
      // even the right phone changes nothing
      const phoneOf = { used: reqs[0]!.phone, revoked: reqs[1]!.phone, expired: reqs[2]!.phone, tries: reqs[3]!.phone }[name] ?? phone();
      const r = await br.post('/v1/web/activate', { token, phone: phoneOf });
      expect({ name, status: r.status, body: r.body }).toEqual({ name, ...dead });
      expect(br.jar.size, name).toBe(0);
      expect({ name, ...(await new Browser().post('/v1/web/activate/peek', { token })) }).toMatchObject({ name, ...peekDead });
    }
  });

  it('20 parallel redeems of one link make exactly one device', async () => {
    const req = await request();
    await convert(req);
    const token = lastToken(req.email);
    const results = await Promise.all(Array.from({ length: 20 }, () => new Browser().post('/v1/web/activate', { token, phone: req.phone })));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 401).every((r) => r.body.code === 'activation_invalid')).toBe(true);
    const devices = await sql('SELECT d.id FROM public.enrolled_devices d JOIN auth.credentials c ON c.user_id = d.user_id WHERE c.phone_e164 = $1 AND d.revoked_at IS NULL', [req.phone]);
    expect(devices).toHaveLength(1);
  });

  it('bad input: a phone that is not a number is 400 and counts nothing; the token limit answers 429 on the 11th try', async () => {
    const req = await request();
    await convert(req);
    const token = lastToken(req.email);
    const b = new Browser();
    expect((await b.post('/v1/web/activate', { token, phone: 'abc' })).status).toBe(400);
    expect((await b.post('/v1/web/activate', { token })).status).toBe(400);
    expect((await linkRow(token)).wrong_tries).toBe(0);
    const other = await request();
    await convert(other);
    const t2 = lastToken(other.email);
    const codes: number[] = [];
    for (let i = 0; i < 11; i++) codes.push((await new Browser().post('/v1/web/activate/peek', { token: t2 })).status);
    expect(codes.slice(0, 10).every((c) => c === 200)).toBe(true);
    expect(codes[10]).toBe(429);
  });

  it('a browser that already holds a device or session: it ends after a right number (no session fixation); a shared device is refused', async () => {
    const old = await request();
    await convert(old);
    const first = new Browser();
    expect((await first.post('/v1/web/activate', { token: lastToken(old.email), phone: old.phone })).status).toBe(200);
    expect(await first.post('/v1/web/setup', { email: old.email, password: 'Trois mots faciles vieux soleil-vert' })).toMatchObject({ status: 200 });
    expect((await first.post('/v1/web/pin', { pin: '583926' })).status).toBe(200);
    expect((await first.post('/v1/web/login', { pin: '583926' })).status).toBe(200);
    const oldSecret = first.jar.get('__Host-mo_device') ?? [...first.jar.values()][0];
    expect(oldSecret).toBeDefined();
    // the same browser opens ANOTHER person's link: it becomes his device, the first person's device ends
    const next = await request();
    await convert(next);
    expect((await first.post('/v1/web/activate', { token: lastToken(next.email), phone: next.phone })).status).toBe(200);
    const revoked = await sql<{ n: number }>(
      `SELECT count(*)::int AS n FROM public.enrolled_devices d JOIN auth.credentials c ON c.user_id = d.user_id WHERE c.phone_e164 = $1 AND d.revoked_at IS NOT NULL`,
      [old.phone],
    );
    expect(revoked[0]!.n).toBe(1);
    expect((await first.get('/v1/web/session')).body.state).toBe('needs_setup');
  });
});

describe('Renvoyer le lien', () => {
  it('revokes the old link, mails a new one for the same seat (7 days); the old token is dead, the new one works; journal without PII', async () => {
    const req = await request();
    const m = await convert(req);
    const oldToken = lastToken(req.email);
    const userId = String(m.data.ownerUserId);
    const ev = randomUUID();
    const r = await resend(String(m.data.companyId), userId, { event: ev });
    expect(r.status, r.raw).toBe(200);
    expect(r.body.data).toMatchObject({ companyId: m.data.companyId, userId, activation: { status: 'sent', emailMasked: maskEmail(req.email), sendFailed: false } });
    expect(mailsTo(req.email)).toHaveLength(2);
    const newToken = lastToken(req.email);
    expect(newToken).not.toBe(oldToken);
    expect(JSON.stringify(r.body)).not.toContain(newToken);
    expect(await new Browser().post('/v1/web/activate', { token: oldToken, phone: req.phone })).toMatchObject({ status: 401, body: { code: 'activation_invalid' } });
    expect((await new Browser().post('/v1/web/activate/peek', { token: newToken })).body).toMatchObject({ live: true });
    expect(await dbText('SELECT to_jsonb(a)::text AS x FROM staff.audit_log a WHERE client_event_id = $1', [ev])).not.toContain(req.email);
    expect(await dbText('SELECT to_jsonb(a)::text AS x FROM staff.audit_log a')).not.toContain(newToken);
    expect(A.logs.join('\n')).not.toContain(newToken);
    // a replay of the same click: nothing new
    const again = await resend(String(m.data.companyId), userId, { event: ev });
    expect(again.status).toBe(200);
    expect(again.body.data).toMatchObject({ activation: null });
    expect(mailsTo(req.email)).toHaveLength(2);
  });

  it('refused for a seat that finished its set-up (409 already_activated); at most 5 a day (429 resend_limit); unknown seat 404', async () => {
    const req = await request();
    const m = await convert(req);
    const cid = String(m.data.companyId);
    const uid = String(m.data.ownerUserId);
    for (let i = 0; i < 5; i++) expect((await resend(cid, uid)).status).toBe(200);
    expect(await resend(cid, uid)).toMatchObject({ status: 429, body: { code: 'resend_limit' } });
    // finish the set-up with the latest link
    const b = new Browser();
    expect((await b.post('/v1/web/activate', { token: lastToken(req.email), phone: req.phone })).status).toBe(200);
    expect((await b.post('/v1/web/setup', { email: req.email, password: 'Trois mots faciles cinq soleil-vert' })).status).toBe(200);
    expect((await b.post('/v1/web/pin', { pin: '639152' })).status).toBe(200);
    expect(await resend(cid, uid)).toMatchObject({ status: 409, body: { code: 'already_activated' } });
    expect(await resend(cid, randomUUID())).toMatchObject({ status: 404 });
    expect(await resend(randomUUID(), uid)).toMatchObject({ status: 404 });
    expect((await call(A.app, 'POST', '/admin/v1/companies/pas-un-uuid/activation/resend', { cookie: admC, body: { clientEventId: randomUUID(), reason: REASON, userId: uid } })).status).toBe(404);
  });

  it('a link used but a set-up never finished: the seat is open, the re-send works and the lost browser ends', async () => {
    const req = await request();
    const m = await convert(req);
    const lost = new Browser();
    expect((await lost.post('/v1/web/activate', { token: lastToken(req.email), phone: req.phone })).status).toBe(200);
    expect((await statuses(String(m.data.companyId))).body.rows).toMatchObject([{ status: 'activated', setupDone: false, canResend: true }]);
    expect((await resend(String(m.data.companyId), String(m.data.ownerUserId))).status).toBe(200);
    const fresh = new Browser();
    expect((await fresh.post('/v1/web/activate', { token: lastToken(req.email), phone: req.phone })).status).toBe(200);
    expect((await lost.get('/v1/web/session')).body.state).toBe('no_device');
    expect((await fresh.get('/v1/web/session')).body.state).toBe('needs_setup');
  });

  it('an access sheet for the seat replaces the link: the status says "fiche", the link is dead', async () => {
    const req = await request();
    const m = await convert(req);
    const r = await call(A.app, 'POST', `/admin/v1/companies/${m.data.companyId}/sheet`, {
      cookie: admC,
      body: { clientEventId: randomUUID(), reason: 'fiche remise en main propre, propriétaire rappelé', userId: m.data.ownerUserId },
    });
    expect(r.status, r.raw).toBe(200);
    expect((await statuses(String(m.data.companyId))).body.rows).toMatchObject([{ status: 'sheet', canResend: false }]);
    expect(await new Browser().post('/v1/web/activate', { token: lastToken(req.email), phone: req.phone })).toMatchObject({ status: 401, body: { code: 'activation_invalid' } });
  });

  it('the resend route answers 409 mail_unavailable without a provider', async () => {
    const req = await request();
    const m = await convert(req);
    const r = await call(noMail.app, 'POST', `/admin/v1/companies/${m.data.companyId}/activation/resend`, {
      cookie: noMailC,
      body: { clientEventId: randomUUID(), reason: REASON, userId: m.data.ownerUserId },
    });
    expect(r.status).toBe(409);
    expect(r.body).toEqual({ code: 'mail_unavailable' });
  });

  it('statuses: Envoyé -> Ouvert -> Expiré; the address masked; lecture reads; an empty list is empty; a bad id is 400', async () => {
    const req = await request();
    const m = await convert(req);
    const cid = String(m.data.companyId);
    let row = ((await statuses(cid)).body.rows as Record<string, unknown>[])[0]!;
    expect(row).toMatchObject({ status: 'sent', emailMasked: maskEmail(req.email), personName: 'Karim Testeur', setupDone: false, resendsToday: 0 });
    expect(JSON.stringify(row)).not.toContain(req.email);
    await new Browser().post('/v1/web/activate/peek', { token: lastToken(req.email) });
    row = ((await statuses(cid)).body.rows as Record<string, unknown>[])[0]!;
    expect(row.status).toBe('opened');
    await sql(`UPDATE auth.activation_links SET created_at = now() - interval '8 days', expires_at = now() - interval '1 day' WHERE company_id = $1`, [cid]);
    row = ((await statuses(cid)).body.rows as Record<string, unknown>[])[0]!;
    expect(row).toMatchObject({ status: 'expired', canResend: true });
    expect((await call(A.app, 'GET', '/admin/v1/activation', { cookie: lectC })).body).toEqual({ rows: [] });
    expect((await call(A.app, 'GET', '/admin/v1/activation?companies=pas-un-uuid', { cookie: lectC })).status).toBe(400);
  });
});

describe('the reminder job', () => {
  const noon = new Date('2026-12-07T11:00:00Z'); // 12:00 in Casablanca (UTC+1)
  const night = new Date('2026-12-07T23:30:00Z'); // 00:30
  const run = (when: Date, m = mailer) => runActivationJob({ pool, mailer: m, appUrl: 'https://app.test.ma', now: () => when });
  /** The link expires in `h` hours (a 7-day link). */
  const expiresIn = (cid: string, h: number) =>
    sql(`UPDATE auth.activation_links SET expires_at = now() + make_interval(hours => $2), created_at = now() + make_interval(hours => $2) - interval '7 days' WHERE company_id = $1 AND used_at IS NULL AND revoked_at IS NULL`, [cid, h]);

  // the job is global: whatever the earlier tests left due is handled first, so each test counts only its own
  beforeEach(async () => {
    await run(noon);
  });

  it('sending hours: 08:00 to 20:59 in Casablanca (instants far from the edges, so a tz-data difference in the runner cannot change the answer)', () => {
    expect(inSendingHours(new Date('2026-12-07T02:00:00Z'))).toBe(false); // night
    expect(inSendingHours(new Date('2026-12-07T05:30:00Z'))).toBe(false); // 05:30 / 06:30
    expect(inSendingHours(new Date('2026-12-07T09:30:00Z'))).toBe(true); // 10:30 / 09:30
    expect(inSendingHours(new Date('2026-12-07T12:00:00Z'))).toBe(true); // afternoon
    expect(inSendingHours(new Date('2026-12-07T18:00:00Z'))).toBe(true); // 19:00 / 18:00
    expect(inSendingHours(new Date('2026-12-07T21:30:00Z'))).toBe(false); // 22:30 / 21:30
    expect(inSendingHours(new Date('2026-12-07T23:30:00Z'))).toBe(false);
  });

  it('r1 at 48 h before expiry: a NEW link with the SAME deadline, the old one dead, one mail; a second run sends nothing; r2 follows at 24 h', async () => {
    const req = await request();
    const m = await convert(req);
    const cid = String(m.data.companyId);
    const first = lastToken(req.email);
    await expiresIn(cid, 40);
    const deadline = (await linkRow(first)).expires_at as Date;
    const before = mailsTo(req.email).length;
    const rep = await run(noon);
    expect(rep).toMatchObject({ quiet: false, reminders: 1, expired: 0 });
    expect(mailsTo(req.email)).toHaveLength(before + 1);
    const mail = mailsTo(req.email).at(-1)!;
    expect(mail.kind).toBe('reminder');
    const r1 = tokenOf(mail.url);
    expect(r1).not.toBe(first);
    expect(mail.expiresAt!.getTime()).toBe(new Date(deadline).getTime());
    expect((await linkRow(r1)).expires_at).toEqual(deadline);
    expect((await linkRow(r1)).sent_at).not.toBeNull();
    expect(await new Browser().post('/v1/web/activate', { token: first, phone: req.phone })).toMatchObject({ status: 401 });
    // twice the same hour: nothing
    expect(await run(noon)).toMatchObject({ reminders: 0, expired: 0, failed: 0 });
    expect(mailsTo(req.email)).toHaveLength(before + 1);
    // 24 h before the end: the second reminder, again a new link, same deadline
    await sql(`UPDATE auth.activation_links SET expires_at = now() + interval '20 hours', created_at = now() - interval '1 day' WHERE token_hash = $1`, [sha256hex(r1)]);
    expect(await run(noon)).toMatchObject({ reminders: 1 });
    const r2 = tokenOf(mailsTo(req.email).at(-1)!.url);
    expect(mailsTo(req.email)).toHaveLength(before + 2);
    expect((await linkRow(r2)).kind).toBe('r2');
    expect(await run(noon)).toMatchObject({ reminders: 0 });
    // the person can still use the latest link
    expect((await new Browser().post('/v1/web/activate', { token: r2, phone: req.phone })).status).toBe(200);
    // the reminder's mail never repeats the old link
    expect(mailsTo(req.email).map((x) => x.url).filter((u) => u === mail.url)).toHaveLength(1);
  });

  it('never at night (nothing is looked at, nothing is mailed); never for an activated seat, a re-sent link or a test-named company', async () => {
    const a = await request();
    const am = await convert(a);
    await expiresIn(String(am.data.companyId), 40);
    const n = mailer.sent.length;
    expect(await run(night)).toMatchObject({ quiet: true, reminders: 0 });
    expect(mailer.sent.length).toBe(n);
    // activated: not reminded
    expect((await new Browser().post('/v1/web/activate', { token: lastToken(a.email), phone: a.phone })).status).toBe(200);
    // re-sent by hand (fresh 7-day link): not due
    const b = await request();
    const bm = await convert(b);
    await expiresIn(String(bm.data.companyId), 40);
    expect((await resend(String(bm.data.companyId), String(bm.data.ownerUserId))).status).toBe(200);
    // a test-named company
    const c = await request({ name: 'Test Reminder Société' });
    const cm = await convert(c);
    await expiresIn(String(cm.data.companyId), 40);
    const sentBefore = mailer.sent.length;
    const rep = await run(noon);
    const to = mailer.sent.slice(sentBefore).map((x) => x.to);
    expect(to).not.toContain(a.email);
    expect(to).not.toContain(b.email);
    expect(to).not.toContain(c.email);
    expect(rep.failed).toBe(0);
  });

  it('a first mail that never left ("non envoyé") is not reminded; a reminder whose mail fails leaves "non envoyé" and is not retried', async () => {
    const x = await request();
    mailer.failWith = 'mail_send_unknown';
    const xm = await convert(x);
    mailer.failWith = null;
    await expiresIn(String(xm.data.companyId), 40);
    const n = mailer.sent.length;
    await run(noon);
    expect(mailer.sent.slice(n).map((m) => m.to)).not.toContain(x.email);
    // reminder whose mail fails
    const y = await request();
    const ym = await convert(y);
    await expiresIn(String(ym.data.companyId), 40);
    mailer.failWith = 'mail_send_status:429';
    const rep = await run(noon);
    mailer.failWith = null;
    expect(rep.failed).toBeGreaterThanOrEqual(1);
    const st = ((await statuses(String(ym.data.companyId))).body.rows as Record<string, unknown>[])[0]!;
    expect(st).toMatchObject({ status: 'not_sent', kind: 'r1', sendFailed: true });
    const k = mailer.sent.length;
    await run(noon);
    expect(mailer.sent.slice(k).map((m) => m.to)).not.toContain(y.email);
  });

  it('the "expired" mail: once, no link in it, nothing for a seat Ali re-sent', async () => {
    const e = await request();
    const em = await convert(e);
    await sql(`UPDATE auth.activation_links SET expires_at = now() - interval '2 hours', created_at = now() - interval '7 days' - interval '2 hours' WHERE company_id = $1`, [String(em.data.companyId)]);
    const n = mailer.sent.length;
    const rep = await run(noon);
    expect(rep.expired).toBeGreaterThanOrEqual(1);
    const mine = mailer.sent.slice(n).filter((m) => m.to === e.email);
    expect(mine).toHaveLength(1);
    expect(mine[0]).toMatchObject({ kind: 'expired', name: 'Karim Testeur' });
    expect(mine[0]!.url).toBeUndefined();
    await run(noon);
    expect(mailer.sent.slice(n).filter((m) => m.to === e.email)).toHaveLength(1);
    // Ali clicks "Renvoyer le lien": a live link again, no expired mail afterwards
    expect((await resend(String(em.data.companyId), String(em.data.ownerUserId))).status).toBe(200);
    await run(noon);
    expect(mailer.sent.slice(n).filter((m) => m.to === e.email && m.kind === 'expired')).toHaveLength(1);
  });

  it('the job does nothing without a mail provider', async () => {
    expect(await run(noon, recordingActivationMailer(false))).toEqual({ quiet: false, reminders: 0, expired: 0, failed: 0 });
  });
});

describe('the Brevo sender and its settings', () => {
  const base = {
    DATABASE_ADMIN_API_URL: 'postgres://erp_admin:x@db/erp',
    STAFF_PEPPER,
    ADMIN_ORIGIN: 'https://admin.mosaid.ma',
  };

  it('settings: no RECOVERY_EMAIL_URL = no mail; a good set builds the sender with the template map; a bad map or reply-to names its variable', () => {
    expect(loadAdminConfig(base)).toMatchObject({ activationMail: null, activationJob: false });
    const good = loadAdminConfig({
      ...base,
      RECOVERY_EMAIL_URL: 'https://api.brevo.com/v3/smtp/email',
      RECOVERY_EMAIL_KEY: 'xkeysib-not-a-real-key',
      RECOVERY_EMAIL_AUTH: 'api-key: {{key}}',
      RECOVERY_EMAIL_FROM: 'no-reply@exemple.test',
      MAIL_TEMPLATE_IDS: '{"account-activation-fr":12,"account-activation-ar":13,"recovery-code-fr":5}',
      ACTIVATION_REPLY_TO: 'support@exemple.test',
    });
    expect(good.activationMail).toMatchObject({
      provider: { templates: { 'account-activation-fr': 12, 'account-activation-ar': 13 } },
      replyTo: 'support@exemple.test',
    });
    expect(good.activationJob).toBe(true);
    expect(loadAdminConfig({ ...base, RECOVERY_EMAIL_URL: 'https://api.brevo.com/v3/smtp/email', RECOVERY_EMAIL_KEY: 'k', ACTIVATION_JOB: 'off' }).activationJob).toBe(false);
    expect(() => loadAdminConfig({ ...base, RECOVERY_EMAIL_URL: 'https://api.brevo.com/v3/smtp/email', RECOVERY_EMAIL_KEY: 'k', MAIL_TEMPLATE_IDS: '{"account-activation-fr":"douze"}' })).toThrow(/MAIL_TEMPLATE_IDS/);
    expect(() => loadAdminConfig({ ...base, ACTIVATION_REPLY_TO: 'pas une adresse' })).toThrow(/ACTIVATION_REPLY_TO/);
    expect(() => loadAdminConfig({ ...base, RECOVERY_EMAIL_URL: 'http://api.brevo.com/x', RECOVERY_EMAIL_KEY: 'k', NODE_ENV: 'production' })).toThrow(/RECOVERY_EMAIL_URL/);
    // an error names the variable, never its value
    try {
      loadAdminConfig({ ...base, RECOVERY_EMAIL_URL: 'https://api.brevo.com/x', RECOVERY_EMAIL_KEY: 'SECRET-VALUE-123', MAIL_TEMPLATE_IDS: 'zz' });
    } catch (e) {
      expect(String((e as Error).message)).not.toContain('SECRET-VALUE-123');
    }
  });

  const cfg = {
    provider: {
      url: 'https://api.brevo.com/v3/smtp/email',
      key: 'KEY-1',
      authHeader: 'api-key',
      authValue: '{{key}}',
      body: '',
      from: 'no-reply@exemple.test',
      format: 'json' as const,
      templates: { 'account-activation-fr': 7, 'activation-reminder-fr': 8 },
    },
    replyTo: 'support@exemple.test',
  };
  const mail = { kind: 'link' as const, to: 'karim@exemple.test', name: 'Karim', company: 'Atelier Test', lang: 'fr' as const, url: 'https://app.test.ma/activer#t=' + 'a'.repeat(43), expiresAt: new Date('2026-12-12T10:00:00Z') };

  it('a template id: templateId + the four params only (Arabic takes the French template when it has none); no id at all: a plain-text message with one line in the other', () => {
    expect(brevoBody(cfg, mail)).toEqual({
      sender: { name: 'Mosaid', email: 'no-reply@exemple.test' },
      replyTo: { email: 'support@exemple.test' },
      to: [{ email: 'karim@exemple.test', name: 'Karim' }],
      templateId: 7,
      params: { NOM: 'Karim', ENTREPRISE: 'Atelier Test', ACTIVATION_URL: mail.url, EXPIRES_AT: '12/12/2026' },
    });
    expect((brevoBody(cfg, { ...mail, lang: 'ar' }) as { templateId?: number }).templateId).toBe(7);
    expect((brevoBody(cfg, { ...mail, kind: 'reminder' }) as { templateId?: number }).templateId).toBe(8);
    const plain = brevoBody(cfg, { ...mail, kind: 'expired', url: undefined, expiresAt: undefined }) as { subject: string; textContent: string; templateId?: number };
    expect(plain.templateId).toBeUndefined();
    expect(plain.subject).toBe("Votre lien d'activation a expiré / انتهت صلاحية رابط التفعيل");
    expect(plain.textContent).not.toContain('https://');
    expect(plain.textContent).toMatch(/[؀-ۿ]/);
    expect(plain.textContent).toContain('PIN');
    // the link mail without any template id carries the link in plain text
    const noIds = { ...cfg, provider: { ...cfg.provider, templates: {} } };
    expect((brevoBody(noIds, mail) as { textContent: string }).textContent).toContain(mail.url);
    // no sender and no template: it cannot be sent
    expect(() => brevoBody({ ...noIds, provider: { ...noIds.provider, from: '' } }, mail)).toThrow('mail_no_sender');
  });

  it('the HTML template shows the params as they are: a company name from the public form is HTML-escaped, template tags stripped', () => {
    const p = (brevoBody(cfg, { ...mail, name: 'Karim <b>', company: 'A & B <img src=x onerror=1> {{ params.X }}' }) as { params: Record<string, string> }).params;
    expect(p.NOM).toBe('Karim &lt;b&gt;');
    expect(p.ENTREPRISE).toBe('A &amp; B &lt;img src=x onerror=1&gt;  params.X ');
    expect(p.ENTREPRISE).not.toContain('<');
    expect(p.ENTREPRISE).not.toContain('{{');
    // the link is only url-safe characters and the # (nothing to escape)
    expect((brevoBody(cfg, mail) as { params: Record<string, string> }).params.ACTIVATION_URL).toBe(mail.url);
  });

  it('a name with line breaks cannot inject anything: one line, in a JSON body', () => {
    const body = JSON.stringify(brevoBody(cfg, { ...mail, name: 'Karim\r\nBcc: pirate@exemple.test', company: 'Atelier\nTest' }));
    expect(body).not.toMatch(/\\r|\\n/);
    expect(body).toContain('Karim Bcc: pirate@exemple.test');
    const text = plainText({ ...mail, name: 'Karim\r\nBcc: x', company: 'A\nB' }).text;
    expect(text.split('\n').some((l) => l.startsWith('Bcc'))).toBe(false);
  });

  it('http sender: POSTs JSON with the key in its header, 10 s timeout; an error carries a short code only', async () => {
    const seen: { url: string; headers: Record<string, string>; body: string }[] = [];
    const ok = httpActivationMailer(cfg, async (url, init) => {
      seen.push({ url, headers: init.headers, body: init.body });
      return { ok: true, status: 201, body: null };
    });
    await ok.send(mail);
    expect(seen[0]).toMatchObject({ url: 'https://api.brevo.com/v3/smtp/email', headers: { 'api-key': 'KEY-1', 'content-type': 'application/json' } });
    expect(JSON.parse(seen[0]!.body).templateId).toBe(7);
    await expect(httpActivationMailer(cfg, async () => ({ ok: false, status: 429, body: null })).send(mail)).rejects.toThrow('mail_send_status:429');
    await expect(
      httpActivationMailer(cfg, async () => {
        throw new Error('ECONNRESET karim@exemple.test');
      }).send(mail),
    ).rejects.toThrow('mail_send_unknown');
    await expect(httpActivationMailer(null).send(mail)).rejects.toThrow('mail_off');
    expect(httpActivationMailer(null).live).toBe(false);
  });

  it('the token and its address: 43 characters, only the SHA-256 is kept, the # keeps it out of server logs', () => {
    const a = mintToken();
    const b = mintToken();
    expect(a.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a.hash).toBe(sha256hex(a.token));
    expect(a.token).not.toBe(b.token);
    expect(activationUrl('https://app.mosaid.ma/', a.token)).toBe(`https://app.mosaid.ma/activer#t=${a.token}`);
    expect(new URL(activationUrl('https://app.mosaid.ma', a.token)).pathname).toBe('/activer');
    expect(maskEmail('karim@exemple.ma')).toBe('k***@exemple.ma');
    expect(maskEmail('pas-une-adresse')).toBe('***');
  });
});
