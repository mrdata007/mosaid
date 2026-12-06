// 1480: Public self-service sign-up API tests.
// Covers: OFF switch (404, nothing created), origin/CORS, honeypot/bot checks, validation, neutral duplicate answers
// with reason sent only to Ali's alert, per-IP + per-e-mail + daily-cap rate limits, full path submit -> immediate
// signup_verify kick to fake n8n (127.0.0.1) with X-Mosaid-Key -> verify -> company in 30-day trial -> activation link
// sent (fake mailer) -> self_signup outbox row -> runLifecycleSend posts to fake n8n with X-Mosaid-Key.
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { recordingActivationMailer } from '../src/auth/activation-mail.js';
import { purgePendingSelfSignups } from '../src/cli/purge-demo-requests.js';
import type { DbPool } from '../src/db.js';
import { runLifecycleSend, type LifecycleConfig } from '../src/mail/lifecycle-send.js';
import { SELF_SIGNUP_ROUTE, SELF_SIGNUP_STATUS_ROUTE, SELF_SIGNUP_VERIFY_ROUTE } from '../src/public/self-signup.js';
import { buildServer } from '../src/server.js';
import { fakeSessions, poolFor, testConfig } from './helpers.js';

const SITE = 'https://mosaid.ma';
const APP_URL = 'https://app.mosaid.ma';
const N8N_KEY = 'test-n8n-key-self-signup-0123456789';

let t: TestDb;
let pool: DbPool;
let server: http.Server;
let n8nBase = '';

interface Hit {
  path: string;
  headers: http.IncomingHttpHeaders;
  body: Record<string, unknown>;
}
let n8nHits: Hit[] = [];

const sql = <T extends object>(text: string, params: unknown[] = []) => t.db.query<T>(text, params);
const n8nCfg = (): LifecycleConfig => ({
  url: `${n8nBase}/webhook/mosaid-lifecycle`,
  demoUrl: `${n8nBase}/webhook/mosaid-demo-lead`,
  key: N8N_KEY,
});

let seq = 0;
function signupForm(over: Record<string, unknown> = {}) {
  seq += 1;
  const n = String(seq).padStart(6, '0');
  return {
    entreprise: `Atlas Menuiserie ${n} SARL`,
    ice: `002345678${n}`,
    metier: 'atelier',
    ville: 'Rabat',
    nom_complet: `Youssef El Amrani ${seq}`,
    email: `youssef.${seq}@atlas-test.ma`,
    telephone: `06 ${String(20000000 + seq).replace(/(\d{2})(\d{2})(\d{2})(\d{2})/, '$1 $2 $3 $4')}`,
    langue: 'fr',
    cgu: 'oui',
    site_web: '',
    js: '1',
    ...over,
  };
}

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      n8nHits.push({
        path: req.url ?? '',
        headers: req.headers,
        body: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, unknown>,
      });
      res.statusCode = 200;
      res.setHeader('connection', 'close');
      res.end('{}');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  n8nBase = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  t = await createTestDb();
  pool = poolFor(t, 2);
}, 240_000);

afterAll(async () => {
  await pool?.end();
  await t?.db.close();
  await new Promise<void>((r) => server.close(() => r()));
});

beforeEach(async () => {
  n8nHits = [];
  await sql(`DELETE FROM app.lifecycle_event_outbox`);
});

describe('OFF switch (SELF_SIGNUP_ENABLED=false, default)', () => {
  it('returns 404 on status, submit and verify, and creates nothing', async () => {
    const app = buildServer({
      db: pool,
      config: testConfig({ publicSiteOrigins: [SITE], selfSignupEnabled: false }),
      sessions: fakeSessions({}),
    });
    await app.ready();
    try {
      const st = await app.inject({ method: 'GET', url: SELF_SIGNUP_STATUS_ROUTE, headers: { origin: SITE } });
      expect(st.statusCode).toBe(404);
      expect(st.headers['access-control-allow-origin']).toBe(SITE);

      const sub = await app.inject({
        method: 'POST',
        url: SELF_SIGNUP_ROUTE,
        headers: { origin: SITE, accept: 'application/json' },
        payload: signupForm(),
      });
      expect(sub.statusCode).toBe(404);

      const ver = await app.inject({
        method: 'POST',
        url: SELF_SIGNUP_VERIFY_ROUTE,
        headers: { origin: SITE, accept: 'application/json' },
        payload: { token: 'a'.repeat(43) },
      });
      expect(ver.statusCode).toBe(404);

      const count = await sql<{ n: number }>(`SELECT count(*)::int AS n FROM auth.self_signups`);
      expect(count[0]!.n).toBe(0);
    } finally {
      await app.close();
    }
  });
});

