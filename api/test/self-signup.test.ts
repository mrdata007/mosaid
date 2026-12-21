// 1480: Public self-service sign-up API tests.
// Covers: OFF switch (404, nothing created), CORS preflight (OPTIONS) + simple form-urlencoded POST + Access-Control-Allow-Origin,
// GET /verify deleted (404, creates nothing), honeypot/bot checks, validation, neutral duplicate answers with reason sent only to Ali,
// per-IP + verified daily cap + pending cap, 1380 activation outbox retry on mailer failure + staff resend_activation_once,
// mod-97 soft review ('self_signup' with review:true), and full end-to-end flow posting to fake n8n (127.0.0.1) with X-Mosaid-Key.
// 1522: the status route gives the 'ai_data' text; the form's "Données et IA" box is recorded when ticked; Mosaid IA
// text chat is on for the new company (voice stays off). 1523: the box is optional (unticked -> created, AI off).
// 1574: the form's "Formule" (basic | pro | marches, optional, default pro): schema, stored tier, company born on it.
import { createHash, generateKeyPairSync, randomBytes, randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { mintSealedToken } from '../src/admin/activation.js';
import { recordingActivationMailer } from '../src/auth/activation-mail.js';
import { runActivationSender } from '../src/auth/activation-sender.js';
import { purgePendingSelfSignups } from '../src/cli/purge-demo-requests.js';
import type { DbPool } from '../src/db.js';
import { runLifecycleSend, type LifecycleConfig } from '../src/mail/lifecycle-send.js';
import { SELF_SIGNUP_ROUTE, SELF_SIGNUP_STATUS_ROUTE, SELF_SIGNUP_VERIFY_ROUTE, SelfSignupSchema, SIGNUP_FORMULE_TIER, toSignupAiData } from '../src/public/self-signup.js';
import { buildServer } from '../src/server.js';
import { termsIpHash } from '../src/terms/routes.js';
import { fakeSessions, poolFor, testConfig } from './helpers.js';

const SITE = 'https://mosaid.ma';
const APP_URL = 'https://app.mosaid.ma';
const N8N_KEY = 'test-n8n-key-self-signup-0123456789';

const { publicKey: SEAL_PUB, privateKey: SEAL_PRIV } = generateKeyPairSync('rsa', { modulusLength: 2048 });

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
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const n8nCfg = (): LifecycleConfig => ({
  url: `${n8nBase}/webhook/mosaid-lifecycle`,
  demoUrl: `${n8nBase}/webhook/mosaid-demo-lead`,
  key: N8N_KEY,
});

function validMod97Ice(n: number): string {
  const base13 = BigInt(`0025000${String(n).padStart(6, '0')}`);
  const rem = (base13 * 100n) % 97n;
  const check = (97n - rem) % 97n;
  return `${String(base13).padStart(13, '0')}${String(check).padStart(2, '0')}`;
}

/** 1522: the latest published 'ai_data' text (the test template has the seed's fixture; published here if not). */
let aiDoc: { version: number; fr: string; ar: string };
async function loadAiDoc(): Promise<void> {
  const latest = async () =>
    sql<{ version: number; lang: string; sha: string }>(
      `SELECT version, lang, body_sha256 AS sha FROM public.terms_documents
        WHERE kind = 'ai_data' AND version = (SELECT max(version) FROM public.terms_documents WHERE kind = 'ai_data')`,
    );
  let rows = await latest();
  if (rows.length === 0) {
    const text = JSON.stringify({ title: 'IA', summary: 'Résumé.', checkbox: "J'accepte.", popup: 'Activer ?', body: 'Texte.' });
    await sql(`SELECT app.admin_publish_terms('ai_data', 1, 'owner', true, $1::jsonb, $1::jsonb)`, [text]);
    rows = await latest();
  }
  aiDoc = { version: rows[0]!.version, fr: rows.find((r) => r.lang === 'fr')!.sha, ar: rows.find((r) => r.lang === 'ar')!.sha };
}

let seq = 0;
function signupForm(over: Record<string, unknown> = {}) {
  seq += 1;
  const n = String(seq).padStart(6, '0');
  return {
    entreprise: `Atlas Menuiserie ${n} SARL`,
    ice: validMod97Ice(seq),
    metier: 'atelier',
    ville: 'Rabat',
    nom_complet: `Youssef El Amrani ${seq}`,
    email: `youssef.${seq}@atlas-test.ma`,
    telephone: `06 ${String(20000000 + seq).replace(/(\d{2})(\d{2})(\d{2})(\d{2})/, '$1 $2 $3 $4')}`,
    langue: 'fr',
    cgu: 'oui',
    // 1522: the "Données et IA" box ticked on the latest text, in the form's language.
    ia_donnees: 'oui',
    ia_version: String(aiDoc.version),
    ia_langue: over.langue === 'ar' ? 'ar' : 'fr',
    ia_sha256: over.langue === 'ar' ? aiDoc.ar : aiDoc.fr,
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
  await loadAiDoc();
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
  it('returns 404 on status, submit, OPTIONS and verify, and creates nothing', async () => {
    const app = buildServer({
      db: pool,
      config: testConfig({ publicSiteOrigins: [SITE], selfSignupEnabled: false }),
      sessions: fakeSessions({}),
      activationSealKey: SEAL_PUB,
    });
    await app.ready();
    try {
      const st = await app.inject({ method: 'GET', url: SELF_SIGNUP_STATUS_ROUTE, headers: { origin: SITE } });
      expect(st.statusCode).toBe(404);
      expect(st.headers['access-control-allow-origin']).toBe(SITE);

      const opt = await app.inject({ method: 'OPTIONS', url: SELF_SIGNUP_VERIFY_ROUTE, headers: { origin: SITE } });
      expect(opt.statusCode).toBe(404);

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

describe('CORS preflight, GET /verify refused, bot/honeypot, validation, neutral duplicates, and rate limits', () => {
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
        selfSignupPendingMax: 500,
        demoIpMaxPerHour: 100,
      }),
      sessions: fakeSessions({}),
      leadAlert: (msg) => { alerts.push(msg); },
      activationSealKey: SEAL_PUB,
    });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    alerts.length = 0;
  });

  it('answers 204 with CORS headers on OPTIONS preflight for allowed origin, and 403 for unknown origin', async () => {
    const ok = await app.inject({
      method: 'OPTIONS',
      url: SELF_SIGNUP_VERIFY_ROUTE,
      headers: { origin: SITE, 'access-control-request-method': 'POST', 'access-control-request-headers': 'content-type' },
    });
    expect(ok.statusCode).toBe(204);
    expect(ok.headers['access-control-allow-origin']).toBe(SITE);
    expect(ok.headers['access-control-allow-methods']).toContain('POST');
    expect(ok.headers['access-control-allow-headers']).toContain('content-type');

    const bad = await app.inject({
      method: 'OPTIONS',
      url: SELF_SIGNUP_VERIFY_ROUTE,
      headers: { origin: 'https://evil.example' },
    });
    expect(bad.statusCode).toBe(403);
  });

  it('GET /v1/public/signup/verify with a valid token returns 404 and creates NO company (scanner protection)', async () => {
    const f = signupForm();
    await app.inject({ method: 'POST', url: SELF_SIGNUP_ROUTE, headers: { origin: SITE, accept: 'application/json' }, payload: f });
    const out = await sql<{ params: { VERIFY_URL: string } }>(`SELECT params FROM app.lifecycle_event_outbox WHERE event = 'signup_verify' ORDER BY created_at DESC LIMIT 1`);
    const token = out[0]!.params.VERIFY_URL.split('#v=')[1]!;

    const companiesBefore = (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.companies`))[0]!.n;
    const getRes = await app.inject({
      method: 'GET',
      url: `${SELF_SIGNUP_VERIFY_ROUTE}?token=${encodeURIComponent(token)}`,
      headers: { accept: 'application/json' },
    });
    expect(getRes.statusCode).toBe(404);
    const companiesAfter = (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM public.companies`))[0]!.n;
    expect(companiesAfter).toBe(companiesBefore);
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

    const ar = signupForm({ ice: '٠٠١٥٣٥٢٧٥٠٠٠٠٤٠', telephone: '٠٦ ٧٧ ٨٨ ٩٩ ٠٠', langue: 'ar' });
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
    expect(stored[0]).toEqual({ ice: '001535275000040', owner_phone: '+212677889900', lang: 'ar' });
  });

  it('1590: accepts signup with absent or empty ICE ("Je le donnerai plus tard") and stores NULL', async () => {
    const f1 = signupForm();
    delete (f1 as Record<string, unknown>).ice;
    const r1 = await app.inject({
      method: 'POST',
      url: SELF_SIGNUP_ROUTE,
      headers: { origin: SITE, accept: 'application/json' },
      payload: f1,
    });
    expect(r1.statusCode).toBe(200);
    expect(r1.json()).toEqual({ ok: true, status: 'pending' });
    const s1 = await sql<{ ice: string | null; status: string }>(
      `SELECT ice, status FROM auth.self_signups WHERE owner_email = $1`,
      [f1.email],
    );
    expect(s1[0]).toEqual({ ice: null, status: 'pending' });

    const f2 = signupForm({ ice: '   ' });
    const r2 = await app.inject({
      method: 'POST',
      url: SELF_SIGNUP_ROUTE,
      headers: { origin: SITE, accept: 'application/json' },
      payload: f2,
    });
    expect(r2.statusCode).toBe(200);
    const s2 = await sql<{ ice: string | null; status: string }>(
      `SELECT ice, status FROM auth.self_signups WHERE owner_email = $1`,
      [f2.email],
    );
    expect(s2[0]).toEqual({ ice: null, status: 'pending' });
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

  it('enforces per-IP rate limit and separate pending cap with Ali alert', async () => {
    const capAlerts: string[] = [];
    const tight = buildServer({
      db: pool,
      config: testConfig({
        publicSiteOrigins: [SITE],
        webOrigins: [APP_URL],
        selfSignupEnabled: true,
        selfSignupDailyMax: 100,
        selfSignupPendingMax: 1, // already exceeded by previous pending submits today
        demoIpMaxPerHour: 2,
      }),
      sessions: fakeSessions({}),
      leadAlert: (m) => { capAlerts.push(m); },
      activationSealKey: SEAL_PUB,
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
      expect(capAlerts.some((a) => a.includes('pending_max_reached'))).toBe(true);

      await tight.inject({ method: 'POST', url: SELF_SIGNUP_ROUTE, headers: { origin: SITE, accept: 'application/json' }, payload: signupForm() });
      const r3 = await tight.inject({ method: 'POST', url: SELF_SIGNUP_ROUTE, headers: { origin: SITE, accept: 'application/json' }, payload: signupForm() });
      expect(r3.statusCode).toBe(429);
      expect(r3.json()).toEqual({ code: 'rate_limited' });
    } finally {
      await tight.close();
    }
  });
});

describe('full path, 1380 activation outbox retry + staff resend, and mod-97 review:true flow', () => {
  it('completes full self-signup -> 1380 activation outbox retry on failure -> staff resend -> fake n8n on 127.0.0.1', async () => {
    const cfg = n8nCfg();
    const app = buildServer({
      db: pool,
      config: testConfig({
        publicSiteOrigins: [SITE],
        webOrigins: [APP_URL],
        selfSignupEnabled: true,
        selfSignupDailyMax: 500,
        selfSignupPendingMax: 5000,
        demoIpMaxPerHour: 100,
      }),
      sessions: fakeSessions({}),
      activationSealKey: SEAL_PUB,
    });
    await app.ready();
    try {
      // 1. Submit pending sign-up (simple CORS form-urlencoded)
      const f = signupForm({ metier: 'btp', ville: 'Tanger', langue: 'fr' });
      const sub = await app.inject({
        method: 'POST',
        url: SELF_SIGNUP_ROUTE,
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', origin: SITE },
        payload: new URLSearchParams(Object.entries(f).map(([k, v]) => [k, String(v)])).toString(),
      });
      expect(sub.statusCode).toBe(200);
      expect(sub.headers['access-control-allow-origin']).toBe(SITE);

      // Ops lifecycle sender (app_mailer) posts 'signup_verify' to fake n8n
      expect((await runLifecycleSend({ db: t.db, config: cfg }, { dryRun: false })).done).toBe(1);
      expect(n8nHits).toHaveLength(1);
      const svHit = n8nHits[0]!;
      expect(svHit.path).toBe('/webhook/mosaid-lifecycle');
      expect(svHit.headers['x-mosaid-key']).toBe(N8N_KEY);
      const token = (svHit.body.params as Record<string, string>).VERIFY_URL!.split('#v=')[1]!;

      // 2. Verify via simple CORS form-urlencoded POST
      const ver = await app.inject({
        method: 'POST',
        url: SELF_SIGNUP_VERIFY_ROUTE,
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', origin: SITE },
        payload: new URLSearchParams({ token }).toString(),
      });
      expect(ver.statusCode).toBe(200);
      expect(ver.headers['access-control-allow-origin']).toBe(SITE);
      expect(ver.json()).toEqual({ ok: true, status: 'verified' });

      // Single use: replay returns 400
      const replay = await app.inject({
        method: 'POST',
        url: SELF_SIGNUP_VERIFY_ROUTE,
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', origin: SITE },
        payload: new URLSearchParams({ token }).toString(),
      });
      expect(replay.statusCode).toBe(400);

      // 3. 1380 activation outbox: mailer failure retries (not lost!), then succeeds on retry
      const fakeMailer = recordingActivationMailer(true);
      const dummyProvider = { url: 'https://unused.example', key: 'k', authHeader: 'api-key', authValue: '{{key}}', from: 'no-reply@mosaid.ma', body: '{}', format: 'json' as const };
      fakeMailer.failWith = 'mail_send_status:503';
      const firstTry = await runActivationSender({ pool, key: SEAL_PRIV, provider: dummyProvider, appUrl: APP_URL, mailer: fakeMailer });
      expect(firstTry).toEqual({ sent: 0, failed: 0, retried: 1 });
      expect(fakeMailer.sent).toHaveLength(0);

      // Outbox row is still pending for retry with sealed_token intact; backdate next_try_at and succeed
      await sql(`UPDATE auth.activation_outbox SET next_try_at = now() - interval '1 minute' WHERE done_at IS NULL`);
      fakeMailer.failWith = null;
      const secondTry = await runActivationSender({ pool, key: SEAL_PRIV, provider: dummyProvider, appUrl: APP_URL, mailer: fakeMailer });
      expect(secondTry).toEqual({ sent: 1, failed: 0, retried: 0 });
      expect(fakeMailer.sent).toHaveLength(1);
      expect(fakeMailer.sent[0]).toMatchObject({ kind: 'link', to: f.email, company: f.entreprise, lang: 'fr' });

      // Staff can also re-issue the link with the existing 1380 staff.resend_activation_once
      const ssRow = (await sql<{ company_id: string; owner_user_id: string }>(`SELECT company_id::text, owner_user_id::text FROM auth.self_signups WHERE owner_email = $1`, [f.email]))[0]!;
      const staffTok = sha256(randomBytes(32).toString('base64url'));
      const staffId = (await sql<{ id: string }>(
        `INSERT INTO staff.staff_users (email, display_name, role, pw_hash, pw_salt, pw_temporary) VALUES ($1, 'Ali', 'admin', $2, $3, false) RETURNING id::text AS id`,
        [`ali-${randomUUID().slice(0, 6)}@mosaid.ma`, 'a'.repeat(64), 'b'.repeat(32)],
      ))[0]!.id;
      await sql(`INSERT INTO staff.sessions (token_hash, staff_id, expires_at) VALUES ($1, $2, now() + interval '1 hour')`, [staffTok, staffId]);
      const reminted = mintSealedToken(SEAL_PUB);
      const resendRes = await sql<{ r: { activation: { linkId: string } } }>(
        `SELECT staff.resend_activation_once($1, $2, $3, $4, $5, $6, 7, NULL, 'Owner requested new link') AS r`,
        [staffTok, randomUUID(), ssRow.company_id, ssRow.owner_user_id, reminted.hash, reminted.sealed],
      );
      expect(resendRes[0]!.r.activation.linkId).toBeTruthy();

      // 4. Ops lifecycle sender posts 'self_signup' to fake n8n (/webhook/mosaid-demo-lead)
      expect((await runLifecycleSend({ db: t.db, config: cfg }, { dryRun: false })).done).toBe(1);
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
        company_id: ssRow.company_id,
      });
      expect(ssHit.body.review).toBeUndefined();

      // 5. Mod-97 failing ICE -> identical public answers, queues 'self_signup' with review:true and company_id:null
      const reviewForm = signupForm({ ice: '003189472000054' }); // fails mod-97
      const rSub = await app.inject({
        method: 'POST',
        url: SELF_SIGNUP_ROUTE,
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', origin: SITE },
        payload: new URLSearchParams(Object.entries(reviewForm).map(([k, v]) => [k, String(v)])).toString(),
      });
      expect(rSub.statusCode).toBe(200);
      expect(rSub.json()).toEqual({ ok: true, status: 'pending' });
      await runLifecycleSend({ db: t.db, config: cfg }, { dryRun: false });
      const rToken = (n8nHits[2]!.body.params as Record<string, string>).VERIFY_URL!.split('#v=')[1]!;

      const rVer = await app.inject({
        method: 'POST',
        url: SELF_SIGNUP_VERIFY_ROUTE,
        headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', origin: SITE },
        payload: new URLSearchParams({ token: rToken }).toString(),
      });
      expect(rVer.statusCode).toBe(200);
      expect(rVer.json()).toEqual({ ok: true, status: 'verified' }); // identical public answer

      await runLifecycleSend({ db: t.db, config: cfg }, { dryRun: false });
      const reviewHit = n8nHits[3]!;
      expect(reviewHit.path).toBe('/webhook/mosaid-demo-lead');
      expect(reviewHit.headers['x-mosaid-key']).toBe(N8N_KEY);
      expect(reviewHit.body).toMatchObject({
        company: reviewForm.entreprise,
        name: reviewForm.nom_complet,
        email: reviewForm.email,
        source: 'self_signup',
        ice: '003189472000054',
        verified: true,
        company_id: null,
        review: true,
      });

      // 6. Nightly purge helper removes unconfirmed sign-ups older than 7 days
      const stale = signupForm();
      await app.inject({ method: 'POST', url: SELF_SIGNUP_ROUTE, headers: { origin: SITE, accept: 'application/json' }, payload: stale });
      await sql(`UPDATE auth.self_signups SET created_at = now() - interval '8 days', expires_at = now() - interval '7 days' WHERE owner_email = $1`, [stale.email]);
      expect(await purgePendingSelfSignups(t.db, { dryRun: true })).toBeGreaterThanOrEqual(1);
      expect(await purgePendingSelfSignups(t.db, { dryRun: false })).toBeGreaterThanOrEqual(1);
      expect(await purgePendingSelfSignups(t.db, { dryRun: true })).toBe(0);
    } finally {
      await app.close();
    }
  });
});

