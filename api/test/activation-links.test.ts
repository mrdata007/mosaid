// 1380 over HTTP: Ali's review creates the account and the person gets an e-mailed activation LINK (no sheet).
// Admin program (NO outbound network, never sends): "Créer le compte" with `activation: { to }` seals the token under the
// outbox public key and writes the outbox; the customer API's sender (the only holder of the private key) opens it, mails
// it and records the result ("Envoyé / Non envoyé"); "Renvoyer le lien" (old link dies, 5 a day), the statuses, the
// reminder job (48 h and 24 h before expiry, same deadline, a new link each time, never at night, never twice, writes the
// outbox only). Customer API: peek consumes
// nothing, the phone (Arabic digits too) is counted before it is compared, five wrong = dead, one answer for every dead
// link, 20 parallel redeems = one device, then the existing set-up -> PIN -> signed in. The token is never in the
// database, the journal, an answer or a log line. Invented people and numbers only.
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { runActivationJob, inSendingHours } from '../src/admin/activation-job.js';
import { activationUrl, maskEmail, mintSealedToken } from '../src/admin/activation.js';
import { openToken, parseSealPrivateKey, parseSealPublicKey, sealToken } from '../src/auth/activation-seal.js';
import { brevoBody, httpActivationMailer, plainText, recordingActivationMailer } from '../src/auth/activation-mail.js';
import { runActivationSender } from '../src/auth/activation-sender.js';
import { loadAdminConfig } from '../src/admin/config.js';
import { grantPin } from './admin-sec-helpers.js';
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
// the outbox key pair: the admin program holds the PUBLIC key, the customer API's sender the PRIVATE one
const keys = generateKeyPairSync('rsa', { modulusLength: 2048 });
const PROVIDER = { url: 'https://api.brevo.com/v3/smtp/email', key: 'KEY-TEST', authHeader: 'api-key', authValue: '{{key}}', body: '', from: 'no-reply@exemple.test', format: 'json' as const };
/** One pass of the customer API's sender over the outbox, with the recording mailer. */
/** A minted token with its clear value, opened with the private key (tests only: the admin program never has it). */
const minted = () => {
  const m = mintSealedToken(keys.publicKey);
  return { ...m, token: openToken(keys.privateKey, m.sealed)! };
};
const deliver = (m = mailer, key = keys.privateKey) => runActivationSender({ pool, key, provider: PROVIDER, appUrl: 'https://app.test.ma', mailer: m });
/** What the customer API logged (the token and the phone must never be in it). */
const customerLogs: string[] = [];
let admC = '';
let lectC = '';
let noMailC = '';

