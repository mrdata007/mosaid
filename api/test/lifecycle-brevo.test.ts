// 2026-12-18: the lifecycle e-mails straight to Brevo (no n8n). The template map, French always, the body, the address check,
// Brevo's answers (2xx done, 408 / 429 / 5xx / no answer retried, other 4xx failed at once as brevo_<n>), the choice of path
// (direct when the Brevo settings are there, n8n otherwise, never both), the 3-day wait of trial_started (1572), and the demo
// lead that keeps its n8n path. No outside network: the only server is the one this file starts on 127.0.0.1 (a fake Brevo and
// a fake n8n on two paths). Invented people and addresses only.
import { randomUUID } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { seedCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { ProviderConfig } from '../src/auth/recovery-http.js';
import { ALWAYS_FRENCH, brevoBodyFor, directConfigFromEnv, LIFECYCLE_TEMPLATE_IDS, sendDirect, validEmail, type DirectRow } from '../src/mail/lifecycle-brevo.js';
import { lifecycleConfigFromEnv, postRow, runLifecycleSend, type LifecycleConfig, type OutboxRow } from '../src/mail/lifecycle-send.js';

const BREVO_KEY = 'xkeysib-test-never-printed-0123456789';
const N8N_KEY = 'n8n-test-key-never-printed-0123456789';

let t: TestDb;
let server: http.Server;
let base = '';
interface Hit {
  path: string;
  headers: http.IncomingHttpHeaders;
  body: Record<string, unknown>;
}
let hits: Hit[] = [];
let answer = 201;

const provider = (over: Partial<ProviderConfig> = {}): ProviderConfig => ({
  url: `${base}/v3/smtp/email`,
  key: BREVO_KEY,
  authHeader: 'api-key',
  authValue: '{{key}}',
  body: '{"to":"{{to}}","text":"{{text}}"}',
  from: 'no-reply@mosaid.test',
  format: 'json',
  ...over,
});
const n8n = (over: Partial<LifecycleConfig> = {}): LifecycleConfig => ({ url: `${base}/webhook/mosaid-lifecycle`, demoUrl: `${base}/webhook/mosaid-demo-lead`, key: N8N_KEY, ...over });
const direct = (over: Partial<LifecycleConfig> = {}): LifecycleConfig => ({ ...n8n(), direct: provider(), ...over });
const row = (over: Partial<OutboxRow> = {}): OutboxRow => ({ id: randomUUID(), event: 'signup_verify', recipient: 'amina@exemple.ma', recipient_name: 'Amina B.', lang: 'ar', params: {}, attempts: 1, ...over });

const sql = <T extends object>(text: string, params: unknown[] = []) => t.db.query<T>(text, params);
const outbox = (event: string) => sql<{ id: string; status: string; attempts: number; last_error: string | null; next_attempt_at: Date; created_at: Date }>(
  `SELECT id, status, attempts, last_error, next_attempt_at, created_at FROM app.lifecycle_event_outbox WHERE event = $1 ORDER BY created_at, id`, [event]);

let seq = 0;
async function ownerCompany() {
  seq += 1;
  const co = await seedCompany(t, `Lifecycle Brevo ${seq} SARL`);
  await sql(`INSERT INTO auth.credentials (user_id, email, email_verified_at) VALUES ($1, $2, now())`, [co.userIds.owner, `owner${seq}@mosaid.test`]);
  return co;
}
const queue = async (c: { companyId: string; userIds: Record<string, string> }, event: string, key: string, params: Record<string, unknown>) =>
  (await sql<{ ok: boolean }>(`SELECT app._lifecycle_enqueue($1, $2, $3, $4, $5::jsonb) AS ok`, [c.companyId, c.userIds.owner, event, key, JSON.stringify(params)]))[0]!.ok;
const queueSignup = async (email: string, key: string) =>
  (await sql<{ ok: boolean }>(`SELECT app._lifecycle_enqueue(NULL, NULL, 'signup_verify', $1, $2::jsonb, $3, 'Prospect Test', 'ar') AS ok`,
    [key, JSON.stringify({ OWNER_NAME: 'Prospect Test', COMPANY_NAME: 'Bureau Test SARL', VERIFY_URL: 'https://app.mosaid.test/verify?t=abc&x=1', LANG: 'ar' }), email]))[0]!.ok;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      hits.push({ path: req.url ?? '', headers: req.headers, body: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, unknown> });
      res.statusCode = answer;
      res.setHeader('connection', 'close');
      res.end('{"messageId":"<x@test>"}');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  t = await createTestDb();
}, 240_000);
afterAll(async () => {
  await t?.db.close();
  await new Promise<void>((r) => server.close(() => r()));
});
beforeEach(async () => {
  hits = [];
  answer = 201;
  await sql(`DELETE FROM app.lifecycle_event_outbox`);
});

