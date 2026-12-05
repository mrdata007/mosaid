// Calculateur de devis « Repère Mosaid » (1407, Fable review B6): the anonymised cross-company reference.
//   - threshold on distinct OWNERS: 4 -> nothing written or shown; 5 -> the median only; the p25 / p75 band from 10
//   - one owner with two companies counts once; companies on trial and test companies are left out; opt-out (owner only)
//   - every published figure rounded to 3 significant digits (never an exact company figure)
//   - purchases count at the standard key, converted to the base unit (2 t bought -> per kg)
//   - the aggregate table holds no company identifier; app_user has no privilege on it; read only through the definer
//   - one tap copies the median into the company's rate card (origin market, dated), never counted back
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
interface Ref { key: string; medianPer100Centimes: number; p25Per100Centimes: number | null; p75Per100Centimes: number | null; nCompanies: number }
const refs = async (co: SeededCompany) => (await asOwner<{ v: Ref[] }>(co, `SELECT app.calc_market_refs(ARRAY['acier_kg']) AS v`))[0]!.v;

beforeAll(async () => {
  t = await createTestDb();
  for (let i = 0; i < 13; i++) cos.push(await seedCompany(t, `Repère ${i} SARL`));
  // paying companies (a trial company never counts)
  await t.asAdmin((q) => q(`UPDATE companies SET plan_state = 'active' WHERE id = ANY ($1::uuid[])`, [cos.map((x) => x.companyId)]));
});
afterAll(async () => {
  await t.db.close();
});

