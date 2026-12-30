// 1635, the whole way: a phone's contacts and a Google account come in, one person sorts them, only what is kept reaches the
// company. Who sees what, what is never created twice, what happens when Google or the person changes their mind.
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { ALL_OPS, requiredPlanForOp } from '@erp/contract';
import { ROLES } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { loadConfig } from '../src/config.js';
import { fakeGoogleClient, GoogleError, isAutomatic, pageOf, realGoogleClient, SCOPE_CONTACTS, SCOPE_OTHER, type GoogleClient, type GoogleFetch, type GoogleRow, type GoogleSource } from '../src/contacts/google.js';
import { ownerOf, seal, unseal } from '../src/contacts/seal.js';
import { makeContactRound } from '../src/contacts/worker.js';
import type { DbPool } from '../src/db.js';
import { parseMasterKey } from '../src/files/crypto.js';
import { buildServer } from '../src/server.js';
import { bearer, fakeSessions, poolFor, testConfig } from './helpers.js';

const master = parseMasterKey(randomBytes(32).toString('base64'), 't1')!;
const ORIGIN = 'http://localhost:4173';
const row = (name: string, phone = '', o: Partial<GoogleRow> = {}) => ({ name, company: '', phones: phone ? [phone] : [], emails: [], city: '', ...o });

/** A browser's cookie has 43 characters; the same person as the short name. */
const cookieOf = (name: string) => name.padEnd(43, '_');
const both = <T>(people: Record<string, T>) => Object.fromEntries(Object.entries(people).flatMap(([k, v]) => [[k, v], [cookieOf(k), v]]));