beforeAll(async () => {
  t = await createTestDb();
  pool = poolFor(t, 4);
  A = await adminApp(pool, { pinPepper: PEPPER, activationSeal: keys.publicKey }, 'trace');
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
  const actAdm = await newStaff(t, 'act_adm', 'admin', { temporary: false });
  admC = await login(A.app, t, actAdm);
  // 1494: a new access sheet is behind the staff PIN; this admin typed it in this session.
  await grantPin(t, actAdm, admC);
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
const convert = async (req: Req, o: { cookie?: string; app?: FastifyInstance; to?: 'owner' | 'admin' | null; admin?: object | null; reason?: string; event?: string; send?: boolean } = {}): Promise<Made> => {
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
  // the customer API's sender picks the outbox up (the tests that look at the queue itself pass send: false)
  if (r.status === 200 && o.send !== false) await deliver();
  return { status: r.status, body: r.body, data: (r.body.data ?? {}) as Record<string, unknown>, req, event };
};

/** The links the recording mailer was given for a recipient, newest last. */
const mailsTo = (email: string) => mailer.sent.filter((m) => m.to === email);
const tokenOf = (url: string | undefined): string => new URL(url!).hash.replace(/^#t=/, '');
const lastToken = (email: string) => tokenOf(mailsTo(email).at(-1)!.url);
const dbText = async (sqlText: string, params: unknown[] = []) => (await sql<{ x: string }>(sqlText, params)).map((r) => r.x).join('\n');
const linkRow = async (token: string) => (await sql<Record<string, unknown>>('SELECT * FROM auth.activation_links WHERE token_hash = $1', [sha256hex(token)]))[0]!;
const statuses = (companyId: string, cookie = lectC) => call(A.app, 'GET', `/admin/v1/activation?companies=${companyId}`, { cookie });
const resend = async (companyId: string, userId: string, o: { cookie?: string; email?: string; event?: string; app?: FastifyInstance; send?: boolean } = {}) => {
  const r = await call(o.app ?? A.app, 'POST', `/admin/v1/companies/${companyId}/activation/resend`, {
    cookie: o.cookie ?? admC,
    body: { clientEventId: o.event ?? randomUUID(), reason: REASON, userId, ...(o.email ? { email: o.email } : {}) },
  });
  if (r.status === 200 && o.send !== false) await deliver();
  return r;
};

describe('creating the account in link mode', () => {
  it('one person: no sheet, the answer says "queued", the outbox holds the token SEALED, then one mail with the link leaves', async () => {
    const req = await request();
    const before = mailer.sent.length;
    const m = await convert(req, { send: false });
    expect(m.status, JSON.stringify(m.body)).toBe(200);
    expect(m.data.sheet).toBeNull();
    expect(m.data.activation).toMatchObject({ status: 'queued', emailMasked: maskEmail(req.email) });
    // nothing has left yet: the admin program sent nothing; one outbox row waits with a sealed token
    expect(mailer.sent.length).toBe(before);
    const queued = await sql<Record<string, unknown>>(
      `SELECT o.* FROM auth.activation_outbox o JOIN auth.activation_links l ON l.id = o.link_id WHERE l.company_id = $1`,
      [m.data.companyId],
    );
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ kind: 'link', done_at: null, claimed_at: null, attempts: 0 });
    const sealed = String(queued[0]!.sealed_token);
    expect(sealed).toMatch(/^[A-Za-z0-9+/]{300,}={0,2}$/);
    // the status reads "en attente" until the sender answers
    expect(((await statuses(String(m.data.companyId))).body.rows as Record<string, unknown>[])[0]).toMatchObject({ status: 'queued', sendFailed: false });
    // the sender opens the token with the PRIVATE key (the admin program holds only the public one) and mails it
    const opened = openToken(keys.privateKey, sealed)!;
    expect(opened).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(sealed).not.toContain(opened);
    expect(await deliver()).toMatchObject({ sent: 1, failed: 0 });
    expect(mailer.sent.length).toBe(before + 1);
    const mail = mailsTo(req.email)[0]!;
    expect(mail).toMatchObject({ kind: 'link', to: req.email, name: 'Karim Testeur', company: req.company, lang: 'fr' });
    expect(mail.url).toMatch(/^https:\/\/app\.test\.ma\/activer#t=[A-Za-z0-9_-]{43}$/);
    expect(mail.expiresAt!.getTime()).toBeGreaterThan(Date.now() + 6.9 * 86_400_000);
    const token = tokenOf(mail.url);
    // never in an answer, the database, the journal or a log line
    expect(JSON.stringify(m.body)).not.toContain(token);
    expect(JSON.stringify(m.body)).not.toContain(req.email);
    expect(token).toBe(opened);
    expect(await dbText('SELECT to_jsonb(l)::text AS x FROM auth.activation_links l')).not.toContain(token);
    expect(await dbText('SELECT to_jsonb(o)::text AS x FROM auth.activation_outbox o')).not.toContain(token);
    expect(await dbText('SELECT to_jsonb(a)::text AS x FROM staff.audit_log a')).not.toContain(token);
    expect(await dbText('SELECT to_jsonb(e)::text AS x FROM staff.admin_events e')).not.toContain(token);
    expect(A.logs.join('\n')).not.toContain(token);
    expect(customerLogs.join('\n')).not.toContain(token);
    // the outbox row holds no address, name or company, and its sealed token is erased once the mail is out
    const done = (await sql<Record<string, unknown>>('SELECT * FROM auth.activation_outbox WHERE link_id = $1', [queued[0]!.link_id]))[0]!;
    expect(done).toMatchObject({ sealed_token: null, outcome: 'sent', attempts: 1 });
    expect(done.done_at).not.toBeNull();
    expect(JSON.stringify(done)).not.toContain(req.email);
    expect(JSON.stringify(done)).not.toContain('Karim');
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

  it('a mail the provider cannot take: the company stays, "non envoyé", the sealed token is erased; "Renvoyer le lien" sends it (and a corrected address)', async () => {
    const req = await request();
    mailer.failWith = 'mail_send_unknown';
    const m = await convert(req);
    mailer.failWith = null;
    expect(m.status).toBe(200);
    expect(m.data.activation).toMatchObject({ status: 'queued' });
    expect(m.data.sheet).toBeNull();
    const companyId = String(m.data.companyId);
    const st = (await statuses(companyId)).body.rows as Record<string, unknown>[];
    expect(st).toHaveLength(1);
    expect(st[0]).toMatchObject({ status: 'not_sent', sendFailed: true, canResend: true, isOwner: true });
    expect(await dbText('SELECT send_error AS x FROM auth.activation_links WHERE company_id = $1', [companyId])).toBe('mail_send_unknown');
    expect(await dbText('SELECT coalesce(o.sealed_token, \'erased\') AS x FROM auth.activation_outbox o JOIN auth.activation_links l ON l.id = o.link_id WHERE l.company_id = $1', [companyId])).toBe('erased');
    // a typo in the address is cured by the re-send
    const before = mailer.sent.length;
    const r = await resend(companyId, String(st[0]!.userId), { email: 'Bonne.Adresse@Exemple.test' });
    expect(r.status, r.raw).toBe(200);
    expect(r.body.data).toMatchObject({ activation: { status: 'queued', emailMasked: 'b***@exemple.test' } });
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

  it('Q1: an owner link is refused (409 owner_link_refused, nothing made) when the request says he is not the owner; a request that never said gets the screen choice recorded', async () => {
    const no = await request({ isOwner: false });
    const refused = await convert(no, { to: 'owner' });
    expect(refused.status).toBe(409);
    expect(refused.body).toEqual({ code: 'owner_link_refused' });
    expect((await sql('SELECT 1 FROM public.companies WHERE name = $1', [no.company])).length).toBe(0);
    const yes = await request({ isOwner: true });
    expect((await convert(yes, { to: 'admin', admin: { name: 'Sara Employée', phone: phone() } })).body).toEqual({ code: 'owner_link_refused' });
    // never said: Ali's choice (here: the owner) is recorded on the request
    const silent = await request({ isOwner: null });
    const ok = await convert(silent, { to: 'owner' });
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await sql<{ v: boolean | null }>('SELECT requester_is_owner AS v FROM public.demo_requests WHERE id = $1', [silent.id]))[0]!.v).toBe(true);
    // the sheet path is not subject to the rule (the call-back is)
    const sheetOnly = await request({ isOwner: false });
    expect((await convert(sheetOnly, { app: noMail.app, cookie: noMailC, to: null })).status).toBe(200);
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
      unknown: minted().token,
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
    expect(r.body.data).toMatchObject({ companyId: m.data.companyId, userId, activation: { status: 'queued', emailMasked: maskEmail(req.email), sendFailed: false } });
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
  /** The admin program's job (writes the outbox), then the customer API's sender (mails it). */
  const run = async (when: Date) => {
    const rep = await runActivationJob({ pool, sealKey: keys.publicKey, now: () => when });
    await deliver();
    return rep;
  };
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
    mailer.failWith = 'mail_send_unknown';
    const rep = await run(noon);
    mailer.failWith = null;
    expect(rep.reminders).toBeGreaterThanOrEqual(1);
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

  it('the job does nothing without the outbox key, and it never writes a mail on its own at night', async () => {
    expect(await runActivationJob({ pool, sealKey: null, now: () => noon })).toEqual({ quiet: false, reminders: 0, expired: 0, failed: 0 });
  });
});

describe('the Brevo sender and its settings', () => {
  const base = {
    DATABASE_ADMIN_API_URL: 'postgres://erp_admin:x@db/erp',
    STAFF_PEPPER,
    ADMIN_ORIGIN: 'https://admin.mosaid.ma',
  };

  it('settings: no key = the link mode is off; a good RSA public key turns it on; a bad one, a private key or a small one names its variable', () => {
    expect(loadAdminConfig(base)).toMatchObject({ activationSeal: null, activationJob: false });
    const pub = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const good = loadAdminConfig({ ...base, ACTIVATION_OUTBOX_PUBLIC_KEY: pub });
    expect(good.activationSeal).not.toBeNull();
    expect(good.activationJob).toBe(true);
    // the PEM written on one line with \n escapes (an env file) works too
    expect(loadAdminConfig({ ...base, ACTIVATION_OUTBOX_PUBLIC_KEY: pub.trim().replace(/\n/g, '\\n') }).activationSeal).not.toBeNull();
    expect(loadAdminConfig({ ...base, ACTIVATION_OUTBOX_PUBLIC_KEY: pub, ACTIVATION_JOB: 'off' }).activationJob).toBe(false);
    expect(() => loadAdminConfig({ ...base, ACTIVATION_OUTBOX_PUBLIC_KEY: 'pas une clé' })).toThrow(/ACTIVATION_OUTBOX_PUBLIC_KEY/);
    const small = generateKeyPairSync('rsa', { modulusLength: 1024 }).publicKey.export({ type: 'spki', format: 'pem' }).toString();
    expect(() => loadAdminConfig({ ...base, ACTIVATION_OUTBOX_PUBLIC_KEY: small })).toThrow(/ACTIVATION_OUTBOX_PUBLIC_KEY/);
    // F4: the admin program refuses to START holding the opening key (named, never its value)
    expect(() => loadAdminConfig({ ...base, ACTIVATION_OUTBOX_PUBLIC_KEY: pub, ACTIVATION_OUTBOX_PRIVATE_KEY: keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString() })).toThrow(/ACTIVATION_OUTBOX_PRIVATE_KEY/);
    expect(() => loadAdminConfig({ ...base, ACTIVATION_OUTBOX_PRIVATE_KEY: 'x' })).toThrow(/ACTIVATION_OUTBOX_PRIVATE_KEY/);
    // a private key is not accepted where the public one goes: the admin program must never hold the opening key
    const priv = keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    expect(() => loadAdminConfig({ ...base, ACTIVATION_OUTBOX_PUBLIC_KEY: priv })).toThrow(/ACTIVATION_OUTBOX_PUBLIC_KEY/);
    // an error names the variable, never its value
    try {
      loadAdminConfig({ ...base, ACTIVATION_OUTBOX_PUBLIC_KEY: 'SECRET-VALUE-123' });
    } catch (e) {
      expect(String((e as Error).message)).not.toContain('SECRET-VALUE-123');
    }
  });

  it('sealing: round trip with the key pair, a different text every time, nothing opens it without the private key', () => {
    const token = 'A'.repeat(43);
    const a = sealToken(keys.publicKey, token);
    const b = sealToken(keys.publicKey, token);
    expect(a).not.toBe(b);
    expect(a).not.toContain(token);
    expect(openToken(keys.privateKey, a)).toBe(token);
    expect(openToken(keys.privateKey, b)).toBe(token);
    const other = generateKeyPairSync('rsa', { modulusLength: 2048 });
    expect(openToken(other.privateKey, a)).toBeNull();
    expect(openToken(keys.privateKey, 'pas du base64 chiffré')).toBeNull();
    // what is sealed must be a token: anything else opens to nothing
    expect(openToken(keys.privateKey, sealToken(keys.publicKey, 'trop court'))).toBeNull();
    // a public key cannot be loaded as the private one; a small RSA key is refused for both
    const pub = keys.publicKey.export({ type: 'spki', format: 'pem' }).toString();
    const priv = keys.privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
    expect(parseSealPublicKey(priv)).toBeNull(); // the opening key is never accepted as the sealing one
    expect(parseSealPrivateKey(pub)).toBeNull();
    expect(parseSealPrivateKey(priv)).not.toBeNull();
    expect(parseSealPublicKey(pub)).not.toBeNull();
    expect(parseSealPrivateKey(generateKeyPairSync('rsa', { modulusLength: 1024 }).privateKey.export({ type: 'pkcs8', format: 'pem' }).toString())).toBeNull();
    // the admin program's own minting: the hash is the SHA-256 of the sealed token
    const m = minted();
    expect(m.hash).toBe(sha256hex(m.token));
    expect(openToken(keys.privateKey, m.sealed)).toBe(m.token);
    // F4: the minted value carries no clear token at all (nothing in the admin program can log it)
    expect(Object.keys(mintSealedToken(keys.publicKey)).sort()).toEqual(['hash', 'sealed']);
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
    // Mosaid's WhatsApp number ends an Arabic line: it carries its own direction, or it is drawn backwards (F20)
    expect(plain.textContent).toContain('واتساب: \u2066+212 6 60 90 41 66\u2069');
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
    const a = minted();
    const b = minted();
    expect(a.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(a.hash).toBe(sha256hex(a.token));
    expect(a.token).not.toBe(b.token);
    expect(activationUrl('https://app.mosaid.ma/', a.token)).toBe(`https://app.mosaid.ma/activer#t=${a.token}`);
    expect(new URL(activationUrl('https://app.mosaid.ma', a.token)).pathname).toBe('/activer');
    expect(maskEmail('karim@exemple.ma')).toBe('k***@exemple.ma');
    expect(maskEmail('pas-une-adresse')).toBe('***');
  });
});

describe('the outbox sender (customer API)', () => {
  const company = async (o: { send?: boolean } = {}) => {
    const req = await request();
    const m = await convert(req, { send: o.send ?? false });
    return { req, m, cid: String(m.data.companyId), uid: String(m.data.ownerUserId) };
  };
  const outboxOf = (cid: string) =>
    sql<Record<string, unknown>>('SELECT o.* FROM auth.activation_outbox o JOIN auth.activation_links l ON l.id = o.link_id WHERE l.company_id = $1 ORDER BY o.created_at', [cid]);

  it('a link that is replaced before it was sent is skipped: only the newest mail leaves, once', async () => {
    const { req, cid, uid } = await company();
    expect((await resend(cid, uid, { send: false })).status).toBe(200);
    const before = mailsTo(req.email).length;
    expect(await deliver()).toMatchObject({ sent: 1 });
    expect(mailsTo(req.email)).toHaveLength(before + 1);
    const rows = await outboxOf(cid);
    expect(rows.map((r) => r.outcome).sort()).toEqual(['sent', 'skipped']);
    expect(rows.every((r) => r.sealed_token === null)).toBe(true);
    // the skipped link is not marked "not sent": it was replaced, not refused
    const st = ((await statuses(cid)).body.rows as Record<string, unknown>[])[0]!;
    expect(st.status).toBe('sent');
  });

  it('a provider refusal is retried (the token stays sealed meanwhile), three refusals give up with a short code', async () => {
    const { req, cid } = await company();
    mailer.failWith = 'mail_send_status:503';
    expect(await deliver()).toMatchObject({ sent: 0, retried: 1, failed: 0 });
    let row = (await outboxOf(cid))[0]!;
    expect(row).toMatchObject({ attempts: 1, claimed_at: null, done_at: null });
    expect(row.sealed_token).not.toBeNull();
    expect(((await statuses(cid)).body.rows as Record<string, unknown>[])[0]).toMatchObject({ status: 'queued' });
    // not before its time
    expect(await deliver()).toMatchObject({ sent: 0, retried: 0, failed: 0 });
    for (const n of [2, 3]) {
      await sql(`UPDATE auth.activation_outbox o SET next_try_at = now() - interval '1 minute' FROM auth.activation_links l WHERE l.id = o.link_id AND l.company_id = $1`, [cid]);
      const r = await deliver();
      expect(r).toMatchObject(n === 2 ? { retried: 1 } : { failed: 1 });
    }
    mailer.failWith = null;
    row = (await outboxOf(cid))[0]!;
    expect(row).toMatchObject({ attempts: 3, outcome: 'mail_send_status:503', sealed_token: null });
    expect(row.done_at).not.toBeNull();
    expect(((await statuses(cid)).body.rows as Record<string, unknown>[])[0]).toMatchObject({ status: 'not_sent', sendFailed: true });
    expect(mailsTo(req.email)).toHaveLength(0);
    // a retry that works: queued again, one refusal, then sent
    const b = await company();
    mailer.failWith = 'mail_send_status:429';
    await deliver();
    mailer.failWith = null;
    await sql(`UPDATE auth.activation_outbox o SET next_try_at = now() - interval '1 minute' FROM auth.activation_links l WHERE l.id = o.link_id AND l.company_id = $1`, [b.cid]);
    expect(await deliver()).toMatchObject({ sent: 1 });
    expect(mailsTo(b.req.email)).toHaveLength(1);
  });

  it('a claim left by a sender that died is closed as "unknown" and NEVER sent twice', async () => {
    const { req, cid } = await company();
    await sql(`UPDATE auth.activation_outbox o SET claimed_at = now() - interval '11 minutes', attempts = 1 FROM auth.activation_links l WHERE l.id = o.link_id AND l.company_id = $1`, [cid]);
    expect(await deliver()).toMatchObject({ sent: 0 });
    expect(mailsTo(req.email)).toHaveLength(0);
    expect((await outboxOf(cid))[0]).toMatchObject({ outcome: 'mail_send_unknown', sealed_token: null });
    expect(((await statuses(cid)).body.rows as Record<string, unknown>[])[0]).toMatchObject({ status: 'not_sent', sendFailed: true });
  });

  it('a row swapped for another link\'s token, or sealed for another key, is never mailed ("non envoyé")', async () => {
    const a = await company();
    const b = await company();
    // b's row now carries a's token sealed: it opens, but does not hash to b's link
    const aSealed = String((await outboxOf(a.cid))[0]!.sealed_token);
    await sql(`UPDATE auth.activation_outbox o SET sealed_token = $2 FROM auth.activation_links l WHERE l.id = o.link_id AND l.company_id = $1`, [b.cid, aSealed]);
    const wrongKey = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const c = await company();
    await sql(`UPDATE auth.activation_outbox o SET sealed_token = $2 FROM auth.activation_links l WHERE l.id = o.link_id AND l.company_id = $1`, [c.cid, sealToken(wrongKey.publicKey, 'B'.repeat(43))]);
    const before = mailer.sent.length;
    const r = await deliver();
    expect(r.failed).toBeGreaterThanOrEqual(2);
    expect(mailer.sent.slice(before).map((m) => m.to)).toEqual(expect.not.arrayContaining([b.req.email, c.req.email]));
    expect(await dbText('SELECT send_error AS x FROM auth.activation_links WHERE company_id = $1', [b.cid])).toBe('seal_mismatch');
    expect(await dbText('SELECT send_error AS x FROM auth.activation_links WHERE company_id = $1', [c.cid])).toBe('seal_failed');
    // a sender holding the WRONG private key cannot open anything either: nothing leaves
    const d = await company();
    const n = mailer.sent.length;
    await deliver(mailer, wrongKey.privateKey);
    expect(mailer.sent.length).toBe(n);
    expect(await dbText('SELECT send_error AS x FROM auth.activation_links WHERE company_id = $1', [d.cid])).toBe('seal_failed');
  });

  it('a used link is not mailed (the person activated before the mail left); an activated seat gets no "expired" mail', async () => {
    const { req, cid } = await company();
    expect((await new Browser().post('/v1/web/activate/peek', { token: tokenOfOutbox(await outboxOf(cid)) })).status).toBe(200);
    const tok = tokenOfOutbox(await outboxOf(cid));
    expect((await new Browser().post('/v1/web/activate', { token: tok, phone: req.phone })).status).toBe(200);
    expect(await deliver()).toMatchObject({ sent: 0 });
    expect(mailsTo(req.email)).toHaveLength(0);
    expect((await outboxOf(cid))[0]).toMatchObject({ outcome: 'skipped', sealed_token: null });
  });

  it('the sender is walled: app_auth reaches the outbox only through the two functions; nobody else can read it; no mailer = nothing claimed', async () => {
    for (const who of ['app_user', 'app_auth', 'app_staff']) {
      const r = (await sql<{ s: boolean; i: boolean; u: boolean }>(
        `SELECT has_table_privilege($1, 'auth.activation_outbox', 'SELECT') AS s, has_table_privilege($1, 'auth.activation_outbox', 'INSERT') AS i, has_table_privilege($1, 'auth.activation_outbox', 'UPDATE') AS u`,
        [who],
      ))[0]!;
      expect(r, who).toEqual({ s: false, i: false, u: false });
    }
    const fns = await sql<{ n: string; auth: boolean; staff: boolean }>(
      `SELECT p.proname AS n, has_function_privilege('app_auth', p.oid, 'EXECUTE') AS auth, has_function_privilege('app_staff', p.oid, 'EXECUTE') AS staff
         FROM pg_proc p WHERE p.proname IN ('activation_outbox_claim', 'activation_outbox_done')`,
    );
    expect(fns.map((f) => [f.n, f.auth, f.staff]).sort()).toEqual([['activation_outbox_claim', true, false], ['activation_outbox_done', true, false]]);
    const { cid } = await company();
    expect(await deliver(recordingActivationMailer(false))).toEqual({ sent: 0, failed: 0, retried: 0 });
    expect((await outboxOf(cid))[0]).toMatchObject({ claimed_at: null, done_at: null });
  });
});

/** The token of the (single, still sealed) outbox row, opened with the private key: tests only. */
function tokenOfOutbox(rows: Record<string, unknown>[]): string {
  return openToken(keys.privateKey, String(rows[0]!.sealed_token))!;
}
