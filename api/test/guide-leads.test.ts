// 1591: POST /v1/public/guide-leads (free guide 2027 ad landing pages) + the Brevo double opt-in helper + the retry job.
// Covers: OFF switch (404, nothing stored), CORS (preflight, allowed origin only), validation (names of bad fields only),
// honeypot, ONE neutral answer (new / known / bot), idempotency (same e-mail = one row, one Brevo call), per-IP and
// per-e-mail rate limits, Brevo failure / not configured (lead kept, code stored, retried by the job without a double
// send), the no-JS redirect, body size, and no address / name / key in the logs. Brevo is ALWAYS a fake here.
import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { loadConfig } from '../src/config.js';
import { runGuideLeadsSync } from '../src/cli/guide-leads-sync.js';
import { copyTables, skippedTables } from '../src/cli/company-copy-policy.js';
import type { DbPool } from '../src/db.js';
import {
  emailTag,
  GUIDE_REDIRECT,
  guideBrevoConfig,
  guideDoiBody,
  guideSettingsFromEnv,
  sendGuideDoi,
  type GuideBrevoResult,
  type GuideLead,
} from '../src/mail/brevo-guide.js';
import { GUIDE_LEADS_ROUTE, GuideLeadSchema } from '../src/public/guide-leads.js';
import { buildServer } from '../src/server.js';
import { poolFor, testConfig } from './helpers.js';

const SITE = 'https://mosaid.ma';
const FAKE_KEY = 'xkeysib-test-not-a-real-key-0123456789';

let t: TestDb;
let pool: DbPool;

