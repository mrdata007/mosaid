import { randomUUID } from 'node:crypto';
import type { OnboardingStatus } from '@erp/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { sha256hex } from '../src/auth/session.js';
import { SESSION_PROOF_HEADER } from '../src/auth/session-proof.js';
import type { DbPool } from '../src/db.js';
import { runBatch, type Session, type SessionResolver } from '../src/executor.js';
import { REGISTRY } from '../src/registry/index.js';
import { buildServer } from '../src/server.js';
import { authApp, ownerPhone, post } from './auth-helpers.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let db: TestDb;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let company: SeededCompany;
let isolated: SeededCompany;
let scoped: SeededCompany;
const contexts = new Map<string, Session>();
const sessions: SessionResolver = async (_conn, token) => contexts.get(token) ?? null;

function register(token: string, co: SeededCompany, role: keyof SeededCompany['userIds'], options: Partial<Session> = {}) {
  contexts.set(token, {
    companyId: co.companyId, userId: co.userIds[role], deviceId: co.deviceId, pinVerifiedAt: null, isShop: false, ...options,
  });
}

async function op(name: string, token = 'owner', payload: object = {}) {
  const answer = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: answer.statusCode, body: answer.json() as { data: never; code?: string } };
}

async function data<T = unknown>(name: string, token = 'owner', payload: object = {}): Promise<T> {
  const answer = await op(name, token, payload);
  expect(answer).toMatchObject({ status: 200 });
  return answer.body.data;
}

const status = (token = 'owner') => data<OnboardingStatus>('onboarding.status', token);
const flags = (co = company) => db.asAdmin((q) => q(
  'SELECT hidden, data_later, team_later FROM app.onboarding_flags WHERE company_id = $1', [co.companyId],
));
const step = (s: OnboardingStatus, key: string) => s.steps.find((item) => item.key === key)?.state;
const line = { description: 'Pose fictive', qty: 1, unitPriceCentimes: 10000, vatRateBp: 2000 };
const forbidden = { status: 403, body: { code: 'forbidden_role' } };

beforeAll(async () => {
  db = await createTestDb();
  company = await seedCompany(db, 'Guide synthétique');
  isolated = await seedCompany(db, 'Société isolée');
  scoped = await seedCompany(db, 'Société permissions');
  const connectorDevice = await db.asAdmin(async (q) => {
    const [connector] = await q<{ id: string }>(
      "INSERT INTO enrolled_devices (company_id, label, user_id, enrolled_by, kind) VALUES ($1, 'Sonde', $2, $2, 'connector') RETURNING id",
      [isolated.companyId, isolated.userIds.owner],
    );
    await q('UPDATE memberships SET active = false WHERE company_id = $1 AND user_id <> $2', [company.companyId, company.userIds.owner]);
    await q('UPDATE memberships SET active = false WHERE company_id = $1 AND user_id NOT IN ($2, $3)',
      [scoped.companyId, scoped.userIds.owner, scoped.userIds.admin]);
    await q('DELETE FROM role_permissions WHERE company_id = $1 AND role_id = $2 AND permission_code <> $3',
      [scoped.companyId, scoped.roleIds.admin, 'users.manage']);
    return connector!.id;
  });
  register('owner', company, 'owner');
  register('fresh-pin', company, 'owner', { pinVerifiedAt: new Date() });
  register('foreign', isolated, 'owner');
  register('worker', isolated, 'worker');
  register('shop', isolated, 'owner', { isShop: true });
  register('connector', isolated, 'owner', { deviceId: connectorDevice });
  register('manager', scoped, 'admin');
  register('scoped-owner', scoped, 'owner');
  register('forged-tenant', isolated, 'owner', { companyId: company.companyId });
  pool = poolFor(db, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
});

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await db?.db.close();
});