describe('1522: "Données et IA" box on the sign-up form, Mosaid IA text chat on for the new company', () => {
  let app: FastifyInstance;
  const PEPPER = testConfig({}).pinPepper;
  const post = (payload: Record<string, unknown>) =>
    app.inject({
      method: 'POST',
      url: SELF_SIGNUP_ROUTE,
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', origin: SITE },
      payload: new URLSearchParams(Object.entries(payload).map(([k, v]) => [k, String(v)])).toString(),
    });
  const stored = (email: string) => sql<{ n: number }>(`SELECT count(*)::int AS n FROM auth.self_signups WHERE owner_email = $1`, [email]);

  beforeAll(async () => {
    app = buildServer({
      db: pool,
      config: testConfig({ publicSiteOrigins: [SITE], webOrigins: [APP_URL], selfSignupEnabled: true, selfSignupDailyMax: 500, selfSignupPendingMax: 5000, demoIpMaxPerHour: 100 }),
      sessions: fakeSessions({}),
      activationSealKey: SEAL_PUB,
    });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it('status gives the published text in both languages, every part the stored sha256 covers', async () => {
    const res = await app.inject({ method: 'GET', url: SELF_SIGNUP_STATUS_ROUTE, headers: { origin: SITE } });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const body = res.json() as { enabled: boolean; aiData: { version: number; draft: boolean; fr: Record<string, string>; ar: Record<string, string> } };
    expect(body.enabled).toBe(true);
    expect(body.aiData.version).toBe(aiDoc.version);
    expect(typeof body.aiData.draft).toBe('boolean');
    for (const lang of ['fr', 'ar'] as const) {
      const x = body.aiData[lang]!;
      expect(x.sha256).toBe(aiDoc[lang]);
      expect(sha256([x.title, x.summary, x.checkbox, x.popup, x.body].join('\n\n'))).toBe(x.sha256);
    }
  });

  it('toSignupAiData: null when no text is published (or a language is missing)', () => {
    expect(toSignupAiData([])).toBeNull();
  });

  it('1523: box not ticked (none of the four fields) -> 200, stored with no acceptance; after confirm: AI off, no acceptance, wall closed', async () => {
    const f = signupForm();
    const { ia_donnees: _a, ia_version: _b, ia_langue: _c, ia_sha256: _d, ...noBox } = f;
    const res = await post(noBox);
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, status: 'pending' });
    const ss = await sql<{ id: string; v: number | null; l: string | null; s: string | null; at: string | null; ip: string | null }>(
      `SELECT id::text, ai_data_version AS v, ai_data_lang AS l, ai_data_sha256 AS s, ai_data_accepted_at::text AS at, ai_data_ip_hash AS ip
         FROM auth.self_signups WHERE owner_email = $1`,
      [f.email],
    );
    expect(ss.map(({ id: _id, ...rest }) => rest)).toEqual([{ v: null, l: null, s: null, at: null, ip: null }]);

    const out = await sql<{ params: { VERIFY_URL: string } }>(
      `SELECT params FROM app.lifecycle_event_outbox WHERE event = 'signup_verify' AND recipient = $1`,
      [f.email],
    );
    const token = out[0]!.params.VERIFY_URL.split('#v=')[1]!;
    const ver = await app.inject({ method: 'POST', url: SELF_SIGNUP_VERIFY_ROUTE, headers: { origin: SITE, accept: 'application/json' }, payload: { token } });
    expect(ver.statusCode).toBe(200);
    const co = (await sql<{ id: string; text_chat: boolean; voice_chat: boolean; wall: boolean }>(
      `SELECT c.id::text, c.text_chat, c.voice_chat, app._terms_ai_data_ok(c.id) AS wall
         FROM auth.self_signups ss JOIN public.companies c ON c.id = ss.company_id WHERE ss.id = $1`,
      [ss[0]!.id],
    ))[0]!;
    expect([co.text_chat, co.voice_chat, co.wall]).toEqual([false, false, false]);
    expect(await sql(`SELECT 1 FROM public.terms_acceptances WHERE company_id = $1 AND kind = 'ai_data'`, [co.id])).toEqual([]);
    expect(await sql(`SELECT 1 FROM public.ai_doc_switches WHERE company_id = $1`, [co.id])).toEqual([]);
  });

  it('1523: the text fields without the box ticked -> 400 invalid_input on ia_donnees, nothing stored (all four or none)', async () => {
    const f = signupForm();
    const { ia_donnees: _x, ...noBox } = f;
    const res = await post(noBox);
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ code: 'invalid_input', fields: ['ia_donnees'] });
    expect((await stored(f.email))[0]!.n).toBe(0);
  });

  it('box ticked without the text it was ticked on -> 400 invalid_input on ia_donnees', async () => {
    const f = signupForm();
    const { ia_sha256: _x, ...noSha } = f;
    const res = await post(noSha);
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ code: 'invalid_input', fields: ['ia_donnees'] });
  });

  it('box ticked on another text -> 400 terms_outdated on ia_donnees, nothing stored', async () => {
    const f = signupForm({ ia_sha256: 'c'.repeat(64) });
    const res = await post(f);
    expect(res.statusCode).toBe(400);
    expect(res.json()).toEqual({ code: 'terms_outdated', fields: ['ia_donnees'] });
    expect((await stored(f.email))[0]!.n).toBe(0);
  });

  it('box ticked -> recorded with the keyed IP hash; after confirm: text chat on, voice off, owner acceptance, wall open', async () => {
    const f = signupForm({ langue: 'ar' });
    const res = await post(f);
    expect(res.statusCode).toBe(200);
    const ss = (await sql<{ id: string; ip: string | null; lang: string }>(
      `SELECT id::text, ai_data_ip_hash AS ip, ai_data_lang AS lang FROM auth.self_signups WHERE owner_email = $1`,
      [f.email],
    ))[0]!;
    expect(ss.lang).toBe('ar');
    expect(ss.ip).toBe(termsIpHash(PEPPER, '127.0.0.1'));

    const out = await sql<{ params: { VERIFY_URL: string } }>(
      `SELECT params FROM app.lifecycle_event_outbox WHERE event = 'signup_verify' AND recipient = $1`,
      [f.email],
    );
    const token = out[0]!.params.VERIFY_URL.split('#v=')[1]!;
    const ver = await app.inject({ method: 'POST', url: SELF_SIGNUP_VERIFY_ROUTE, headers: { origin: SITE, accept: 'application/json' }, payload: { token } });
    expect(ver.statusCode).toBe(200);

    const co = (await sql<{ id: string; text_chat: boolean; voice_chat: boolean; owner: string; wall: boolean }>(
      `SELECT c.id::text, c.text_chat, c.voice_chat, ss.owner_user_id::text AS owner, app._terms_ai_data_ok(c.id) AS wall
         FROM auth.self_signups ss JOIN public.companies c ON c.id = ss.company_id WHERE ss.id = $1`,
      [ss.id],
    ))[0]!;
    expect([co.text_chat, co.voice_chat, co.wall]).toEqual([true, false, true]);
    const acc = await sql<{ user_id: string; lang: string; text_sha256: string }>(
      `SELECT user_id::text, lang, text_sha256 FROM public.terms_acceptances WHERE company_id = $1 AND kind = 'ai_data'`,
      [co.id],
    );
    expect(acc).toEqual([{ user_id: co.owner, lang: 'ar', text_sha256: aiDoc.ar }]);
  });
});

