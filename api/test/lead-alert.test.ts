// Phone alerts (ntfy) for new leads: demo requests and new companies. No database, no network:
// a fake pool and a fake fetch. The alert never blocks or breaks the request.
import Fastify, { type FastifyInstance } from 'fastify';
import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import { afterEach, describe, expect, it } from 'vitest';
import { registerAdminOnboardingRoutes } from '../src/admin/onboarding-routes.js';
import type { OnboardingPort } from '../src/admin/onboarding-port.js';
import type { AdminConfig } from '../src/admin/config.js';
import type { DbConn, DbPool } from '../src/db.js';
import { isTestCompanyName, makeLeadAlert, type Fetch } from '../src/lead-alert.js';
import { DEMO_ROUTE, registerDemoRequestRoute } from '../src/public/demo-request.js';

const SITE = 'https://mosaid.ma';
const URL_ = 'https://ntfy.sh/secret-topic-123';
const tick = () => new Promise((r) => setTimeout(r, 20));

interface Call { url: string; headers: Record<string, string>; body: string }
function fakeFetch(mode: 'ok' | 'down' | 'hang' = 'ok') {
  const calls: Call[] = [];
  const f: Fetch = (url, init) => {
    calls.push({ url, headers: init.headers, body: init.body });
    if (mode === 'down') return Promise.reject(new Error(`connect ECONNREFUSED ${url}`));
    if (mode === 'hang') return new Promise((_r, rej) => init.signal.addEventListener('abort', () => rej(Object.assign(new Error('x'), { name: 'AbortError' }))));
    return Promise.resolve({ ok: true, status: 200 });
  };
  return { f, calls };
}
function logSink() {
  const lines: string[] = [];
  return { lines, log: { warn: (o: object, m: string) => void lines.push(`${m} ${JSON.stringify(o)}`) } };
}

function fakePool(result: () => string): DbPool {
  const conn: DbConn = {
    async query<T>(sql: string): Promise<T[]> {
      if (sql.includes('submit_demo_request')) return [{ r: result() }] as T[];
      if (sql.includes('staff.session')) return [{ role: 'admin', must_change_password: false }] as T[];
      return [];
    },
    release() {},
  };
  return { connect: async () => conn, end: async () => {} };
}

const apps: FastifyInstance[] = [];
afterEach(async () => {
  while (apps.length) await apps.pop()!.close();
});

async function demoApp(opts: { alert: ReturnType<typeof makeLeadAlert>; result?: () => string; max?: number }) {
  const app = Fastify();
  apps.push(app);
  await app.register(rateLimit, { global: false });
  registerDemoRequestRoute(app, { pool: fakePool(opts.result ?? (() => 'received')), origins: [SITE], ipMaxPerHour: opts.max ?? 1000, alert: opts.alert });
  await app.ready();
  return app;
}
let n = 0;
const body = (over: Record<string, string> = {}) =>
  new URLSearchParams({ prenom: 'Salma', nom: 'Bennani', email: `s${++n}@exemple.ma`, taille: '11-50', entreprise: 'Exemple Travaux SARL', ice: '001234567000089', site_web: '', js: '1', ...over }).toString();
const post = (app: FastifyInstance, payload: string) =>
  app.inject({ method: 'POST', url: DEMO_ROUTE, headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json', origin: SITE }, payload });

describe('makeLeadAlert', () => {
  it('does nothing when the URL is unset or blank', async () => {
    const { f, calls } = fakeFetch();
    makeLeadAlert(undefined, logSink().log, f)('x');
    makeLeadAlert('  ', logSink().log, f)('x');
    await tick();
    expect(calls).toEqual([]);
  });
  it('POSTs the text with Title, Tags and Click headers', async () => {
    const { f, calls } = fakeFetch();
    makeLeadAlert(URL_, logSink().log, f)('Bonjour');
    await tick();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ url: URL_, body: 'Bonjour', headers: { Title: 'Mosaid - nouvelle demande', Click: 'https://admin.mosaid.ma/' } });
  });
  it('supports optional title override without changing default', async () => {
    const { f, calls } = fakeFetch();
    makeLeadAlert(URL_, logSink().log, f)('Document en echec', { title: 'Mosaid - WhatsApp capture', tags: 'warning' });
    await tick();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      url: URL_,
      body: 'Document en echec',
      headers: { Title: 'Mosaid - WhatsApp capture', Tags: 'warning', Click: 'https://admin.mosaid.ma/' },
    });
  });
  it('a failing server is logged without the URL and never throws', async () => {
    const { f } = fakeFetch('down');
    const s = logSink();
    expect(() => makeLeadAlert(URL_, s.log, f)('x')).not.toThrow();
    await tick();
    expect(s.lines).toHaveLength(1);
    expect(s.lines[0]).toContain('lead_alert_failed');
    expect(s.lines[0]).not.toContain('secret-topic');
  });
  it('gives up after 3 s (the request is aborted)', async () => {
    const { f } = fakeFetch('hang');
    const s = logSink();
    makeLeadAlert(URL_, s.log, f)('x');
    await new Promise((r) => setTimeout(r, 3100));
    expect(s.lines[0]).toContain('AbortError');
  }, 10_000);
  it('test-like company names are recognised', () => {
    for (const x of ['Test SARL', 'test-company', '[TEST] Alpha', 'CI company', 'swarm-12', 'Seed demo', 'QA Atelier']) expect(isTestCompanyName(x), x).toBe(true);
    for (const x of ['Atelier Alpha', 'Contestable SARL', 'Digital Services']) expect(isTestCompanyName(x), x).toBe(false);
  });
});

