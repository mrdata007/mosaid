// 0424 (pricing plans, finish):
//   - every company that exists when 0424 runs becomes 'marches' (whatever it had); a company created
//     afterwards still gets the column default 'pro'
//   - app.admin_set_plan_tier writes a tier event only when the tier really changes
//   - app.plan_legacy_modules: nothing on Marchés; on a lower plan, the locked modules with records only
import { copyFileSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { openPglite } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, MIGRATIONS_DIR, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let A: SeededCompany;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Plan 0424 A');
});
afterAll(async () => {
  await t.db.close();
});

const owner = (co: SeededCompany): UserCtx => ({ userId: co.userIds.owner, companyId: co.companyId, deviceId: co.deviceId });
const tierOf = async (id: string) => (await t.asAdmin((q) => q<{ tier: string }>('SELECT plan_tier AS tier FROM companies WHERE id = $1', [id])))[0]!.tier;
const events = async (id: string) =>
  (await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM company_plan_tier_events WHERE company_id = $1', [id])))[0]!.n;

describe('0424 back-fill', () => {
  it('companies existing at deploy become marches; a later company gets the default pro', { timeout: 180_000 }, async () => {
    const dir = mkdtempSync(join(tmpdir(), 'db-0424-'));
    // The historical 0423 schema predates 0543 and its L2 dependent 0324.
    for (const f of readdirSync(MIGRATIONS_DIR)) {
      if (/^\d{4}_.*\.sql$/.test(f) && f < '0424' && !f.startsWith('0324_')) copyFileSync(join(MIGRATIONS_DIR, f), join(dir, f));
    }
    const db = await openPglite();
    try {
      await migrate(db, dir);
      const mk = async (name: string, tier: string | null) =>
        (
          await db.query<{ id: string }>(
            tier ? 'INSERT INTO companies (name, plan_tier) VALUES ($1, $2) RETURNING id::text AS id' : 'INSERT INTO companies (name) VALUES ($1) RETURNING id::text AS id',
            tier ? [name, tier] : [name],
          )
        )[0]!.id;
      const ids = { byDefault: await mk('Par défaut', null), atelier: await mk('Atelier', 'atelier'), marches: await mk('Marchés', 'marches') };
      copyFileSync(join(MIGRATIONS_DIR, '0424_plan_defaults_and_gates.sql'), join(dir, '0424_plan_defaults_and_gates.sql'));
      expect(await migrate(db, dir)).toEqual(['0424']);
      const got: Record<string, string> = {};
      for (const [k, id] of Object.entries(ids)) got[k] = (await db.query<{ t: string }>('SELECT plan_tier AS t FROM companies WHERE id = $1', [id]))[0]!.t;
      expect(got).toEqual({ byDefault: 'marches', atelier: 'marches', marches: 'marches' });
      const later = (await db.query<{ t: string }>(`INSERT INTO companies (name) VALUES ('Après') RETURNING plan_tier AS t`))[0]!.t;
      expect(later).toBe('pro');
      // the migration writes no tier event (nobody changed a plan; the deploy kept what they had)
      expect((await db.query<{ n: number }>('SELECT count(*)::int AS n FROM company_plan_tier_events'))[0]!.n).toBe(0);
    } finally {
      await db.close();
    }
  });
});

describe('admin_set_plan_tier', () => {
  it('no tier event when the tier is unchanged; one event per real change', async () => {
    await t.asAdmin((q) => q(`UPDATE companies SET plan_tier = 'marches' WHERE id = $1`, [A.companyId]));
    const before = await events(A.companyId);
    const same = await t.asAdmin((q) => q<{ r: Record<string, unknown> }>(`SELECT app.admin_set_plan_tier($1, 'marches', 'même formule') AS r`, [A.companyId]));
    expect(same[0]!.r).toEqual({ companyId: A.companyId, fromTier: 'marches', toTier: 'marches', changed: false });
    expect(await events(A.companyId)).toBe(before);
    const down = await t.asAdmin((q) => q<{ r: Record<string, unknown> }>(`SELECT app.admin_set_plan_tier($1, 'pro', 'passage pro') AS r`, [A.companyId]));
    expect(down[0]!.r).toEqual({ companyId: A.companyId, fromTier: 'marches', toTier: 'pro', changed: true });
    expect(await events(A.companyId)).toBe(before + 1);
    expect(await tierOf(A.companyId)).toBe('pro');
    await t.asAdmin((q) => q(`SELECT app.admin_set_plan_tier($1, 'pro', 'encore pro')`, [A.companyId]));
    expect(await events(A.companyId)).toBe(before + 1);
    await t.asAdmin((q) => q(`SELECT app.admin_set_plan_tier($1, 'marches', 'retour')`, [A.companyId]));
    expect(await events(A.companyId)).toBe(before + 2);
  });
});

describe('plan_legacy_modules', () => {
  const legacy = () => t.asUser(owner(A), (q) => q<{ module: string; codes: string[] }>('SELECT module, codes FROM app.plan_legacy_modules()'));

  it('nothing on marches; on atelier only the locked modules with records, with the caller codes there', async () => {
    await t.asAdmin((q) => q(`UPDATE companies SET plan_tier = 'marches' WHERE id = $1`, [A.companyId]));
    expect(await legacy()).toEqual([]);
    await t.asAdmin((q) => q(`UPDATE companies SET plan_tier = 'atelier' WHERE id = $1`, [A.companyId]));
    // no tender, opportunity, chantier, run or project yet
    expect(await legacy()).toEqual([]);
    await t.asAdmin((q) =>
      q(
        `INSERT INTO opportunities (company_id, name, stage_id, position, created_by)
         SELECT $1, 'Ancienne piste', s.id, 0, $2 FROM crm_stages s WHERE s.company_id = $1 ORDER BY s.position LIMIT 1`,
        [A.companyId, A.userIds.owner],
      ),
    );
    const rows = await legacy();
    expect(rows.map((r) => r.module)).toEqual(['crm']);
    expect(rows[0]!.codes).toEqual(['crm.configure', 'crm.manage', 'crm.view', 'crm.view_all']);
    // pro has CRM: nothing locked there any more
    await t.asAdmin((q) => q(`UPDATE companies SET plan_tier = 'pro' WHERE id = $1`, [A.companyId]));
    expect(await legacy()).toEqual([]);
    await t.asAdmin((q) => q(`UPDATE companies SET plan_tier = 'marches' WHERE id = $1`, [A.companyId]));
  });
});
