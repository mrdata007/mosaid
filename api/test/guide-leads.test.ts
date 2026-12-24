// 1610: the guide 2027 form API (GET token + POST lead), the Brevo double opt-in helper and the retry job.
// Covers: OFF switch, CORS, the form token (missing / early / expired / used / other network), validation (field names
// only; the first-name rule), honeypot, ONE neutral answer, one row and one Brevo call per e-mail, limits per IP / network /
// e-mail (invalid forms not counted), Brevo failing / throwing / not configured (lead kept, retried by the job with growing
// delays, given up, requeue, one summary alert), the daily cap alert (once a day), no cap on stored rows, the no-JS
// redirect, body size, no address / name / key in the logs, existing Brevo contacts not overwritten. Brevo is ALWAYS a fake.
import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { loadConfig } from '../src/config.js';
import { parseGuideSyncArgs, requeueGuideLeads, runGuideLeadsSync } from '../src/cli/guide-leads-sync.js';
import { copyTables, skippedTables } from '../src/cli/company-copy-policy.js';
import type { DbPool } from '../src/db.js';
import {
  emailTag,
  GUIDE_REDIRECT,
  guideBrevoConfig,
  guideDoiBody,
  guideSettingsFromEnv,
  sendGuideDoi,
  validFirstName,
  type GuideBrevoResult,
  type GuideFetch,
  type GuideLead,
} from '../src/mail/brevo-guide.js';
import { GUIDE_LEADS_ROUTE, GUIDE_TOKEN_ROUTE, GuideLeadSchema } from '../src/public/guide-leads.js';
import { makeGuideTokens, networkOf } from '../src/public/guide-token.js';
import { buildServer } from '../src/server.js';
import { poolFor, testConfig } from './helpers.js';

const SITE = 'https://mosaid.ma';
const FAKE_KEY = 'xkeysib-test-not-a-real-key-0123456789';

let t: TestDb;
let pool: DbPool;

const sql = <T extends object>(text: string, params: unknown[] = []) => t.db.query<T>(text, params);
const leads = () =>
  sql<{ email: string; first_name: string; sector: string; language: string; utm_campaign: string | null; brevo_error: string | null; synced: boolean; attempts: number; given_up: boolean }>(
    `SELECT email, first_name, sector, language, utm_campaign, brevo_error, brevo_synced_at IS NOT NULL AS synced, brevo_attempts AS attempts,
            brevo_given_up_at IS NOT NULL AS given_up
       FROM auth.guide_leads ORDER BY created_at`,
  );

let seq = 0;
const form = (over: Record<string, unknown> = {}) => {
  seq += 1;
  return {
    prenom: 'Salma',
    email: `salma.${seq}@atlas-test.ma`,
    secteur: 'btp',
    langue: 'fr',
    consentement: 'oui',
    source: 'meta',
    utm_source: 'facebook',
    utm_medium: 'paid',
    utm_campaign: 'guide-btp',
    utm_content: 'video-1',
    site_web: '',
    js: '1',
    ...over,
  };
};

interface Harness {
  app: FastifyInstance;
  calls: GuideLead[];
  jobs: Promise<void>[];
  logs: string[];
  alerts: string[];
  clock: { ms: number };
  settle: () => Promise<void>;
  /** GET a token (from `ip`), wait 4 s on the clock, POST the form with it. */
  post: (payload: Record<string, unknown>, opts?: { headers?: Record<string, string>; ip?: string; jeton?: string | null; raw?: string }) => Promise<Awaited<ReturnType<FastifyInstance['inject']>>>;
  token: (ip?: string) => Promise<string>;
}

