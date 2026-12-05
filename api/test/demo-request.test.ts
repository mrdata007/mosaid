// POST /v1/public/demo-request (public site form). REVIEW STOP: public endpoint, personal data.
// Database rules (RLS, privileges, 24 h duplicates) are also tested in db/test/demo-requests.test.ts.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { loadConfig } from '../src/config.js';
import { singleConnectionPool } from '../src/db.js';
import { webCookies } from '../src/http.js';
import { DEMO_ROUTE } from '../src/public/demo-request.js';
import { buildServer } from '../src/server.js';
import { testConfig } from './helpers.js';

const SITE = 'https://mosaid.ma';
const LOCAL = 'http://127.0.0.1:4321';
let t: TestDb;
let app: FastifyInstance;

beforeAll(async () => {
  t = await createTestDb();
  app = buildServer({ db: singleConnectionPool(t.db), config: testConfig({ publicSiteOrigins: [SITE, LOCAL], demoIpMaxPerHour: 10_000 }) });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await t.db.close();
});

let n = 0;
/** A valid form with a unique e-mail (tests do not collide on the 24 h duplicate rule). */
function form(over: Record<string, string | undefined> = {}): Record<string, string> {
  n += 1;
  const base: Record<string, string | undefined> = {
    prenom: 'Salma',
    nom: 'Bennani',
    email: `salma.${n}@exemple.ma`,
    taille: '11-50',
    entreprise: 'Exemple Travaux SARL',
    ice: '001234567000089',
    role: 'Gérante',
    source: 'Bouche à oreille',
    site_web: '',
    js: '1',
    ...over,
  };
  return Object.fromEntries(Object.entries(base).filter((e): e is [string, string] => e[1] !== undefined));
}
const enc = (f: Record<string, string>) => new URLSearchParams(f).toString();

function post(f: Record<string, string> | string, headers: Record<string, string> = {}, server = app) {
  return server.inject({
    method: 'POST',
    url: DEMO_ROUTE,
    headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', origin: SITE, ...headers },
    payload: typeof f === 'string' ? f : enc(f),
  });
}
const rows = (email: string) =>
  t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM public.demo_requests WHERE email = $1', [email])).then((r) => r[0]?.n ?? -1);
const total = () => t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM public.demo_requests')).then((r) => r[0]?.n ?? -1);

describe('demo request: Arabic-Indic digits (#360)', () => {
  const stored = (email: string) =>
    t.asAdmin((q) => q<{ ice: string; phone: string | null }>('SELECT * FROM public.demo_requests WHERE email = $1', [email])).then((r) => r[0] as unknown as Record<string, unknown>);

  it('an ICE and a phone typed with Arabic-Indic digits are accepted and stored as Western digits', async () => {
    const f = form({ ice: '٠٠١٢٣٤٥٦٧٠٠٠٠٨٩', telephone: '٠٦ ١٢ ٣٤ ٥٦ ٧٨' });
    const res = await post(f);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, status: 'received' });
    const row = await stored(f.email!);
    expect(row.ice).toBe('001234567000089');
    expect(Object.values(row)).toContain('+212612345678');
  });

  it('Persian digits and spaces between groups are read the same way; 14 digits are still refused', async () => {
    const f = form({ ice: '۰۰۱ ۲۳۴ ۵۶۷ ۰۰۰ ۰۸۹', telephone: '+۲۱۲۶۱۲۳۴۵۶۷۸' });
    expect((await post(f)).statusCode).toBe(200);
    expect((await stored(f.email!)).ice).toBe('001234567000089');
    const bad = await post(form({ ice: '٠٠١٢٣٤٥٦٧٠٠٠٠٨', telephone: '0612345678' }));
    expect(bad.statusCode).toBe(400);
  });
});

