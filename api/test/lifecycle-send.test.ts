// 1457: the lifecycle events sender: the settings, the HTTP call (a fake server on loopback, header X-Mosaid-Key, body shape,
// 10 s timeout signal), retry / failure rules, feature off, the demo lead through the public form, and trial_lock_7d in the billing job.
// No outside network: the only server is the one this file starts on 127.0.0.1. Invented people and addresses only.
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { seedCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { parseLifecycleArgs } from '../src/cli/send-lifecycle-events.js';
import { addDays, billingParams, runBillingMails, type DueRow } from '../src/mail/billing-mails.js';
import { bodyFor, lifecycleConfigFromEnv, postRow, runLifecycleSend, weeklyMoneyMailEnabled, type LifecycleConfig, type OutboxRow } from '../src/mail/lifecycle-send.js';
import { recordingTemplateMailer } from '../src/mail/template-send.js';
import { DEMO_ROUTE } from '../src/public/demo-request.js';
import { buildServer } from '../src/server.js';
import { fakeSessions, poolFor, testConfig } from './helpers.js';
import type { DbPool } from '../src/db.js';

const KEY = 'test-key-never-printed-0123456789';
const SITE = 'https://mosaid.ma';

let t: TestDb;
let pool: DbPool;
let app: FastifyInstance;
let server: http.Server;
let base = '';
interface Hit {
  path: string;
  headers: http.IncomingHttpHeaders;
  body: Record<string, unknown>;
}
let hits: Hit[] = [];
let answer = 200;

const sql = <T extends object>(text: string, params: unknown[] = []) => t.db.query<T>(text, params);
const cfg = (over: Partial<LifecycleConfig> = {}): LifecycleConfig => ({ url: `${base}/webhook/mosaid-lifecycle`, demoUrl: `${base}/webhook/mosaid-demo-lead`, key: KEY, ...over });
const outbox = (event: string) => sql<{ status: string; attempts: number; last_error: string | null; params: Record<string, unknown>; company_id: string | null }>(
  `SELECT status, attempts, last_error, params, company_id FROM app.lifecycle_event_outbox WHERE event = $1 ORDER BY created_at, id`, [event]);

let seq = 0;
async function ownerCompany(opts: { test?: boolean } = {}) {
  seq += 1;
  const co = await seedCompany(t, `Lifecycle API ${seq} SARL`);
  await sql(`INSERT INTO auth.credentials (user_id, email, email_verified_at) VALUES ($1, $2, now())`, [co.userIds.owner, `owner${seq}@mosaid.test`]);
  if (opts.test) await sql(`INSERT INTO app.test_companies (company_id) VALUES ($1)`, [co.companyId]);
  return co;
}
const queue = async (c: { companyId: string; userIds: Record<string, string> }, event: string, key: string, params: Record<string, unknown>) =>
  (await sql<{ ok: boolean }>(`SELECT app._lifecycle_enqueue($1, $2, $3, $4, $5::jsonb) AS ok`, [c.companyId, c.userIds.owner, event, key, JSON.stringify(params)]))[0]!.ok;

beforeAll(async () => {
  server = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => {
      hits.push({ path: req.url ?? '', headers: req.headers, body: JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') as Record<string, unknown> });
      res.statusCode = answer;
      res.setHeader('connection', 'close'); // no socket reuse between tests
      res.end('{}');
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  t = await createTestDb();
  pool = poolFor(t, 2);
  app = buildServer({ db: pool, config: testConfig({ publicSiteOrigins: [SITE], demoIpMaxPerHour: 10_000 }), sessions: fakeSessions({}), demoReceivedMail: () => undefined });
  await app.ready();
}, 240_000);
afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
  await new Promise<void>((r) => server.close(() => r()));
});
beforeEach(async () => {
  hits = [];
  answer = 200;
  // every test starts from an empty queue
  await sql(`DELETE FROM app.lifecycle_event_outbox`);
});

describe('the settings', () => {
  it('off when the key is empty or no URL is set; https only (loopback http allowed for tests); a bad URL names the variable, not its value', () => {
    expect(lifecycleConfigFromEnv({})).toBeNull();
    expect(lifecycleConfigFromEnv({ N8N_LIFECYCLE_URL: 'https://n8n.example/webhook/x', N8N_LIFECYCLE_KEY: '' })).toBeNull();
    expect(lifecycleConfigFromEnv({ N8N_LIFECYCLE_URL: '', N8N_DEMO_LEAD_URL: '', N8N_LIFECYCLE_KEY: KEY })).toBeNull();
    expect(lifecycleConfigFromEnv({ N8N_LIFECYCLE_URL: 'https://n8n.example/webhook/x', N8N_LIFECYCLE_KEY: KEY })).toEqual({ url: 'https://n8n.example/webhook/x', demoUrl: null, key: KEY });
    expect(lifecycleConfigFromEnv({ N8N_DEMO_LEAD_URL: 'http://127.0.0.1:1/x', N8N_LIFECYCLE_KEY: KEY })?.url).toBeNull();
    for (const [name, url] of [['N8N_LIFECYCLE_URL', 'http://n8n.example/x'], ['N8N_LIFECYCLE_URL', 'not a url'], ['N8N_DEMO_LEAD_URL', 'https://user:pw@n8n.example/x']] as const) {
      let msg = '';
      try {
        lifecycleConfigFromEnv({ [name]: url, N8N_LIFECYCLE_KEY: KEY });
      } catch (e) {
        msg = (e as Error).message;
      }
      expect(msg).toBe(name);
    }
  });
  it('the command line: --dry-run only', () => {
    expect(parseLifecycleArgs([])).toEqual({ dryRun: false });
    expect(parseLifecycleArgs(['--dry-run'])).toEqual({ dryRun: true });
    expect(() => parseLifecycleArgs(['--now'])).toThrow('invalid_input');
  });
});

describe('the HTTP call', () => {
  const row = (over: Partial<OutboxRow> = {}): OutboxRow => ({ id: randomUUID(), event: 'welcome_first_login', recipient: 'a@exemple.ma', recipient_name: 'Amina', lang: 'ar', params: { NOM: 'Amina', ENTREPRISE: 'X SARL' }, attempts: 1, ...over });

  it('POSTs {event, email, name, lang, params} with the X-Mosaid-Key header and a 10 s timeout', async () => {
    let seen: { signal?: AbortSignal; headers?: Record<string, string> } = {};
    const fake = async (_u: string, i: { headers: Record<string, string>; body: string; signal: AbortSignal }) => {
      seen = { signal: i.signal, headers: i.headers };
      expect(JSON.parse(i.body)).toEqual({ event: 'welcome_first_login', email: 'a@exemple.ma', name: 'Amina', lang: 'ar', params: { NOM: 'Amina', ENTREPRISE: 'X SARL' } });
      return { ok: true, status: 200 };
    };
    expect(await postRow(cfg(), row(), fake)).toEqual({ ok: true });
    expect(seen.headers?.['X-Mosaid-Key']).toBe(KEY);
    expect(seen.headers?.['content-type']).toBe('application/json');
    expect(seen.signal).toBeInstanceOf(AbortSignal);
  });

  it('through a real local server: the header arrives, the path is the lifecycle one', async () => {
    const r = await postRow(cfg(), row());
    expect(r).toEqual({ ok: true });
    expect(hits).toHaveLength(1);
    expect(hits[0]!.path).toBe('/webhook/mosaid-lifecycle');
    expect(hits[0]!.headers['x-mosaid-key']).toBe(KEY);
  });

  it('a demo lead is the flat body of the lead, to the demo-lead URL', async () => {
    const lead = row({ event: 'demo_lead', params: { request_id: 'r1', created_at: '2026-12-06T10:00:00.000Z', company: 'AB', name: 'A B', phone: '+212612345678', email: 'ab@exemple.ma' } });
    expect(bodyFor(lead)).toEqual({ request_id: 'r1', created_at: '2026-12-06T10:00:00.000Z', company: 'AB', name: 'A B', phone: '+212612345678', email: 'ab@exemple.ma', city: null, trade: null });
    await postRow(cfg(), lead);
    expect(hits[0]!.path).toBe('/webhook/mosaid-demo-lead');
    expect(hits[0]!.headers['x-mosaid-key']).toBe(KEY);
  });

  it('503 / 429 / 408 / no answer are retried; any other 4xx is permanent; no error text carries the key or an address', async () => {
    for (const [status, retry] of [[503, true], [500, true], [429, true], [408, true], [400, false], [404, false], [401, false]] as const) {
      answer = status;
      expect(await postRow(cfg(), row())).toEqual({ ok: false, retry, error: `http_${status}` });
    }
    const boom = async () => {
      throw new Error(`connect failed ${KEY} a@exemple.ma`);
    };
    expect(await postRow(cfg(), row(), boom)).toEqual({ ok: false, retry: true, error: 'network' });
  });
});

describe('weekly money notification', () => {
  const event = 'weekly_money_brief';
  const row: OutboxRow = {
    id: randomUUID(), event, recipient: 'owner@mosaid.test', recipient_name: 'Amina', lang: 'ar',
    params: { NOM: 'Amina', amount: '79995', company_id: randomUUID() }, attempts: 1,
  };
  const expected = { event, email: row.recipient, name: '', lang: 'fr', params: {} };

  // Exercise only the mailer's orchestration here. The DB owns the Monday clock and eligibility checks.
  function senderDb(failEnqueue = false) {
    const calls: string[] = [];
    let claimed: string[] = [];
    const db = {
      async exec(sql: string) { calls.push(sql); },
      async query<T>(sql: string, params: unknown[] = []): Promise<T[]> {
        calls.push(sql);
        if (sql.includes('lifecycle_enqueue_weekly_money') && failEnqueue) throw new Error('enqueue failed');
        if (sql.includes('lifecycle_claim')) {
          claimed = params[1] as string[];
          if (failEnqueue) return [{ ...row, event: 'pin_locked', params: {} }] as T[];
          if (claimed.includes(event)) return [row] as T[];
        }
        return [];
      },
      async close() {},
    };
    return { db, calls, events: () => claimed };
  }

  it('requires explicit activation, a configured lifecycle webhook and a real run', async () => {
    for (const value of [undefined, '', 'off', 'true', 'ON', '1']) expect(weeklyMoneyMailEnabled({ WEEKLY_MONEY_EMAIL: value })).toBe(false);
    for (const config of [null, cfg(), cfg({ weeklyMoney: true, url: null }), cfg({ weeklyMoney: true, key: '' }), cfg({ weeklyMoney: true })]) {
      const fake = senderDb();
      const dryRun = !!(config?.weeklyMoney && config.url && config.key);
      await runLifecycleSend({ db: fake.db, config }, { dryRun });
      expect(fake.calls.join(' ')).not.toContain('lifecycle_enqueue_weekly_money');
      expect(fake.events()).not.toContain(event);
      if (config && !dryRun) expect(await postRow(config, row)).toEqual({ ok: false, retry: true, error: 'off' });
    }
    expect(hits).toHaveLength(0);
  });

  it('enqueues once before claiming and posts only the address and fixed French envelope', async () => {
    const config = lifecycleConfigFromEnv({ N8N_LIFECYCLE_URL: cfg().url!, N8N_LIFECYCLE_KEY: KEY, WEEKLY_MONEY_EMAIL: 'on' });
    const fake = senderDb();
    expect(await runLifecycleSend({ db: fake.db, config }, { dryRun: false })).toMatchObject({ claimed: 1, done: 1 });
    const enqueue = 'SELECT app.lifecycle_enqueue_weekly_money() AS n';
    expect(fake.calls.filter(q => q === enqueue)).toHaveLength(1);
    expect(fake.calls.indexOf(enqueue)).toBeLessThan(fake.calls.findIndex(q => q.includes('lifecycle_claim')));
    expect(fake.events()).toContain(event);
    expect(hits.map(h => [h.path, h.body])).toEqual([['/webhook/mosaid-lifecycle', expected]]);
  });

  it('reports local weekly readiness in dry run without a claim, POST or sensitive values', async () => {
    const url = cfg().url!;
    const enabled = { N8N_LIFECYCLE_URL: url, N8N_LIFECYCLE_KEY: KEY, WEEKLY_MONEY_EMAIL: 'on' };
    for (const [env, ready] of [
      [enabled, true],
      [{ ...enabled, N8N_LIFECYCLE_KEY: '' }, false],
      [{ ...enabled, N8N_LIFECYCLE_URL: '', N8N_DEMO_LEAD_URL: url }, false],
      [{ ...enabled, WEEKLY_MONEY_EMAIL: 'off' }, false],
    ] as const) {
      const fake = senderDb();
      const result = await runLifecycleSend({ db: fake.db, config: lifecycleConfigFromEnv(env) }, { dryRun: true });
      expect(result).toMatchObject({ live: false, weeklyConfigured: ready, claimed: 0 });
      expect(fake.calls.join(' ')).not.toMatch(/lifecycle_(claim|enqueue|promote)/);
      for (const value of [url, KEY, row.recipient]) expect(JSON.stringify(result)).not.toContain(value);
    }
    expect(hits).toHaveLength(0);
  });

  it('rolls back a failed enqueue and still sends unrelated events', async () => {
    const fake = senderDb(true);
    const result = await runLifecycleSend({ db: fake.db, config: cfg({ weeklyMoney: true }) }, { dryRun: false });
    expect(result).toMatchObject({ weeklyEnqueueFailed: true, done: 1 });
    expect(fake.calls).toContain('ROLLBACK');
    expect(fake.events()).not.toContain(event);
    expect(hits.map(h => h.body.event)).toEqual(['pin_locked']);
  });

  it('uses a static French template with one Finance action and the actual opt-out label', () => {
    const html = readFileSync(new URL('../../docs/weekly-money-email-fr.html', import.meta.url), 'utf8');
    expect(html).toContain('lang="fr"');
    expect(html.match(/href="https:\/\/app\.mosaid\.ma[^"]*"/g)).toEqual(['href="https://app.mosaid.ma/a/finance/resume"']);
    expect(html).toContain('Mosaid Finance');
    expect(html).toContain('désactivez « Recevoir le lien du résumé par e-mail le lundi »');
    expect(html).not.toMatch(/\{\{|\b(DH|MAD|centimes)\b|<script/i);
  });
});

describe('the run', () => {
  it('sends a lifecycle event and marks it done; the key is in no row and no summary', async () => {
    const c = await ownerCompany();
    expect(await queue(c, 'pin_locked', 'k:1', { NOM: 'Ali', LOCK_MINUTES: '15' })).toBe(true);
    const s = await runLifecycleSend({ db: t.db, config: cfg() }, { dryRun: false });
    expect(s).toMatchObject({ live: true, claimed: 1, done: 1, retry: 0, failed: 0 });
    expect(hits).toHaveLength(1);
    expect(hits[0]!.body).toEqual({ event: 'pin_locked', email: `owner${seq}@mosaid.test`, name: expect.any(String), lang: 'fr', params: { NOM: 'Ali', LOCK_MINUTES: '15' } });
    expect((await outbox('pin_locked'))[0]).toMatchObject({ status: 'done', attempts: 1, last_error: null });
    const dump = JSON.stringify(s) + JSON.stringify(await sql(`SELECT * FROM app.lifecycle_event_outbox`));
    expect(dump).not.toContain(KEY);
    // a second run has nothing to send
    expect(await runLifecycleSend({ db: t.db, config: cfg() }, { dryRun: false })).toMatchObject({ claimed: 0 });
    expect(hits).toHaveLength(1);
  });

  it('a refused send is retried later (not at once), a permanent refusal is failed', async () => {
    const c = await ownerCompany();
    await queue(c, 'pin_locked', 'k:retry', { NOM: 'A' });
    answer = 503;
    expect(await runLifecycleSend({ db: t.db, config: cfg() }, { dryRun: false })).toMatchObject({ claimed: 1, done: 0, retry: 1, failed: 0 });
    expect((await outbox('pin_locked'))[0]).toMatchObject({ status: 'pending', attempts: 1, last_error: 'http_503' });
    // backoff: the next run, right after, claims nothing
    expect(await runLifecycleSend({ db: t.db, config: cfg() }, { dryRun: false })).toMatchObject({ claimed: 0 });
    await sql(`UPDATE app.lifecycle_event_outbox SET next_attempt_at = now() - interval '1 second'`);
    answer = 200;
    expect(await runLifecycleSend({ db: t.db, config: cfg() }, { dryRun: false })).toMatchObject({ claimed: 1, done: 1 });
    expect((await outbox('pin_locked'))[0]).toMatchObject({ status: 'done', attempts: 2 });

    await queue(c, 'pin_locked', 'k:perm', { NOM: 'A' });
    answer = 400;
    expect(await runLifecycleSend({ db: t.db, config: cfg() }, { dryRun: false })).toMatchObject({ claimed: 1, retry: 0, failed: 1 });
  });

  it('feature off (no key / no URL) or dry run: nothing is posted, nothing is claimed, the rows wait', async () => {
    const c = await ownerCompany();
    await queue(c, 'pin_locked', 'k:off', { NOM: 'A' });
    for (const s of [await runLifecycleSend({ db: t.db, config: null }, { dryRun: false }), await runLifecycleSend({ db: t.db, config: cfg() }, { dryRun: true })]) {
      expect(s).toMatchObject({ live: false, claimed: 0, done: 0, due: 1 });
      expect(s.counts).toEqual({ pending: 1 });
    }
    expect(hits).toHaveLength(0);
    expect((await outbox('pin_locked'))[0]).toMatchObject({ status: 'pending', attempts: 0 });
  });

  it('only the events of a configured URL are taken: no demo-lead URL = the leads wait, the lifecycle events go', async () => {
    const c = await ownerCompany();
    await queue(c, 'pin_locked', 'k:mix', { NOM: 'A' });
    const lead = randomUUID();
    await sql(`INSERT INTO public.demo_requests (id, first_name, last_name, email, company_size, company_name, ice) VALUES ($1, 'A', 'B', 'ab2@exemple.ma', '1-10', 'AB SARL', '001234567000091')`, [lead]);
    const s = await runLifecycleSend({ db: t.db, config: cfg({ demoUrl: null }) }, { dryRun: false });
    expect(s).toMatchObject({ claimed: 1, done: 1 });
    expect((await outbox('demo_lead'))[0]!.status).toBe('pending');
    expect(await runLifecycleSend({ db: t.db, config: cfg({ url: null }) }, { dryRun: false })).toMatchObject({ claimed: 1, done: 1 });
    expect(hits.map((h) => h.path)).toEqual(['/webhook/mosaid-lifecycle', '/webhook/mosaid-demo-lead']);
  });

  it('a test company\'s event is never queued, so never posted', async () => {
    const c = await ownerCompany({ test: true });
    expect(await queue(c, 'pin_locked', 'k:test', { NOM: 'A' })).toBe(false);
    expect(await runLifecycleSend({ db: t.db, config: cfg() }, { dryRun: false })).toMatchObject({ claimed: 0 });
    expect(hits).toHaveLength(0);
  });
});

describe('login-path candidates', () => {
  it('a new session only notes a candidate; the sender run promotes it and posts the welcome (also an off run promotes, a dry run does not)', async () => {
    const c = await ownerCompany();
    const dev = (await sql<{ id: string }>(`INSERT INTO public.enrolled_devices (company_id, label, user_id, enrolled_by) VALUES ($1, 'Navigateur', $2, $2) RETURNING id::text AS id`, [c.companyId, c.userIds.owner]))[0]!.id;
    await sql(`INSERT INTO auth.sessions (token_hash, user_id, company_id, device_id, expires_at) VALUES (encode(sha256(convert_to(gen_random_uuid()::text, 'UTF8')), 'hex'), $1, $2, $3, now() + interval '1 hour')`, [c.userIds.owner, c.companyId, dev]);
    expect(await outbox('welcome_first_login')).toHaveLength(0); // nothing read or queued in the login itself
    await runLifecycleSend({ db: t.db, config: cfg() }, { dryRun: true });
    expect(await sql(`SELECT 1 FROM app.lifecycle_candidates WHERE user_id = $1`, [c.userIds.owner])).toHaveLength(1);
    const s = await runLifecycleSend({ db: t.db, config: cfg() }, { dryRun: false });
    expect(s.done).toBeGreaterThanOrEqual(1);
    expect(hits.some((h) => h.body.event === 'welcome_first_login' && h.headers['x-mosaid-key'] === KEY)).toBe(true);
    expect(await sql(`SELECT 1 FROM app.lifecycle_candidates WHERE user_id = $1`, [c.userIds.owner])).toHaveLength(0);
  });
});

describe('demo lead through the public form', () => {
  let n = 0;
  const form = (over: Record<string, string> = {}) => {
    n += 1;
    return new URLSearchParams({ prenom: 'Salma', nom: 'Bennani', email: `lead.${n}@exemple.ma`, taille: '11-50', entreprise: 'Exemple Travaux SARL', ice: '001234567000089', site_web: '', js: '1', ville: 'Rabat', metier: 'btp', ...over }).toString();
  };
  const post = (payload: string) =>
    app.inject({ method: 'POST', url: DEMO_ROUTE, headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', origin: SITE }, payload });

  it('a NEW stored request is queued and posted once; a duplicate, a bot and a refusal queue nothing', async () => {
    const f = form();
    expect((await post(f)).json()).toEqual({ ok: true, status: 'received' });
    expect((await post(f)).json()).toEqual({ ok: true, status: 'already_received' });
    expect((await post(form({ site_web: 'http://spam' }))).statusCode).toBe(200);
    expect((await post(form({ email: 'pas-un-email' }))).statusCode).toBe(400);
    const q = await outbox('demo_lead');
    expect(q).toHaveLength(1);
    expect(q[0]!.company_id).toBeNull();
    await runLifecycleSend({ db: t.db, config: cfg() }, { dryRun: false });
    expect(hits).toHaveLength(1);
    expect(hits[0]!.path).toBe('/webhook/mosaid-demo-lead');
    expect(hits[0]!.headers['x-mosaid-key']).toBe(KEY);
    expect(hits[0]!.body).toEqual({
      request_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      created_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
      company: 'Exemple Travaux SARL',
      name: 'Salma Bennani',
      phone: null,
      email: expect.stringMatching(/^lead\.\d+@exemple\.ma$/),
      city: 'Rabat',
      trade: 'btp',
    });
  });
});

describe('trial_lock_7d in the billing job', () => {
  const today = async () => (await sql<{ d: string }>(`SELECT app._casablanca_day(now())::text AS d`))[0]!.d;
  async function lockCompany(test = false) {
    const c = await ownerCompany({ test });
    const tend = addDays(await today(), -23);
    await sql(`UPDATE public.companies SET plan_state = 'trial', trial_ends_on = $2::date, created_at = now() - interval '60 days' WHERE id = $1`, [c.companyId, tend]);
    return { c, tend };
  }

  it('queues the event once (a second run, even on the catch-up day, adds nothing), with the lock dates as dd/mm/yyyy', async () => {
    const { c, tend } = await lockCompany();
    const m = recordingTemplateMailer();
    const s = await runBillingMails({ db: t.db, mailer: m, lifecycleOn: true }, { dryRun: false });
    expect(s.byKind.trial_lock_7d).toBeGreaterThanOrEqual(1);
    const q = await sql<{ params: Record<string, string>; company_id: string }>(`SELECT params, company_id FROM app.lifecycle_event_outbox WHERE event = 'trial_lock_7d' AND company_id = $1`, [c.companyId]);
    expect(q).toHaveLength(1);
    const dd = (iso: string) => iso.split('-').reverse().join('/');
    expect(q[0]!.params).toEqual({ NOM: expect.any(String), ENTREPRISE: c.companyId ? expect.stringMatching(/^Lifecycle API/) : '', READONLY_LAST_DAY: dd(addDays(tend, 29)), LOCK_DATE: dd(addDays(tend, 30)) });
    expect(m.sent.filter((x) => x.template === 'trial-lock-7d')).toHaveLength(0); // never through the job's own mailer
    expect((await sql(`SELECT state FROM app.billing_mail_log WHERE company_id = $1 AND kind = 'trial_lock_7d'`, [c.companyId]))).toEqual([{ state: 'sent' }]);
    await runBillingMails({ db: t.db, mailer: m, lifecycleOn: true, day: undefined }, { dryRun: false });
    expect(await sql(`SELECT 1 FROM app.lifecycle_event_outbox WHERE event = 'trial_lock_7d' AND company_id = $1`, [c.companyId])).toHaveLength(1);
  });

  it('lifecycle off: not claimed (counted noTemplate), and it goes out once the sender is on; dry run: preview only; test company: nothing', async () => {
    const { c } = await lockCompany();
    const test = await lockCompany(true);
    const m = recordingTemplateMailer();
    const off = await runBillingMails({ db: t.db, mailer: m }, { dryRun: false });
    expect(off.noTemplate).toBeGreaterThanOrEqual(1);
    expect(await sql(`SELECT 1 FROM app.billing_mail_log WHERE company_id = $1`, [c.companyId])).toHaveLength(0);
    const dry = await runBillingMails({ db: t.db, mailer: m, lifecycleOn: true }, { dryRun: true });
    expect(dry.preview).toBeGreaterThanOrEqual(1);
    expect(await sql(`SELECT 1 FROM app.billing_mail_log WHERE company_id = $1`, [c.companyId])).toHaveLength(0);
    await runBillingMails({ db: t.db, mailer: m, lifecycleOn: true }, { dryRun: false });
    expect(await sql(`SELECT 1 FROM app.lifecycle_event_outbox WHERE event = 'trial_lock_7d' AND company_id = $1`, [c.companyId])).toHaveLength(1);
    expect(await sql(`SELECT 1 FROM app.lifecycle_event_outbox WHERE company_id = $1`, [test.c.companyId])).toHaveLength(0);
  });

  it('the params of the kind are the template\'s four and nothing else', () => {
    const row = { company_id: 'x', kind: 'trial_lock_7d', anchor: '2026-12-01', company_name: 'X SARL', owner_name: 'Amina', owner_email: 'a@exemple.ma', lang: 'fr', trial_ends_on: '2026-12-01' } as unknown as DueRow;
    expect(Object.keys(billingParams(row, '2026-12-24')).sort()).toEqual(['ENTREPRISE', 'LOCK_DATE', 'NOM', 'READONLY_LAST_DAY']);
  });
});