describe('1574: the plan chosen on the form ("Formule")', () => {
  let app: FastifyInstance;
  const post = (payload: Record<string, unknown>) =>
    app.inject({
      method: 'POST',
      url: SELF_SIGNUP_ROUTE,
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', origin: SITE },
      payload: new URLSearchParams(Object.entries(payload).map(([k, v]) => [k, String(v)])).toString(),
    });
  const tierOf = async (email: string) =>
    (await sql<{ plan_tier: string }>(`SELECT plan_tier FROM auth.self_signups WHERE owner_email = $1`, [email])).map((r) => r.plan_tier);

  beforeAll(async () => {
    app = buildServer({
      db: pool,
      config: testConfig({ publicSiteOrigins: [SITE], webOrigins: [APP_URL], selfSignupEnabled: true, selfSignupDailyMax: 500, selfSignupPendingMax: 5000, demoIpMaxPerHour: 100 }),
      sessions: fakeSessions({}),
      activationSealKey: SEAL_PUB,
    });
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it('schema: the three public names, default pro when absent; basic maps to the atelier tier', () => {
    const noPlan = signupForm();
    expect(SelfSignupSchema.parse(noPlan).formule).toBe('pro');
    for (const v of ['basic', 'pro', 'marches'] as const) expect(SelfSignupSchema.parse({ ...noPlan, formule: v }).formule).toBe(v);
    expect(SIGNUP_FORMULE_TIER).toEqual({ basic: 'atelier', pro: 'pro', marches: 'marches' });
    for (const bad of ['atelier', 'Basic', 'PRO', 'marchés', 'entreprise', '', 'trial']) {
      expect(SelfSignupSchema.safeParse({ ...noPlan, formule: bad }).success).toBe(false);
    }
  });

  it('each formule is stored as its tier, and the confirmed company is born on it with a 7-day trial', async () => {
    for (const [formule, tier] of [['basic', 'atelier'], ['pro', 'pro'], ['marches', 'marches']] as const) {
      const f = signupForm({ formule });
      const res = await post(f);
      expect(res.statusCode).toBe(200);
      expect(res.json()).toEqual({ ok: true, status: 'pending' });
      expect(await tierOf(f.email)).toEqual([tier]);
      const out = await sql<{ params: { VERIFY_URL: string } }>(
        `SELECT params FROM app.lifecycle_event_outbox WHERE event = 'signup_verify' AND recipient = $1`,
        [f.email],
      );
      const token = out[0]!.params.VERIFY_URL.split('#v=')[1]!;
      const ver = await app.inject({ method: 'POST', url: SELF_SIGNUP_VERIFY_ROUTE, headers: { origin: SITE, accept: 'application/json' }, payload: { token } });
      expect(ver.statusCode).toBe(200);
      const co = await sql<{ plan_tier: string; plan_state: string; days: number }>(
        `SELECT c.plan_tier, c.plan_state::text, (c.trial_ends_on - app._casablanca_day(now()))::int AS days
           FROM auth.self_signups ss JOIN public.companies c ON c.id = ss.company_id WHERE ss.owner_email = $1`,
        [f.email],
      );
      expect(co).toEqual([{ plan_tier: tier, plan_state: 'trial', days: 7 }]);
    }
  });

  it('no formule (a page cached before the choice) -> Pro', async () => {
    const f = signupForm();
    expect('formule' in f).toBe(false);
    expect((await post(f)).statusCode).toBe(200);
    expect(await tierOf(f.email)).toEqual(['pro']);
  });

  it('anything else -> 400 invalid_input on formule, nothing stored', async () => {
    for (const bad of ['atelier', 'entreprise', 'Marchés', '']) {
      const f = signupForm({ formule: bad });
      const res = await post(f);
      expect(res.statusCode).toBe(400);
      expect(res.json()).toEqual({ code: 'invalid_input', fields: ['formule'] });
      expect(await tierOf(f.email)).toEqual([]);
    }
    const twice = signupForm();
    const res = await app.inject({
      method: 'POST',
      url: SELF_SIGNUP_ROUTE,
      headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', origin: SITE },
      payload: `${new URLSearchParams(Object.entries(twice).map(([k, v]) => [k, String(v)])).toString()}&formule=basic&formule=marches`,
    });
    expect(res.statusCode).toBe(400);
    expect(await tierOf(twice.email)).toEqual([]);
  });
});