const sql = <T extends object>(text: string, params: unknown[] = []) => t.db.query<T>(text, params);
const leads = () =>
  sql<{ email: string; first_name: string; sector: string; language: string; utm_campaign: string | null; brevo_error: string | null; synced: boolean; attempts: number }>(
    `SELECT email, first_name, sector, language, utm_campaign, brevo_error, brevo_synced_at IS NOT NULL AS synced, brevo_attempts AS attempts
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
  settle: () => Promise<void>;
}

async function harness(opts: { enabled?: boolean; brevo?: ((l: GuideLead) => Promise<GuideBrevoResult>) | null; ip?: number; brevoMax?: number } = {}): Promise<Harness> {
  const calls: GuideLead[] = [];
  const jobs: Promise<void>[] = [];
  const logs: string[] = [];
  const alerts: string[] = [];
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
      guideBrevoDailyMax: opts.brevoMax ?? 150,
      logLevel: 'info',
    }),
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
  return { app, calls, jobs, logs, alerts, settle: async () => void (await Promise.all(jobs)) };
}

const post = (app: FastifyInstance, payload: unknown, headers: Record<string, string> = {}) =>
  app.inject({ method: 'POST', url: GUIDE_LEADS_ROUTE, headers: { origin: SITE, accept: 'application/json', ...headers }, payload: payload as Record<string, unknown> });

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
});

describe('OFF switch (no Brevo ids)', () => {
  it('404 on POST and OPTIONS, nothing stored', async () => {
    const h = await harness({ enabled: false });
    try {
      expect((await post(h.app, form())).statusCode).toBe(404);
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
  });

  it('CORS: preflight 204 for the site, 403 for another origin; a POST without our origin stores nothing', async () => {
    const ok = await h.app.inject({ method: 'OPTIONS', url: GUIDE_LEADS_ROUTE, headers: { origin: SITE } });
    expect(ok.statusCode).toBe(204);
    expect(ok.headers['access-control-allow-origin']).toBe(SITE);
    expect((await h.app.inject({ method: 'OPTIONS', url: GUIDE_LEADS_ROUTE, headers: { origin: 'https://evil.example' } })).statusCode).toBe(403);
    expect((await post(h.app, form(), { origin: 'https://evil.example' })).statusCode).toBe(403);
    expect((await h.app.inject({ method: 'POST', url: GUIDE_LEADS_ROUTE, payload: form() })).statusCode).toBe(403);
    expect(await leads()).toHaveLength(0);
  });

  it('stores the lead (form-urlencoded, as the page sends it), answers the neutral success, calls Brevo once', async () => {
    const f = form({ email: '  Salma.Main@Atlas-Test.MA ', prenom: ' Salma ' });
    const res = await h.app.inject({
      method: 'POST',
      url: GUIDE_LEADS_ROUTE,
      headers: { origin: SITE, accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
      payload: new URLSearchParams(f as Record<string, string>).toString(),
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, status: 'pending' });
    expect(res.headers['access-control-allow-origin']).toBe(SITE);
    expect(res.headers['cache-control']).toBe('no-store');
    await h.settle();
    expect(h.calls).toEqual([{ email: 'salma.main@atlas-test.ma', firstName: 'Salma', sector: 'btp', language: 'fr', source: 'meta' }]);
    expect(await leads()).toEqual([
      { email: 'salma.main@atlas-test.ma', first_name: 'Salma', sector: 'btp', language: 'fr', utm_campaign: 'guide-btp', brevo_error: null, synced: true, attempts: 1 },
    ]);
  });

  it('same e-mail again: the same answer, one row, no second Brevo call (no enumeration, no double send)', async () => {
    const f = form();
    const a = await post(h.app, f);
    await h.settle();
    const b = await post(h.app, { ...f, prenom: 'Autre', secteur: 'negoce' });
    await h.settle();
    expect(b.statusCode).toBe(a.statusCode);
    expect(b.body).toBe(a.body);
    expect(h.calls).toHaveLength(1);
    const rows = await leads();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ first_name: 'Salma', sector: 'btp' });
  });

  it('honeypot filled: the same answer, nothing stored, no Brevo call', async () => {
    const res = await post(h.app, form({ site_web: 'https://spam.example' }));
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, status: 'pending' });
    expect(await leads()).toHaveLength(0);
    expect(h.calls).toHaveLength(0);
  });

  it('validation: 400 with the names of the bad fields only (never their values)', async () => {
    const res = await post(h.app, form({ prenom: '', email: 'pas-un-email', secteur: 'services', langue: 'en', consentement: undefined }));
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ code: 'invalid_input', fields: ['consentement', 'email', 'langue', 'prenom', 'secteur'] });
    expect(res.body).not.toContain('pas-un-email');
    expect(await leads()).toHaveLength(0);
  });

  it('refuses throwaway / example domains, a name over 60, unknown fields and repeated fields', async () => {
    for (const bad of [form({ email: 'x@yopmail.com' }), form({ email: 'x@mailinator.com' }), form({ email: 'x@example.com' }), form({ prenom: 'x'.repeat(61) }), form({ extra: '1' })]) {
      expect((await post(h.app, bad)).statusCode).toBe(400);
    }
    const twice = await h.app.inject({
      method: 'POST',
      url: GUIDE_LEADS_ROUTE,
      headers: { origin: SITE, accept: 'application/json', 'content-type': 'application/x-www-form-urlencoded' },
      payload: `${new URLSearchParams(form() as Record<string, string>).toString()}&email=b@atlas-test.ma`,
    });
    expect(twice.statusCode).toBe(400);
    expect(await leads()).toHaveLength(0);
  });

  it('long UTM values are cut (60 / 100), never refused; control characters dropped', async () => {
    await post(h.app, form({ utm_campaign: `c${'x'.repeat(300)}`, source: 's'.repeat(200) }));
    const r = await sql<{ utm_campaign: string; source: string }>('SELECT utm_campaign, source FROM auth.guide_leads');
    expect(r[0]!.utm_campaign).toHaveLength(100);
    expect(r[0]!.source).toHaveLength(60);
    expect(GuideLeadSchema.parse(form({ utm_content: 'a\nb\u0000c' })).utm_content).toBe('a b c');
  });

  it('body over 4 KB -> 413 too_large', async () => {
    const res = await post(h.app, form({ utm_content: 'x'.repeat(5000) }));
    expect(res.statusCode).toBe(413);
    expect(res.json()).toEqual({ code: 'too_large' });
  });

  it('no address, no name and no key in the logs: only the outcome and a short tag', async () => {
    const f = form({ prenom: 'Zineb Unique' });
    await post(h.app, f);
    await h.settle();
    const all = h.logs.join('\n');
    expect(all).toContain('guide_lead');
    expect(all).toContain(emailTag(f.email));
    expect(all).not.toContain(f.email);
    expect(all).not.toContain('Zineb');
    expect(all).not.toContain(FAKE_KEY);
  });

  it('without JavaScript: 303 back to the page (#envoye, Arabic page for langue=ar, #erreur on bad input)', async () => {
    const html = { accept: 'text/html', 'content-type': 'application/x-www-form-urlencoded' };
    const enc = (o: Record<string, unknown>) => new URLSearchParams(Object.entries(o).filter(([, v]) => v !== undefined) as [string, string][]).toString();
    const ok = await h.app.inject({ method: 'POST', url: GUIDE_LEADS_ROUTE, headers: { origin: SITE, ...html }, payload: enc(form({ js: undefined, site_web: '' })) });
    expect(ok.statusCode).toBe(303);
    expect(ok.headers.location).toBe(`${SITE}/guide-2027/#envoye`);
    const ar = await h.app.inject({ method: 'POST', url: GUIDE_LEADS_ROUTE, headers: { origin: SITE, ...html }, payload: enc(form({ langue: 'ar' })) });
    expect(ar.headers.location).toBe(`${SITE}/guide-2027/ar.html#envoye`);
    const bad = await h.app.inject({ method: 'POST', url: GUIDE_LEADS_ROUTE, headers: { origin: SITE, ...html }, payload: enc(form({ email: 'x' })) });
    expect(bad.headers.location).toBe(`${SITE}/guide-2027/#erreur`);
  });
});