describe('the template map', () => {
  it('pins the 12 events and their French / Arabic ids; French always', () => {
    expect(LIFECYCLE_TEMPLATE_IDS).toEqual({
      welcome_first_login: { fr: 56, ar: 55 },
      trial_started: { fr: 46, ar: 45 },
      trial_lock_7d: { fr: 52, ar: 51 },
      team_invite: { fr: 44, ar: 43 },
      payment_received: { fr: 32, ar: 31 },
      plan_changed: { fr: 36, ar: 35 },
      plan_chosen_transfer: { fr: 38, ar: 37 },
      inactive_7d: { fr: 16, ar: 15 },
      owner_weekly_summary: { fr: 26, ar: 25 },
      new_device_login: { fr: 18, ar: 17 },
      pin_locked: { fr: 34, ar: 33 },
      signup_verify: { fr: 58, ar: 57 },
    });
    expect(ALWAYS_FRENCH).toBe(true);
  });

  it('every event, in Arabic or French, maps to its French template with its params', () => {
    for (const [event, ids] of Object.entries(LIFECYCLE_TEMPLATE_IDS)) {
      for (const lang of ['ar', 'fr']) {
        const b = brevoBodyFor(provider(), { event, recipient: 'a@exemple.ma', recipient_name: 'Amina', lang, params: { NOM: 'Amina', ENTREPRISE: 'X SARL' } });
        expect(b).toEqual({ body: { to: [{ email: 'a@exemple.ma', name: 'Amina' }], templateId: ids.fr, params: { NOM: 'Amina', ENTREPRISE: 'X SARL' } } });
      }
    }
  });

  it('signup_verify: OWNER_NAME, COMPANY_NAME, VERIFY_URL (escaped for the HTML), LANG forced to fr; no name = address only', () => {
    const b = brevoBodyFor(provider(), { event: 'signup_verify', recipient: ' p@exemple.ma ', recipient_name: '', lang: 'ar',
      params: { OWNER_NAME: 'Ali <b>', COMPANY_NAME: 'A & B {{x}}', VERIFY_URL: 'https://app.mosaid.test/v?t=1&u=2', LANG: 'ar' } });
    expect(b).toEqual({ body: { to: [{ email: 'p@exemple.ma' }], templateId: 58,
      params: { OWNER_NAME: 'Ali &lt;b&gt;', COMPANY_NAME: 'A &amp; B x', VERIFY_URL: 'https://app.mosaid.test/v?t=1&amp;u=2', LANG: 'fr' } } });
  });

  it('MAIL_TEMPLATE_IDS may override one id (brevo.ts key "lifecycle-<event>-<lang>")', () => {
    const b = brevoBodyFor(provider({ templates: { 'lifecycle-signup-verify-fr': 99 } }), { event: 'signup_verify', recipient: 'a@exemple.ma', recipient_name: '', lang: 'fr', params: {} });
    expect('body' in b && b.body.templateId).toBe(99);
  });

  it('a malformed address is refused (permanent)', () => {
    for (const bad of ['', 'a', 'a@b', 'a b@exemple.ma', 'a@exemple', '<a@exemple.ma>', 'a@exemple..ma', 'a,b@exemple.ma', 'a@@exemple.ma']) expect(validEmail(bad)).toBe(false);
    for (const good of ['a@exemple.ma', 'prenom.nom+x@sous.domaine.co.ma']) expect(validEmail(good)).toBe(true);
    expect(brevoBodyFor(provider(), { event: 'pin_locked', recipient: 'not-an-address', recipient_name: '', lang: 'fr', params: {} })).toEqual({ error: 'bad_email' });
  });
});