async function harness(
  opts: { enabled?: boolean; brevo?: ((l: GuideLead) => Promise<GuideBrevoResult>) | null; ip?: number; net?: number; brevoMax?: number } = {},
): Promise<Harness> {
  const calls: GuideLead[] = [];
  const jobs: Promise<void>[] = [];
  const logs: string[] = [];
  const alerts: string[] = [];
  const clock = { ms: Date.now() };
  const brevo =
    opts.brevo === null
      ? null
      : async (l: GuideLead) => {
          calls.push(l);
          return opts.brevo ? opts.brevo(l) : ({ ok: true } as const);
        };
  const app = buildServer({
    db: pool,
    config: testConfig({
      publicSiteOrigins: [SITE],
      guideBrevo: opts.enabled === false ? null : { listId: 7, templateId: 9 },
      guideIpMaxPerHour: opts.ip ?? 1000,
      guideNetMaxPerHour: opts.net ?? 1000,
      guideBrevoDailyMax: opts.brevoMax ?? 150,
      logLevel: 'info',
      trustProxy: true,
    }),
    now: () => new Date(clock.ms),
    guideBrevo: brevo,
    guideTrack: (j) => {
      jobs.push(j);
    },
    leadAlert: (m) => {
      alerts.push(m);
    },
    logStream: new Writable({
      write(chunk, _enc, cb) {
        logs.push(String(chunk));
        cb();
      },
    }),
  });
  await app.ready();
  const token = async (ip = '203.0.113.10') => {
    const r = await app.inject({ method: 'GET', url: GUIDE_TOKEN_ROUTE, headers: { origin: SITE, 'x-forwarded-for': ip } });
    return (r.json() as { token: string }).token;
  };
  const post: Harness['post'] = async (payload, o = {}) => {
    const ip = o.ip ?? '203.0.113.10';
    const jeton = o.jeton === undefined ? await token(ip) : o.jeton;
    clock.ms += 4_000;
    const body = jeton === null ? payload : { ...payload, jeton };
    return await app.inject({
      method: 'POST',
      url: GUIDE_LEADS_ROUTE,
      headers: { origin: SITE, accept: 'application/json', 'x-forwarded-for': ip, ...(o.raw ? { 'content-type': 'application/x-www-form-urlencoded' } : {}), ...o.headers },
      payload: o.raw ?? (body as Record<string, unknown>),
    });
  };
  return { app, calls, jobs, logs, alerts, clock, token, post, settle: async () => void (await Promise.all(jobs)) };
}

beforeAll(async () => {
  t = await createTestDb();
  pool = poolFor(t, 2);
}, 240_000);

afterAll(async () => {
  await pool?.end();
  await t?.db.close();
});

beforeEach(async () => {
  await sql('DELETE FROM auth.guide_leads');
  await sql('DELETE FROM auth.guide_brevo_calls');
});

describe('OFF switch (no Brevo ids)', () => {
  it('404 on GET token, POST and OPTIONS, nothing stored', async () => {
    const h = await harness({ enabled: false });
    try {
      expect((await h.app.inject({ method: 'GET', url: GUIDE_TOKEN_ROUTE, headers: { origin: SITE } })).statusCode).toBe(404);
      expect((await h.post(form(), { jeton: 'x' })).statusCode).toBe(404);
      expect((await h.app.inject({ method: 'OPTIONS', url: GUIDE_LEADS_ROUTE, headers: { origin: SITE } })).statusCode).toBe(404);
      expect(await leads()).toHaveLength(0);
      expect(h.calls).toHaveLength(0);
    } finally {
      await h.app.close();
    }
  });
});

