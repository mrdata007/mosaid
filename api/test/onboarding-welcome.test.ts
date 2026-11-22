import { readFile } from 'node:fs/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SessionAnswer, SessionAnswerWithWelcome, WebSessionAnswer } from '@erp/contract';
import { openPg } from '../../db/src/db.js';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { dbSessions, sha256hex } from '../src/auth/session.js';
import { SESSION_PROOF_HEADER } from '../src/auth/session-proof.js';
import { adminEnrolment } from '../src/cli/create-company.js';
import type { DbPool } from '../src/db.js';
import { runBatch } from '../src/executor.js';
import { REGISTRY } from '../src/registry/index.js';
import { buildServer } from '../src/server.js';
import { authApp, newSecret, post, type AuthApp } from './auth-helpers.js';
import { fakeSessions, onPg, poolFor, testConfig } from './helpers.js';

const PIN = '483920';
const optIn = '/v1/auth/login?welcome=1';
const claimPath = '/v1/op/onboarding.welcome_once';
let db: TestDb;
let company: SeededCompany;
let pool: DbPool;
let harness: AuthApp;

beforeAll(async () => {
  db = await createTestDb();
  company = await seedCompany(db, 'Synthetic welcome company');
  pool = poolFor(db, 8);
  harness = await authApp(pool);
}, 60_000);

afterAll(async () => {
  await harness?.app.close();
  await pool?.end();
  await db?.db.close();
});

async function enrol(userId: string, options: { other?: SeededCompany; choosePin?: boolean; shop?: boolean } = {}) {
  const code = await adminEnrolment(db.db, {
    companyId: (options.other ?? company).companyId, userId, isShop: options.shop ?? false, label: 'Synthetic phone',
  });
  const deviceSecret = newSecret();
  const enrolled = await post(harness.app, '/v1/auth/enrol', { code, deviceSecret });
  expect(enrolled.status).toBe(200);
  if (options.choosePin) {
    expect(await post(harness.app, '/v1/auth/pin', { deviceSecret, pin: PIN })).toEqual({ status: 200, body: { ok: true } });
  }
  return { deviceSecret, pin: PIN };
}

function login(device: { deviceSecret: string; pin: string }, url = optIn) {
  return post(harness.app, url, device);
}

function claim(token: string) {
  return post(harness.app, claimPath, {}, token);
}

function expectClaim(answer: Awaited<ReturnType<typeof claim>>, show: boolean) {
  expect(answer).toEqual({ status: 200, body: { data: { show } } });
}