describe('first-day guide', () => {
  it('evaluates all six owner predicates without creating a guide row', async () => {
    const initial = await status();
    expect(initial).toEqual({
      isOwner: true, hidden: false, done: 0, total: 6,
      steps: [
        { key: 'industry', state: 'open', destinations: ['industry'] },
        { key: 'company', state: 'open', destinations: ['company'] },
        { key: 'data', state: 'open', destinations: ['customer', 'supplier', 'item'] },
        { key: 'team', state: 'open', destinations: ['team'] },
        { key: 'document', state: 'open', destinations: ['quote', 'invoice'] },
        { key: 'phone', state: 'open', destinations: ['phone'] },
      ],
    });

    await data('company.set_legal_details', 'fresh-pin', {
      legalName: 'Atelier Guide SARL', legalForm: 'SARL', capitalCentimes: 10000,
      address: '1 rue fictive', ice: '001234567000089', taxId: '12345678',
      tradeRegister: '45678', tradeRegisterCity: 'Casablanca', professionalTax: '34567890', cnssNumber: '1234567',
    });
    expect(step(await status(), 'company')).toBe('done');

    const { id: customerId } = await data<{ id: string }>('customers.create', 'owner', { name: 'Client fictif' });
    expect(step(await status(), 'data')).toBe('done');
    expect(step(await status('foreign'), 'data')).toBe('open');
    await data('customers.update', 'owner', { customerId, fields: { active: false } });
    expect(step(await status(), 'data')).toBe('open');
    const { id: supplierId } = await data<{ id: string }>('suppliers.create', 'owner', { name: 'Fournisseur fictif' });
    expect(step(await status(), 'data')).toBe('done');
    await data('suppliers.update', 'owner', { supplierId, fields: { active: false } });
    expect(step(await status(), 'data')).toBe('open');
    const { id: baseUnitId } = await data<{ id: string }>('units.save', 'owner', { code: 'essai' });
    const { id: itemId } = await data<{ id: string }>('items.save', 'owner', { name: 'Produit fictif', baseUnitId });
    expect(step(await status(), 'data')).toBe('done');
    await data('items.save', 'owner', { id: itemId, active: false });
    expect(step(await status(), 'data')).toBe('open');
    await data('customers.update', 'owner', { customerId, fields: { active: true } });

    await db.asAdmin(async (q) => {
      await q('UPDATE memberships SET active = true WHERE company_id = $1 AND user_id = $2', [company.companyId, company.userIds.ventes]);
    });
    expect(step(await status(), 'team')).toBe('done');
    await data('customer_open_items.add', 'fresh-pin', {
      clientEventId: randomUUID(), customerId, reference: 'REPORT-001', amountCentimes: 100, date: '2020-01-01',
    });
    expect(step(await status(), 'document')).toBe('open');
    await data('quotes.create', 'owner', { customerId, lines: [line] });
    expect(step(await status(), 'document')).toBe('done');
    expect(step(await status('foreign'), 'document')).toBe('open');

    expect(step(await status(), 'industry')).toBe('open');
    await data('company.set_industry', 'owner', { industries: ['menuiserie'] });
    expect(step(await status(), 'industry')).toBe('done');
    expect(step(await status('foreign'), 'industry')).toBe('open');
    await db.asAdmin((q) => q('UPDATE enrolled_devices SET user_id = $2 WHERE id = $1', [company.deviceId, company.userIds.owner]));
    expect(await status()).toMatchObject({ done: 6, total: 6, hidden: false });
    expect(await flags()).toEqual([]);
    await db.asAdmin((q) => q('UPDATE enrolled_devices SET revoked_at = now() WHERE id = $1', [company.deviceId]));
    expect(await status()).toMatchObject({ done: 5, hidden: false });
    await db.asAdmin((q) => q('UPDATE enrolled_devices SET revoked_at = null WHERE id = $1', [company.deviceId]));

    expect(await data('onboarding.hide')).toEqual({ ok: true });
    expect(await data('onboarding.hide')).toEqual({ ok: true });
    await db.asAdmin((q) => q('UPDATE enrolled_devices SET revoked_at = now() WHERE id = $1', [company.deviceId]));
    expect(await status()).toMatchObject({ done: 5, hidden: true });
    expect(step(await status(), 'phone')).toBe('open');
  });

  it('uses only permitted destinations and rejects injected scope and unauthorized actors', async () => {
    expect(await status('manager')).toEqual({
      isOwner: false, hidden: false, done: 1, total: 1,
      steps: [{ key: 'team', state: 'done', destinations: ['team'] }],
    });
    expect(await flags(scoped)).toEqual([]);
    expect(await op('onboarding.hide', 'manager')).toEqual(forbidden);
    expect(await op('onboarding.set_later', 'manager', { key: 'data', later: true })).toEqual(forbidden);
    expect(await data('onboarding.set_later', 'manager', { key: 'team', later: true })).toEqual({ ok: true });
    expect(step(await status('manager'), 'team')).toBe('done');
    expect(await flags(scoped)).toMatchObject([{ hidden: false, team_later: true }]);
    for (const token of ['worker', 'shop', 'connector']) expect(await op('onboarding.status', token)).toEqual(forbidden);
    expect((await op('onboarding.status', 'forged-tenant')).status).toBe(403);
    for (const [name, body] of [
      ['onboarding.status', { companyId: isolated.companyId }],
      ['onboarding.hide', { reason: 'early' }],
      ['onboarding.set_later', { key: 'document', later: true }],
      ['onboarding.set_later', { key: 'team', later: true, userId: scoped.userIds.owner }],
    ] as const) expect(await op(name, 'owner', body)).toEqual({ status: 400, body: { code: 'invalid_input' } });

    // This custom role can import customers through Contacts but has no supplier or item destination.
    await db.asAdmin(async (q) => {
      await q(`INSERT INTO role_permissions (company_id, role_id, permission_code)
        SELECT $1, $2, code FROM unnest(ARRAY['partners.view', 'partners.edit', 'data.import', 'sales.own', 'sale_prices.view']) AS code`,
        [scoped.companyId, scoped.roleIds.admin]);
    });
    await data('suppliers.create', 'scoped-owner', { name: 'Non visible pour le responsable' });
    expect((await status('manager')).steps[0]).toEqual({ key: 'data', state: 'open', destinations: ['customer'] });
    await data('onboarding.set_later', 'manager', { key: 'data', later: true });
    expect(step(await status('manager'), 'data')).toBe('later');
    await data('onboarding.set_later', 'manager', { key: 'data', later: false });
    expect(step(await status('manager'), 'data')).toBe('open');
    const { id: customerId } = await data<{ id: string }>('customers.create', 'scoped-owner', { name: 'Client associé' });
    expect(step(await status('manager'), 'data')).toBe('open');
    await data('customers.set_salesperson', 'scoped-owner', { customerId, userId: scoped.userIds.admin });
    expect(step(await status('manager'), 'data')).toBe('done');
    expect(step(await status('scoped-owner'), 'document')).toBe('open');
    await data('invoices.create', 'scoped-owner', { clientEventId: randomUUID(), customerId, lines: [line] });
    expect(step(await status('scoped-owner'), 'document')).toBe('done');
    expect(step(await status('manager'), 'document')).toBeUndefined();
  });

  it('allows only guide metadata on locked plans, including concurrent flag writes', async () => {
    for (const days of [-5, -31]) {
      await db.asAdmin((q) => q("UPDATE companies SET plan_state = 'trial', trial_ends_on = app._casablanca_day(now()) + $2::int WHERE id = $1", [isolated.companyId, days]));
      const updates = await Promise.all([
        data('onboarding.set_later', 'foreign', { key: 'data', later: true }),
        data('onboarding.set_later', 'foreign', { key: 'team', later: true }),
        data('onboarding.hide', 'foreign'),
      ]);
      expect(updates).toEqual([{ ok: true }, { ok: true }, { ok: true }]);
      expect(await flags(isolated)).toEqual([{ hidden: true, data_later: true, team_later: true }]);
      expect(await status('foreign')).toMatchObject({ hidden: true });
      expect(await op('customers.create', 'foreign', { name: 'Fermé' })).toEqual({
        status: 403, body: { code: days === -5 ? 'account_read_only' : 'account_blocked' },
      });
    }

    const deps = { pool, sessions, now: () => new Date() };
    const options = { allowEntry: () => true, commit: true };
    for (const [name, body] of [
      ['onboarding.hide', {}],
      ['onboarding.set_later', { key: 'data', later: false }],
      ['onboarding.welcome_once', {}],
    ] as const) {
      const entry = REGISTRY.get(name)!;
      await expect(runBatch(deps, 'foreign', entry.op, body, async () => null, options))
        .rejects.toMatchObject({ status: 403, code: 'forbidden_role' });
      await expect(runBatch(deps, 'owner', REGISTRY.get('me.company')!.op, {}, (tx) => tx.run(entry, body), options))
        .rejects.toMatchObject({ status: 403, code: 'forbidden_role' });
    }
  });
});