describe('Repère Mosaid', () => {
  it('4 owners -> nothing; the 5th (a purchase converted to kg) -> the median of 5, no band', async () => {
    for (const [i, c] of [130000, 135000, 145000, 150000].map((v, i) => [i, v] as const)) await rate(cos[i]!, c / 100);
    expect((await refresh())[0]!.n).toBe(0);
    expect(await refs(cos[0]!)).toEqual([]);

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
    expect(await refs(cos[12]!)).toEqual([expect.objectContaining({ key: 'acier_kg', medianPer100Centimes: 140000, p25Per100Centimes: null, p75Per100Centimes: null, nCompanies: 5 })]);
  });

  it('the aggregate table holds no company identifier; app_user has no privilege; only the definer reads it', async () => {
    const cols = await t.asAdmin((q) => q<{ c: string }>(`SELECT column_name AS c FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'calc_market_refs' ORDER BY ordinal_position`));
    expect(cols.map((r) => r.c)).toEqual(['key', 'unit', 'period_start', 'period_end', 'median_per100', 'p25_per100', 'p75_per100', 'n_companies', 'computed_at']);
    const priv = await t.asAdmin((q) => q<{ s: boolean }>(`SELECT has_table_privilege('app_user', 'public.calc_market_refs', 'SELECT') AS s`));
    expect(priv[0]!.s).toBe(false);
    await expect(asOwner(cos[0]!, 'SELECT * FROM calc_market_refs')).rejects.toThrow();
    const err = await t.asUser(owner(cos[0]!), async (q) => {
      await q(`SELECT set_config('app.ai_channel', '1', true)`);
      return q(`SELECT app.calc_market_refs(NULL)`);
    }).then(() => null, (e: Error) => e.message);
    expect(err).toBe('forbidden_role');
    await expect(asOwner(cos[0]!, 'SELECT app.calc_market_refresh(90, 5)')).rejects.toThrow();
  });

  it('opt-out (owner only), trial companies and test companies are left out of the next aggregation', async () => {
    const off = { defaultMode: 'margin', defaultRateBp: 0, minMarginBp: 1000, minJobPriceCentimes: null, priceRounding: 0, contributeMarket: false };
    await asOwner(cos[0]!, 'SELECT app.calc_settings_save($1::jsonb)', [JSON.stringify(off)]);
    expect((await asOwner<{ v: { contributeMarket: boolean } }>(cos[0]!, 'SELECT app.calc_settings_get() AS v'))[0]!.v.contributeMarket).toBe(false);
    expect((await refresh())[0]!.n).toBe(0);
    await rate(cos[5]!, 1600);
    expect((await refresh())[0]!.n).toBe(1);
    await t.asAdmin((q) => q('INSERT INTO app.test_companies (company_id) VALUES ($1)', [cos[5]!.companyId]));
    expect((await refresh())[0]!.n).toBe(0);
    await t.asAdmin((q) => q('DELETE FROM app.test_companies WHERE company_id = $1', [cos[5]!.companyId]));
    await t.asAdmin((q) => q(`UPDATE companies SET plan_state = 'trial' WHERE id = $1`, [cos[5]!.companyId]));
    expect((await refresh())[0]!.n).toBe(0);
    await t.asAdmin((q) => q(`UPDATE companies SET plan_state = 'active' WHERE id = $1`, [cos[5]!.companyId]));
    expect((await refresh())[0]!.n).toBe(1);
    // only the owner changes the opt-out
    await t.asAdmin((q) => q(`INSERT INTO role_permissions (company_id, role_id, permission_code) SELECT $1, $2, x FROM unnest(ARRAY['calc.use','calc.price','purchase_prices.view','sale_prices.view','stock_value.view']) x ON CONFLICT DO NOTHING`, [cos[1]!.companyId, cos[1]!.roleIds.admin]));
    const err = await t.asUser({ userId: cos[1]!.userIds.admin, companyId: cos[1]!.companyId, deviceId: cos[1]!.deviceId }, (q) => q('SELECT app.calc_settings_save($1::jsonb)', [JSON.stringify(off)])).then(() => null, (e: Error) => e.message);
    expect(err).toBe('forbidden_role');
  });

  it('one owner with two companies counts once', async () => {
    // contributors now: 1, 2, 3, 4, 5 (company 0 opted out). Company 6 gets a rate: 6 owners...
    await rate(cos[6]!, 1700);
    expect((await refs(cos[12]!)).length).toBe(1);
    await refresh();
    expect((await refs(cos[12]!))[0]!.nCompanies).toBe(6);
    // ... but if companies 5 and 6 have the same owner, that owner counts once (owner = smallest owner user id)
    const [a, b] = [cos[5]!, cos[6]!];
    const shared = a.userIds.owner < b.userIds.owner ? a.userIds.owner : b.userIds.owner;
    const other = shared === a.userIds.owner ? b : a;
    // (the app refuses a second owner membership; the test writes it with triggers off, as a data fixture)
    await t.asAdmin(async (q) => {
      await q('SET LOCAL session_replication_role = replica');
      await q('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [other.companyId, shared, other.roleIds.owner]);
    });
    await refresh();
    expect((await refs(cos[12]!))[0]!.nCompanies).toBe(5);
  });

  it('the p25 / p75 band from 10 owners; every figure rounded to 3 significant digits', async () => {
    for (const [i, v] of [[7, 1234], [8, 1356], [9, 1491], [10, 1527], [11, 1588]] as const) await rate(cos[i]!, v);
    await refresh();
    const r = (await refs(cos[12]!))[0]!;
    expect(r.nCompanies).toBe(10);
    for (const v of [r.medianPer100Centimes, r.p25Per100Centimes!, r.p75Per100Centimes!]) expect(v % 1000).toBe(0);
    expect(r.p25Per100Centimes).not.toBeNull();
    expect(r.p25Per100Centimes! <= r.medianPer100Centimes && r.medianPer100Centimes <= r.p75Per100Centimes!).toBe(true);
  });

  it('one tap copies the median into the rate card (origin market, dated), never counted back', async () => {
    const C = cos[12]!;
    expect((await asOwner<{ v: unknown[] }>(C, 'SELECT app.calc_rates_amounts() AS v'))[0]!.v).toEqual([]);
    await asOwner(C, `SELECT app.calc_market_use('acier_kg')::text AS id`);
    const rates = (await asOwner<{ v: { key: string; origin: string; originDate: string | null }[] }>(C, 'SELECT app.calc_rates_amounts() AS v'))[0]!.v;
    expect(rates).toEqual([expect.objectContaining({ key: 'acier_kg', origin: 'market' })]);
    expect(rates[0]!.originDate).not.toBeNull();
    await refresh();
    expect((await refs(C))[0]!.nCompanies).toBe(10);
  });
});