describe('the settings', () => {
  const env = { RECOVERY_EMAIL_URL: 'https://api.brevo.test/v3/smtp/email', RECOVERY_EMAIL_KEY: BREVO_KEY, RECOVERY_EMAIL_AUTH: 'api-key: {{key}}' };
  it('direct when the Brevo settings are there; n8n (unchanged) when they are not; LIFECYCLE_MAIL_VIA=n8n forces n8n', () => {
    const n8nEnv = { N8N_LIFECYCLE_URL: 'https://n8n.example/webhook/x', N8N_LIFECYCLE_KEY: N8N_KEY };
    expect(lifecycleConfigFromEnv(n8nEnv)).toEqual({ url: 'https://n8n.example/webhook/x', demoUrl: null, key: N8N_KEY });
    expect(lifecycleConfigFromEnv({ ...n8nEnv, ...env })?.direct).toMatchObject({ url: env.RECOVERY_EMAIL_URL, authHeader: 'api-key' });
    expect(lifecycleConfigFromEnv(env)).toMatchObject({ url: null, demoUrl: null, key: '', direct: { url: env.RECOVERY_EMAIL_URL } });
    expect(lifecycleConfigFromEnv({ ...n8nEnv, ...env, LIFECYCLE_MAIL_VIA: 'n8n' })?.direct).toBeUndefined();
    expect(lifecycleConfigFromEnv({ ...env, LIFECYCLE_MAIL_VIA: 'n8n' })).toBeNull();
    expect(lifecycleConfigFromEnv({})).toBeNull();
  });
  it('bad Brevo settings never stop the n8n path: the NAME is reported, never the value', () => {
    const names: string[] = [];
    const c = lifecycleConfigFromEnv({ N8N_LIFECYCLE_URL: 'https://n8n.example/webhook/x', N8N_LIFECYCLE_KEY: N8N_KEY, RECOVERY_EMAIL_URL: 'http://api.brevo.test/x', RECOVERY_EMAIL_KEY: BREVO_KEY }, (n) => names.push(n));
    expect(c?.direct).toBeUndefined();
    expect(names).toEqual(['RECOVERY_EMAIL_URL']);
    expect(directConfigFromEnv({ ...env, RECOVERY_EMAIL_FORMAT: 'form', RECOVERY_EMAIL_BODY: 'to={{to}}&text={{text}}' })).toEqual({ provider: null, invalid: 'RECOVERY_EMAIL_FORMAT' });
    expect(JSON.stringify(names)).not.toContain(BREVO_KEY);
  });
});

describe('the Brevo call', () => {
  it('POSTs {to, templateId, params} with the api-key header to the Brevo URL; never to n8n', async () => {
    expect(await postRow(direct(), row({ params: { OWNER_NAME: 'Amina', COMPANY_NAME: 'Bureau SARL', VERIFY_URL: 'https://app.mosaid.test/v?t=1' } }))).toEqual({ ok: true });
    expect(hits).toHaveLength(1);
    expect(hits[0]!.path).toBe('/v3/smtp/email');
    expect(hits[0]!.headers['api-key']).toBe(BREVO_KEY);
    expect(hits[0]!.headers['x-mosaid-key']).toBeUndefined();
    expect(hits[0]!.body).toEqual({ to: [{ email: 'amina@exemple.ma', name: 'Amina B.' }], templateId: 58,
      params: { OWNER_NAME: 'Amina', COMPANY_NAME: 'Bureau SARL', VERIFY_URL: 'https://app.mosaid.test/v?t=1' } });
  });

  it('429 / 500 / 503 / 408 / no answer are retried; 400 / 401 / 404 failed at once as brevo_<n>; bad address failed without a call', async () => {
    for (const [code, retry] of [[429, true], [500, true], [503, true], [408, true], [400, false], [401, false], [404, false]] as const) {
      answer = code;
      expect(await sendDirect(provider(), row())).toEqual({ ok: false, retry, error: `brevo_${code}` });
    }
    expect(await sendDirect(provider({ url: 'http://127.0.0.1:1/v3/smtp/email' }), row())).toEqual({ ok: false, retry: true, error: 'network' });
    hits = [];
    expect(await sendDirect(provider(), row({ recipient: 'nope' }))).toEqual({ ok: false, retry: false, error: 'bad_email' });
    expect(hits).toHaveLength(0);
  });

  it('demo_lead and self_signup keep their n8n path (body and header unchanged) even in direct mode', async () => {
    const lead = row({ event: 'demo_lead', params: { request_id: 'r1', created_at: 'x', company: 'C', name: 'N', phone: '0600000000', email: 'n@exemple.ma', city: 'Rabat', trade: 'BTP' } });
    expect(await postRow(direct(), lead)).toEqual({ ok: true });
    expect(hits[0]!.path).toBe('/webhook/mosaid-demo-lead');
    expect(hits[0]!.headers['x-mosaid-key']).toBe(N8N_KEY);
    expect(hits[0]!.body).toEqual(lead.params);
  });
});

