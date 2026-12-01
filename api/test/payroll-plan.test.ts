// 0972: payroll follows the plan. Through the API: on Atelier the owner's "on" answers 403 plan_upgrade_required,
// me.company says the plan has no payroll and me.permissions leaves every payroll code out; once the company moves to
// Pro, payroll is on with no step (me.company, me.permissions, a payroll read), and the owner can switch it off.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { DB_ERRORS } from '../src/errors.js';
import type { DbPool } from '../src/db.js';
import { buildServer } from '../src/server.js';
import { bearer, fakeSessions, poolFor, testConfig } from './helpers.js';

let t: TestDb;
let A: SeededCompany;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Formule paie SARL');
  pool = poolFor(t, 1);
  app = buildServer({
    db: pool,
    config: testConfig(),
    sessions: fakeSessions({
      'tok-owner': { userId: A.userIds.owner, companyId: A.companyId, deviceId: A.deviceId },
      'tok-rh': { userId: A.userIds.rh, companyId: A.companyId, deviceId: A.deviceId },
    }),
  });
  await app.ready();
}, 240_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
});

const op = async (name: string, token: string, payload: object = {}) => {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: Record<string, unknown> & unknown[]; code?: string } };
};
const setTier = (tier: string) => t.asAdmin((q) => q(`SELECT app.admin_set_plan_tier($1, $2, 'test 0972')`, [A.companyId, tier]));
const company = async () => {
  const r = await op('me.company', 'tok-owner');
  return { payrollEnabled: r.body.data?.payrollEnabled, payrollAvailable: r.body.data?.payrollAvailable };
};
const payrollCodes = async (token: string) =>
  ((await op('me.permissions', token)).body.data as unknown as string[]).filter((c) => c.startsWith('payroll.')).sort();

describe('payroll by plan through the API', () => {
  it('maps plan_upgrade_required to 403', () => {
    expect(DB_ERRORS.plan_upgrade_required).toEqual({ status: 403, code: 'plan_upgrade_required' });
  });

  it('Atelier: on is refused with 403 plan_upgrade_required, payroll stays hidden', async () => {
    await setTier('atelier');
    expect(await company()).toEqual({ payrollEnabled: false, payrollAvailable: false });
    expect(await op('company.set_payroll_enabled', 'tok-owner', { on: true })).toEqual({ status: 403, body: { code: 'plan_upgrade_required' } });
    expect(await company()).toEqual({ payrollEnabled: false, payrollAvailable: false });
    expect(await payrollCodes('tok-owner')).toEqual([]);
    expect(await payrollCodes('tok-rh')).toEqual([]);
    expect(await op('payroll.runs_list', 'tok-rh')).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
  });

  it('Atelier -> Pro: on with no step; the owner switches it off and back on', async () => {
    await setTier('pro');
    expect(await company()).toEqual({ payrollEnabled: true, payrollAvailable: true });
    expect(await payrollCodes('tok-rh')).toEqual(['payroll.declare', 'payroll.pay', 'payroll.prepare', 'payroll.view']);
    expect((await op('payroll.runs_list', 'tok-rh')).status).toBe(200);

    expect(await op('company.set_payroll_enabled', 'tok-owner', { on: false })).toEqual({ status: 200, body: { data: { on: false } } });
    expect(await company()).toEqual({ payrollEnabled: false, payrollAvailable: true });
    expect(await payrollCodes('tok-rh')).toEqual([]);
    // The owner's "off" survives a move to Marchés.
    await setTier('marches');
    expect(await company()).toEqual({ payrollEnabled: false, payrollAvailable: true });
    expect(await op('company.set_payroll_enabled', 'tok-owner', { on: true })).toEqual({ status: 200, body: { data: { on: true } } });
    expect(await company()).toEqual({ payrollEnabled: true, payrollAvailable: true });
  });

  it('Pro -> Atelier: off again, and on is refused again', async () => {
    await setTier('atelier');
    expect(await company()).toEqual({ payrollEnabled: false, payrollAvailable: false });
    expect((await op('company.set_payroll_enabled', 'tok-owner', { on: true })).body).toEqual({ code: 'plan_upgrade_required' });
  });
});
