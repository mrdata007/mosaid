import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, MIGRATIONS_DIR } from '../src/testing.js';

it('enables Finance once for every company including disabled pilots and preserves owner email consent', async () => {
  const db = await createTestDb();
  try {
    const migration = await readFile(join(MIGRATIONS_DIR, '1557_finance_default.sql'), 'utf8');
    const flag = async (c: SeededCompany) => (await db.db.query<{ enabled: boolean }>(
      'SELECT weekly_money_brief AS enabled FROM companies WHERE id=$1', [c.companyId]))[0]!.enabled;
    const set = (c: SeededCompany, enabled: boolean) => db.db.query(
      'UPDATE companies SET weekly_money_brief=$2 WHERE id=$1', [c.companyId, enabled]);
    const consent = () => db.db.query('SELECT to_jsonb(s) AS consent FROM app.weekly_money_subscriptions s');
    const owner = (c: SeededCompany) => ({ companyId: c.companyId, userId: c.userIds.owner });
    const access = (c: SeededCompany) => db.asUser(owner(c), q =>
      q("SELECT (app.money_director_access()->>'weekly')::boolean AS weekly"));

    // First verify the runner's actual default, then recreate the 1524 pilot state.
    const pilot = await seedCompany(db, 'Existing pilot');
    expect(await flag(pilot)).toBe(true);
    await db.db.query('INSERT INTO auth.credentials(user_id,email,email_verified_at) VALUES ($1,$2,now())',
      [pilot.userIds.owner, 'pilot@mosaid.test']);
    await db.asUser(owner(pilot), q => q('SELECT app.money_set_weekly_email(true,true)'));
    const before = await consent();
    expect(before).toHaveLength(1);
    await db.db.exec('ALTER TABLE companies ALTER COLUMN weekly_money_brief SET DEFAULT false');
    const regular = await seedCompany(db, 'Not yet rolled out');
    // Cover both an explicit false at creation and a subsequent switch off.
    const [pilotOff] = await db.db.query<{ id: string }>(
      "INSERT INTO companies (name, weekly_money_brief) VALUES ('Pilot-era explicit false', false) RETURNING id");
    const pilotOffFlag = async () => (await db.db.query<{ enabled: boolean }>(
      'SELECT weekly_money_brief AS enabled FROM companies WHERE id=$1', [pilotOff!.id]))[0]!.enabled;
    expect(await pilotOffFlag()).toBe(false);
    const disabled = await seedCompany(db, 'Pilot disabled');
    await set(disabled, true);
    await set(disabled, false);
    expect(await flag(regular)).toBe(false);
    expect(await flag(disabled)).toBe(false);

    // A failed migration rolls back the backfill, its audit trail and the default together.
    await db.db.exec('BEGIN');
    try {
      await db.db.exec(migration);
      expect(await flag(regular)).toBe(true);
      expect(await pilotOffFlag()).toBe(true);
      expect(await flag(disabled)).toBe(true);
      expect(await consent()).toEqual(before);
    } finally {
      await db.db.exec('ROLLBACK');
    }
    expect(await flag(regular)).toBe(false);
    expect(await pilotOffFlag()).toBe(false);
    expect(await flag(disabled)).toBe(false);
    const later = await seedCompany(db, 'After rollback');
    expect(await flag(later)).toBe(false);
    await db.db.exec(migration);
    expect(await access(regular)).toEqual([{ weekly: true }]);
    expect(await access(disabled)).toEqual([{ weekly: true }]);
    expect(await db.db.query('SELECT id FROM companies WHERE weekly_money_brief IS NOT TRUE')).toEqual([]);
    expect(await pilotOffFlag()).toBe(true);
    expect(await flag(later)).toBe(true);
    expect(await flag(pilot)).toBe(true);
    expect(await flag(await seedCompany(db, 'New company'))).toBe(true);
    expect(await consent()).toEqual(before);

    // A raw replay must preserve choices made after the rollout.
    const [exception] = await db.db.query<{ id: string }>(
      "INSERT INTO companies (name, weekly_money_brief) VALUES ('Disabled after rollout', false) RETURNING id");
    await set(regular, false);
    await db.db.exec(migration);
    expect(await flag(regular)).toBe(false);
    expect(await access(regular)).toEqual([{ weekly: false }]);
    expect(await flag(disabled)).toBe(true);
    expect(await db.db.query('SELECT weekly_money_brief FROM companies WHERE id=$1', [exception!.id]))
      .toEqual([{ weekly_money_brief: false }]);
    expect(await consent()).toEqual(before);
  } finally {
    await db.db.close();
  }
}, 300_000);