describe('demo request alert', () => {
  it('sends ONE alert on a new request: company and size only, no personal data', async () => {
    const { f, calls } = fakeFetch();
    const app = await demoApp({ alert: makeLeadAlert(URL_, logSink().log, f) });
    const res = await post(app, body());
    expect(res.statusCode).toBe(200);
    await tick();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.body).toBe('Nouvelle demande de démo : Exemple Travaux SARL (11-50)');
    for (const secret of ['Salma', 'Bennani', '@exemple.ma', '001234567000089']) expect(calls[0]!.body).not.toContain(secret);
  });
  it('no alert for a duplicate', async () => {
    const { f, calls } = fakeFetch();
    const app = await demoApp({ alert: makeLeadAlert(URL_, logSink().log, f), result: () => 'already_received' });
    expect((await post(app, body())).json()).toEqual({ ok: true, status: 'already_received' });
    await tick();
    expect(calls).toEqual([]);
  });
  it('no alert for a honeypot, an invalid body, a bad origin or a 429', async () => {
    const { f, calls } = fakeFetch();
    const app = await demoApp({ alert: makeLeadAlert(URL_, logSink().log, f), max: 4 });
    expect((await post(app, body({ site_web: 'http://spam' }))).statusCode).toBe(200);
    expect((await post(app, body({ email: 'pas-un-email' }))).statusCode).toBe(400);
    const noOrigin = await app.inject({ method: 'POST', url: DEMO_ROUTE, headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, payload: body() });
    expect(noOrigin.statusCode).toBe(403);
    expect((await post(app, body())).statusCode).toBe(200); // 4th try: a real one, alerts
    expect((await post(app, body())).statusCode).toBe(429);
    await tick();
    expect(calls).toHaveLength(1);
  });
  it('no alert when the URL is unset', async () => {
    const { f, calls } = fakeFetch();
    const app = await demoApp({ alert: makeLeadAlert('', logSink().log, f) });
    expect((await post(app, body())).statusCode).toBe(200);
    await tick();
    expect(calls).toEqual([]);
  });
  it('still answers 200 when ntfy is down', async () => {
    const { f, calls } = fakeFetch('down');
    const app = await demoApp({ alert: makeLeadAlert(URL_, logSink().log, f) });
    const res = await post(app, body());
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ ok: true, status: 'received' });
    await tick();
    expect(calls).toHaveLength(1);
  });
});

describe('new company alert', () => {
  const ID = '11111111-1111-4111-8111-111111111111';
  const cfg = { ipMax: 1000, loginIpMax: 1000, appUrl: 'https://app.mosaid.ma' } as AdminConfig;
  const sheet = { login: '+212600000002', temporaryPassword: 'x', expiresAt: '2026-12-20T10:00:00.000Z' };
  const port = (replay: boolean): OnboardingPort =>
    ({
      createCompany: async () => ({ companyId: ID, ownerUserId: ID, adminUserId: ID, trialEndsOn: '2026-12-20', demoRequestId: null, sheet: replay ? null : sheet }),
    }) as unknown as OnboardingPort;

  async function adminApp(alert: ReturnType<typeof makeLeadAlert>, replay = false) {
    const app = Fastify();
    apps.push(app);
    await app.register(cookie);
    await app.register(rateLimit, { global: false });
    registerAdminOnboardingRoutes(app, { pool: fakePool(() => 'received'), config: cfg, port: port(replay), alert });
    await app.ready();
    return app;
  }
  const create = (app: FastifyInstance, companyName: string) =>
    app.inject({
      method: 'POST',
      url: '/admin/v1/companies',
      headers: { cookie: '__Host-mo_adm=' + 'a'.repeat(43), 'content-type': 'application/json' },
      payload: { clientEventId: ID, reason: 'Commande signée, appel de contrôle fait', companyName, owner: { name: 'Ali Test', phone: '0600000001' }, admin: { name: 'Sara Test', phone: '0600000002' } },
    });

  it('one alert for a new company, with its name and nothing else', async () => {
    const { f, calls } = fakeFetch();
    const res = await create(await adminApp(makeLeadAlert(URL_, logSink().log, f)), 'Atelier Alpha');
    expect(res.statusCode).toBe(200);
    await tick();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.body).toBe("Nouveau compte d'essai : Atelier Alpha");
  });
  it('no alert for a replay, for a test-named company, or when ntfy is unset', async () => {
    const { f, calls } = fakeFetch();
    expect((await create(await adminApp(makeLeadAlert(URL_, logSink().log, f), true), 'Atelier Alpha')).statusCode).toBe(200);
    expect((await create(await adminApp(makeLeadAlert(URL_, logSink().log, f)), 'Test SARL')).statusCode).toBe(200);
    expect((await create(await adminApp(makeLeadAlert('', logSink().log, f)), 'Atelier Beta')).statusCode).toBe(200);
    await tick();
    expect(calls).toEqual([]);
  });
  it('still answers 200 when ntfy is down', async () => {
    const { f } = fakeFetch('down');
    expect((await create(await adminApp(makeLeadAlert(URL_, logSink().log, f)), 'Atelier Alpha')).statusCode).toBe(200);
  });
});
