// S4: the shared test fixture seeds a company like a real one after 0727: cost basis 'ht' (a VAT payer that recovers
// the VAT on its purchases). A suite that models an outside-VAT company opts in with useSeedCostBasis('ttc').
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, useSeedCostBasis } from '../src/seed.js';
import { createTestDb, type TestDb } from '../src/testing.js';

let t: TestDb;
beforeAll(async () => {
  t = await createTestDb();
});
afterAll(async () => {
  await t.db.close();
});

const basis = async (id: string) => (await t.asAdmin((q) => q<{ b: string }>('SELECT cost_basis::text AS b FROM companies WHERE id = $1', [id])))[0]!.b;

describe('seedCompany cost basis', () => {
  it("is 'ht' by default; 'ttc' only when the suite asks; back to 'ht' afterwards", async () => {
    expect(await basis((await seedCompany(t, 'Seed HT')).companyId)).toBe('ht');
    useSeedCostBasis('ttc');
    expect(await basis((await seedCompany(t, 'Seed TTC')).companyId)).toBe('ttc');
    useSeedCostBasis('ht');
    expect(await basis((await seedCompany(t, 'Seed HT encore')).companyId)).toBe('ht');
  });
});