describe('the form', () => {
  let h: Harness;
  beforeAll(async () => {
    h = await harness();
  });
  afterAll(async () => {
    await h.app.close();
  });
  beforeEach(() => {
    h.calls.length = 0;
    h.logs.length = 0;
    h.alerts.length = 0;
  });

  it('CORS: preflight 204 for the site, 403 for another origin; token and POST refuse other origins', async () => {
    const ok = await h.app.inject({ method: 'OPTIONS', url: GUIDE_LEADS_ROUTE, headers: { origin: SITE } });
    expect(ok.statusCode).toBe(204);
    expect(ok.headers['access-control-allow-origin']).toBe(SITE);
    expect((await h.app.inject({ method: 'OPTIONS', url: GUIDE_LEADS_ROUTE, headers: { origin: 'https://evil.example' } })).statusCode).toBe(403);
    expect((await h.app.inject({ method: 'GET', url: GUIDE_TOKEN_ROUTE, headers: { origin: 'https://evil.example' } })).statusCode).toBe(403);
    const tok = await h.token();
    const tk = await h.app.inject({ method: 'GET', url: GUIDE_TOKEN_ROUTE, headers: { origin: SITE } });
    expect(tk.headers['cache-control']).toBe('no-store');
    expect(tok).toMatch(/^[0-9a-z]+\.[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/);
    expect((await h.post(form(), { headers: { origin: 'https://evil.example' } })).statusCode).toBe(403);
    expect(await leads()).toHaveLength(0);
  });

  it('stores the lead (form-urlencoded, as the page sends it), answers the neutral success, calls Brevo once', async () => {
    const f = form({ email: '  Salma.Main@Atlas-Test.MA ', prenom: ' Salma ' });
    const jeton = await h.token();
    h.clock.ms += 4_000;
    const res = await h.post({}, { jeton: null, raw: new URLSearchParams({ ...(f as Record<string, string>), jeton }).toString() });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, status: 'pending' });
    expect(res.headers['access-control-allow-origin']).toBe(SITE);
    expect(res.headers['cache-control']).toBe('no-store');
    await h.settle();
    expect(h.calls).toEqual([{ offer: 'guide-2027', email: 'salma.main@atlas-test.ma', firstName: 'Salma', sector: 'btp', language: 'fr', source: 'meta' }]);
    expect(await leads()).toEqual([
      { email: 'salma.main@atlas-test.ma', first_name: 'Salma', sector: 'btp', language: 'fr', utm_campaign: 'guide-btp', brevo_error: null, synced: true, attempts: 1, given_up: false },
    ]);
  });

  it('form token: missing, too early, too old, used twice, from another network -> 400 form_expired, nothing stored', async () => {
    const codes: string[] = [];
    const expect400 = async (p: Promise<{ statusCode: number; json: () => unknown }>) => {
      const r = await p;
      expect(r.statusCode).toBe(400);
      codes.push((r.json() as { code: string }).code);
    };
    await expect400(h.post(form(), { jeton: null }));
    await expect400(h.post(form(), { jeton: 'abc.def.ghi' }));
    // too early: posted right away
    const early = await h.token();
    await expect400(
      h.app.inject({ method: 'POST', url: GUIDE_LEADS_ROUTE, headers: { origin: SITE, accept: 'application/json', 'x-forwarded-for': '203.0.113.10' }, payload: { ...form(), jeton: early } }),
    );
    // too old
    const old = await h.token();
    h.clock.ms += 31 * 60_000;
    await expect400(h.post(form(), { jeton: old }));
    // used twice
    const once = await h.token();
    expect((await h.post(form(), { jeton: once })).statusCode).toBe(200);
    await expect400(h.post(form(), { jeton: once }));
    // issued to another network (/24)
    const other = await h.token('198.51.100.7');
    await expect400(h.post(form(), { jeton: other, ip: '203.0.113.10' }));
    // same /24, other address: fine (phones move inside their carrier's block)
    expect((await h.post(form(), { jeton: await h.token('203.0.113.99'), ip: '203.0.113.10' })).statusCode).toBe(200);
    expect(new Set(codes)).toEqual(new Set(['form_expired']));
    await h.settle();
    expect(await leads()).toHaveLength(2);
  });

  it('same e-mail again: the same answer, one row, no second Brevo call (no enumeration, no double send)', async () => {
    const f = form();
    const a = await h.post(f);
    await h.settle();
    const b = await h.post({ ...f, prenom: 'Autre', secteur: 'negoce' });
    await h.settle();
    expect(b.statusCode).toBe(a.statusCode);
    expect(b.body).toBe(a.body);
    expect(h.calls).toHaveLength(1);
    const rows = await leads();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ first_name: 'Salma', sector: 'btp' });
  });

  it('honeypot filled: the same answer, nothing stored, no Brevo call (even without a token)', async () => {
    const res = await h.post(form({ site_web: 'https://spam.example' }), { jeton: null });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, status: 'pending' });
    expect(await leads()).toHaveLength(0);
    expect(h.calls).toHaveLength(0);
  });

  it('validation: 400 with the names of the bad fields only (never their values)', async () => {
    const res = await h.post(form({ prenom: '', email: 'pas-un-email', secteur: 'services', langue: 'en', consentement: undefined }));
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ code: 'invalid_input', fields: ['consentement', 'email', 'langue', 'prenom', 'secteur'] });
    expect(res.body).not.toContain('pas-un-email');
    expect(await leads()).toHaveLength(0);
  });

  it('first name: letters (Latin with accents, Arabic), spaces, apostrophe, hyphen, up to 40; no digit, link or phone', async () => {
    for (const ok of ['Salma', 'Aït-Ben Moussa', "O'Neil", 'Hélène Zoé', 'سلمى', 'عبد الرحمان', 'Mohamed  Amine']) {
      expect((await h.post(form({ prenom: ok }))).statusCode, ok).toBe(200);
    }
    for (const bad of ['Cliquez http://evil.example', 'www.evil.ma', 'Salma 2', 'Appelez 0612345678', 'a@b', 'x'.repeat(41), '١٢٣', '---', 'Salma: gagnez', '{{ params.X }}', '<b>Salma</b>']) {
      const r = await h.post(form({ prenom: bad }));
      expect(r.statusCode, bad).toBe(400);
      expect(r.json(), bad).toEqual({ code: 'invalid_input', fields: ['prenom'] });
    }
    await h.settle();
    expect((await leads()).map((l) => l.first_name)).toContain('Mohamed Amine');
  });

  it('refuses throwaway / example domains, unknown fields and repeated fields', async () => {
    for (const bad of [form({ email: 'x@yopmail.com' }), form({ email: 'x@mailinator.com' }), form({ email: 'x@example.com' }), form({ extra: '1' })]) {
      expect((await h.post(bad)).statusCode).toBe(400);
    }
    const jeton = await h.token();
    h.clock.ms += 4_000;
    const twice = await h.post({}, { jeton: null, raw: `${new URLSearchParams({ ...(form() as Record<string, string>), jeton }).toString()}&email=b@atlas-test.ma` });
    expect(twice.statusCode).toBe(400);
    expect(await leads()).toHaveLength(0);
  });

  it('long UTM values are cut (60 / 100), never refused; control characters dropped', async () => {
    await h.post(form({ utm_campaign: `c${'x'.repeat(300)}`, source: 's'.repeat(200) }));
    const r = await sql<{ utm_campaign: string; source: string }>('SELECT utm_campaign, source FROM auth.guide_leads');
    expect(r[0]!.utm_campaign).toHaveLength(100);
    expect(r[0]!.source).toHaveLength(60);
    expect(GuideLeadSchema.parse(form({ utm_content: 'a\nb\u0000c' })).utm_content).toBe('a b c');
  });

  it('body over 4 KB -> 413 too_large', async () => {
    const res = await h.post(form({ utm_content: 'x'.repeat(5000) }));
    expect(res.statusCode).toBe(413);
    expect(res.json()).toEqual({ code: 'too_large' });
  });

  it('no address, no name and no key in the logs: only the outcome and a short tag', async () => {
    const f = form({ prenom: 'Zineb Unique' });
    await h.post(f);
    await h.settle();
    const all = h.logs.join('\n');
    expect(all).toContain('guide_lead');
    expect(all).toContain(emailTag(f.email));
    expect(all).not.toContain(f.email);
    expect(all).not.toContain('Zineb');
    expect(all).not.toContain(FAKE_KEY);
  });

  it('without JavaScript: 303 back to the page (#envoye; #erreur when there is no token or bad input)', async () => {
    const html = { accept: 'text/html' };
    const enc = (o: Record<string, unknown>) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined) as [string, string][]).toString();
    const noJs = await h.post({}, { headers: html, jeton: null, raw: enc(form({ js: undefined })) });
    expect(noJs.statusCode).toBe(303);
    expect(noJs.headers.location).toBe(`${SITE}/guide-2027/#erreur`);
    let jeton = await h.token();
    h.clock.ms += 4_000;
    const ok = await h.post({}, { headers: html, jeton: null, raw: enc({ ...form({ js: undefined }), jeton }) });
    expect(ok.headers.location).toBe(`${SITE}/guide-2027/#envoye`);
    jeton = await h.token();
    h.clock.ms += 4_000;
    const ar = await h.post({}, { headers: html, jeton: null, raw: enc({ ...form({ langue: 'ar' }), jeton }) });
    expect(ar.headers.location).toBe(`${SITE}/guide-2027/ar.html#envoye`);
    const bad = await h.post({}, { headers: html, jeton: null, raw: enc(form({ email: 'x' })) });
    expect(bad.headers.location).toBe(`${SITE}/guide-2027/#erreur`);
  });
});

