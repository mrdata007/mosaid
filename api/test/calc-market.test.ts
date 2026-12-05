// Calculateur de devis « Repère Mosaid » (1407): the anonymised cross-company reference.
//   - threshold: 4 contributing companies -> nothing written or shown; 5 -> shown (median of the 5)
//   - a company that opted out is left out (the owner only may change it); test companies are left out
//   - purchases count at the standard key, converted to the base unit (2 t bought -> per kg)
//   - the aggregate table holds no company identifier; app_user has no privilege on it; read only through the definer
//   - one tap copies the median into the company's rate card (origin market), never counted back
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, seedPartners, type SeededCompany } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';

let t: TestDb;
const cos: SeededCompany[] = [];
const owner = (co: SeededCompany) => ({ userId: co.userIds.owner, companyId: co.companyId, deviceId: co.deviceId });
const asOwner = <T extends Record<string, unknown>>(co: SeededCompany, sql: string, params: unknown[] = []) => t.asUser(owner(co), (q) => q<T>(sql, params));
const rate = (co: SeededCompany, centimes: number) =>
  asOwner(co, `SELECT app.calc_rates_save('acier_kg', 'material', 'Acier', 'الفولاذ', 'kg', $1)::text AS id`, [centimes]);
const refresh = () => t.asAdmin((q) => q<{ n: number }>('SELECT app.calc_market_refresh(90, 5) AS n'));
const refs = (co: SeededCompany) => asOwner<{ v: { key: string; medianPer100Centimes: number; nCompanies: number }[] }>(co, `SELECT app.calc_market_refs(ARRAY['acier_kg']) AS v`);

beforeAll(async () => {
  t = await createTestDb();
  for (let i = 0; i < 7; i++) cos.push(await seedCompany(t, `Repère ${i} SARL`));
});
afterAll(async () => {
  await t.db.close();
});