describe('Brevo down or not configured', () => {
  it('Brevo fails: the same success answer, the lead is kept with an error code; the retry job sends it once', async () => {
    const h = await harness({ brevo: async () => ({ ok: false, retry: true, error: 'brevo_503' }) });
    try {
      const res = await post(h.app, form());
      expect(res.json()).toEqual({ ok: true, status: 'pending' });
      await h.settle();
      expect((await leads())[0]).toMatchObject({ brevo_error: 'brevo_503', synced: false, attempts: 1 });
      // the job waits 15 minutes after a claim; make it look old
      await sql(`UPDATE auth.guide_leads SET brevo_claimed_at = now() - interval '20 minutes'`);
      const sent: GuideLead[] = [];
      const s = await runGuideLeadsSync(t.db, async (l) => (sent.push(l), { ok: true }), { brevoDailyMax: 150 });
      expect(s).toMatchObject({ claimed: 1, sent: 1, failed: 0 });
      expect(sent).toHaveLength(1);
      expect((await leads())[0]).toMatchObject({ brevo_error: null, synced: true });
      // a second run sends nothing (no double send)
      expect(await runGuideLeadsSync(t.db, async () => ({ ok: true }), { brevoDailyMax: 150 })).toMatchObject({ claimed: 0, sent: 0 });
    } finally {
      await h.app.close();
    }
  });

  it('Brevo throws: the answer is still the neutral success', async () => {
    const h = await harness({ brevo: async () => { throw new Error('boom'); } });
    try {
      expect((await post(h.app, form())).json()).toEqual({ ok: true, status: 'pending' });
      await h.settle();
      expect((await leads())[0]).toMatchObject({ brevo_error: 'network', synced: false });
    } finally {
      await h.app.close();
    }
  });

  it('no Brevo key on this server: lead kept with not_configured, no call; the job picks it up later', async () => {
    const h = await harness({ brevo: null });
    try {
      expect((await post(h.app, form())).json()).toEqual({ ok: true, status: 'pending' });
      expect((await leads())[0]).toMatchObject({ brevo_error: 'not_configured', attempts: 0 });
      const s = await runGuideLeadsSync(t.db, async () => ({ ok: false, retry: false, error: 'brevo_400' }), { brevoDailyMax: 150 });
      expect(s).toMatchObject({ claimed: 1, failed: 1, errors: { brevo_400: 1 } });
      expect((await leads())[0]).toMatchObject({ brevo_error: 'brevo_400', attempts: 5 });
    } finally {
      await h.app.close();
    }
  });

  it('over the daily cap of Brevo calls: stored, not sent now', async () => {
    const h = await harness({ brevoMax: 1 });
    try {
      await post(h.app, form());
      await post(h.app, form());
      await h.settle();
      expect(h.calls).toHaveLength(1);
      expect(await leads()).toHaveLength(2);
    } finally {
      await h.app.close();
    }
  });
});

