// 0972: payroll follows the plan (Ali, 2026-12-01). On for Pro and Marchés, off for Atelier; the owner of a Pro /
// Marchés company may switch it off (companies.payroll_opt_out), and that choice survives a Pro <-> Marchés change.
//   - upgrade: companies that exist before 0972 get the rule from 0972 (the retired payroll_enabled is ignored), and
//     the ones where payroll is now on have their standard rubrics
//   - a new company on the default plan has payroll with no step
//   - plan changes (app.admin_set_plan_tier): Atelier -> Pro on, Pro -> Atelier off, opt-out kept Pro <-> Marchés
//   - Atelier: set_payroll_enabled(true) -> plan_upgrade_required; the AI wall and the owner check still answer first
//   - a company that got payroll from its plan has its rubrics once payroll.prepare opens a month
import { randomUUID } from 'node:crypto';
import { copyFile, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from '../src/migrate.js';
import { seedCompany, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, MIGRATIONS_DIR, type TestDb } from '../src/testing.js';

let t: TestDb;
let legacyMarches: SeededCompany; // existed before 0972, never opted in (payroll_enabled false)
let legacyAtelier: SeededCompany; // existed before 0972 on Atelier, had opted in (payroll_enabled true)
let legacyOptedIn: SeededCompany; // existed before 0972 on Marchés, had opted in (rubrics already seeded)

beforeAll(async () => {
  const before = await mkdtemp(join(tmpdir(), 'mosaid-payroll-plan-'));
  try {
    const older = (await readdir(MIGRATIONS_DIR)).filter((name) => /^\d{4}_.*\.sql$/.test(name) && name < '0972');
    for (const name of older) await copyFile(join(MIGRATIONS_DIR, name), join(before, name));
    t = await createTestDb(before);
    legacyMarches = await seedCompany(t, 'Société fictive Marchés');
    legacyAtelier = await seedCompany(t, 'Société fictive Atelier');
    legacyOptedIn = await seedCompany(t, 'Société fictive déjà en paie');
    await t.asAdmin((q) => q(`UPDATE companies SET plan_tier = 'atelier', payroll_enabled = true WHERE id = $1`, [legacyAtelier.companyId]));
    await t.asUser(as(legacyOptedIn, 'owner'), (q) => q('SELECT app.set_payroll_enabled(true)'));
  } finally {
    await rm(before, { recursive: true, force: true });
  }
  await migrate(t.db, MIGRATIONS_DIR);
}, 240_000);

afterAll(async () => { await t?.db.close(); });

function as(company: SeededCompany, role: Role = 'owner') {
  return { userId: company.userIds[role], companyId: company.companyId, deviceId: company.deviceId };
}

const enabled = async (company: SeededCompany): Promise<boolean> =>
  (await t.asUser(as(company), (q) => q<{ on: boolean }>('SELECT app.payroll_enabled() AS on')))[0]!.on;
const inPlan = async (company: SeededCompany): Promise<boolean> =>
  (await t.asUser(as(company), (q) => q<{ on: boolean }>('SELECT app.payroll_in_plan() AS on')))[0]!.on;
const setTier = (company: SeededCompany, tier: string) =>
  t.asAdmin((q) => q(`SELECT app.admin_set_plan_tier($1, $2, 'test 0972')`, [company.companyId, tier]));
const setSwitch = (company: SeededCompany, on: boolean) =>
  t.asUser(as(company), (q) => q('SELECT app.set_payroll_enabled($1) AS on', [on]));
const rubrics = async (company: SeededCompany): Promise<number> =>
  (await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM pay_rubrics WHERE company_id = $1', [company.companyId])))[0]!.n;
const seedSize = async (): Promise<number> =>
  (await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM app._payroll_rubric_seed()')))[0]!.n;

describe('the plan includes payroll', () => {
  it('is data: Pro and Marchés yes, Atelier no', async () => {
    expect(await t.asAdmin((q) => q('SELECT code, payroll FROM plan_tiers ORDER BY sort_order'))).toEqual([
      { code: 'atelier', payroll: false },
      { code: 'pro', payroll: true },
      { code: 'marches', payroll: true },
    ]);
  });
});

describe('upgrade (companies that existed before 0972)', () => {
  it('a Marchés company that never switched payroll on has it now, with its standard rubrics', async () => {
    expect(await enabled(legacyMarches)).toBe(true);
    expect(await rubrics(legacyMarches)).toBe(await seedSize());
    await t.asUser(as(legacyMarches), (q) => q('SELECT app.require_payroll_enabled()'));
  });

  it('an Atelier company that had switched payroll on has it off: the old switch is ignored', async () => {
    expect(await t.asAdmin((q) => q('SELECT payroll_enabled, payroll_opt_out FROM companies WHERE id = $1', [legacyAtelier.companyId])))
      .toEqual([{ payroll_enabled: true, payroll_opt_out: false }]);
    expect(await enabled(legacyAtelier)).toBe(false);
    await expect(t.asUser(as(legacyAtelier), (q) => q('SELECT app.require_payroll_enabled()'))).rejects.toThrow('forbidden_role');
  });

  it('a company that had switched payroll on keeps it and its rubrics, untouched', async () => {
    expect(await enabled(legacyOptedIn)).toBe(true);
    expect(await rubrics(legacyOptedIn)).toBe(await seedSize());
  });
});

describe('a new company', () => {
  it('on the default plan (pro) has payroll with no step; its rubrics come with its first month', async () => {
    const fresh = await seedCompany(t, 'Société fictive nouvelle');
    await t.asAdmin((q) => q('UPDATE companies SET plan_tier = DEFAULT WHERE id = $1', [fresh.companyId]));
    expect(await t.asAdmin((q) => q('SELECT plan_tier FROM companies WHERE id = $1', [fresh.companyId]))).toEqual([{ plan_tier: 'pro' }]);
    expect(await enabled(fresh)).toBe(true);
    expect(await rubrics(fresh)).toBe(0);
    await t.asUser(as(fresh), (q) => q('SELECT app.payroll_run_open_once($1, 2026, 3)', [randomUUID()]));
    expect(await rubrics(fresh)).toBe(await seedSize());
    const listed = await t.asUser(as(fresh, 'rh'), (q) => q<{ code: string }>('SELECT code FROM app.pay_rubrics_list()'));
    expect(listed.length).toBe(await seedSize());
  });
});

describe('plan changes follow the rule with no extra step', () => {
  it('Atelier -> Pro turns payroll on; Pro -> Atelier turns it off; Marchés too', async () => {
    const c = await seedCompany(t, 'Société fictive formules');
    await setTier(c, 'atelier');
    expect([await inPlan(c), await enabled(c)]).toEqual([false, false]);
    await setTier(c, 'pro');
    expect([await inPlan(c), await enabled(c)]).toEqual([true, true]);
    await t.asUser(as(c), (q) => q('SELECT app.require_payroll_enabled()'));
    await setTier(c, 'atelier');
    expect(await enabled(c)).toBe(false);
    await expect(t.asUser(as(c), (q) => q('SELECT app.require_payroll_enabled()'))).rejects.toThrow('forbidden_role');
    await setTier(c, 'marches');
    expect(await enabled(c)).toBe(true);
  });

  it("the owner's opt-out survives Pro <-> Marchés, and switching back on works on either plan", async () => {
    const c = await seedCompany(t, 'Société fictive choix du gérant');
    await setTier(c, 'pro');
    expect(await setSwitch(c, false)).toEqual([{ on: false }]);
    expect(await enabled(c)).toBe(false);
    await setTier(c, 'marches');
    expect(await enabled(c)).toBe(false);
    await setTier(c, 'pro');
    expect(await enabled(c)).toBe(false);
    // An opt-out also survives a stay on Atelier.
    await setTier(c, 'atelier');
    await setTier(c, 'marches');
    expect(await enabled(c)).toBe(false);
    expect(await setSwitch(c, true)).toEqual([{ on: true }]);
    expect(await enabled(c)).toBe(true);
    expect(await rubrics(c)).toBe(await seedSize());
    await setTier(c, 'pro');
    expect(await enabled(c)).toBe(true);
  });
});

describe('the owner switch on Atelier', () => {
  it('refuses on with plan_upgrade_required and changes nothing; off is recorded, payroll stays off', async () => {
    const c = await seedCompany(t, 'Société fictive Atelier neuve');
    await setTier(c, 'atelier');
    await expect(setSwitch(c, true)).rejects.toThrow('plan_upgrade_required');
    expect(await t.asAdmin((q) => q('SELECT payroll_opt_out FROM companies WHERE id = $1', [c.companyId]))).toEqual([{ payroll_opt_out: false }]);
    expect(await rubrics(c)).toBe(0);
    expect(await setSwitch(c, false)).toEqual([{ on: false }]);
    expect(await enabled(c)).toBe(false);
  });

  it('keeps the earlier answers first: the AI wall, then the owner check, then the empty value', async () => {
    const c = await seedCompany(t, 'Société fictive Atelier ordre');
    await setTier(c, 'atelier');
    await expect(t.asUser(as(c), async (q) => {
      await q("SELECT set_config('app.ai_channel', '1', true)");
      return q('SELECT app.set_payroll_enabled(true)');
    })).rejects.toThrow('forbidden_role');
    for (const role of ['admin', 'rh', 'worker'] as const) {
      await expect(t.asUser(as(c, role), (q) => q('SELECT app.set_payroll_enabled(true)'))).rejects.toThrow('forbidden_role');
    }
    await expect(setSwitch(c, null as unknown as boolean)).rejects.toThrow('invalid_event');
  });

  it('app_user can read the opt-out column but never write it or the plan', async () => {
    const c = await seedCompany(t, 'Société fictive droits');
    await expect(t.asUser(as(c), (q) => q('UPDATE companies SET payroll_opt_out = true WHERE id = $1', [c.companyId])))
      .rejects.toMatchObject({ code: '42501' });
    await expect(t.asUser(as(c), (q) => q(`UPDATE plan_tiers SET payroll = true WHERE code = 'atelier'`)))
      .rejects.toMatchObject({ code: '42501' });
    expect(await t.asUser(as(c, 'worker'), (q) => q('SELECT payroll_opt_out FROM companies WHERE id = $1', [c.companyId])))
      .toEqual([{ payroll_opt_out: false }]);
  });
});