describe('Brevo down, not configured, or the day is full', () => {
  it('Brevo fails: the same success answer, the lead is kept; the job retries after the delay, sends once', async () => {
    const h = await harness({ brevo: async () => ({ ok: false, retry: true, error: 'brevo_503' }) });
    try {
      const res = await h.post(form());
      expect(res.json()).toEqual({ ok: true, status: 'pending' });
      await h.settle();
      expect((await leads())[0]).toMatchObject({ brevo_error: 'brevo_503', synced: false, attempts: 1 });
      // not before the 15-minute delay
      expect((await runGuideLeadsSync(t.db, async () => ({ ok: true }), { brevoDailyMax: 150 })).claimed).toBe(0);
      await sql(`UPDATE auth.guide_leads SET brevo_claimed_at = now() - interval '20 minutes', brevo_next_at = now() - interval '1 second'`);
      const sent: GuideLead[] = [];
      const s = await runGuideLeadsSync(t.db, async (l) => (sent.push(l), { ok: true }), { brevoDailyMax: 150 });
      expect(s).toMatchObject({ claimed: 1, sent: 1, givenUp: 0, givenUpTotal: 0, alerts: [] });
      expect(sent).toHaveLength(1);
      expect((await leads())[0]).toMatchObject({ brevo_error: null, synced: true });
      expect(await runGuideLeadsSync(t.db, async () => ({ ok: true }), { brevoDailyMax: 150 })).toMatchObject({ claimed: 0, sent: 0 });
    } finally {
      await h.app.close();
    }
  });

  it('Brevo throws: the answer is still the neutral success', async () => {
    const h = await harness({ brevo: async () => { throw new Error('boom'); } });
    try {
      expect((await h.post(form())).json()).toEqual({ ok: true, status: 'pending' });
      await h.settle();
      expect((await leads())[0]).toMatchObject({ brevo_error: 'network', synced: false });
    } finally {
      await h.app.close();
    }
  });

  it('no Brevo key: lead kept (not_configured); job: permanent 400s give up with ONE summary alert; requeue re-arms', async () => {
    const h = await harness({ brevo: null });
    try {
      await h.post(form());
      await h.post(form());
      expect((await leads())[0]).toMatchObject({ brevo_error: 'not_configured', attempts: 0 });
      const s = await runGuideLeadsSync(t.db, async () => ({ ok: false, retry: false, error: 'brevo_400' }), { brevoDailyMax: 150 });
      expect(s).toMatchObject({ claimed: 2, givenUp: 2, givenUpTotal: 2, errors: { brevo_400: 2 } });
      expect(s.alerts).toHaveLength(1);
      expect(s.alerts[0]).toContain('guide-leads-requeue');
      expect(s.alerts[0]).not.toMatch(/@/);
      expect(await requeueGuideLeads(t.db)).toBe(2);
      expect((await runGuideLeadsSync(t.db, async () => ({ ok: true }), { brevoDailyMax: 150 })).sent).toBe(2);
    } finally {
      await h.app.close();
    }
  });

  it('daily cap: leads stored, not sent now; ONE alert a day (no personal data), shared with the job', async () => {
    const h = await harness({ brevoMax: 1 });
    try {
      await h.post(form());
      await h.post(form());
      await h.post(form());
      await h.settle();
      expect(h.calls).toHaveLength(1);
      expect(await leads()).toHaveLength(3);
      expect(h.alerts).toHaveLength(1);
      expect(h.alerts[0]).toContain('plafond');
      expect(h.alerts[0]).not.toMatch(/@/);
      const s = await runGuideLeadsSync(t.db, async () => ({ ok: true }), { brevoDailyMax: 1 });
      expect(s).toMatchObject({ claimed: 0, capHit: true, waiting: 2, alerts: [] });
    } finally {
      await h.app.close();
    }
  });
});