describe('rate limits', () => {
  it('per IP: the 4th try in an hour -> 429 (bad tries count too)', async () => {
    const h = await harness({ ip: 3 });
    try {
      const codes: number[] = [];
      codes.push((await post(h.app, form({ email: 'x' }))).statusCode);
      for (let i = 0; i < 3; i++) codes.push((await post(h.app, form())).statusCode);
      expect(codes).toEqual([400, 200, 200, 429]);
      const last = await post(h.app, form());
      expect(last.json()).toEqual({ code: 'rate_limited' });
      expect(last.headers['access-control-allow-origin']).toBe(SITE);
    } finally {
      await h.app.close();
    }
  });

  it('per e-mail: the 6th try for one address in an hour -> 429', async () => {
    const h = await harness();
    try {
      const f = form();
      const codes: number[] = [];
      for (let i = 0; i < 6; i++) codes.push((await post(h.app, { ...f, email: i % 2 ? f.email.toUpperCase() : f.email })).statusCode);
      expect(codes).toEqual([200, 200, 200, 200, 200, 429]);
      expect((await post(h.app, form())).statusCode).toBe(200);
    } finally {
      await h.app.close();
    }
  });
});

describe('Brevo helper (fake fetch, no network)', () => {
  const settings = { listId: 7, templateId: 9 };
  const email = { url: 'https://api.brevo.com/v3/smtp/email', key: FAKE_KEY, authHeader: 'api-key', authValue: '{{key}}', body: '', from: '', format: 'json' as const };
  const lead: GuideLead = { email: 'salma@atlas-test.ma', firstName: 'Sal{{ma}} <b>', sector: 'atelier', language: 'ar', source: null };

  it('settings: both ids or off; a bad value is named, never echoed', () => {
    expect(guideSettingsFromEnv({})).toBeNull();
    expect(guideSettingsFromEnv({ BREVO_GUIDE_LIST_ID: '3' })).toBeNull();
    expect(guideSettingsFromEnv({ BREVO_GUIDE_LIST_ID: '3', BREVO_GUIDE_DOI_TEMPLATE_ID: '12' })).toEqual({ listId: 3, templateId: 12 });
    expect(() => guideSettingsFromEnv({ BREVO_GUIDE_LIST_ID: 'abc', BREVO_GUIDE_DOI_TEMPLATE_ID: '12' })).toThrow(/^BREVO_GUIDE_LIST_ID$/);
    expect(() => guideSettingsFromEnv({ BREVO_GUIDE_LIST_ID: '3', BREVO_GUIDE_DOI_TEMPLATE_ID: '-1' })).toThrow(/^BREVO_GUIDE_DOI_TEMPLATE_ID$/);
  });

  it('config: only with a JSON provider on api.brevo.com (the key is never sent elsewhere)', () => {
    expect(guideBrevoConfig(settings, email)?.url).toBe('https://api.brevo.com/v3/contacts/doubleOptinConfirmation');
    expect(guideBrevoConfig(null, email)).toBeNull();
    expect(guideBrevoConfig(settings, null)).toBeNull();
    expect(guideBrevoConfig(settings, { ...email, url: 'https://evil.example/v3/smtp/email' })).toBeNull();
    expect(guideBrevoConfig(settings, { ...email, format: 'form' })).toBeNull();
  });

  it('body: list, DOI template, redirect by language, cleaned attributes', () => {
    expect(guideDoiBody(settings, lead)).toEqual({
      email: 'salma@atlas-test.ma',
      includeListIds: [7],
      templateId: 9,
      redirectionUrl: GUIDE_REDIRECT.ar,
      attributes: { PRENOM: 'Salma b', SECTEUR: 'Atelier / fabrication', SOURCE: 'guide-2027' },
    });
  });

  it('send: one POST with the api-key header; 2xx ok, 5xx / 429 retry, 400 permanent, network retry', async () => {
    const cfg = guideBrevoConfig(settings, email)!;
    const seen: { url: string; headers: Record<string, string>; body: string }[] = [];
    const answer = (status: number) => async (url: string, init: { headers: Record<string, string>; body: string }) => {
      seen.push({ url, headers: init.headers, body: init.body });
      return { ok: status >= 200 && status < 300, status, body: null };
    };
    expect(await sendGuideDoi(cfg, lead, answer(201))).toEqual({ ok: true });
    expect(seen[0]!.url).toBe('https://api.brevo.com/v3/contacts/doubleOptinConfirmation');
    expect(seen[0]!.headers['api-key']).toBe(FAKE_KEY);
    expect(await sendGuideDoi(cfg, lead, answer(204))).toEqual({ ok: true });
    expect(await sendGuideDoi(cfg, lead, answer(503))).toEqual({ ok: false, retry: true, error: 'brevo_503' });
    expect(await sendGuideDoi(cfg, lead, answer(429))).toEqual({ ok: false, retry: true, error: 'brevo_429' });
    expect(await sendGuideDoi(cfg, lead, answer(400))).toEqual({ ok: false, retry: false, error: 'brevo_400' });
    expect(await sendGuideDoi(cfg, lead, async () => { throw new Error(`down ${FAKE_KEY}`); })).toEqual({ ok: false, retry: true, error: 'network' });
  });
});