it('rejects a guide observation after the browser cookie switches session or company', async () => {
  const before = await seedCompany(db, 'Société du premier onglet');
  const after = await seedCompany(db, 'Société du second onglet');
  const { app: auth } = await authApp(pool);
  try {
    const pin = '483920';
    const first = await ownerPhone(db, auth, before.companyId, before.userIds.owner, pin);
    const second = await ownerPhone(db, auth, after.companyId, after.userIds.owner, pin);
    const address = (name: string, token: string, proof?: string, payload: object = {}) => auth.inject({
      method: 'POST',
      url: `/v1/op/${name}`,
      headers: {
        'x-mosaid-web': '1', origin: 'https://app.test.ma', cookie: `__Host-mo_sess=${token}`,
        ...(proof !== undefined ? { [SESSION_PROOF_HEADER]: proof } : {}),
      },
      payload,
    });
    const observed = await address('onboarding.status', first.token!);
    expect(observed.statusCode).toBe(200);
    const proof = observed.headers[SESSION_PROOF_HEADER] as string;
    expect(proof).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(proof).not.toEqual(first.token);
    expect(proof).not.toEqual(sha256hex(first.token!));
    expect(observed.json()).toEqual({ data: expect.objectContaining({ hidden: false }) });

    const renewed = await post(auth, '/v1/auth/login', { deviceSecret: first.secret, pin });
    expect(renewed.status).toBe(200);
    const deferral = { key: 'data', later: true };
    for (const [name, payload] of [['onboarding.hide', {}], ['onboarding.set_later', deferral]] as const) {
      for (const token of [first.token!, second.token!, String(renewed.body.token)]) {
        const omitted = await address(name, token, undefined, payload);
        expect([omitted.statusCode, omitted.json()]).toEqual([409, { code: 'stale' }]);
      }
      for (const token of [second.token!, String(renewed.body.token)]) {
        const stale = await address(name, token, proof, payload);
        expect([stale.statusCode, stale.json()]).toEqual([409, { code: 'stale' }]);
      }
    }
    expect(await flags(before)).toEqual([]);
    expect(await flags(after)).toEqual([]);

    const deferred = await address('onboarding.set_later', first.token!, proof, deferral);
    expect([deferred.statusCode, deferred.json()]).toEqual([200, { data: { ok: true } }]);
    expect(await post(auth, '/v1/op/onboarding.set_later', { key: 'team', later: true }, first.token))
      .toEqual({ status: 200, body: { data: { ok: true } } });
    expect(await flags(before)).toEqual([{ hidden: false, data_later: true, team_later: true }]);

    const acknowledgments = await Promise.all([
      address('onboarding.hide', first.token!, proof), address('onboarding.hide', first.token!, proof),
    ]);
    for (const answer of acknowledgments) expect([answer.statusCode, answer.json()]).toEqual([200, { data: { ok: true } }]);
    expect(await flags(before)).toEqual([{ hidden: true, data_later: true, team_later: true }]);
    expect(await flags(after)).toEqual([]);
  } finally {
    await auth.close();
  }
});