describe('rate limits (only well-formed forms with a valid token count)', () => {
  it('per IP: the 4th good try in an hour -> 429; invalid forms do not count', async () => {
    const h = await harness({ ip: 3 });
    try {
      for (let i = 0; i < 5; i++) expect((await h.post(form({ email: 'x' }))).statusCode).toBe(400);
      const codes: number[] = [];
      for (let i = 0; i < 4; i++) codes.push((await h.post(form())).statusCode);
      expect(codes).toEqual([200, 200, 200, 429]);
      const last = await h.post(form());
      expect(last.json()).toEqual({ code: 'rate_limited' });
      expect(last.headers['access-control-allow-origin']).toBe(SITE);
      // another network is not affected
      expect((await h.post(form(), { ip: '198.51.100.20' })).statusCode).toBe(200);
    } finally {
      await h.app.close();
    }
  });

  it('per network: addresses of one /24 share a budget', async () => {
    const h = await harness({ net: 2 });
    try {
      const codes: number[] = [];
      for (const n of [1, 2, 3]) codes.push((await h.post(form(), { ip: `192.0.2.${n}` })).statusCode);
      expect(codes).toEqual([200, 200, 429]);
    } finally {
      await h.app.close();
    }
  });

  it('per e-mail: the 6th try for one address in an hour -> 429', async () => {
    const h = await harness();
    try {
      const f = form();
      const codes: number[] = [];
      for (let i = 0; i < 6; i++) codes.push((await h.post({ ...f, email: i % 2 ? f.email.toUpperCase() : f.email })).statusCode);
      expect(codes).toEqual([200, 200, 200, 200, 200, 429]);
      expect((await h.post(form())).statusCode).toBe(200);
    } finally {
      await h.app.close();
    }
  });
});

