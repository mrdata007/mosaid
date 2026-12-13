import { afterAll, beforeAll, expect, it } from 'vitest';
import { seedCompany, SEED_DISPLAY_NAMES, type Role, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';

let db: TestDb;
let c: SeededCompany;
beforeAll(async () => {
  db = await createTestDb();
  c = await seedCompany(db, 'TEST valuation');
  await seedCompany(db, 'TEST separate');
});
afterAll(async () => { await db.db.close(); });

const read = async (role: Role) => db.asUser({ companyId: c.companyId, userId: c.userIds[role] },
  async (q) => (await q<{ value: unknown }>('SELECT app.receipt_valuator() AS value'))[0]!.value);

it('gives the buyer a name, the owner a queue and requires purchases.view', async () => {
  expect(await read('achats')).toEqual({ assigneeName: SEED_DISPLAY_NAMES.owner, mine: false });
  expect(await read('owner')).toEqual({ assigneeName: SEED_DISPLAY_NAMES.owner, mine: true });
  await expect(read('worker')).rejects.toThrow(/forbidden_role/);
});

it('keeps the current destination until an ownership transfer is confirmed, then reroutes', async () => {
  await db.asAdmin((q) => q(`INSERT INTO auth.credentials(user_id, phone_e164, pin_hash, pin_salt, pin_set_at, email, email_verified_at)
    VALUES ($1, '+212691000081', 'scrypt$h', 's', now(), 'test-valuation@example.test', now())
    ON CONFLICT (user_id) DO UPDATE SET email=EXCLUDED.email, email_verified_at=now(), pin_hash='scrypt$h', pin_salt='s', pin_set_at=now()`, [c.userIds.office]));
  const ctx = { companyId: c.companyId, deviceId: c.deviceId };
  const [transfer] = await db.asUser({ ...ctx, userId: c.userIds.owner }, (q) =>
    q<{ id: string }>('SELECT app.request_owner_transfer($1,$2) AS id', [c.userIds.office, c.roleIds.admin]));
  expect(await read('achats')).toEqual({ assigneeName: SEED_DISPLAY_NAMES.owner, mine: false });
  await db.asUser({ ...ctx, userId: c.userIds.office }, (q) => q('SELECT app.confirm_owner_transfer($1)', [transfer!.id]));
  expect(await read('achats')).toEqual({ assigneeName: SEED_DISPLAY_NAMES.office, mine: false });
  expect(await read('office')).toEqual({ assigneeName: SEED_DISPLAY_NAMES.office, mine: true });
  expect(await read('owner')).toEqual({ assigneeName: SEED_DISPLAY_NAMES.office, mine: false });
});
