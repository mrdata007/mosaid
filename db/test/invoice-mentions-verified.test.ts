// 0630: invoice mention rules confirmed. CNSS and share capital are optional; every required rule is
// verified, so the invoicing gate no longer reports "mentions unverified" and no longer asks for CNSS or capital.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

let t: TestDb;
let co: SeededCompany;

beforeAll(async () => {
  t = await createTestDb();
  co = await seedCompany(t, 'Atelier Mentions');
});

afterAll(async () => {
  await t?.db.close();
});

const owner = (): UserCtx => ({ userId: co.userIds.owner, companyId: co.companyId, deviceId: co.deviceId });

describe('0630 invoice mention rules', () => {
  it('CNSS and share capital are optional; every other rule is required and verified', async () => {
    const rows = await t.db.query<{ key: string; required: boolean; verified: boolean }>(
      'SELECT key, required, verified FROM public.invoice_mention_rules ORDER BY key',
    );
    const byKey = new Map(rows.map((r) => [r.key, r]));
    expect(byKey.get('seller.cnss_number')?.required).toBe(false);
    expect(byKey.get('seller.capital_text')?.required).toBe(false);
    for (const key of ['seller.legal_name', 'seller.legal_form', 'seller.address', 'seller.ice', 'seller.tax_id',
      'seller.trade_register', 'seller.professional_tax', 'buyer.legal_name', 'buyer.address', 'buyer.ice', 'document.due_date']) {
      expect(byKey.get(key), key).toMatchObject({ required: true, verified: true });
    }
    expect(rows.filter((r) => r.required && !r.verified)).toEqual([]);
  });

  it('the invoicing status no longer reports unverified mentions nor asks for CNSS or capital', async () => {
    const [status] = await t.asUser(owner(), (q) => q<{ s: { mentionsRulesUnverified: boolean; missingSellerFields: string[] } }>(
      'SELECT app.company_invoicing_status() AS s'));
    expect(status!.s.mentionsRulesUnverified).toBe(false);
    expect(status!.s.missingSellerFields).not.toContain('cnss_number');
    expect(status!.s.missingSellerFields).not.toContain('capital_text');
  });
});