describe('form token unit', () => {
  it('networkOf: IPv4 /24, IPv6 /48, mapped IPv4', () => {
    expect(networkOf('203.0.113.77')).toBe('203.0.113');
    expect(networkOf('::ffff:203.0.113.77')).toBe('203.0.113');
    expect(networkOf('2001:db8:abcd:12::1')).toBe('2001:db8:abcd::/48');
    expect(networkOf('2001:db8::1')).toBe('2001:db8:0::/48');
  });

  it('a token is bound to the secret: another server key refuses it', () => {
    let now = 1_000_000;
    const a = makeGuideTokens('secret-a-0123456789abcdef', () => now);
    const b = makeGuideTokens('secret-b-0123456789abcdef', () => now);
    const tok = a.issue('203.0.113.1');
    now += 5_000;
    expect(b.check(tok, '203.0.113.1')).toBe('bad');
    expect(a.check(tok, '203.0.113.1')).toBe('ok');
    expect(a.check(tok, '203.0.113.1')).toBe('used');
  });
});

describe('Brevo helper (fake fetch, no network)', () => {
  const settings = { listId: 7, templateId: 9 };
  const email = { url: 'https://api.brevo.com/v3/smtp/email', key: FAKE_KEY, authHeader: 'api-key', authValue: '{{key}}', body: '', from: '', format: 'json' as const };
  const lead: GuideLead = { email: 'salma@atlas-test.ma', firstName: 'Salma', sector: 'atelier', language: 'ar', source: null };

  it('settings: both ids or off; a bad value is named, never echoed', () => {
    expect(guideSettingsFromEnv({})).toBeNull();
    expect(guideSettingsFromEnv({ BREVO_GUIDE_LIST_ID: '3' })).toBeNull();
    expect(guideSettingsFromEnv({ BREVO_GUIDE_LIST_ID: '3', BREVO_GUIDE_DOI_TEMPLATE_ID: '12' })).toEqual({ listId: 3, templateId: 12 });
    expect(() => guideSettingsFromEnv({ BREVO_GUIDE_LIST_ID: 'abc', BREVO_GUIDE_DOI_TEMPLATE_ID: '12' })).toThrow(/^BREVO_GUIDE_LIST_ID$/);
    expect(() => guideSettingsFromEnv({ BREVO_GUIDE_LIST_ID: '3', BREVO_GUIDE_DOI_TEMPLATE_ID: '-1' })).toThrow(/^BREVO_GUIDE_DOI_TEMPLATE_ID$/);
  });

  it('config: only with a JSON provider on api.brevo.com (the key is never sent elsewhere)', () => {
    const c = guideBrevoConfig(settings, email)!;
    expect(c.url).toBe('https://api.brevo.com/v3/contacts/doubleOptinConfirmation');
    expect(c.contactsUrl).toBe('https://api.brevo.com/v3/contacts');
    expect(guideBrevoConfig(null, email)).toBeNull();
    expect(guideBrevoConfig(settings, null)).toBeNull();
    expect(guideBrevoConfig(settings, { ...email, url: 'https://evil.example/v3/smtp/email' })).toBeNull();
    expect(guideBrevoConfig(settings, { ...email, format: 'form' })).toBeNull();
  });

  it('body: list, DOI template, redirect by language; a name failing the rule goes out empty; bad SOURCE replaced', () => {
    expect(guideDoiBody(settings, lead)).toEqual({
      email: 'salma@atlas-test.ma',
      includeListIds: [7],
      templateId: 9,
      redirectionUrl: GUIDE_REDIRECT.ar,
      attributes: { PRENOM: 'Salma', SECTEUR: 'Atelier / fabrication', SOURCE: 'guide-2027' },
    });
    const evil = guideDoiBody(settings, { ...lead, firstName: 'Cliquez http://evil.example', source: 'a b<c>' }) as { attributes: Record<string, string> };
    expect(evil.attributes.PRENOM).toBe('');
    expect(evil.attributes.SOURCE).toBe('guide-2027');
    expect(guideDoiBody(settings, lead, false)).not.toHaveProperty('attributes');
    expect(validFirstName('سلمى')).toBe(true);
    expect(validFirstName('Salma.')).toBe(false);
  });

  it('send: looks the contact up first; existing contact -> DOI without attributes; new -> with; errors mapped', async () => {
    const cfg = guideBrevoConfig(settings, email)!;
    const seen: { method: string; url: string; headers: Record<string, string>; body?: string }[] = [];
    const brevo = (lookup: number, doi: number): GuideFetch => async (url, init) => {
      seen.push({ method: init.method, url, headers: init.headers, body: init.body });
      const status = init.method === 'GET' ? lookup : doi;
      return { ok: status >= 200 && status < 300, status, body: null };
    };
    expect(await sendGuideDoi(cfg, lead, brevo(404, 201))).toEqual({ ok: true });
    expect(seen[0]).toMatchObject({ method: 'GET', url: 'https://api.brevo.com/v3/contacts/salma%40atlas-test.ma' });
    expect(seen[0]!.headers['api-key']).toBe(FAKE_KEY);
    expect(seen[1]!.method).toBe('POST');
    expect(JSON.parse(seen[1]!.body!)).toHaveProperty('attributes');
    seen.length = 0;
    expect(await sendGuideDoi(cfg, lead, brevo(200, 204))).toEqual({ ok: true });
    expect(JSON.parse(seen[1]!.body!)).not.toHaveProperty('attributes');
    expect(await sendGuideDoi(cfg, lead, brevo(404, 503))).toEqual({ ok: false, retry: true, error: 'brevo_503' });
    expect(await sendGuideDoi(cfg, lead, brevo(404, 429))).toEqual({ ok: false, retry: true, error: 'brevo_429' });
    expect(await sendGuideDoi(cfg, lead, brevo(404, 400))).toEqual({ ok: false, retry: false, error: 'brevo_400' });
    expect(await sendGuideDoi(cfg, lead, brevo(401, 201))).toEqual({ ok: false, retry: false, error: 'brevo_lookup_401' });
    expect(await sendGuideDoi(cfg, lead, brevo(502, 201))).toEqual({ ok: false, retry: true, error: 'brevo_lookup_502' });
    expect(await sendGuideDoi(cfg, lead, async () => { throw new Error(`down ${FAKE_KEY}`); })).toEqual({ ok: false, retry: true, error: 'network' });
  });
});

