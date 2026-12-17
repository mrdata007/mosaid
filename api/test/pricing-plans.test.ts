// Pricing plans (0420-0423) through both the customer API and the Mosaid admin dashboard API:
//   - plan.summary (read-only tier, logins, monthly AI docs)
//   - module gating: writes of a locked module -> 403 plan_module_locked, its reads still run (decision
//     of 2026-11-21: a downgraded company reads and exports its old records) + me.permissions filtering
//   - login limit: 409 login_limit_reached on people.create
//   - staff-only admin routes: POST /admin/v1/companies/:id/plan-tier and /ai-doc-pack
//     (customer/unauthenticated -> 401, lecture -> 403, exploitation -> 200, replay-safe, audited)
//   - downgrade hides modules without deleting data; other companies are untouched.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type Role, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { adminApp, call as adminCall, login as staffLogin, newStaff, type AdminApp } from './admin-helpers.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let adm: AdminApp;
let A: SeededCompany;
let B: SeededCompany;
let explCookie = '';
let lectCookie = '';

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const s = contexts.get(token);
  if (!s) return null;
  return { ...s, pinVerifiedAt: new Date() };
};

const tok = (co: SeededCompany, role: Role) => {
  const k = `${co.companyId}.${role}`;
  contexts.set(k, { userId: co.userIds[role], companyId: co.companyId, deviceId: co.deviceId, isShop: false });
  return k;
};

const op = async (name: string, token: string, input: object = {}) => {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload: input });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
};

beforeAll(async () => {
  t = await createTestDb();
  pool = poolFor(t);
  app = buildServer({ db: pool, sessions: mirrorSessions(sessions), config: testConfig() });
  adm = await adminApp(pool);
  A = await seedCompany(t, 'Plan A SARL');
  B = await seedCompany(t, 'Plan B SARL');
  const expl = await newStaff(t, 'plans_expl', 'exploitation', { temporary: false });
  const lect = await newStaff(t, 'plans_lect', 'lecture', { temporary: false });
  explCookie = await staffLogin(adm.app, t, expl);
  lectCookie = await staffLogin(adm.app, t, lect);
});

afterAll(async () => {
  await adm.app.close();
  await app.close();
  await pool.end();
  await t.db.close();
});

const PRO_WRITES: [string, () => object][] = [
  ['opportunities.create', () => ({ clientEventId: randomUUID(), name: 'Piste', contactName: 'Contact', expectedRevenueCentimes: 100_00, priority: 2 })],
  ['crm_tags.save', () => ({ name: `Tag ${randomUUID().slice(0, 8)}`, color: 3 })],
  ['project_tags.save', () => ({ name: `Tag ${randomUUID().slice(0, 8)}`, color: 2 })],
  ['price_lists.save', () => ({ name: `Liste ${randomUUID().slice(0, 8)}` })],
  ['chantiers.create', () => ({ clientEventId: randomUUID(), name: `Chantier ${randomUUID().slice(0, 8)}`, lots: ['GO'] })],
];
const MARCHES_WRITES: [string, () => object][] = [
  ['tenders.create', () => ({ clientEventId: randomUUID(), reference: `AO ${randomUUID().slice(0, 8)}`, buyerName: 'Commune', object: 'Probe', nature: 'travaux' })],
];