describe('config and copy policy', () => {
  const base = { DATABASE_URL: 'postgres://x/y', PIN_PEPPER: 'p'.repeat(40), COOKIE_SECURE: 'false', HOST: '127.0.0.1', WEB_ORIGINS: 'http://127.0.0.1:5173' };
  it('defaults: off, 30 tries per IP and hour, 150 Brevo calls a day; a bad id stops the start by name', () => {
    const c = loadConfig(base);
    expect(c.guideBrevo).toBeNull();
    expect(c.guideIpMaxPerHour).toBe(30);
    expect(c.guideBrevoDailyMax).toBe(150);
    expect(loadConfig({ ...base, BREVO_GUIDE_LIST_ID: '3', BREVO_GUIDE_DOI_TEMPLATE_ID: '12' }).guideBrevo).toEqual({ listId: 3, templateId: 12 });
    expect(() => loadConfig({ ...base, BREVO_GUIDE_LIST_ID: 'x', BREVO_GUIDE_DOI_TEMPLATE_ID: '12' })).toThrow(/config_invalid: .*BREVO_GUIDE_LIST_ID/);
  });

  it('auth.guide_leads is classified as never copied into a test company', () => {
    expect(Object.values(skippedTables).flat()).toContain('auth.guide_leads');
    expect(copyTables).not.toContain('auth.guide_leads');
  });
});
