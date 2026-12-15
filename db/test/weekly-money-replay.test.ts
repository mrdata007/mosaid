import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { seedCompany } from '../src/seed.js';
import { createTestDb, MIGRATIONS_DIR } from '../src/testing.js';

it('replays the raw 1524 SQL without replacing the private claim batch or losing consent', async () => {
  const db = await createTestDb();
  try {
    const co = await seedCompany(db, 'Weekly replay');
    const owner = { companyId: co.companyId, userId: co.userIds.owner };
    const email = `${owner.userId}@mosaid.test`;
    await db.db.query('INSERT INTO auth.credentials(user_id, email, email_verified_at) VALUES ($1, $2, now())',
      [owner.userId, email]);
    await db.db.query('UPDATE public.companies SET weekly_money_brief = true WHERE id = $1', [owner.companyId]);
    await db.asUser(owner, q => q('SELECT app.money_set_weekly_email(true, true)'));
    await db.db.query("SELECT app._lifecycle_enqueue($1, $2, 'pin_locked', 'replay-1524', '{}')",
      [owner.companyId, owner.userId]);

    const snapshot = () => db.db.query(`
      SELECT to_jsonb(s) AS consent, p.oid, p.prosrc,
             has_function_privilege('app_mailer', p.oid, 'EXECUTE') AS exposed
        FROM app.weekly_money_subscriptions s CROSS JOIN pg_proc p
       WHERE s.company_id = $1 AND s.user_id = $2
         AND p.oid = 'app._lifecycle_claim_batch(integer, text[])'::regprocedure
    `, [owner.companyId, owner.userId]);
    const original = await snapshot();
    expect(original).toMatchObject([{ exposed: false, consent: { user_id: owner.userId } }]);
    // Bypass the checksum runner on purpose. The full migration already ran in createTestDb.
    await db.db.exec(await readFile(join(MIGRATIONS_DIR, '1524_weekly_money_brief.sql'), 'utf8'));
    expect(await snapshot()).toEqual(original);
    expect(await db.asUser(owner, q => q("SELECT app.money_weekly_email(true)->>'state' AS state")))
      .toEqual([{ state: 'on' }]);
    expect(await db.asAdmin(async q => {
      await q('SET LOCAL ROLE app_mailer');
      return q("SELECT recipient FROM app.lifecycle_claim(1, ARRAY['pin_locked'])");
    })).toEqual([{ recipient: email }]);
  } finally {
    await db.db.close();
  }
}, 300_000);