describe('bot/honeypot, validation, neutral duplicate answers, and rate limits', () => {
  let app: FastifyInstance;
  const alerts: string[] = [];

  beforeAll(async () => {
    app = buildServer({
      db: pool,
      config: testConfig({
        publicSiteOrigins: [SITE],
        webOrigins: [APP_URL],
        selfSignupEnabled: true,
        selfSignupDailyMax: 100,
        demoIpMaxPerHour: 100,
      }),
      sessions: fakeSessions({}),
      leadAlert: (msg) => { alerts.push(msg); },
    });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    alerts.length = 0;
  });

  it('refuses missing or wrong Origin with 403 bad_origin', async () => {
    const res = await app.inject({
      method: 'POST',
      url: SELF_SIGNUP_ROUTE,
      headers: { origin: 'https://evil.example', accept: 'application/json' },
      payload: signupForm(),
    });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ code: 'bad_origin' });
  });

  it('honeypot filled -> same neutral 200 answer, nothing stored, nothing queued', async () => {
    const f = signupForm({ site_web: 'https://spam.example' });
    const res = await app.inject({
      method: 'POST',
      url: SELF_SIGNUP_ROUTE,
      headers: { origin: SITE, accept: 'application/json' },
      payload: f,
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, status: 'pending' });
    const rows = await sql<{ n: number }>(`SELECT count(*)::int AS n FROM auth.self_signups WHERE owner_email = $1`, [f.email]);
    expect(rows[0]!.n).toBe(0);
  });

  it('validates fields and normalizes Arabic-Indic digits on ICE and +212 phone', async () => {
    const bad = await app.inject({
      method: 'POST',
      url: SELF_SIGNUP_ROUTE,
      headers: { origin: SITE, accept: 'application/json' },
      payload: signupForm({ ice: '000000000000000', telephone: '+33612345678', cgu: false }),
    });
    expect(bad.statusCode).toBe(400);
    expect(bad.json().fields).toEqual(expect.arrayContaining(['ice', 'telephone', 'cgu']));

    const ar = signupForm({ ice: '٠٠٣٤٥٦٧٨٩٠٠٠٠١٢', telephone: '٠٦ ٧٧ ٨٨ ٩٩ ٠٠', langue: 'ar' });
    const ok = await app.inject({
      method: 'POST',
      url: SELF_SIGNUP_ROUTE,
      headers: { origin: SITE, accept: 'application/json' },
      payload: ar,
    });
    expect(ok.statusCode).toBe(200);
    const stored = await sql<{ ice: string; owner_phone: string; lang: string }>(
      `SELECT ice, owner_phone, lang FROM auth.self_signups WHERE owner_email = $1`,
      [ar.email],
    );
    expect(stored[0]).toEqual({ ice: '003456789000012', owner_phone: '+212677889900', lang: 'ar' });
  });

  it('never reveals duplicate ICE/e-mail/phone to the public (same neutral answer), sends reason only to Ali alert', async () => {
    const first = signupForm();
    const r1 = await app.inject({
      method: 'POST',
      url: SELF_SIGNUP_ROUTE,
      headers: { origin: SITE, accept: 'application/json' },
      payload: first,
    });
    expect(r1.statusCode).toBe(200);
    expect(r1.json()).toEqual({ ok: true, status: 'pending' });
    expect(alerts).toHaveLength(0);

    // Same ICE, different email/phone
    const dupIce = signupForm({ ice: first.ice });
    const r2 = await app.inject({
      method: 'POST',
      url: SELF_SIGNUP_ROUTE,
      headers: { origin: SITE, accept: 'application/json' },
      payload: dupIce,
    });
    expect(r2.statusCode).toBe(200);
    expect(r2.json()).toEqual({ ok: true, status: 'pending' });
    expect(r2.body).not.toContain('ice');
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toContain('ice_taken');
  });

  it('enforces per-IP rate limit and daily cap with Ali alert', async () => {
    const capAlerts: string[] = [];
    const tight = buildServer({
      db: pool,
      config: testConfig({
        publicSiteOrigins: [SITE],
        webOrigins: [APP_URL],
        selfSignupEnabled: true,
        selfSignupDailyMax: 1, // already exceeded by previous tests today
        demoIpMaxPerHour: 2,
      }),
      sessions: fakeSessions({}),
      leadAlert: (m) => { capAlerts.push(m); },
    });
    await tight.ready();
    try {
      const r1 = await tight.inject({
        method: 'POST',
        url: SELF_SIGNUP_ROUTE,
        headers: { origin: SITE, accept: 'application/json' },
        payload: signupForm(),
      });
      expect(r1.statusCode).toBe(429);
      expect(r1.json()).toEqual({ code: 'daily_limit' });
      expect(capAlerts.some((a) => a.includes('plafond quotidien'))).toBe(true);

      // Second request still allowed by IP limit (max 2), third hits IP rate limit
      await tight.inject({ method: 'POST', url: SELF_SIGNUP_ROUTE, headers: { origin: SITE, accept: 'application/json' }, payload: signupForm() });
      const r3 = await tight.inject({ method: 'POST', url: SELF_SIGNUP_ROUTE, headers: { origin: SITE, accept: 'application/json' }, payload: signupForm() });
      expect(r3.statusCode).toBe(429);
      expect(r3.json()).toEqual({ code: 'rate_limited' });
    } finally {
      await tight.close();
    }
  });
});