describe('demo request: success, duplicates, no echo', () => {
  it('stores the request, answers { ok, status: received } with CORS for the site and no-store', async () => {
    const f = form();
    const res = await post(f);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, status: 'received' });
    expect(res.headers['access-control-allow-origin']).toBe(SITE);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(String(res.headers.vary)).toMatch(/Origin/);
    expect(await rows(f.email!)).toBe(1);
    for (const v of [f.email, f.prenom, f.nom, f.ice, f.entreprise]) expect(res.body).not.toContain(v);
  });

  it('same e-mail (any case) + ICE again -> already_received, still one row', async () => {
    const f = form();
    await post(f);
    const res = await post({ ...f, email: f.email!.toUpperCase(), prenom: 'Autre' });
    expect(res.json()).toEqual({ ok: true, status: 'already_received' });
    expect(await rows(f.email!)).toBe(1);
  });

  it('accepts JSON too, and an ICE typed with spaces', async () => {
    const f = form({ ice: '001 234 567 000 077' });
    delete f.js;
    const res = await app.inject({ method: 'POST', url: DEMO_ROUTE, headers: { origin: SITE, accept: 'application/json' }, payload: f });
    expect(res.json()).toEqual({ ok: true, status: 'received' });
    const r = await t.asAdmin((q) => q<{ ice: string }>('SELECT ice FROM public.demo_requests WHERE email = $1', [f.email]));
    expect(r[0]?.ice).toBe('001234567000077');
  });
});

describe('demo request: validation', () => {
  it.each([
    ['ICE of 14 digits', { ice: '00123456700008' }, ['ice']],
    ['ICE of 16 digits', { ice: '0012345670000890' }, ['ice']],
    ['ICE with letters', { ice: '00123456700008A' }, ['ice']],
    ['bad e-mail', { email: 'salma.exemple.ma' }, ['email']],
    ['empty first name', { prenom: '   ' }, ['prenom']],
    ['first name of 81 characters', { prenom: 'x'.repeat(81) }, ['prenom']],
    ['company name of 1 character', { entreprise: 'X' }, ['entreprise']],
    ['company name of 161 characters', { entreprise: 'x'.repeat(161) }, ['entreprise']],
    ['unknown size', { taille: '1-1000' }, ['taille']],
    ['missing last name and ICE', { nom: undefined, ice: undefined }, ['ice', 'nom']],
    ['role of 121 characters', { role: 'r'.repeat(121) }, ['role']],
  ])('%s -> 400 invalid_input naming the fields, nothing stored', async (_name, over, fields) => {
    const before = await total();
    const res = await post(form(over as Record<string, string | undefined>));
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ code: 'invalid_input', fields });
    expect(await total()).toBe(before);
  });

  it('an unknown field or a field sent twice -> 400, nothing stored', async () => {
    const before = await total();
    expect((await post(form({ admin: 'true' }))).statusCode).toBe(400);
    expect((await post(`${enc(form())}&ice=001234567000089`)).statusCode).toBe(400);
    expect(await total()).toBe(before);
  });

  it('a body over 8 KB -> 413 too_large', async () => {
    const res = await post(form({ source: 'x'.repeat(9000) }));
    expect(res.statusCode).toBe(413);
    expect(res.json()).toEqual({ code: 'too_large' });
  });

  it('optional fields may be empty (stored as NULL)', async () => {
    const f = form({ role: '', source: '' });
    expect((await post(f)).json()).toEqual({ ok: true, status: 'received' });
    const r = await t.asAdmin((q) => q<Record<string, unknown>>('SELECT job_role, heard_from FROM public.demo_requests WHERE email = $1', [f.email]));
    expect(r[0]).toEqual({ job_role: null, heard_from: null });
  });
});

describe('demo request: honeypot', () => {
  it('hidden field filled -> the same success answer, nothing stored', async () => {
    const before = await total();
    const res = await post(form({ site_web: 'http://spam.example' }));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, status: 'received' });
    expect(await total()).toBe(before);
  });
});