describe('Repère Mosaid', () => {
  it('4 companies -> nothing; the 5th (a purchase converted to kg) -> the median of 5', async () => {
    for (const [i, c] of [130000, 135000, 145000, 150000].map((v, i) => [i, v] as const)) await rate(cos[i]!, c / 100);
    expect((await refresh())[0]!.n).toBe(0);
    expect((await refs(cos[0]!))[0]!.v).toEqual([]);

    // company 4: no rate, but it bought 2 t of an item it tied to acier_kg in a calculation: 2 800,00 HT -> 14,00 DH/kg
    const P = cos[4]!;
    const { supplier } = await seedPartners(t, P);
    const ids = await t.asAdmin(async (q) => {
      const one = async (sql: string, p: unknown[]) => (await q<{ id: string }>(sql, p))[0]!.id;
      const kg = await one(`INSERT INTO units (company_id, code) VALUES ($1, 'kg') RETURNING id::text AS id`, [P.companyId]);
      const tonne = await one(`INSERT INTO units (company_id, code) VALUES ($1, 't') RETURNING id::text AS id`, [P.companyId]);
      const item = await one(`INSERT INTO items (company_id, code, name, photo_path, base_unit_id) VALUES ($1, 'ACR', 'Mon acier S235', 'test/a.jpg', $2) RETURNING id::text AS id`, [P.companyId, kg]);
      await q('INSERT INTO item_unit_conversions (company_id, item_id, unit_id, factor_to_base) VALUES ($1, $2, $3, 1000)', [P.companyId, item, tonne]);
      const loc = await one(`SELECT id::text AS id FROM locations WHERE company_id = $1 ORDER BY created_at LIMIT 1`, [P.companyId]).catch(() => '');
      return { kg, tonne, item, loc };
    });
    const est = (await asOwner<{ id: string }>(P, `SELECT app.calc_create(gen_random_uuid(), '{"templateKey": "libre", "title": "Lien"}'::jsonb, '{}'::jsonb, '[]'::jsonb)::text AS id`))[0]!.id;
    await t.asAdmin(async (q) => {
      const s = await q<{ id: string }>(`INSERT INTO calc_sections (company_id, estimate_id, position, title) VALUES ($1, $2, 1, 'S') RETURNING id::text AS id`, [P.companyId, est]);
      await q(`INSERT INTO calc_lines (company_id, estimate_id, section_id, position, kind, cost_category, label, unit, item_id, rate_key, qty_typed, qty_net, qty)
               VALUES ($1, $2, $3, 1, 'material', 'material', 'Profilé', 'kg', $4, 'acier_kg', 1, 1, 1)`, [P.companyId, est, s[0]!.id, ids.item]);
    });
    const header = { supplier_id: supplier, supplier_ref: randomUUID(), invoice_date: new Date().toISOString().slice(0, 10), total_centimes: 3360000, vat_centimes: 560000 };
    const line = { item_id: ids.item, unit_id: ids.tonne, qty: 2, line_total_centimes: 3360000, vat_centimes: 560000, vat_rate_bp: 2000 };
    await t.asUser(owner(P), async (q) => {
      const [bill] = await q<{ id: string }>("SELECT app.propose_supplier_invoice($1,'test/f.jpg',NULL,$2::jsonb,$3::jsonb,'invoice') AS id", [randomUUID(), JSON.stringify(header), JSON.stringify([line])]);
      await q("SELECT app.set_cgi_operation('out',$1,'GOODS')", [bill!.id]).catch(() => null);
      await q('SELECT app.confirm_supplier_invoice($1, $2)', [bill!.id, ids.loc || null]);
    });
    expect((await refresh())[0]!.n).toBe(1);
    expect((await refs(cos[6]!))[0]!.v).toEqual([expect.objectContaining({ key: 'acier_kg', medianPer100Centimes: 140000, nCompanies: 5 })]);
  });

  it('the aggregate table holds no company identifier; app_user has no privilege; only the definer reads it', async () => {
    const cols = await t.asAdmin((q) => q<{ c: string }>(`SELECT column_name AS c FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'calc_market_refs' ORDER BY ordinal_position`));
    expect(cols.map((r) => r.c)).toEqual(['key', 'unit', 'period_start', 'period_end', 'median_per100', 'p25_per100', 'p75_per100', 'n_companies', 'computed_at']);
    const priv = await t.asAdmin((q) => q<{ s: boolean }>(`SELECT has_table_privilege('app_user', 'public.calc_market_refs', 'SELECT') AS s`));
    expect(priv[0]!.s).toBe(false);
    await expect(asOwner(cos[0]!, 'SELECT * FROM calc_market_refs')).rejects.toThrow();
    // never on an AI channel
    const err = await t.asUser(owner(cos[0]!), async (q) => {
      await q(`SELECT set_config('app.ai_channel', '1', true)`);
      return q(`SELECT app.calc_market_refs(NULL)`);
    }).then(() => null, (e: Error) => e.message);
    expect(err).toBe('forbidden_role');
    // the refresh is not callable by app_user
    await expect(asOwner(cos[0]!, 'SELECT app.calc_market_refresh(90, 5)')).rejects.toThrow();
  });

  it('opt-out (owner only) and test companies are left out of the next aggregation', async () => {
    const off = { defaultMode: 'margin', defaultRateBp: 0, minMarginBp: 1000, minJobPriceCentimes: null, priceRounding: 0, contributeMarket: false };
    await asOwner(cos[0]!, 'SELECT app.calc_settings_save($1::jsonb)', [JSON.stringify(off)]);
    expect((await asOwner<{ v: { contributeMarket: boolean } }>(cos[0]!, 'SELECT app.calc_settings_get() AS v'))[0]!.v.contributeMarket).toBe(false);
    expect((await refresh())[0]!.n).toBe(0);
    expect((await refs(cos[6]!))[0]!.v).toEqual([]);
    // a 6th company joins: back to 5 contributors
    await rate(cos[5]!, 1600);
    expect((await refresh())[0]!.n).toBe(1);
    // a test company never counts
    await t.asAdmin((q) => q('INSERT INTO app.test_companies (company_id) VALUES ($1)', [cos[5]!.companyId]));
    expect((await refresh())[0]!.n).toBe(0);
    await t.asAdmin((q) => q('DELETE FROM app.test_companies WHERE company_id = $1', [cos[5]!.companyId]));
    // only the owner changes the opt-out
    await t.asAdmin((q) => q(`INSERT INTO role_permissions (company_id, role_id, permission_code) SELECT $1, $2, x FROM unnest(ARRAY['calc.use','calc.price','purchase_prices.view','sale_prices.view']) x ON CONFLICT DO NOTHING`, [cos[1]!.companyId, cos[1]!.roleIds.admin]));
    const err = await t.asUser({ userId: cos[1]!.userIds.admin, companyId: cos[1]!.companyId, deviceId: cos[1]!.deviceId }, (q) => q('SELECT app.calc_settings_save($1::jsonb)', [JSON.stringify(off)])).then(() => null, (e: Error) => e.message);
    expect(err).toBe('forbidden_role');
  });

  it('one tap copies the median into the rate card (origin market), never silently, never counted back', async () => {
    const on = { defaultMode: 'margin', defaultRateBp: 0, minMarginBp: 1000, minJobPriceCentimes: null, priceRounding: 0, contributeMarket: true };
    await asOwner(cos[0]!, 'SELECT app.calc_settings_save($1::jsonb)', [JSON.stringify(on)]);
    expect((await refresh())[0]!.n).toBe(1);
    const C = cos[6]!;
    expect((await asOwner<{ v: unknown[] }>(C, 'SELECT app.calc_rates_amounts() AS v'))[0]!.v).toEqual([]);
    await asOwner(C, `SELECT app.calc_market_use('acier_kg')::text AS id`);
    const rates = (await asOwner<{ v: { key: string; amountCentimes: number; origin: string }[] }>(C, 'SELECT app.calc_rates_amounts() AS v'))[0]!.v;
    expect(rates).toEqual([expect.objectContaining({ key: 'acier_kg', origin: 'market' })]);
    // its copy of the median does not count as a 7th contribution
    await refresh();
    expect((await refs(C))[0]!.v[0]!.nCompanies).toBe(6);
  });
});