describe('pricing plans API enforcement & admin dashboard controls', () => {
  it('enforces module gates and me.permissions across atelier -> pro -> marches -> atelier without touching company B', async () => {
    const ownerA = tok(A, 'owner');
    const ownerB = tok(B, 'owner');

    // Move A to atelier via admin API.
    const setAtelier = await adminCall(adm.app, 'POST', `/admin/v1/companies/${A.companyId}/plan-tier`, {
      cookie: explCookie,
      body: { clientEventId: randomUUID(), reason: 'passage en formule atelier', tier: 'atelier' },
    });
    expect(setAtelier.status).toBe(200);

    // plan.summary reflects atelier.
    const sumAtelier = await op('plan.summary', ownerA);
    expect(sumAtelier.status).toBe(200);
    expect(sumAtelier.body.data).toMatchObject({ planTier: 'atelier', maxLogins: 2, monthlyAiDocs: 100, extraAiDocs: 0 });

    // Atelier modules work; Pro and Marchés modules: reads still run, writes return 403 plan_module_locked.
    expect((await op('quotes.list', ownerA, {})).status).toBe(200);
    expect((await op('customers.list', ownerA, {})).status).toBe(200);
    for (const read of ['products.list', 'opportunities.list', 'projects.list', 'price_lists.list', 'chantiers.list', 'tenders.list', 'contracts.list']) {
      const r = await op(read, ownerA, {});
      expect([read, r.status, r.body.code]).toEqual([read, 200, undefined]);
    }
    for (const [blocked, input] of [...PRO_WRITES, ...MARCHES_WRITES]) {
      const r = await op(blocked, ownerA, input());
      expect([blocked, r.status, r.body.code]).toEqual([blocked, 403, 'plan_module_locked']);
    }
    const permsAtelier = (await op('me.permissions', ownerA)).body.data as string[];
    expect(permsAtelier).toContain('sales.view');
    expect(permsAtelier).not.toContain('production.manage');
    expect(permsAtelier).not.toContain('crm.view');
    expect(permsAtelier).not.toContain('tenders.view');

    // Company B (still marches from seed) is unaffected.
    expect((await op('tenders.list', ownerB, {})).status).toBe(200);

    // Upgrade A to pro via admin API.
    const setPro = await adminCall(adm.app, 'POST', `/admin/v1/companies/${A.companyId}/plan-tier`, {
      cookie: explCookie,
      body: { clientEventId: randomUUID(), reason: 'passage en formule pro', tier: 'pro' },
    });
    expect(setPro.status).toBe(200);

    // Pro modules now open (writes too); Marchés writes still locked, its reads run.
    for (const open of ['products.list', 'opportunities.list', 'projects.list', 'price_lists.list', 'chantiers.list', 'tenders.list', 'contracts.list']) {
      expect([open, (await op(open, ownerA, {})).status]).toEqual([open, 200]);
    }
    for (const [open, input] of PRO_WRITES) expect([open, (await op(open, ownerA, input())).status]).toEqual([open, 200]);
    for (const [locked, input] of MARCHES_WRITES) {
      const r = await op(locked, ownerA, input());
      expect([locked, r.status, r.body.code]).toEqual([locked, 403, 'plan_module_locked']);
    }
    const permsPro = (await op('me.permissions', ownerA)).body.data as string[];
    expect(permsPro).toContain('production.manage');
    expect(permsPro).toContain('crm.view');
    expect(permsPro).not.toContain('tenders.view');

    // Upgrade A to marches -> Marchés opens.
    const setMarches = await adminCall(adm.app, 'POST', `/admin/v1/companies/${A.companyId}/plan-tier`, {
      cookie: explCookie,
      body: { clientEventId: randomUUID(), reason: 'passage en formule marchés', tier: 'marches' },
    });
    expect(setMarches.status).toBe(200);
    expect((await op('tenders.list', ownerA, {})).status).toBe(200);
    expect((await op('contracts.list', ownerA, {})).status).toBe(200);
    const permsMarches = (await op('me.permissions', ownerA)).body.data as string[];
    expect(permsMarches).toContain('tenders.view');
    expect(permsMarches).toContain('contracts.view');
  });

  it('refuses creating a login beyond maxLogins with 409 login_limit_reached', async () => {
    const ownerA = tok(A, 'owner');
    // Seeded company A already has 14 active users; on atelier (max 2), creating a new login fails with 409 login_limit_reached.
    await adminCall(adm.app, 'POST', `/admin/v1/companies/${A.companyId}/plan-tier`, {
      cookie: explCookie,
      body: { clientEventId: randomUUID(), reason: 'test limite connexions atelier', tier: 'atelier' },
    });
    const r = await op('people.create', ownerA, {
      displayName: 'Extra User',
      phone: '+212699887766',
      roleId: A.roleIds.worker,
      facePhotoPath: `file:${randomUUID()}`,
    });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('login_limit_reached');
  });

  it('restricts plan-tier and ai-doc-pack admin routes to staff exploitation+, supports replay, and updates GET /admin/v1/companies/:id', async () => {
    // Unauthenticated -> 401
    const noAuth = await adminCall(adm.app, 'POST', `/admin/v1/companies/${A.companyId}/plan-tier`, {
      body: { clientEventId: randomUUID(), reason: 'tentative sans session', tier: 'pro' },
    });
    expect(noAuth.status).toBe(401);

    // Lecture role -> 403 forbidden_role
    const lectTier = await adminCall(adm.app, 'POST', `/admin/v1/companies/${A.companyId}/plan-tier`, {
      cookie: lectCookie,
      body: { clientEventId: randomUUID(), reason: 'lecture ne peut pas modifier', tier: 'pro' },
    });
    expect(lectTier.status).toBe(403);
    expect(lectTier.body.code).toBe('forbidden_role');

    const lectPack = await adminCall(adm.app, 'POST', `/admin/v1/companies/${A.companyId}/ai-doc-pack`, {
      cookie: lectCookie,
      body: { clientEventId: randomUUID(), reason: 'lecture ne peut pas ajouter pack', packs: 1 },
    });
    expect(lectPack.status).toBe(403);

    // Exploitation adds 1 pack of 100 docs -> 200, replay-safe.
    const ev = randomUUID();
    const pack1 = await adminCall(adm.app, 'POST', `/admin/v1/companies/${A.companyId}/ai-doc-pack`, {
      cookie: explCookie,
      body: { clientEventId: ev, reason: 'pack 100 documents demandé par client', packs: 1 },
    });
    expect(pack1.status).toBe(200);
    const packReplay = await adminCall(adm.app, 'POST', `/admin/v1/companies/${A.companyId}/ai-doc-pack`, {
      cookie: explCookie,
      body: { clientEventId: ev, reason: 'pack 100 documents demandé par client', packs: 1 },
    });
    expect(packReplay.status).toBe(200);
    expect(packReplay.body).toEqual(pack1.body);

    // GET /admin/v1/companies/:id shows the updated tier and +100 extra docs.
    const detail = await adminCall(adm.app, 'GET', `/admin/v1/companies/${A.companyId}`, { cookie: explCookie });
    expect(detail.status).toBe(200);
    expect(detail.body).toMatchObject({ planTier: 'atelier', maxLogins: 2, monthlyAiDocs: 100, extraAiDocs: 100 });
  });
});