describe('config, CLI and copy policy', () => {
  const base = { DATABASE_URL: 'postgres://x/y', PIN_PEPPER: 'p'.repeat(40), COOKIE_SECURE: 'false', HOST: '127.0.0.1', WEB_ORIGINS: 'http://127.0.0.1:5173' };
  it('defaults: off, 30 per IP, 60 per network and hour, 100 Brevo calls a day; a bad id stops the start by name', () => {
    const c = loadConfig(base);
    expect(c.guideBrevo).toBeNull();
    expect(c.guideIpMaxPerHour).toBe(30);
    expect(c.guideNetMaxPerHour).toBe(60);
    expect(c.guideBrevoDailyMax).toBe(100);
    expect(loadConfig({ ...base, BREVO_GUIDE_LIST_ID: '3', BREVO_GUIDE_DOI_TEMPLATE_ID: '12' }).guideBrevo).toEqual({ listId: 3, templateId: 12 });
    expect(() => loadConfig({ ...base, BREVO_GUIDE_LIST_ID: 'x', BREVO_GUIDE_DOI_TEMPLATE_ID: '12' })).toThrow(/config_invalid: .*BREVO_GUIDE_LIST_ID/);
  });

  it('CLI arguments', () => {
    expect(parseGuideSyncArgs([])).toEqual({ cmd: 'sync', dryRun: false });
    expect(parseGuideSyncArgs(['--dry-run'])).toEqual({ cmd: 'sync', dryRun: true });
    expect(parseGuideSyncArgs(['sync'])).toEqual({ cmd: 'sync', dryRun: false });
    expect(parseGuideSyncArgs(['requeue'])).toEqual({ cmd: 'requeue' });
    expect(parseGuideSyncArgs(['status'])).toEqual({ cmd: 'status' });
    expect(parseGuideSyncArgs(['purge', '--months', '24', '--dry-run'])).toEqual({ cmd: 'purge', months: 24, dryRun: true });
    expect(() => parseGuideSyncArgs(['purge', '--months', '0'])).toThrow();
    expect(() => parseGuideSyncArgs(['nope'])).toThrow();
  });

  it('auth.guide_leads is classified as never copied into a test company', () => {
    expect(Object.values(skippedTables).flat()).toContain('auth.guide_leads');
    expect(copyTables).not.toContain('auth.guide_leads');
  });
});
