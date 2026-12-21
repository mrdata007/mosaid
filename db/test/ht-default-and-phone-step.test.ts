import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';

let db: TestDb;
let co: SeededCompany;

beforeAll(async () => {
  db = await createTestDb();
  co = await seedCompany(db, 'Test HT Default & Phone Step');
}, 120_000);

afterAll(async () => {
  await db?.db.close();
});

describe('1589: HT default and phone-only onboarding step', () => {
  it('defaults newly inserted companies to prices_include_vat = false (HT) without touching existing TTC companies', async () => {
    const [existing] = await db.asAdmin((q) => q<{ prices_include_vat: boolean }>(
      'SELECT prices_include_vat FROM public.companies WHERE id = $1',
      [co.companyId],
    ));
    expect(existing?.prices_include_vat).toBe(true);

    const [created] = await db.asAdmin((q) => q<{ prices_include_vat: boolean }>(
      "INSERT INTO public.companies (name) VALUES ('Nouvelle société HT') RETURNING prices_include_vat",
    ));
    expect(created?.prices_include_vat).toBe(false);
  });

  it('marks the phone onboarding step done only for a non-revoked, non-shop phone device (not web)', async () => {
    const owner = { userId: co.userIds.owner, companyId: co.companyId };
    // Ensure the owner has no enrolled devices first.
    await db.asAdmin((q) => q(
      'DELETE FROM public.enrolled_devices WHERE company_id = $1 AND user_id = $2',
      [co.companyId, co.userIds.owner],
    ));

    // Add a web device only: phone step must remain 'open'.
    await db.asAdmin((q) => q(
      `INSERT INTO public.enrolled_devices (company_id, user_id, kind, label, enrolled_by)
       VALUES ($1, $2, 'web', 'Desktop browser', $2)`,
      [co.companyId, co.userIds.owner],
    ));
    const [withWeb] = await db.asUser(owner, (q) => q<{ status: { steps: Array<{ key: string; state: string }> } }>(
      'SELECT app.onboarding_status() AS status',
    ));
    expect(withWeb?.status.steps.find((s) => s.key === 'phone')?.state).toBe('open');

    // Add a phone device: phone step becomes 'done'.
    await db.asAdmin((q) => q(
      `INSERT INTO public.enrolled_devices (company_id, user_id, kind, label, enrolled_by)
       VALUES ($1, $2, 'phone', 'Owner phone', $2)`,
      [co.companyId, co.userIds.owner],
    ));
    const [withPhone] = await db.asUser(owner, (q) => q<{ status: { steps: Array<{ key: string; state: string }> } }>(
      'SELECT app.onboarding_status() AS status',
    ));
    expect(withPhone?.status.steps.find((s) => s.key === 'phone')?.state).toBe('done');
  });
});