it('retains audited spend across a downgrade and applies a top-up to the reduced allowance', async () => {
  const co = await seedCompany(t, 'Downgrade SARL');
  const owner = tok(co, 'owner');
  const other = tok(B, 'owner');
  const status = (token: string) => op('ai.credits_status', token);
  const before = await status(other);
  expect(before.status).toBe(200);
  await t.asAdmin(async q => {
    await q("UPDATE companies SET plan_state='active' WHERE id=$1", [co.companyId]);
    await q(`INSERT INTO ai_usage(company_id,user_id,task,model,input_tokens,output_tokens,cost_micro_usd,outcome)
      SELECT $1,$2,'tender_read','gemini-4-hydrogen',100,10,100,'ok' FROM generate_series(1,91)`,
      [co.companyId, co.userIds.owner]);
  });
  expect(await status(owner)).toMatchObject({ status: 200, body: { data: {
    currentTier: 'marches', usedCredits: 2002, totalCredits: 11000,
  } } });
  const downgrade = await adminCall(adm.app, 'POST', `/admin/v1/companies/${co.companyId}/plan-tier`, {
    cookie: explCookie,
    body: { clientEventId: randomUUID(), reason: 'passage en formule atelier', tier: 'atelier' },
  });
  expect(downgrade.status).toBe(200);
  expect(await status(owner)).toMatchObject({ status: 200, body: { data: {
    currentTier: 'basic', usedCredits: 2002, totalCredits: 2000, pctUsed: 100,
    throttleState: 'exhausted', xhighAllowed: false,
  } } });
  await t.asAdmin(q => q("SELECT app.admin_grant_credit_pack($1,$2,'pack_boost')", [co.companyId, randomUUID()]));
  expect(await status(owner)).toMatchObject({ status: 200, body: { data: {
    currentTier: 'basic', usedCredits: 2002, baseCredits: 2000, bonusCredits: 1000,
    totalCredits: 3000, pctUsed: 66, throttleState: 'ok', xhighAllowed: false,
  } } });
  expect(await status(other)).toEqual(before);
});