describe('the run', () => {
  it('direct: the queued sign-up confirmation goes to Brevo once, done; the next run sends nothing; no key or address in the summary', async () => {
    expect(await queueSignup('prospect@exemple.ma', 'sv:1')).toBe(true);
    const s = await runLifecycleSend({ db: t.db, config: direct() }, { dryRun: false });
    expect(s).toMatchObject({ live: true, via: 'brevo', claimed: 1, done: 1, retry: 0, failed: 0 });
    expect(hits.map((h) => h.path)).toEqual(['/v3/smtp/email']);
    expect(hits[0]!.body).toMatchObject({ to: [{ email: 'prospect@exemple.ma', name: 'Prospect Test' }], templateId: 58,
      params: { OWNER_NAME: 'Prospect Test', COMPANY_NAME: 'Bureau Test SARL', VERIFY_URL: 'https://app.mosaid.test/verify?t=abc&amp;x=1', LANG: 'fr' } });
    expect((await outbox('signup_verify'))[0]).toMatchObject({ status: 'done', attempts: 1, last_error: null });
    expect(await runLifecycleSend({ db: t.db, config: direct() }, { dryRun: false })).toMatchObject({ claimed: 0 });
    expect(hits).toHaveLength(1);
    const dump = JSON.stringify(s);
    expect(dump).not.toContain(BREVO_KEY);
    expect(dump).not.toContain('prospect@');
  });

  it('direct: 429 retried later with the backoff, then sent; 400 failed at once with brevo_400 (the run exits with a failure)', async () => {
    const c = await ownerCompany();
    await queue(c, 'pin_locked', 'k:429', { NOM: 'A', LOCK_MINUTES: '15' });
    answer = 429;
    expect(await runLifecycleSend({ db: t.db, config: direct() }, { dryRun: false })).toMatchObject({ claimed: 1, retry: 1, failed: 0 });
    expect((await outbox('pin_locked'))[0]).toMatchObject({ status: 'pending', attempts: 1, last_error: 'brevo_429' });
    expect(await runLifecycleSend({ db: t.db, config: direct() }, { dryRun: false })).toMatchObject({ claimed: 0 });
    await sql(`UPDATE app.lifecycle_event_outbox SET next_attempt_at = now() - interval '1 second'`);
    answer = 201;
    expect(await runLifecycleSend({ db: t.db, config: direct() }, { dryRun: false })).toMatchObject({ claimed: 1, done: 1 });
    await queue(c, 'pin_locked', 'k:400', { NOM: 'A' });
    answer = 400;
    expect(await runLifecycleSend({ db: t.db, config: direct() }, { dryRun: false })).toMatchObject({ claimed: 1, retry: 0, failed: 1 });
    expect((await outbox('pin_locked'))[1]).toMatchObject({ status: 'failed', last_error: 'brevo_400' });
    expect(hits.every((h) => h.path === '/v3/smtp/email')).toBe(true);
  });

  it('a malformed stored address is failed for good, nothing is called', async () => {
    expect(await queueSignup('bad address@exemple', 'sv:bad')).toBe(true);
    expect(await runLifecycleSend({ db: t.db, config: direct() }, { dryRun: false })).toMatchObject({ claimed: 1, failed: 1 });
    expect((await outbox('signup_verify'))[0]).toMatchObject({ status: 'failed', last_error: 'bad_email' });
    expect(hits).toHaveLength(0);
  });

  it('no direct settings: the n8n path, unchanged (n8n body and header, plain claim)', async () => {
    expect(await queueSignup('prospect2@exemple.ma', 'sv:n8n')).toBe(true);
    const s = await runLifecycleSend({ db: t.db, config: n8n() }, { dryRun: false });
    expect(s).toMatchObject({ via: 'n8n', claimed: 1, done: 1 });
    expect(hits.map((h) => h.path)).toEqual(['/webhook/mosaid-lifecycle']);
    expect(hits[0]!.body).toMatchObject({ event: 'signup_verify', email: 'prospect2@exemple.ma', lang: 'ar' });
  });

  it('direct mode: a demo lead still goes to the n8n demo-lead webhook, the lifecycle e-mail to Brevo (one path each)', async () => {
    const c = await ownerCompany();
    await queue(c, 'welcome_first_login', 'k:w', { NOM: 'A', ENTREPRISE: 'X' });
    const lead = randomUUID();
    await sql(`INSERT INTO public.demo_requests (id, first_name, last_name, email, company_size, company_name, ice) VALUES ($1, 'A', 'B', 'ab9@exemple.ma', '1-10', 'AB SARL', '001234567000093')`, [lead]);
    expect(await runLifecycleSend({ db: t.db, config: direct() }, { dryRun: false })).toMatchObject({ claimed: 2, done: 2 });
    expect(hits.map((h) => h.path).sort()).toEqual(['/v3/smtp/email', '/webhook/mosaid-demo-lead']);
    expect(hits.find((h) => h.path === '/v3/smtp/email')!.body).toMatchObject({ templateId: 56 });
  });

  it('direct: trial_started waits 3 days after its event, then goes (template 46); it expires 3 days after it was due', async () => {
    const c = await ownerCompany();
    await queue(c, 'trial_started', 'k:ts', { NOM: 'A', ENTREPRISE: 'X' });
    expect(await runLifecycleSend({ db: t.db, config: direct() }, { dryRun: false })).toMatchObject({ claimed: 0 });
    const [held] = await outbox('trial_started');
    expect(held).toMatchObject({ status: 'pending', attempts: 0 });
    expect(new Date(held!.next_attempt_at).getTime() - new Date(held!.created_at).getTime()).toBe(3 * 86_400_000);
    // 2 days later: still waiting
    await sql(`UPDATE app.lifecycle_event_outbox SET created_at = created_at - interval '2 days', next_attempt_at = next_attempt_at - interval '2 days'`);
    expect(await runLifecycleSend({ db: t.db, config: direct() }, { dryRun: false })).toMatchObject({ claimed: 0 });
    // 3 days and a minute later: due, sent once, French template
    await sql(`UPDATE app.lifecycle_event_outbox SET created_at = created_at - interval '1 day 1 minute', next_attempt_at = next_attempt_at - interval '1 day 1 minute'`);
    expect(await runLifecycleSend({ db: t.db, config: direct() }, { dryRun: false })).toMatchObject({ claimed: 1, done: 1 });
    expect(hits).toHaveLength(1);
    expect(hits[0]!.body).toMatchObject({ templateId: 46 });

    // A row that was never sent and is more than 6 days old expires; at 4 days (not yet tried) it is sent at once.
    await queue(c, 'trial_started', 'k:ts-old', { NOM: 'A' });
    await queue(c, 'trial_started', 'k:ts-4d', { NOM: 'A' });
    await sql(`UPDATE app.lifecycle_event_outbox SET created_at = now() - interval '7 days' WHERE dedupe_key = 'k:ts-old'`);
    await sql(`UPDATE app.lifecycle_event_outbox SET created_at = now() - interval '4 days' WHERE dedupe_key = 'k:ts-4d'`);
    expect(await runLifecycleSend({ db: t.db, config: direct() }, { dryRun: false })).toMatchObject({ claimed: 1, done: 1 });
    expect((await sql<{ status: string }>(`SELECT status FROM app.lifecycle_event_outbox WHERE dedupe_key = 'k:ts-old'`))[0]!.status).toBe('expired');
    // Other events keep their 3-day expiry.
    await queue(c, 'pin_locked', 'k:pl-old', { NOM: 'A' });
    await sql(`UPDATE app.lifecycle_event_outbox SET created_at = now() - interval '4 days' WHERE dedupe_key = 'k:pl-old'`);
    expect(await runLifecycleSend({ db: t.db, config: direct() }, { dryRun: false })).toMatchObject({ claimed: 0 });
    expect((await sql<{ status: string }>(`SELECT status FROM app.lifecycle_event_outbox WHERE dedupe_key = 'k:pl-old'`))[0]!.status).toBe('expired');
  });

  it('n8n mode: trial_started is not held (n8n does its own wait), so no double wait', async () => {
    const c = await ownerCompany();
    await queue(c, 'trial_started', 'k:ts-n8n', { NOM: 'A' });
    expect(await runLifecycleSend({ db: t.db, config: n8n() }, { dryRun: false })).toMatchObject({ claimed: 1, done: 1 });
    expect(hits[0]!.path).toBe('/webhook/mosaid-lifecycle');
  });
});
