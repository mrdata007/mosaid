import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';

let db: TestDb;
let established: SeededCompany;
let neverSignedIn: SeededCompany;
let noActiveOwnerId: string;

beforeAll(async () => {
  db = await createTestDb();
  established = await seedCompany(db, 'Société établie');
  neverSignedIn = await seedCompany(db, 'Société préprovisionnée');
  const [company] = await db.asAdmin((q) => q<{ id: string }>(
    "INSERT INTO public.companies (name) VALUES ('Société sans propriétaire actif') RETURNING id",
  ));
  noActiveOwnerId = company!.id;
}, 120_000);

afterAll(async () => {
  await db?.db.close();
});

it('suppresses the established cohort using retained owner sessions in their own company', async () => {
  await db.asAdmin(async (q) => {
    // This person owns both companies, but has only signed in to the established company.
    await q('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)',
      [neverSignedIn.companyId, established.userIds.owner, neverSignedIn.roleIds.office]);
    await q(
      `UPDATE memberships
          SET role_id = CASE WHEN user_id = $2 THEN $4::uuid ELSE $5::uuid END,
              active  = CASE WHEN user_id = $2 THEN true ELSE false END
        WHERE company_id = $1 AND user_id IN ($2, $3)`,
      [neverSignedIn.companyId, established.userIds.owner, neverSignedIn.userIds.owner, neverSignedIn.roleIds.owner, neverSignedIn.roleIds.office]);
    await q(`INSERT INTO auth.sessions (token_hash, user_id, company_id, device_id, expires_at, revoked_at)
      VALUES ($1, $2, $3, $4, now() - interval '1 day', now() - interval '1 day')`,
      [randomBytes(32).toString('hex'), established.userIds.owner, established.companyId, established.deviceId]);
    await q(`INSERT INTO auth.sessions (token_hash, user_id, company_id, device_id, expires_at)
      VALUES ($1, $2, $3, $4, now() + interval '1 day')`,
      [randomBytes(32).toString('hex'), neverSignedIn.userIds.ventes, neverSignedIn.companyId, neverSignedIn.deviceId]);
  });

  // Reapply 0531 on the populated schema in a rollback-only transaction.
  const sql = await readFile(new URL('../migrations/0531_first_day_guide.sql', import.meta.url), 'utf8');
  await db.db.exec('BEGIN');
  try {
    await db.db.exec(`
      DROP FUNCTION app.onboarding_status(), app.onboarding_set_later(text, boolean), app.onboarding_hide(),
                    app._onboarding_company(), app._onboarding_data_destinations();
      DROP TABLE app.onboarding_flags;
    `);
    await db.db.exec(sql);
    expect(await db.db.query('SELECT company_id, hidden, data_later, team_later FROM app.onboarding_flags ORDER BY company_id'))
      .toEqual([established.companyId, noActiveOwnerId].sort().map((company_id) => ({
        company_id, hidden: true, data_later: false, team_later: false,
      })));
  } finally {
    await db.db.exec('ROLLBACK');
  }
  expect(await db.db.query('SELECT 1 FROM app.onboarding_flags')).toEqual([]);
});

it('keeps private flags and functions inaccessible to database callers outside the guide boundary', async () => {
  const owner = { userId: established.userIds.owner, companyId: established.companyId };
  for (const query of [
    'SELECT * FROM app.onboarding_flags',
    'SELECT app._onboarding_company()',
    'SELECT app._onboarding_data_destinations()',
  ]) await expect(db.asUser(owner, (q) => q(query))).rejects.toThrow('permission denied');
  await expect(db.asUser(owner, (q) => q("SELECT app.onboarding_set_later('phone', true)"))).rejects.toThrow('invalid_value');
  await expect(db.asUser(
    { ...owner, userId: neverSignedIn.userIds.ventes },
    (q) => q('SELECT app.onboarding_status()'),
  )).rejects.toThrow('not_member');
});