describe('first human session', () => {
  it('reserves once across companies and does not transfer an unclaimed welcome', async () => {
    const userId = company.userIds.ventes;
    const firstDevice = await enrol(userId, { choosePin: true });
    expect(await login({ ...firstDevice, pin: '583920' })).toMatchObject({ status: 401, body: { code: 'invalid_login' } });
    expect(await db.db.query('SELECT 1 FROM auth.welcome_reservations WHERE user_id = $1', [userId])).toEqual([]);
    const first = await login(firstDevice);
    expect(first.status).toBe(200);
    const issued = SessionAnswerWithWelcome.parse(first.body);
    expect(issued.welcomePending).toBe(true);

    const other = await seedCompany(db, 'Synthetic second membership');
    await db.db.query('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [other.companyId, userId, other.roleIds.ventes]);
    const nextDevice = await enrol(userId, { other });
    const next = await login(nextDevice);
    const later = SessionAnswer.parse(next.body);
    expectClaim(await claim(later.token), false);
    expect(await post(harness.app, claimPath, { sessionId: crypto.randomUUID() }, issued.token))
      .toEqual({ status: 400, body: { code: 'invalid_input' } });

    // A valid resolver session alone carries the claim, without any fresh or old PIN window.
    await db.db.query("UPDATE auth.sessions SET pin_verified_at = now() - interval '2 hours' WHERE token_hash = $1", [sha256hex(issued.token)]);
    expectClaim(await claim(issued.token), true);
    expectClaim(await claim(issued.token), false);
    const oldClient = await login(nextDevice, '/v1/auth/login');
    expect(oldClient.status).toBe(200);
    expect(SessionAnswer.safeParse(oldClient.body).success).toBe(true);
  });

  it('does not allow shop, synthetic, forged context or batch claims', async () => {
    const userId = company.userIds.achats;
    const device = await enrol(userId, { choosePin: true });
    const body = SessionAnswer.parse((await login(device, '/v1/auth/login')).body);
    const shop = (await db.db.query<{ id: string }>("INSERT INTO users (display_name, is_shop_account) VALUES ('Synthetic shop', true) RETURNING id"))[0]!;
    await db.db.query('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [company.companyId, shop.id, company.roleIds.worker]);
    const shopDevice = await enrol(shop.id, { shop: true });
    const shopSession = SessionAnswer.parse((await post(harness.app, '/v1/auth/shop?welcome=1', { deviceSecret: shopDevice.deviceSecret })).body);
    expect(await claim(shopSession.token)).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    expect(await db.db.query('SELECT 1 FROM auth.welcome_reservations WHERE user_id = $1', [shop.id])).toEqual([]);
    await expect(db.asUser({ userId, companyId: company.companyId }, (q) => q('SELECT * FROM auth.welcome_reservations'))).rejects.toThrow(/permission denied/);
    const other = { userId: company.userIds.worker, companyId: company.companyId };
    const wrongDevice = { userId, companyId: company.companyId, deviceId: company.deviceId };
    expect(await db.asUser(other, (q) => q('SELECT app.claim_welcome($1) AS show', [sha256hex(body.token)]))).toEqual([{ show: false }]);
    expect(await db.asUser(wrongDevice, (q) => q('SELECT app.claim_welcome($1) AS show', [sha256hex(body.token)]))).toEqual([{ show: false }]);
    const foreign = await seedCompany(db, 'Synthetic forged context');
    await db.db.query('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [foreign.companyId, userId, foreign.roleIds.worker]);
    expect(await db.asUser({ userId, companyId: foreign.companyId }, (q) => q('SELECT app.claim_welcome($1) AS show', [sha256hex(body.token)]))).toEqual([{ show: false }]);

    const fakeApp = buildServer({
      db: pool, config: testConfig(), sessions: fakeSessions({ context: { ...other, deviceId: company.deviceId } }),
    });
    try {
      expect(await post(fakeApp, claimPath, {}, 'context')).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    } finally {
      await fakeApp.close();
    }
    const entry = REGISTRY.get('onboarding.welcome_once')!;
    await expect(runBatch({ pool, sessions: dbSessions, now: () => new Date() }, body.token, { name: 'me.company', shop: false, stepUp: false }, {},
      (tx) => tx.run(entry, {}), { allowEntry: () => true, commit: true })).rejects.toMatchObject({ code: 'forbidden_role' });
    expectClaim(await claim(body.token), true);
  });

  it('allows self-claim in read-only and blocked plans', async () => {
    const subjects = [company.userIds.owner, company.userIds.admin];
    try {
      for (const [i, days] of [-1, -40].entries()) {
        await db.db.query("UPDATE companies SET plan_state = 'trial', trial_ends_on = app._casablanca_day(now()) + $2::int WHERE id = $1", [company.companyId, days]);
        const loginAnswer = SessionAnswerWithWelcome.parse((await login(await enrol(subjects[i]!, { choosePin: true }))).body);
        expect(loginAnswer.welcomePending).toBe(true);
        expectClaim(await claim(loginAnswer.token), true);
      }
    } finally {
      await db.db.query("UPDATE companies SET trial_ends_on = app._casablanca_day(now()) + 30 WHERE id = $1", [company.companyId]);
    }
  });
});

describe('optional metadata failures', () => {
  it('reservation error leaves login usable and suppresses later sessions', async () => {
    const userId = company.userIds.rh;
    const device = await enrol(userId, { choosePin: true });
    await db.db.exec('ALTER TABLE auth.welcome_reservations ADD CONSTRAINT test_refuse_new_reservations CHECK (first_session_id IS NULL) NOT VALID');
    let firstToken: string;
    try {
      const result = await login(device);
      expect(result.status).toBe(200);
      firstToken = SessionAnswer.parse(result.body).token;
      expect((await post(harness.app, '/v1/op/me.company', {}, firstToken)).status).toBe(200);
      expectClaim(await claim(firstToken), false);
    } finally {
      await db.db.exec('ALTER TABLE auth.welcome_reservations DROP CONSTRAINT test_refuse_new_reservations');
    }
    expect((await post(harness.app, '/v1/auth/logout', {}, firstToken)).status).toBe(200);
    await db.db.query("UPDATE auth.sessions SET expires_at = now() - interval '1 second' WHERE token_hash = $1", [sha256hex(firstToken)]);
    const later = SessionAnswer.parse((await login(device)).body);
    expectClaim(await claim(later.token), false);
    expect(await db.db.query('SELECT 1 FROM auth.welcome_reservations WHERE user_id = $1', [userId])).toEqual([]);
  });

  it('a missing lookup function affects neither web bootstrap nor phone credentials', async () => {
    const phone = await enrol(company.userIds.finance, { choosePin: true });
    const web = await enrol(company.userIds.magasin, { choosePin: true });
    const header = { origin: 'https://app.test.ma', 'x-mosaid-web': '1' };
    const browserDevice = '__Host-mo_dev=' + web.deviceSecret;
    const browser = await harness.app.inject({
      method: 'POST', url: '/v1/web/login', payload: { pin: PIN }, headers: { ...header, cookie: browserDevice },
    });
    expect(browser.statusCode).toBe(200);
    const webToken = browser.cookies.find((v) => v.name === '__Host-mo_sess')!.value;
    const cookie = browserDevice + '; __Host-mo_sess=' + webToken;
    await db.db.exec('ALTER FUNCTION auth.pending_welcome_role(text) RENAME TO test_unavailable_welcome_role');
    try {
      const result = await login(phone);
      expect(result.status).toBe(200);
      const token = SessionAnswer.parse(result.body).token;
      expect((await post(harness.app, '/v1/op/me.company', {}, token)).status).toBe(200);
      const bootstrap = await harness.app.inject({ method: 'GET', url: '/v1/web/session?welcome=1', headers: { ...header, cookie } });
      expect(bootstrap.statusCode).toBe(200);
      expect(WebSessionAnswer.parse(bootstrap.json()).state).toBe('signed_in');
    } finally {
      await db.db.exec('ALTER FUNCTION auth.test_unavailable_welcome_role(text) RENAME TO pending_welcome_role');
    }
    const restored = await harness.app.inject({ method: 'GET', url: '/v1/web/session?welcome=1', headers: { ...header, cookie } });
    expect(restored.json()).toMatchObject({ state: 'signed_in', welcomePending: true });
  });

  it('uses the core auth connections when extra pool acquisitions are unavailable', async () => {
    const co = await seedCompany(db, 'Synthetic saturated pool');
    const phone = await enrol(co.userIds.owner, { other: co, choosePin: true });
    const browser = await enrol(co.userIds.worker, { other: co, choosePin: true });
    const webHeaders = { origin: 'https://app.test.ma', 'x-mosaid-web': '1', cookie: '__Host-mo_dev=' + browser.deviceSecret };
    const browserLogin = await harness.app.inject({ method: 'POST', url: '/v1/web/login', headers: webHeaders, payload: { pin: PIN } });
    expect(browserLogin.statusCode).toBe(200);
    webHeaders.cookie += '; __Host-mo_sess=' + browserLogin.cookies.find((v) => v.name === '__Host-mo_sess')!.value;

    let connections = 0;
    let allowed = 2;
    const saturated = await authApp({
      async connect() {
        connections++;
        if (connections > allowed) throw new Error('no additional auth connection available');
        return pool.connect();
      },
      async end() {},
    });
    try {
      const loggedIn = await post(saturated.app, optIn, phone);
      expect(loggedIn.status).toBe(200);
      expect(SessionAnswerWithWelcome.parse(loggedIn.body).welcomePending).toBe(true);
      expect(connections).toBe(2);

      allowed++;
      const state = await saturated.app.inject({ method: 'GET', url: '/v1/web/session?welcome=1', headers: webHeaders });
      expect(state.statusCode).toBe(200);
      expect(state.json()).toMatchObject({ state: 'signed_in', welcomePending: true });
      expect(connections).toBe(3);
    } finally {
      await saturated.app.close();
    }
  });

  it.skipIf(!onPg)('does not wait for an unrelated onboarding table lock', async () => {
    const device = await enrol(company.userIds.driver, { choosePin: true });
    const locker = await openPg(db.url!);
    await locker.exec('BEGIN');
    const abort = new AbortController();
    let firstToken: string;
    try {
      await locker.exec('LOCK TABLE auth.welcome_reservations IN ACCESS EXCLUSIVE MODE');
      const result = await Promise.race([
        login(device),
        delay(1500, undefined, { signal: abort.signal }).then(() => { throw new Error('login waited for the onboarding lock'); }),
      ]);
      expect(result.status).toBe(200);
      firstToken = SessionAnswer.parse(result.body).token;
      expect((await post(harness.app, '/v1/op/me.company', {}, firstToken)).status).toBe(200);
    } finally {
      abort.abort();
      await locker.exec('ROLLBACK');
      await locker.close();
    }
    await db.db.query("UPDATE auth.sessions SET expires_at = now() - interval '1 second' WHERE token_hash = $1", [sha256hex(firstToken)]);
    expectClaim(await claim(SessionAnswer.parse((await login(device)).body).token), false);
  });
});

describe('cutover and serialized issuance', () => {
  it('backfills retained personal and named shared history, including expired and revoked sessions', async () => {
    const historical = company.userIds.rep;
    const pruned = company.userIds.worker;
    const issued = SessionAnswerWithWelcome.parse((await login(await enrol(historical, { choosePin: true }))).body);
    const prunedSession = SessionAnswerWithWelcome.parse((await login(await enrol(pruned, { choosePin: true }))).body);
    const migration = await readFile(new URL('../../db/migrations/0530_first_login_welcome.sql', import.meta.url), 'utf8');
    await db.db.exec('BEGIN');
    try {
      await db.db.exec('DROP TABLE auth.welcome_reservations; DROP FUNCTION auth._reserve_welcome(uuid, uuid); DROP FUNCTION app.claim_welcome(text); DROP FUNCTION auth.pending_welcome_role(text)');
      await db.db.query("UPDATE auth.sessions SET expires_at = now() - interval '1 second', revoked_at = now(), shared = true WHERE token_hash = $1", [sha256hex(issued.token)]);
      await db.db.query('DELETE FROM auth.sessions WHERE token_hash = $1', [sha256hex(prunedSession.token)]);
      await db.db.exec(migration);
      expect(await db.db.query('SELECT user_id, first_session_id, welcomed_at IS NOT NULL AS consumed FROM auth.welcome_reservations WHERE user_id IN ($1, $2)', [historical, pruned]))
        .toEqual([{ user_id: historical, first_session_id: null, consumed: true }]);
      expect(await db.db.query('SELECT count(*)::int AS total FROM auth.welcome_reservations')).toEqual(
        await db.db.query('SELECT count(DISTINCT s.user_id)::int AS total FROM auth.sessions s JOIN users u ON u.id = s.user_id WHERE NOT u.is_shop_account'),
      );
    } finally {
      await db.db.exec('ROLLBACK');
    }
  });

  it('rolls back the reservation together with an uncommitted session', async () => {
    const userId = company.userIds.office;
    const device = await enrol(userId, { choosePin: true });
    await db.db.exec('BEGIN');
    try {
      const deviceHash = sha256hex(device.deviceSecret);
      await db.db.exec('SET LOCAL ROLE app_auth');
      expect(await db.db.query('SELECT 1 FROM auth.begin_login($1)', [deviceHash])).toHaveLength(1);
      const issued = await db.db.query<{ id: string }>('SELECT auth.finish_login($1, true, $2) AS id', [deviceHash, sha256hex(newSecret())]);
      expect(issued[0]?.id).toBeTruthy();
    } finally {
      await db.db.exec('ROLLBACK');
    }
    expect(await db.db.query('SELECT 1 FROM auth.welcome_reservations WHERE user_id = $1', [userId])).toEqual([]);
    const committed = SessionAnswerWithWelcome.parse((await login(device)).body);
    expect(committed.welcomePending).toBe(true);
    expectClaim(await claim(committed.token), true);
  });

  it.skipIf(!onPg)('omits the hint when a related role table is locked', async () => {
    const co = await seedCompany(db, 'Synthetic metadata lock');
    const device = await enrol(co.userIds.owner, { other: co, choosePin: true });
    const locker = await openPg(db.url!);
    const abort = new AbortController();
    let firstToken: string;
    try {
      await locker.exec('BEGIN');
      await locker.exec('LOCK TABLE public.company_roles IN ACCESS EXCLUSIVE MODE');
      const result = await Promise.race([
        login(device),
        delay(1500, undefined, { signal: abort.signal }).then(() => { throw new Error('login waited for the role table'); }),
      ]);
      expect(result.status).toBe(200);
      firstToken = SessionAnswer.parse(result.body).token;
    } finally {
      abort.abort();
      await locker.exec('ROLLBACK');
      await locker.close();
    }
    expectClaim(await claim(firstToken), true);
  });

  it.skipIf(!onPg)('bootstrap reads its pending hint through a locked reservation row', async () => {
    const device = await enrol(company.userIds.checker, { choosePin: true });
    const header = { origin: 'https://app.test.ma', 'x-mosaid-web': '1' };
    const browserDevice = '__Host-mo_dev=' + device.deviceSecret;
    const browser = await harness.app.inject({
      method: 'POST', url: '/v1/web/login', payload: { pin: PIN }, headers: { ...header, cookie: browserDevice },
    });
    expect(browser.statusCode).toBe(200);
    const token = browser.cookies.find((v) => v.name === '__Host-mo_sess')!.value;
    const cookie = browserDevice + '; __Host-mo_sess=' + token;
    const locker = await openPg(db.url!);
    const abort = new AbortController();
    try {
      await locker.exec('BEGIN');
      expect(await locker.query('SELECT 1 FROM auth.welcome_reservations WHERE user_id = $1 FOR UPDATE', [company.userIds.checker])).toHaveLength(1);
      const response = await Promise.race([
        harness.app.inject({ method: 'GET', url: '/v1/web/session?welcome=1', headers: { ...header, cookie } }),
        delay(1500, undefined, { signal: abort.signal }).then(() => { throw new Error('bootstrap waited for the reservation row'); }),
      ]);
      expect(response.statusCode).toBe(200);
      expect(response.json()).toMatchObject({ state: 'signed_in', welcomePending: true });
    } finally {
      abort.abort();
      await locker.exec('ROLLBACK');
      await locker.close();
    }
  });

  it.skipIf(!onPg)('serializes competing device sessions and concurrent claims', async () => {
    const userId = company.userIds.production;
    const firstDevice = await enrol(userId, { choosePin: true });
    const secondDevice = await enrol(userId);
    const firstConnection = await openPg(db.url!);
    const firstToken = newSecret();
    try {
      await firstConnection.exec('BEGIN');
      await firstConnection.exec('SET LOCAL ROLE app_auth');
      const deviceHash = sha256hex(firstDevice.deviceSecret);
      expect(await firstConnection.query('SELECT 1 FROM auth.begin_login($1)', [deviceHash])).toHaveLength(1);
      const issued = await firstConnection.query<{ id: string }>('SELECT auth.finish_login($1, true, $2) AS id', [deviceHash, sha256hex(firstToken)]);
      expect(issued[0]?.id).toBeTruthy();

      // The second route uses its own connections and competes for the still-held credential row.
      // Wait for its transaction to be visibly blocked before committing the first issuance.
      const secondLogin = login(secondDevice);
      try {
        const deadline = Date.now() + 3000;
        while (true) {
          const waiting = await db.db.query<{ blocked: boolean }>(`SELECT EXISTS (
            SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'
              AND query LIKE 'SELECT pin_hash, pin_salt, locked FROM auth.begin_login%'
          ) AS blocked`);
          if (waiting[0]?.blocked) break;
          if (Date.now() > deadline) throw new Error('second session did not contend for the credential lock');
          await delay(15);
        }
      } finally {
        await firstConnection.exec('COMMIT');
      }
      const later = SessionAnswer.parse((await secondLogin).body);
      expectClaim(await claim(later.token), false);
      const claims = await Promise.all([claim(firstToken), claim(firstToken)]);
      expect(claims.map(({ status }) => status)).toEqual([200, 200]);
      expect(claims.map(({ body }) => body.data)).toEqual(expect.arrayContaining([{ show: true }, { show: false }]));
    } finally {
      await firstConnection.close();
    }
  });
});


it('binds a browser claim to the signed-in session observed by bootstrap', async () => {
  const co = await seedCompany(db, 'Synthetic browser switch');
  const webHeaders = { origin: 'https://app.test.ma', 'x-mosaid-web': '1' };
  async function signedIn(userId: string) {
    const device = await enrol(userId, { other: co, choosePin: true });
    const cookie = '__Host-mo_dev=' + device.deviceSecret;
    const issued = await harness.app.inject({
      method: 'POST', url: '/v1/web/login', headers: { ...webHeaders, cookie }, payload: { pin: PIN },
    });
    expect(issued.statusCode).toBe(200);
    return { ...webHeaders, cookie: cookie + '; __Host-mo_sess=' + issued.cookies.find((v) => v.name === '__Host-mo_sess')!.value };
  }
  async function observe(headers: Record<string, string>) {
    const bootstrap = await harness.app.inject({ method: 'GET', url: '/v1/web/session?welcome=1', headers });
    expect(bootstrap.statusCode).toBe(200);
    expect(bootstrap.json()).toMatchObject({ state: 'signed_in', welcomePending: true });
    expect(bootstrap.headers[SESSION_PROOF_HEADER]).toMatch(/^[A-Za-z0-9_-]{43}$/);
    return String(bootstrap.headers[SESSION_PROOF_HEADER]);
  }
  const first = await signedIn(co.userIds.owner);
  const proofA = await observe(first);
  const second = await signedIn(co.userIds.worker);
  const proofB = await observe(second);
  expect(proofA).not.toBe(proofB);
  const submit = (headers: Record<string, string>) => harness.app.inject({
    method: 'POST', url: claimPath, headers, payload: {},
  });
  const stale = await submit({ ...second, [SESSION_PROOF_HEADER]: proofA });
  expect(stale.statusCode).toBe(409);
  expect(stale.json()).toEqual({ code: 'stale' });
  expect((await submit(second)).statusCode).toBe(409);
  expect(await observe(second)).toBe(proofB);
  expect((await submit({ ...second, [SESSION_PROOF_HEADER]: proofB })).json()).toEqual({ data: { show: true } });
  expect((await submit({ ...first, [SESSION_PROOF_HEADER]: proofA })).json()).toEqual({ data: { show: true } });
  const returning = await harness.app.inject({ method: 'GET', url: '/v1/web/session?welcome=1', headers: second });
  expect(WebSessionAnswer.parse(returning.json()).state).toBe('signed_in');
  expect(returning.headers[SESSION_PROOF_HEADER]).toBe(proofB);
});