describe('small rules', () => {
  it('hides the addresses of machines, never a person', () => {
    for (const e of ['no-reply@x.ma', 'noreply@x.ma', 'do_not_reply@x.ma', 'mailer-daemon@x.ma', 'newsletter@x.ma', 'notifications+abc@x.com', 'shop-noreply@x.com', 'a1b2@reply.github.com', 'x@bounces.mail.com']) expect(isAutomatic(e), e).toBe(true);
    for (const e of ['bouncer.karim@x.ma', 'alertis@x.ma', 'nora.reply@x.ma', 'contact@x.ma', 'info@bounceland.ma', 'automobile@x.ma']) expect(isAutomatic(e), e).toBe(false);
  });

  it('a sealed key opens only for its own person, company, use and server', () => {
    const s = seal(master, 'google-refresh', ownerOf('c1', 'u1'), 'secret');
    expect(s).not.toContain('secret');
    expect(unseal(master, 'google-refresh', ownerOf('c1', 'u1'), s)).toBe('secret');
    expect(() => unseal(master, 'google-refresh', ownerOf('c1', 'u2'), s)).toThrow('seal_broken');
    expect(() => unseal(master, 'google-verifier', ownerOf('c1', 'u1'), s)).toThrow('seal_broken');
    expect(() => unseal(parseMasterKey(randomBytes(32).toString('base64'), 't1')!, 'google-refresh', ownerOf('c1', 'u1'), s)).toThrow('seal_broken');
    expect(() => unseal(master, 'google-refresh', ownerOf('c1', 'u1'), `${s.slice(0, -6)}AAAAAA`)).toThrow('seal_broken');
  });

  it('reads an answer of Google: names, numbers, deletions; drops what cannot be called or written to', () => {
    const p = pageOf({
      connections: [
        { resourceName: 'people/1', names: [{ displayName: 'Karim' }], phoneNumbers: [{ value: '06 61 00 00 01', canonicalForm: '+212661000001' }], organizations: [{ name: 'Atlas' }], addresses: [{ city: 'Rabat' }] },
        { resourceName: 'people/2', metadata: { deleted: true } },
        { resourceName: 'people/3', names: [{ displayName: 'Rien' }] },
        { resourceName: 'people/4', emailAddresses: [{ value: 'no-reply@bank.ma' }] },
        null, 'junk', { names: 'x' },
      ],
      nextSyncToken: 's1',
    }, true);
    expect(p).toEqual({ rows: [{ key: 'people/1', name: 'Karim', company: 'Atlas', phones: ['+212661000001'], emails: [], city: 'Rabat' }], deleted: ['people/2', 'people/3', 'people/4'], next: null, sync: 's1' });
  });

  it('an odd contact (hidden characters, half an emoji) is cleaned, never a reason to stop', () => {
    const p = pageOf({ connections: [{ resourceName: 'people/1', names: [{ displayName: 'Ka\u0000rim \ud83d' }], phoneNumbers: [{ value: '0661\u0000000001' }] }] }, true);
    expect(p.rows[0]).toMatchObject({ name: 'Ka rim', phones: ['0661 000001'] });
  });

  it('the settings: off by default, fake never in production, on only with both keys', () => {
    const env = { DATABASE_URL: 'x', PIN_PEPPER: 'p'.repeat(32), FILES_MASTER_KEY: randomBytes(32).toString('base64'), WEB_ORIGINS: 'https://app.example', PORTAL_DATABASE_URL: 'y' };
    expect(loadConfig(env).googleContacts).toBeNull();
    expect(() => loadConfig({ ...env, GOOGLE_CONTACTS: 'fake', NODE_ENV: 'production' })).toThrow('GOOGLE_CONTACTS');
    expect(() => loadConfig({ ...env, GOOGLE_CONTACTS: 'on' })).toThrow('GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET');
    expect(() => loadConfig({ ...env, GOOGLE_CONTACTS: 'on', WEB_ORIGINS: '', GOOGLE_CLIENT_ID: '1-a.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 's'.repeat(24) })).toThrow('WEB_ORIGINS');
    expect(loadConfig({ ...env, GOOGLE_CONTACTS: 'on', GOOGLE_CLIENT_ID: '1-a.apps.googleusercontent.com', GOOGLE_CLIENT_SECRET: 's'.repeat(24) }).googleContacts).toEqual({ clientId: '1-a.apps.googleusercontent.com', clientSecret: 's'.repeat(24) });
  });

  it('every op of the family is a Pro one', () => {
    const mine = ALL_OPS.filter((o) => o.name.startsWith('contact_sources.'));
    expect(mine).toHaveLength(6);
    for (const o of mine) expect(requiredPlanForOp(o.name, {})).toBe('pro');
  });
});

describe('what is said to Google', () => {
  const calls: { url: string; body: URLSearchParams; headers: Record<string, string> }[] = [];
  let answer: { status: number; body: unknown } = { status: 200, body: {} };
  const send: GoogleFetch = async (url, init) => {
    calls.push({ url, body: new URLSearchParams(init.body ?? ''), headers: init.headers });
    if (answer.status === 0) throw new TypeError('fetch failed: secret detail');
    return { status: answer.status, json: async () => answer.body };
  };
  const g = realGoogleClient({ clientId: 'cid', clientSecret: 'csecret', fetch: send });
  const idToken = (o: object) => `h.${Buffer.from(JSON.stringify(o)).toString('base64url')}.s`;
  beforeEach(() => void calls.splice(0));

  it('asks for the contacts only, read only, never for the e-mails', () => {
    const u = new URL(g.authUrl({ state: 'st', verifier: 'v'.repeat(43), redirectUri: `${ORIGIN}/google/retour` }));
    expect(u.origin + u.pathname).toBe('https://accounts.google.com/o/oauth2/v2/auth');
    expect(u.searchParams.get('scope')!.split(' ').sort()).toEqual(['email', SCOPE_OTHER, SCOPE_CONTACTS, 'openid'].sort());
    expect(u.searchParams.get('scope')).not.toMatch(/mail\.google|gmail/);
    expect(u.toString()).not.toContain('v'.repeat(43));
    expect(u.searchParams.get('code_challenge_method')).toBe('S256');
    expect(u.toString()).not.toContain('csecret');
  });

  it('exchange: the key, the address and the rights really given; anything incomplete is refused', async () => {
    const o = { code: 'c', verifier: 'v', redirectUri: 'r' };
    answer = { status: 200, body: { refresh_token: 'rt', scope: `openid ${SCOPE_OTHER}`, id_token: idToken({ email: 'Patron@Example.com' }) } };
    expect(await g.exchange(o)).toEqual({ refreshToken: 'rt', email: 'patron@example.com', hasContacts: false, hasOther: true });
    expect(calls[0]!.body.get('code_verifier')).toBe('v');
    answer = { status: 200, body: { scope: SCOPE_OTHER, id_token: idToken({ email: 'a@b.c' }) } };
    await expect(g.exchange(o)).rejects.toMatchObject({ code: 'failed' });
    answer = { status: 200, body: { refresh_token: 'rt', scope: SCOPE_OTHER, id_token: 'x' } };
    await expect(g.exchange(o)).rejects.toMatchObject({ code: 'failed' });
    answer = { status: 400, body: { error: 'invalid_grant' } };
    await expect(g.exchange(o)).rejects.toMatchObject({ code: 'failed' });
  });

  it('tells a dead key from a busy Google, and never repeats what Google said', async () => {
    const page = () => g.page({ access: 'a', source: 'google', page: null, sync: 's' });
    answer = { status: 400, body: { error: 'invalid_grant' } };
    await expect(g.access('rt')).rejects.toMatchObject({ code: 'broken' });
    answer = { status: 503, body: {} };
    await expect(g.access('rt')).rejects.toMatchObject({ code: 'busy' });
    answer = { status: 0, body: {} };
    await expect(g.access('rt')).rejects.toThrow(/^google_busy$/);
    answer = { status: 400, body: { error: { details: [{ reason: 'EXPIRED_SYNC_TOKEN' }] } } };
    await expect(page()).rejects.toMatchObject({ code: 'expired' });
    answer = { status: 401, body: {} };
    await expect(page()).rejects.toMatchObject({ code: 'broken' });
    answer = { status: 403, body: { error: { details: [{ reason: 'SERVICE_DISABLED' }] } } };
    await expect(page()).rejects.toMatchObject({ code: 'failed' });
    answer = { status: 429, body: {} };
    await expect(page()).rejects.toMatchObject({ code: 'busy' });
    const u = new URL(calls.at(-1)!.url);
    expect(u.origin + u.pathname).toBe('https://people.googleapis.com/v1/people/me/connections');
    expect(u.searchParams.get('syncToken')).toBe('s');
    expect(calls.at(-1)!.headers.authorization).toBe('Bearer a');
  });
});

describe('from the phone and from Google to the CRM', () => {
  let t: TestDb;
  let A: SeededCompany;
  let B: SeededCompany;
  let pool: DbPool;
  let app: ReturnType<typeof buildServer>;
  let logs: string[] = [];
  // a Google we can change between two looks
  let world: Record<GoogleSource, GoogleRow[]>;
  let gone: string[] = [];
  let sync: Record<string, string | null>[] = [];
  let revoked: string[] = [];
  let trouble: GoogleError | null = null;
  let onPage: (() => Promise<void>) | null = null;
  let grant = { refreshToken: 'rt-1', email: 'patron@example.com', hasContacts: true, hasOther: true };
  const google: GoogleClient = {
    ...fakeGoogleClient(),
    exchange: async ({ code }) => { if (code !== 'fake-code') throw new GoogleError('failed'); return grant; },
    access: async () => { if (trouble) throw trouble; return 'at'; },
    page: async ({ source, sync: s }) => {
      sync.push({ source, s });
      if (s === 'old') throw new GoogleError('expired');
      await onPage?.();
      return { rows: world[source], deleted: s ? gone : [], next: null, sync: `${source}-next` };
    },
    revoke: async (k) => void revoked.push(k),
  };
  let round: ReturnType<typeof makeContactRound>;

  const admin = <R = Record<string, unknown>>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<R>(sql, params));
  const op = async <T = Record<string, unknown>>(name: string, token: string, payload: object = {}) => {
    const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
    const j = res.json() as { data: T; code?: string };
    return { status: res.statusCode, data: j.data, code: j.code };
  };
  const route = async (path: string, token: string, payload: object = {}, headers: Record<string, string> = {}) => {
    const res = await app.inject({ method: 'POST', url: `/v1/contact-sources/google/${path}`, headers: { cookie: `mo_sess=${cookieOf(token)}`, 'x-mosaid-web': '1', origin: ORIGIN, ...headers }, payload });
    return { status: res.statusCode, body: res.json() as Record<string, string> };
  };
  type L = { counts: { new: number; known: number; ignored: number }; total: number; rows: { id: string; name: string; phone: string; email: string; companyName: string; source: string; known: { kind: string; name: string } | null }[] };
  const list = async (token: string, view = 'new', o: object = {}) => (await op<L>('contact_sources.list', token, { view, ...o })).data;
  const load = (token: string, rows: object[]) => op<Record<string, number>>('contact_sources.import', token, { rows });
  const sort = async (token: string, as: string, ids: string[]) => op<{ id: string; result: string }[]>('contact_sources.sort', token, { ids, as });
  const results = async (token: string, as: string, ids: string[]) => (await sort(token, as, ids)).data.map((r) => r.result).sort();
  const id = async (token: string, name: string, view = 'new') => (await list(token, view, { limit: 100 })).rows.find((r) => r.name === name)!.id;
  const connect = async (token = 'owner') => {
    const { body } = await route('start', token);
    const u = new URL(body.redirectTo!);
    return route('finish', token, { code: u.searchParams.get('code'), state: u.searchParams.get('state') });
  };
  const due = () => admin('UPDATE contact_connections SET next_at = now()');

  beforeAll(async () => {
    t = await createTestDb();
    A = await seedCompany(t, 'Alpha');
    B = await seedCompany(t, 'Beta');
    await admin(`UPDATE companies SET plan_tier = 'marches'`);
    pool = poolFor(t, 4);
    app = buildServer({
      db: pool,
      googleContacts: google,
      config: testConfig({ filesMasterKey: master, webOrigins: [ORIGIN], cookieSecure: false }),
      logStream: { write: (s: string) => { logs.push(s); return true; } } as never,
      sessions: fakeSessions(both({
        ...Object.fromEntries(ROLES.map((r) => [r, { userId: A.userIds[r], companyId: A.companyId, deviceId: A.deviceId }])),
        bOwner: { userId: B.userIds.owner, companyId: B.companyId, deviceId: B.deviceId },
      })),
    });
    await app.ready();
    round = makeContactRound({ pool, side: { google, masterKey: master }, log: { warn: (o, m) => void logs.push(JSON.stringify([m, o])) } });
  });
  afterAll(async () => {
    await app.close();
    await pool.end();
    await t.db.close();
  });
  beforeEach(async () => {
    for (const table of ['found_contacts', 'contact_connections', 'contact_connect_states']) await admin(`DELETE FROM ${table}`);
    await admin(`UPDATE companies SET plan_tier = 'marches'`);
    world = { google: [{ key: 'people/1', ...row('Karim Alami', '+212 661-000001', { company: 'Atlas', emails: ['karim@atlas.example'], city: 'Rabat' }) }, { key: 'people/2', ...row('Maman', '0661000002') }], google_other: [{ key: 'other/1', ...row('', '', { emails: ['achats@hotel.example', 'patron@example.com'] }) }] };
    gone = [];
    sync = [];
    revoked = [];
    trouble = null;
    onPage = null;
    grant = { refreshToken: 'rt-1', email: 'patron@example.com', hasContacts: true, hasOther: true };
    logs = [];
  });

  it('only a person with the right on the CRM; a phone session, an assistant and a shop account never', async () => {
    for (const r of ['owner', 'ventes'] as const) expect((await op('contact_sources.status', r)).data).toEqual({ googleAvailable: true, google: null });
    for (const [name, body] of [['status', {}], ['list', { view: 'new' }], ['import', { rows: [row('X', '0661000009')] }], ['refresh', {}]] as const) expect((await op(`contact_sources.${name}`, 'worker', body)).status, name).toBe(403);
    expect((await route('start', 'worker')).status).toBe(403);
    expect((await app.inject({ method: 'POST', url: '/v1/contact-sources/google/start', headers: bearer('owner'), payload: {} })).statusCode).toBe(401);
    // no site header: another site's form
    expect((await app.inject({ method: 'POST', url: '/v1/contact-sources/google/start', headers: { cookie: `mo_sess=${cookieOf('owner')}`, origin: 'https://evil.example' }, payload: {} })).statusCode).toBe(403);
    await expect(t.asUser({ userId: A.userIds.owner, companyId: A.companyId, deviceId: A.deviceId } as never, async (q) => {
      await q(`SELECT set_config('app.ai_channel', '1', true)`);
      return q('SELECT app.contact_sources_status()');
    })).rejects.toThrow('forbidden_role');
  });

  it('a phone: cleans, joins doubles, drops what has no number and no address', async () => {
    const r = await load('owner', [
      row('  Karim\nAlami ', '06 61 00 00 01'), row('Karim bureau', '+212661000001'), row('Vide'), row('Trop court', '123'), row('', '0661000003'),
      row('Mail', '', { emails: ['PAS UN MAIL', 'Mail@Example.com'] }), row('سلمى', '٠٦'), row('سعاد', '٠٦٦١٠٠٠٠٠٥'), row('x'.repeat(300), '0661000004', { company: 'y'.repeat(300) }),
    ]);
    expect(r).toMatchObject({ status: 200, data: { added: 5, same: 1, empty: 3, full: 0 } });
    const l = await list('owner');
    expect(l.counts).toEqual({ new: 5, known: 0, ignored: 0 });
    expect(l.rows.find((x) => x.phone === '0661000005')!.name).toBe('سعاد');
    expect(l.rows.find((x) => x.phone === '06 61 00 00 01')!.name).toBe('Karim Alami');
    expect(l.rows.find((x) => x.phone === '0661000003')!.name).toBe('0661000003');
    expect(l.rows.find((x) => x.email === 'mail@example.com')).toMatchObject({ name: 'Mail', source: 'phone' });
    expect(l.rows.find((x) => x.phone === '0661000004')!.name).toHaveLength(120);
    // the same file again
    expect((await load('owner', [row('Karim Alami', '0661000001')])).data).toMatchObject({ added: 0, same: 1 });
    expect((await op('contact_sources.import', 'owner', { rows: [] })).status).toBe(400);
  });

  it('nobody else sees the list: not a colleague, not the owner, not another company', async () => {
    await load('ventes', [row('Maman', '0661000002')]);
    const v = await id('ventes', 'Maman');
    expect((await list('ventes')).total).toBe(1);
    for (const who of ['owner', 'bOwner']) {
      expect((await list(who)).counts).toEqual({ new: 0, known: 0, ignored: 0 });
      expect(await results(who, 'ignore', [v])).toEqual(['gone']);
      expect(await results(who, 'client', [v])).toEqual(['gone']);
      expect((await op('contact_sources.edit', who, { id: v, name: 'X', companyName: '', phone: '', email: '', city: '' })).status).toBe(404);
    }
    expect((await list('ventes')).total).toBe(1);
    await expect(t.asUser({ userId: A.userIds.owner, companyId: A.companyId, deviceId: A.deviceId } as never, (q) => q('SELECT * FROM found_contacts'))).rejects.toThrow(/permission denied/);
  });

  it('client: created with the usual rules, details leave the list, never proposed again', async () => {
    await load('owner', [row('Nadia Client', '0661010001', { company: 'Nadia SARL', emails: ['nadia@x.example'], city: 'Fès' })]);
    const c = await id('owner', 'Nadia Client');
    expect((await sort('owner', 'client', [c])).data).toEqual([{ id: c, result: 'done' }]);
    const [k] = await admin(`SELECT name, legal_name, phone, email, city, is_company, email_optout_at FROM customers WHERE phone_key = '661010001'`);
    expect(k).toEqual({ name: 'Nadia SARL (Nadia Client)', legal_name: 'Nadia SARL', phone: '0661010001', email: 'nadia@x.example', city: 'Fès', is_company: true, email_optout_at: null });
    const [f] = await admin(`SELECT status, name, phone, email, phone_keys, emails, customer_id IS NOT NULL AS linked, cardinality(keys)::int AS keys FROM found_contacts`);
    expect(f).toEqual({ status: 'client', name: null, phone: '', email: '', phone_keys: [], emails: [], linked: true, keys: 2 });
    expect((await list('owner')).counts).toEqual({ new: 0, known: 0, ignored: 0 });
    // double tap, and the same phone book again
    expect(await results('owner', 'client', [c])).toEqual(['gone']);
    expect((await load('owner', [row('Nadia', '+212661010001')])).data).toMatchObject({ added: 0, same: 1 });
    expect(await admin(`SELECT 1 FROM customers WHERE phone_key = '661010001'`)).toHaveLength(1);
  });

  it('client needs the right on clients too; a prospect does not', async () => {
    await admin(`DELETE FROM role_permissions rp USING memberships m WHERE m.company_id = $1 AND m.user_id = $2 AND rp.role_id = m.role_id AND rp.permission_code = 'partners.edit'`, [A.companyId, A.userIds.ventes]);
    await load('ventes', [row('Omar', '0661010002')]);
    const o = await id('ventes', 'Omar');
    expect((await sort('ventes', 'client', [o])).code).toBe('forbidden_role');
    expect(await results('ventes', 'prospect', [o])).toEqual(['done']);
    expect(await admin(`SELECT name, contact_name, phone, source, state FROM opportunities WHERE phone = '0661010002'`)).toEqual([{ name: 'Omar', contact_name: 'Omar', phone: '0661010002', source: 'other', state: 'open' }]);
  });

  it('already there: shown apart, linked and not created twice; only if the person may see it', async () => {
    await load('owner', [row('Hicham', '0661010003'), row('Leila', '0661010004')]);
    expect(await results('owner', 'client', [await id('owner', 'Hicham')])).toEqual(['done']);
    expect(await results('owner', 'prospect', [await id('owner', 'Leila')])).toEqual(['done']);
    await admin('DELETE FROM found_contacts');
    await load('owner', [row('Hicham perso', '+212 6 61 01 00 03'), row('Leila perso', '0661010004'), row('Neuf', '0661010005')]);
    expect((await list('owner')).rows.map((r) => r.name)).toEqual(['Neuf']);
    const known = await list('owner', 'known');
    expect(known.rows.map((r) => [r.name, r.known!.kind, r.known!.name])).toEqual([['Hicham perso', 'customer', 'Hicham'], ['Leila perso', 'opportunity', 'Leila']]);
    expect(await results('owner', 'client', [known.rows[0]!.id])).toEqual(['known']);
    expect(await results('owner', 'prospect', [known.rows[1]!.id])).toEqual(['known']);
    expect(await admin(`SELECT 1 FROM customers WHERE phone_key = '661010003'`)).toHaveLength(1);
    expect(await admin(`SELECT 1 FROM opportunities WHERE phone = '0661010004'`)).toHaveLength(1);
    // a seller sees only their own prospects: the owner's Leila is not told
    await load('ventes', [row('Leila', '0661010004')]);
    expect((await list('ventes')).counts).toMatchObject({ new: 1, known: 0 });
    // another company learns nothing
    await load('bOwner', [row('Hicham', '0661010003')]);
    expect((await list('bOwner')).counts).toMatchObject({ new: 1, known: 0 });
  });

  it('a hundred at once: one refusal never loses the others, a same name is said, correcting it is enough', async () => {
    await load('owner', [row('Double', '0661020001'), row('Double', '0661020002'), ...Array.from({ length: 98 }, (_, i) => row(`Lot ${i}`, `06620${String(i).padStart(5, '0')}`))]);
    const all = (await list('owner', 'new', { limit: 100 })).rows.map((r) => r.id);
    const r = (await sort('owner', 'client', all)).data;
    expect(r.filter((x) => x.result === 'done')).toHaveLength(99);
    const twin = r.find((x) => x.result === 'same_name')!;
    expect((await op('contact_sources.edit', 'owner', { id: twin.id, name: 'Double Tanger', companyName: '', phone: '0661020099', email: 'd@x.example', city: '' })).status).toBe(200);
    expect(await results('owner', 'client', [twin.id])).toEqual(['done']);
    expect((await op('contact_sources.sort', 'owner', { ids: [...all, twin.id], as: 'ignore' })).status).toBe(400);
  });

  it('correcting: the address is checked, a sorted contact is no longer changed', async () => {
    await load('owner', [row('Zed', '0661030001')]);
    const z = await id('owner', 'Zed');
    const edit = (o: object) => op('contact_sources.edit', 'owner', { id: z, name: 'Zed', companyName: '', phone: '0661030001', email: '', city: '', ...o });
    expect((await edit({ email: 'nope' })).status).toBe(400);
    expect((await edit({ name: '  ' })).status).toBe(400);
    expect((await edit({ phone: '0661030002' })).status).toBe(200);
    // the phone still has the old number: it does not come back
    expect((await load('owner', [row('Zed', '0661030001')])).data).toMatchObject({ added: 0, same: 1 });
    expect((await list('owner')).rows[0]!.phone).toBe('0661030002');
    await sort('owner', 'ignore', [z]);
    expect((await edit({})).code).toBe('stale');
  });

  it('ignored: can come back for 30 days, then only a fingerprint stays', async () => {
    await load('owner', [row('Tante', '0661040001'), row('Oncle', '0661040002')]);
    await sort('owner', 'ignore', [await id('owner', 'Tante'), await id('owner', 'Oncle')]);
    expect((await list('owner', 'ignored')).total).toBe(2);
    expect(await results('owner', 'restore', [await id('owner', 'Tante', 'ignored')])).toEqual(['done']);
    expect((await list('owner')).rows.map((r) => r.name)).toEqual(['Tante']);
    await admin(`UPDATE found_contacts SET decided_at = now() - interval '31 days' WHERE status = 'ignored'`);
    await makeContactRound({ pool, side: { google, masterKey: master } })();
    expect((await list('owner', 'ignored')).total).toBe(0);
    expect(JSON.stringify(await admin(`SELECT * FROM found_contacts WHERE status = 'ignored'`))).not.toMatch(/Oncle|661040002/);
    expect((await load('owner', [row('Oncle', '0661040002')])).data).toMatchObject({ added: 0, same: 1 });
  });

  it('search: by name without accents, by company, by number as it is typed', async () => {
    await load('owner', [row('Éloïse', '+212 661-050001', { company: 'Zellige & Co' }), row('Autre', '0661050002')]);
    for (const s of ['eloise', 'zellige', '06 61 05 00 01', '050001']) expect((await list('owner', 'new', { search: s })).rows.map((r) => r.name), s).toEqual(['Éloïse']);
    expect((await list('owner', 'new', { search: '%' })).total).toBe(0);
  });

  it('Google, the whole trip: leave, come back once, read, sort; nothing personal or secret in the logs', async () => {
    const { status, body } = await route('start', 'owner');
    expect(status).toBe(200);
    const u = new URL(body.redirectTo!);
    expect(u.origin + u.pathname).toBe(`${ORIGIN}/google/retour`);
    const back = { code: 'fake-code', state: u.searchParams.get('state')! };
    // a link sent to somebody else does not connect their account to mine, nor mine to theirs
    expect((await route('finish', 'ventes', back)).body.code).toBe('stale');
    expect((await route('finish', 'bOwner', back)).body.code).toBe('stale');
    expect((await route('finish', 'owner', { ...back, state: 'A'.repeat(43) })).body.code).toBe('stale');
    expect((await route('finish', 'owner', back)).status).toBe(200);
    expect((await route('finish', 'owner', back)).body.code).toBe('stale');
    expect((await op<{ google: object }>('contact_sources.status', 'owner')).data.google).toMatchObject({ email: 'patron@example.com', broken: false, syncing: true, lastSyncAt: null });
    expect(await round()).toEqual({ read: 1, added: 3, failed: 0 });
    // my own address is not a contact of mine; a contact without a name shows its address
    expect((await list('owner')).rows.map((r) => [r.name, r.source])).toEqual([['achats@hotel.example', 'google'], ['Karim Alami', 'google'], ['Maman', 'google']]);
    expect((await op<{ google: { lastSyncAt: string } }>('contact_sources.status', 'owner')).data.google).toMatchObject({ syncing: false, lastSyncAt: expect.any(String) });
    const stored = JSON.stringify(await admin('SELECT * FROM contact_connections'));
    expect(stored).not.toContain('rt-1');
    expect(logs.join('\n')).not.toMatch(/rt-1|fake-code|patron@|Karim|karim|0661|661-/);
    // nothing due: nothing read
    expect(await round()).toEqual({ read: 0, added: 0, failed: 0 });
  });

  it('an old trip (over 10 minutes) and a refused code connect nothing', async () => {
    const u = new URL((await route('start', 'owner')).body.redirectTo!);
    await admin(`UPDATE contact_connect_states SET expires_at = now() - interval '1 second'`);
    expect((await route('finish', 'owner', { code: 'fake-code', state: u.searchParams.get('state') })).body.code).toBe('stale');
    const v = new URL((await route('start', 'owner')).body.redirectTo!);
    expect(await route('finish', 'owner', { code: 'wrong', state: v.searchParams.get('state') })).toMatchObject({ status: 502, body: { code: 'google_failed' } });
    grant = { ...grant, hasContacts: false, hasOther: false };
    expect(await connect()).toMatchObject({ status: 409, body: { code: 'google_rights_missing' } });
    expect(await admin('SELECT 1 FROM contact_connections')).toHaveLength(0);
  });

  it('later looks bring the changes only; a contact removed at Google leaves the list, a corrected or sorted one stays', async () => {
    await connect();
    await round();
    const karim = await id('owner', 'Karim Alami');
    await op('contact_sources.edit', 'owner', { id: karim, name: 'Karim corrigé', companyName: 'Atlas', phone: '0661000001', email: '', city: '' });
    world.google = [{ key: 'people/1', ...row('Karim Google', '0661000001') }, { key: 'people/9', ...row('Nouveau', '0661000099') }];
    world.google_other = [];
    gone = ['people/2'];
    sync = [];
    await due();
    expect(await round()).toMatchObject({ read: 1, added: 1 });
    expect(sync).toEqual([{ source: 'google', s: 'google-next' }, { source: 'google_other', s: 'google_other-next' }]);
    expect((await list('owner')).rows.map((r) => r.name)).toEqual(['achats@hotel.example', 'Karim corrigé', 'Nouveau']);
    // Google forgot where we were: a full read, and what is no longer there leaves
    await admin(`UPDATE contact_connections SET contacts_sync = 'old', other_sync = 'old', next_at = now()`);
    await admin(`UPDATE found_contact_origins SET seen_at = now() - interval '1 hour'`);
    world.google = [{ key: 'people/9', ...row('Nouveau', '0661000099') }];
    await round();
    expect((await list('owner')).rows.map((r) => r.name)).toEqual(['Nouveau']);
  });

  it('the key ends: said on the screen, nothing lost, connecting again repairs', async () => {
    await connect();
    await round();
    trouble = new GoogleError('busy');
    await due();
    expect(await round()).toMatchObject({ failed: 1 });
    expect((await op<{ google: object }>('contact_sources.status', 'owner')).data.google).toMatchObject({ broken: false, failing: true, syncing: false });
    trouble = new GoogleError('broken');
    await due();
    await round();
    expect((await op<{ google: object }>('contact_sources.status', 'owner')).data.google).toMatchObject({ broken: true, syncing: false });
    expect(await admin('SELECT token_sealed FROM contact_connections')).toEqual([{ token_sealed: null }]);
    expect((await list('owner')).total).toBe(3);
    trouble = null;
    await connect();
    expect(await round()).toMatchObject({ read: 1, added: 0 });
    expect((await list('owner')).total).toBe(3);
    expect(revoked).toEqual([]);
  });

  it('disconnect: the key goes and is taken back, unsorted Google contacts leave, the phone ones and the clients stay', async () => {
    await load('owner', [row('Du téléphone', '0661060001')]);
    await connect();
    await round();
    await sort('owner', 'ignore', [await id('owner', 'Maman')]);
    expect((await route('disconnect', 'ventes')).status).toBe(200);
    expect(await admin('SELECT 1 FROM contact_connections')).toHaveLength(1);
    expect((await route('disconnect', 'owner')).status).toBe(200);
    expect(revoked).toEqual(['rt-1']);
    expect((await list('owner')).rows.map((r) => r.name)).toEqual(['Du téléphone']);
    expect(JSON.stringify(await admin('SELECT * FROM found_contacts'))).not.toMatch(/Maman|661000002/);
    expect((await op<{ google: null }>('contact_sources.status', 'owner')).data.google).toBeNull();
    // connected again: Maman, ignored, does not come back
    await connect();
    await round();
    expect((await list('owner')).rows.map((r) => r.name)).not.toContain('Maman');
  });

  it('disconnected while we were reading: nothing is written', async () => {
    await connect();
    onPage = async () => { onPage = null; await route('disconnect', 'owner'); };
    await round();
    expect((await list('owner')).total).toBe(0);
    expect(await admin('SELECT 1 FROM contact_connections')).toHaveLength(0);
  });

  it('the same Google account in two companies: leaving one does not cut the other', async () => {
    await connect('owner');
    grant = { ...grant, refreshToken: 'rt-2' };
    await connect('bOwner');
    await route('disconnect', 'owner');
    expect(revoked).toEqual([]);
    expect(await round()).toMatchObject({ read: 1 });
    await route('disconnect', 'bOwner');
    expect(revoked).toEqual(['rt-2']);
  });

  it('another account instead: the first one goes, with its unsorted contacts', async () => {
    await connect();
    await round();
    grant = { refreshToken: 'rt-9', email: 'autre@example.com', hasContacts: true, hasOther: false };
    world.google = [{ key: 'people/5', ...row('Autre compte', '0661070001') }];
    await connect();
    expect(revoked).toEqual(['rt-1']);
    sync = [];
    await round();
    expect(sync).toEqual([{ source: 'google', s: null }]);
    expect((await list('owner')).rows.map((r) => r.name)).toEqual(['Autre compte']);
  });

  it('a person who leaves the company, or loses the right: nothing more is read; the list and the key of who left go', async () => {
    await connect('ventes');
    await round();
    await admin(`UPDATE role_permissions rp SET permission_code = 'crm.view_all' FROM memberships m WHERE m.company_id = $1 AND m.user_id = $2 AND rp.role_id = m.role_id AND rp.permission_code = 'crm.manage'`, [A.companyId, A.userIds.ventes]);
    await due();
    expect(await round()).toMatchObject({ read: 0, failed: 1 });
    await admin(`UPDATE role_permissions rp SET permission_code = 'crm.manage' FROM memberships m WHERE m.company_id = $1 AND m.user_id = $2 AND rp.role_id = m.role_id AND rp.permission_code = 'crm.view_all'`, [A.companyId, A.userIds.ventes]);
    await admin(`UPDATE memberships SET active = false WHERE company_id = $1 AND user_id = $2`, [A.companyId, A.userIds.ventes]);
    await due();
    expect(await makeContactRound({ pool, side: { google, masterKey: master } })()).toEqual({ read: 0, added: 0, failed: 0 });
    expect(revoked).toEqual(['rt-1']);
    expect(await admin('SELECT 1 FROM found_contacts')).toHaveLength(0);
    expect(await admin('SELECT 1 FROM contact_connections')).toHaveLength(0);
    await admin(`UPDATE memberships SET active = true WHERE company_id = $1 AND user_id = $2`, [A.companyId, A.userIds.ventes]);
  });

  it('a plan without the CRM: the list can be read, nothing is added or read at Google', async () => {
    await connect();
    await admin(`UPDATE companies SET plan_tier = 'atelier' WHERE id = $1`, [A.companyId]);
    expect(await round()).toEqual({ read: 0, added: 0, failed: 0 });
    expect((await op('contact_sources.list', 'owner', { view: 'new' })).status).toBe(200);
    expect((await load('owner', [row('X', '0661080001')])).code).toBe('plan_module_locked');
    expect((await route('start', 'owner')).body.code).toBe('plan_module_locked');
  });

  it('a contact the phone brought too outlives Google: disconnected, removed there, or absent from a full read', async () => {
    for (const how of ['disconnect', 'removed', 'full'] as const) {
      await admin('DELETE FROM found_contacts');
      await admin('DELETE FROM contact_connections');
      gone = [];
      world.google = [{ key: 'people/1', ...row('Karim', '0661000001') }, { key: 'people/2', ...row('Maman', '0661000002') }];
      world.google_other = [];
      await connect();
      await round();
      await load('owner', [row('Karim', '0661000001')]);
      if (how === 'disconnect') await route('disconnect', 'owner');
      else {
        world.google = [];
        if (how === 'removed') gone = ['people/1', 'people/2'];
        else {
          await admin(`UPDATE contact_connections SET contacts_sync = NULL`);
          await admin(`UPDATE found_contact_origins SET seen_at = now() - interval '1 hour'`);
        }
        await due();
        await round();
      }
      expect((await list('owner')).rows.map((r) => [r.name, r.source]), how).toEqual([['Karim', 'phone']]);
    }
  });

  it('two entries at Google for one person: it leaves only when both are gone', async () => {
    world.google = [{ key: 'people/1', ...row('Karim', '0661000001') }, { key: 'people/2', ...row('Karim pro', '0661000001') }];
    world.google_other = [];
    await connect();
    await round();
    expect((await list('owner')).total).toBe(1);
    // a full read where only the second is left
    await admin(`UPDATE contact_connections SET contacts_sync = NULL`);
    await admin(`UPDATE found_contact_origins SET seen_at = now() - interval '1 hour'`);
    world.google = [world.google[1]!];
    await due();
    await round();
    expect((await list('owner')).total).toBe(1);
    world.google = [];
    gone = ['people/2'];
    await due();
    await round();
    expect((await list('owner')).total).toBe(0);
  });

  it('a change at Google never wipes what the phone gave', async () => {
    world.google = [{ key: 'people/1', ...row('Karim', '', { emails: ['karim@atlas.example'] }) }];
    world.google_other = [];
    await connect();
    await round();
    await load('owner', [row('Karim', '0661000001', { emails: ['karim@atlas.example'] })]);
    world.google = [{ key: 'people/1', ...row('Karim Alami', '', { emails: ['karim@new.example'] }) }];
    await due();
    await round();
    expect((await list('owner')).rows).toMatchObject([{ name: 'Karim Alami', phone: '0661000001', email: 'karim@new.example' }]);
    expect((await load('owner', [row('K', '0661000001')])).data).toMatchObject({ added: 0, same: 1 });
  });

  it('emptied at Google (no number, no address left, or only my own): leaves the list', async () => {
    world.google_other = [];
    await connect();
    await round();
    world.google = [{ key: 'people/1', ...row('Karim Alami', '', { emails: ['patron@example.com'] }) }];
    await due();
    await round();
    expect((await list('owner')).rows.map((r) => r.name)).toEqual(['Maman']);
  });

  it('a full list: said on the screen, and the next look is complete again so nothing is lost', async () => {
    await admin(`INSERT INTO found_contacts (company_id, user_id, source, name, phone, phone_keys, keys)
                 SELECT $1, $2, 'phone', 'N' || i, '07' || lpad(i::text, 8, '0'), ARRAY['7' || lpad(i::text, 8, '0')], ARRAY['h' || i] FROM generate_series(1, 9999) i`, [A.companyId, A.userIds.owner]);
    world.google_other = [];
    await connect();
    expect(await round()).toMatchObject({ read: 1, added: 1 });
    expect((await op<{ google: object }>('contact_sources.status', 'owner')).data.google).toMatchObject({ listFull: true });
    await admin(`DELETE FROM found_contacts WHERE source = 'phone'`);
    sync = [];
    await due();
    expect(await round()).toMatchObject({ read: 1, added: 1 });
    expect(sync[0]).toEqual({ source: 'google', s: null });
    expect((await op<{ google: object }>('contact_sources.status', 'owner')).data.google).toMatchObject({ listFull: false });
    expect((await list('owner')).total).toBe(2);
  });

  it('anyone can disconnect their own account: without the right, on a lower plan, on a read-only account', async () => {
    const lose = `UPDATE role_permissions rp SET permission_code = $3 FROM memberships m WHERE m.company_id = $1 AND m.user_id = $2 AND rp.role_id = m.role_id AND rp.permission_code = $4`;
    await connect('ventes');
    await admin(lose, [A.companyId, A.userIds.ventes, 'crm.view_all', 'crm.manage']);
    expect((await route('disconnect', 'ventes')).status).toBe(200);
    await admin(lose, [A.companyId, A.userIds.ventes, 'crm.manage', 'crm.view_all']);
    await connect('owner');
    await admin(`UPDATE companies SET plan_tier = 'atelier' WHERE id = $1`, [A.companyId]);
    expect((await op<{ google: object }>('contact_sources.status', 'owner')).data.google).toMatchObject({ syncing: false });
    expect((await route('disconnect', 'owner')).status).toBe(200);
    await admin(`UPDATE companies SET plan_tier = 'marches' WHERE id = $1`, [A.companyId]);
    await connect('owner');
    const [was] = await admin<{ s: string; e: string | null }>('SELECT plan_state AS s, trial_ends_on::text AS e FROM companies WHERE id = $1', [A.companyId]);
    await admin(`UPDATE companies SET plan_state = 'trial', trial_ends_on = current_date - 3 WHERE id = $1`, [A.companyId]);
    try {
      expect((await load('owner', [row('X', '0661080001')])).code).toBe('account_read_only');
      expect((await op<{ google: object }>('contact_sources.status', 'owner')).data.google).toMatchObject({ syncing: false });
      expect((await route('disconnect', 'owner')).status).toBe(200);
    } finally {
      await admin(`UPDATE companies SET plan_state = $2, trial_ends_on = $3::date WHERE id = $1`, [A.companyId, was!.s, was!.e]);
    }
    expect(await admin('SELECT 1 FROM contact_connections')).toHaveLength(0);
    expect(revoked).toEqual(['rt-1', 'rt-1', 'rt-1']);
  });

  it('30 days without a single read: the key goes back and the unsorted Google contacts leave', async () => {
    await connect();
    await round();
    await admin(`UPDATE contact_connections SET last_sync_at = now() - interval '29 days', next_at = now() + interval '1 day'`);
    await makeContactRound({ pool, side: { google, masterKey: master } })();
    expect(revoked).toEqual([]);
    await admin(`UPDATE contact_connections SET last_sync_at = now() - interval '31 days'`);
    await makeContactRound({ pool, side: { google, masterKey: master } })();
    expect(revoked).toEqual(['rt-1']);
    expect((await list('owner')).total).toBe(0);
  });

  it('a connection we could not keep is given back to Google, unless the account is still used elsewhere', async () => {
    grant = { ...grant, hasContacts: false, hasOther: false };
    expect((await connect()).body.code).toBe('google_rights_missing');
    expect(revoked).toEqual(['rt-1']);
    revoked = [];
    grant = { ...grant, hasContacts: true };
    await connect('bOwner');
    grant = { ...grant, hasContacts: false };
    expect((await connect()).body.code).toBe('google_rights_missing');
    expect(revoked).toEqual([]);
  });

  it('the server closes in the middle of a read: it does not wait for Google, and the next one starts again', async () => {
    await connect();
    const closing = new AbortController();
    onPage = () => { closing.abort(); return new Promise(() => undefined); };
    const start = Date.now();
    expect(await makeContactRound({ pool, side: { google, masterKey: master } }, closing.signal)()).toEqual({ read: 0, added: 0, failed: 0 });
    expect(Date.now() - start).toBeLessThan(5000);
    expect((await op<{ google: object }>('contact_sources.status', 'owner')).data.google).toMatchObject({ failing: false, syncing: true });
    onPage = null;
    expect(await round()).toMatchObject({ read: 1, added: 3 });
  });

  it('refresh: at most once a minute', async () => {
    await connect();
    await round();
    await op('contact_sources.refresh', 'owner');
    expect(await round()).toMatchObject({ read: 0 });
    await admin(`UPDATE contact_connections SET last_sync_at = now() - interval '2 minutes'`);
    await op('contact_sources.refresh', 'owner');
    expect(await round()).toMatchObject({ read: 1 });
  });

  it('a list that nobody could sort stops at 10 000', async () => {
    await admin(`INSERT INTO found_contacts (company_id, user_id, source, name, phone, phone_keys, keys)
                 SELECT $1, $2, 'phone', 'N' || i, '07' || lpad(i::text, 8, '0'), ARRAY['7' || lpad(i::text, 8, '0')], ARRAY['h' || i] FROM generate_series(1, 9999) i`, [A.companyId, A.userIds.owner]);
    expect((await load('owner', [row('Un', '0661090001'), row('Deux', '0661090002')])).data).toEqual({ added: 1, same: 0, empty: 0, full: 1 });
    const start = Date.now();
    expect((await list('owner', 'new', { search: 'N99' })).total).toBeGreaterThan(100);
    expect(Date.now() - start).toBeLessThan(5000);
  });
});

describe('a server without Google', () => {
  it('says so, and the phone import still works', async () => {
    const t = await createTestDb();
    const co = await seedCompany(t, 'Solo');
    await t.asAdmin((q) => q(`UPDATE companies SET plan_tier = 'pro'`));
    const pool = poolFor(t, 2);
    const app = buildServer({ db: pool, config: testConfig({ filesMasterKey: master, webOrigins: [ORIGIN], cookieSecure: false }), sessions: fakeSessions(both({ owner: { userId: co.userIds.owner, companyId: co.companyId, deviceId: co.deviceId } })) });
    const res = await app.inject({ method: 'POST', url: '/v1/op/contact_sources.status', headers: bearer('owner'), payload: {} });
    expect((res.json() as { data: object }).data).toEqual({ googleAvailable: false, google: null });
    const start = await app.inject({ method: 'POST', url: '/v1/contact-sources/google/start', headers: { cookie: `mo_sess=${cookieOf('owner')}`, 'x-mosaid-web': '1', origin: ORIGIN }, payload: {} });
    expect([start.statusCode, (start.json() as { code: string }).code]).toEqual([503, 'google_unavailable']);
    await app.close();
    await pool.end();
    await t.db.close();
  });

  it('still cleans up: ignored for 31 days, and the list of a person who left; keeps a key it could not take back', async () => {
    const t = await createTestDb();
    const co = await seedCompany(t, 'Solo');
    const pool = poolFor(t, 2);
    const q = <R = Record<string, unknown>>(sql: string, params: unknown[] = []) => t.asAdmin((run) => run<R>(sql, params));
    const add = (user: string, name: string, days: number | null) =>
      q(`INSERT INTO found_contacts (company_id, user_id, source, status, decided_at, name, phone, phone_keys, keys)
         VALUES ($1, $2, 'phone', CASE WHEN $4::int IS NULL THEN 'new' ELSE 'ignored' END, now() - make_interval(days => $4::int), $3, '0661000001', '{661000001}', ARRAY[$3])`, [co.companyId, user, name, days]);
    await add(co.userIds.owner, 'Vieux', 31);
    await add(co.userIds.owner, 'Recent', 29);
    await add(co.userIds.owner, 'A trier', null);
    await add(co.userIds.ventes, 'De parti', null);
    await q(`INSERT INTO contact_connections (company_id, user_id, account_email, token_sealed, has_contacts, has_other) VALUES ($1, $2, 'x@example.com', repeat('s', 30), true, true)`, [co.companyId, co.userIds.ventes]);
    await q('UPDATE memberships SET active = false WHERE company_id = $1 AND user_id = $2', [co.companyId, co.userIds.ventes]);
    expect(await makeContactRound({ pool, side: null })()).toEqual({ read: 0, added: 0, failed: 0 });
    const left = await q('SELECT name, phone, phone_keys FROM found_contacts ORDER BY name NULLS LAST');
    expect(left.map((r) => r.name)).toEqual(['A trier', 'Recent', null]);
    expect(left[2]).toEqual({ name: null, phone: '', phone_keys: [] });
    // Google on again: the key of who left goes, and is taken back
    expect(await q('SELECT 1 FROM contact_connections')).toHaveLength(1);
    await makeContactRound({ pool, side: { google: fakeGoogleClient(), masterKey: master } })();
    expect(await q('SELECT 1 FROM contact_connections')).toHaveLength(0);
    await pool.end();
    await t.db.close();
  });
});