describe('demo request: origin and CORS', () => {
  it('no Origin, or another site -> 403 bad_origin, no CORS header, nothing stored', async () => {
    const before = await total();
    const none = await app.inject({ method: 'POST', url: DEMO_ROUTE, headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, payload: enc(form()) });
    expect(none.statusCode).toBe(403);
    expect(none.json()).toEqual({ code: 'bad_origin' });
    const evil = await post(form(), { origin: 'https://evil.example' });
    expect(evil.statusCode).toBe(403);
    expect(evil.headers['access-control-allow-origin']).toBeUndefined();
    const sibling = await post(form(), { origin: 'https://app.mosaid.ma' });
    expect(sibling.statusCode).toBe(403);
    expect(await total()).toBe(before);
  });

  it('the local test origin is allowed when configured', async () => {
    const res = await post(form(), { origin: LOCAL });
    expect(res.statusCode).toBe(200);
    expect(res.headers['access-control-allow-origin']).toBe(LOCAL);
  });

  it('no preflight is answered and other routes still send no CORS header', async () => {
    const pre = await app.inject({ method: 'OPTIONS', url: DEMO_ROUTE, headers: { origin: SITE, 'access-control-request-method': 'POST' } });
    expect(pre.headers['access-control-allow-origin']).toBeUndefined();
    expect(pre.headers['access-control-allow-methods']).toBeUndefined();
    const health = await app.inject({ method: 'GET', url: '/healthz', headers: { origin: SITE } });
    expect(health.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('a browser that also carries the app cookies (same site) is not refused by the web guard', async () => {
    const c = webCookies(true);
    const res = await post(form(), { cookie: `${c.session}=abc; ${c.device}=def` });
    expect(res.statusCode).toBe(200);
  });
});

describe('demo request: without JavaScript (plain form post)', () => {
  const html = { accept: 'text/html,application/xhtml+xml' };
  it('success -> 303 to the thank-you page of the sending site', async () => {
    const f = form({ js: undefined });
    const res = await post(f, html);
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe(`${SITE}/demande-recue.html`);
    const again = await post(f, html);
    expect(again.headers.location).toBe(`${SITE}/demande-recue.html#deja`);
  });

  it('bad fields -> 303 back to the form with the error code and field names only', async () => {
    const res = await post(form({ js: undefined, ice: '123', email: 'nope' }), html);
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe(`${SITE}/demo.html?erreur=invalid_input&champs=email%2Cice#erreur-invalid_input`);
  });

  it('a plain form post with "Origin: null" goes back to OUR site with a message, nothing stored', async () => {
    const before = await total();
    const res = await post(form({ js: undefined }), { ...html, origin: 'null' });
    expect(res.statusCode).toBe(303);
    expect(res.headers.location).toBe(`${SITE}/demo.html?erreur=bad_origin#erreur-bad_origin`);
    expect(await total()).toBe(before);
    const json = await post(form(), { origin: 'null' });
    expect(json.statusCode).toBe(403);
  });

  it('another site never gets a redirect (no open redirect)', async () => {
    const res = await post(form({ js: undefined }), { ...html, origin: 'https://evil.example' });
    expect(res.statusCode).toBe(403);
    expect(res.headers.location).toBeUndefined();
  });
});

describe('demo request: rate limit per IP', () => {
  it('the 4th try in an hour from one IP -> 429 rate_limited (with CORS so the page can read it)', async () => {
    const small = buildServer({ db: singleConnectionPool(t.db), config: testConfig({ publicSiteOrigins: [SITE], demoIpMaxPerHour: 3 }) });
    await small.ready();
    try {
      const codes: number[] = [];
      for (let i = 0; i < 4; i++) codes.push((await post(form(), {}, small)).statusCode);
      expect(codes).toEqual([200, 200, 200, 429]);
      const last = await post(form(), {}, small);
      expect(last.json()).toEqual({ code: 'rate_limited' });
      expect(last.headers['access-control-allow-origin']).toBe(SITE);
      // Bad requests count too (a bot cannot probe for free).
      const other = await post(form({ ice: '1' }), { 'x-forwarded-for': '10.0.0.9' }, small);
      expect(other.statusCode).toBe(429); // trustProxy is off: same socket address
    } finally {
      await small.close();
    }
  });
});

describe('demo request: config', () => {
  const base = { DATABASE_URL: 'postgres://x/y', PIN_PEPPER: 'p'.repeat(40), COOKIE_SECURE: 'false', HOST: '127.0.0.1', WEB_ORIGINS: 'http://127.0.0.1:5173' };
  it('defaults to https://mosaid.ma and 10 per hour', () => {
    const c = loadConfig(base);
    expect(c.publicSiteOrigins).toEqual(['https://mosaid.ma']);
    expect(c.demoIpMaxPerHour).toBe(10);
  });
  it('an http origin is refused in production even on loopback', () => {
    expect(() => loadConfig({ ...base, COOKIE_SECURE: 'true', FILES_MASTER_KEY: undefined, PUBLIC_SITE_ORIGINS: 'http://127.0.0.1:4321' })).toThrow(/PUBLIC_SITE_ORIGINS/);
    expect(loadConfig({ ...base, PUBLIC_SITE_ORIGINS: 'http://127.0.0.1:4321' }).publicSiteOrigins).toEqual(['http://127.0.0.1:4321']);
  });
  it('refuses an origin that is not exactly https (or http on loopback)', () => {
    expect(() => loadConfig({ ...base, PUBLIC_SITE_ORIGINS: 'http://mosaid.ma' })).toThrow(/PUBLIC_SITE_ORIGINS/);
    expect(() => loadConfig({ ...base, PUBLIC_SITE_ORIGINS: 'https://mosaid.ma/' })).toThrow(/PUBLIC_SITE_ORIGINS/);
  });
});

describe('admin command demo-requests (staff only)', () => {
  it('parses --since and --csv, refuses anything else', async () => {
    const { parseDemoListArgs } = await import('../src/cli/demo-requests.js');
    expect(parseDemoListArgs([])).toEqual({ since: null, csv: null });
    expect(parseDemoListArgs(['--since', '2026-11-01', '--csv', 'out.csv'])).toEqual({ since: '2026-11-01', csv: 'out.csv' });
    expect(() => parseDemoListArgs(['--since', '01/11/2026'])).toThrow('invalid_input');
    expect(() => parseDemoListArgs(['--all'])).toThrow('invalid_input');
    expect(() => parseDemoListArgs(['--csv'])).toThrow('invalid_input');
  });

  it('lists the stored requests newest first as the admin login', async () => {
    const { listDemoRequests } = await import('../src/cli/demo-requests.js');
    const f = form({ entreprise: 'Dernière Société' });
    await post(f);
    const list = await listDemoRequests(t.db, null);
    expect(list[0]).toMatchObject({ email: f.email, company_name: 'Dernière Société', ice: '001234567000089' });
    expect(await listDemoRequests(t.db, '2999-01-01')).toEqual([]);
  });

  it('CSV: header, BOM, ";" separator, quotes doubled, formulas neutralised', async () => {
    const { toCsv } = await import('../src/cli/demo-requests.js');
    const csv = toCsv([
      { created_at: new Date('2026-11-19T10:00:00Z'), first_name: '=HYPERLINK("x")', last_name: 'O"Neil', email: 'a@b.ma', company_size: '1-10', company_name: '+212 SARL', ice: '001234567000089', job_role: null, heard_from: '@salon' },
    ]);
    expect(csv.startsWith('﻿"Reçue le";"Prénom"')).toBe(true);
    expect(csv).toContain(`"'=HYPERLINK(""x"")"`);
    expect(csv).toContain('"O""Neil"');
    expect(csv).toContain(`"'+212 SARL"`);
    expect(csv).toContain(`"'@salon"`);
    expect(csv).toContain('"001234567000089"');
  });
});

describe('nightly purge command purge-demo-requests (0192)', () => {
  it('parses [--dry-run] only', async () => {
    const { parsePurgeDemoArgs } = await import('../src/cli/purge-demo-requests.js');
    expect(parsePurgeDemoArgs([])).toEqual({ dryRun: false });
    expect(parsePurgeDemoArgs(['--dry-run'])).toEqual({ dryRun: true });
    expect(() => parsePurgeDemoArgs(['--all'])).toThrow('invalid_input');
  });

  it('removes requests older than 12 months as the admin login, keeps younger ones', async () => {
    const { purgeDemoRequests } = await import('../src/cli/purge-demo-requests.js');
    const oldF = form();
    const newF = form();
    await post(oldF);
    await post(newF);
    await t.asAdmin((q) => q(`UPDATE public.demo_requests SET created_at = now() - interval '13 months' WHERE email = $1`, [oldF.email]));
    await t.asAdmin((q) => q(`UPDATE public.demo_requests SET created_at = now() - interval '11 months' WHERE email = $1`, [newF.email]));
    expect(await purgeDemoRequests(t.db, { dryRun: true })).toBeGreaterThanOrEqual(1);
    expect(await rows(oldF.email!)).toBe(1);
    expect(await purgeDemoRequests(t.db, { dryRun: false })).toBeGreaterThanOrEqual(1);
    expect(await rows(oldF.email!)).toBe(0);
    expect(await rows(newF.email!)).toBe(1);
  });
});

describe('demo request: the rest of the file (1360, every field optional)', () => {
  const stored = (email: string) =>
    t
      .asAdmin((q) =>
        q<Record<string, unknown>>(
          `SELECT phone, city, trade, charges_vat, lang, start_mode, import_from, requester_is_owner, setup_self, setup_name, setup_phone
             FROM public.demo_requests WHERE email = $1`,
          [email],
        ),
      )
      .then((r) => r[0]);

  it('a local phone (also typed in Arabic-Indic digits) is stored as +212; the whole file is stored', async () => {
    const f = form({
      telephone: '٠٦ ١٢ ٣٤ ٥٦ ٧٨',
      ville: ' Fès ',
      metier: 'atelier',
      tva: 'non',
      langue: 'ar',
      depart: 'import',
      import_depuis: 'Sage',
      gerant: 'oui',
      installe_seul: 'non',
      installateur_nom: 'Hind Aide',
      installateur_tel: '0522 12 34 56',
    });
    const res = await post(f);
    expect(res.statusCode, res.body).toBe(200);
    expect(await stored(f.email!)).toEqual({
      phone: '+212612345678', city: 'Fès', trade: 'atelier', charges_vat: false, lang: 'ar', start_mode: 'import', import_from: 'Sage',
      requester_is_owner: true, setup_self: false, setup_name: 'Hind Aide', setup_phone: '+212522123456',
    });
  });

  it('the short form (no new field) still works and leaves them null; JSON booleans are accepted', async () => {
    const f = form();
    expect((await post(f)).statusCode).toBe(200);
    expect(await stored(f.email!)).toMatchObject({ phone: null, setup_self: null, requester_is_owner: null });
    const j = form({ telephone: '+212 661-000-111' });
    const res = await app.inject({
      method: 'POST',
      url: DEMO_ROUTE,
      headers: { 'content-type': 'application/json', accept: 'application/json', origin: SITE },
      payload: JSON.stringify({ ...j, tva: true, installe_seul: true }),
    });
    expect(res.statusCode, res.body).toBe(200);
    expect(await stored(j.email!)).toMatchObject({ phone: '+212661000111', charges_vat: true, setup_self: true });
  });

  it('bad values -> 400 with the field names only, nothing stored', async () => {
    const before = await total();
    const cases: [Record<string, string>, string][] = [
      [{ telephone: '12' }, 'telephone'],
      [{ metier: 'pêche' }, 'metier'],
      [{ langue: 'en' }, 'langue'],
      [{ tva: 'peut-être' }, 'tva'],
      [{ installe_seul: 'oui', installateur_nom: 'X' }, 'installe_seul'],
      [{ installe_seul: 'non', installateur_nom: 'Y' }, 'installateur_tel'],
      [{ telephone: '0612345678', installe_seul: 'non', installateur_nom: 'Z', installateur_tel: '06 12 34 56 78' }, 'installateur_tel'],
      [{ depart: 'zero', import_depuis: 'Excel' }, 'import_depuis'],
    ];
    for (const [over, field] of cases) {
      const res = await post(form(over));
      expect(res.statusCode, JSON.stringify(over)).toBe(400);
      expect((res.json() as { fields: string[] }).fields, JSON.stringify(over)).toContain(field);
      expect(res.body).not.toContain(Object.values(over)[0]!);
    }
    expect(await total()).toBe(before);
  });
});