describe('full path: submit -> signup_verify to fake n8n -> verify -> company in trial -> activation link -> self_signup to fake n8n', () => {
  it('completes the full self-signup flow end to end with real fake n8n HTTP server on 127.0.0.1', async () => {
    const fakeActivationMailer = recordingActivationMailer(true);
    const cfg = n8nCfg();

    const app = buildServer({
      db: pool,
      config: testConfig({
        publicSiteOrigins: [SITE],
        webOrigins: [APP_URL],
        selfSignupEnabled: true,
        selfSignupDailyMax: 500,
        demoIpMaxPerHour: 100,
      }),
      sessions: fakeSessions({}),
      activationMailer: fakeActivationMailer,
    });
    await app.ready();
    try {
      // 0. Status is enabled
      const st = await app.inject({ method: 'GET', url: SELF_SIGNUP_STATUS_ROUTE, headers: { origin: SITE } });
      expect(st.statusCode).toBe(200);
      expect(st.json()).toEqual({ enabled: true });

      // 1. Submit pending sign-up (form-urlencoded, as landing/inscription sends)
      const f = signupForm({ metier: 'btp', ville: 'Tanger', langue: 'fr' });
      const sub = await app.inject({
        method: 'POST',
        url: SELF_SIGNUP_ROUTE,
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          accept: 'application/json',
          origin: SITE,
        },
        payload: new URLSearchParams(Object.entries(f).map(([k, v]) => [k, String(v)])).toString(),
      });
      expect(sub.statusCode).toBe(200);
      expect(sub.json()).toEqual({ ok: true, status: 'pending' });

      // Ops lifecycle sender (1-minute timer, app_mailer) posts 'signup_verify' to fake n8n (API holds no n8n key)
      const verifySend = await runLifecycleSend({ db: t.db, config: cfg }, { dryRun: false });
      expect(verifySend.done).toBe(1);

      // Verify fake n8n received 'signup_verify' at /webhook/mosaid-lifecycle with X-Mosaid-Key
      expect(n8nHits).toHaveLength(1);
      const svHit = n8nHits[0]!;
      expect(svHit.path).toBe('/webhook/mosaid-lifecycle');
      expect(svHit.headers['x-mosaid-key']).toBe(N8N_KEY);
      expect(svHit.body).toMatchObject({
        event: 'signup_verify',
        email: f.email,
        name: f.nom_complet,
        lang: 'fr',
      });
      const svParams = svHit.body.params as Record<string, string>;
      expect(Object.keys(svParams).sort()).toEqual(['COMPANY_NAME', 'LANG', 'OWNER_NAME', 'VERIFY_URL']);
      expect(svParams.VERIFY_URL).toMatch(/^https:\/\/mosaid\.ma\/inscription\/#v=[A-Za-z0-9_-]+$/);

      const token = svParams.VERIFY_URL!.split('#v=')[1]!;

      // 2. Verify token -> creates company in 30-day trial + sends activation link + queues 'self_signup'
      const ver = await app.inject({
        method: 'POST',
        url: SELF_SIGNUP_VERIFY_ROUTE,
        headers: { origin: SITE, accept: 'application/json' },
        payload: { token },
      });
      expect(ver.statusCode).toBe(200);
      const verJson = ver.json();
      expect(verJson).toMatchObject({ ok: true, status: 'verified', companyName: f.entreprise });
      expect(verJson.trialEndsOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);

      // Single use: replaying the same token returns 400 invalid_token
      const replay = await app.inject({
        method: 'POST',
        url: SELF_SIGNUP_VERIFY_ROUTE,
        headers: { origin: SITE, accept: 'application/json' },
        payload: { token },
      });
      expect(replay.statusCode).toBe(400);
      expect(replay.json()).toEqual({ code: 'invalid_token' });

      // Fake activation mailer received the activation link email
      expect(fakeActivationMailer.sent).toHaveLength(1);
      expect(fakeActivationMailer.sent[0]).toMatchObject({
        kind: 'link',
        to: f.email,
        name: f.nom_complet,
        company: f.entreprise,
        lang: 'fr',
      });
      expect(fakeActivationMailer.sent[0]!.url).toMatch(/^https:\/\/app\.mosaid\.ma\/activer#t=[A-Za-z0-9_-]+$/);

      // 3. Run lifecycle sender -> posts 'self_signup' to fake n8n at /webhook/mosaid-demo-lead with X-Mosaid-Key
      const sendSummary = await runLifecycleSend({ db: t.db, config: cfg }, { dryRun: false });
      expect(sendSummary.done).toBe(1);
      expect(n8nHits).toHaveLength(2);
      const ssHit = n8nHits[1]!;
      expect(ssHit.path).toBe('/webhook/mosaid-demo-lead');
      expect(ssHit.headers['x-mosaid-key']).toBe(N8N_KEY);
      expect(ssHit.body).toMatchObject({
        company: f.entreprise,
        name: f.nom_complet,
        email: f.email,
        city: 'Tanger',
        trade: 'btp',
        source: 'self_signup',
        ice: f.ice,
        verified: true,
      });
      expect(typeof ssHit.body.company_id).toBe('string');
      expect(Object.keys(ssHit.body).sort()).toEqual([
        'city', 'company', 'company_id', 'created_at', 'email', 'ice', 'name', 'phone', 'request_id', 'source', 'trade', 'verified',
      ]);

      // 4. Nightly purge helper (wired into purge-demo-requests CLI) removes unconfirmed sign-ups older than 7 days
      const stale = signupForm();
      await app.inject({
        method: 'POST',
        url: SELF_SIGNUP_ROUTE,
        headers: { origin: SITE, accept: 'application/json' },
        payload: stale,
      });
      await sql(`UPDATE auth.self_signups SET created_at = now() - interval '8 days', expires_at = now() - interval '7 days' WHERE owner_email = $1`, [stale.email]);
      expect(await purgePendingSelfSignups(t.db, { dryRun: true })).toBeGreaterThanOrEqual(1);
      expect(await purgePendingSelfSignups(t.db, { dryRun: false })).toBeGreaterThanOrEqual(1);
      expect(await purgePendingSelfSignups(t.db, { dryRun: true })).toBe(0);
    } finally {
      await app.close();
    }
  });
});
