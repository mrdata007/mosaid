// Plan 2b Task 5: VAT-inclusive amounts (0016). Hand-computed numbers from the plan.
//
// Amounts are typed TTC (VAT inside); the VAT part is stored beside them as an amount, never a rate.
// companies.cost_basis: 'ttc' (the seeded companies; the default before 0727) -> movement value = TTC total; 'ht' -> total - VAT.
//
// Basis ttc: receipt WOOD 10 for 120000, VAT 20000 -> value 120000, CMUP 12000, last price 12000;
//   issue 4 -> -48000, VAT 0.
// Basis ht (set before any movement): same receipt -> value 100000, CMUP 10000, last price 10000.
// Project (Plan 2 Task 8 numbers): materials 207000 + labour 70000 = cost 277000.
//   accept(600000, VAT 100000): margin = (600000 - 100000) - 277000 = 223000;
//   bp = 223000 x 10000 / 500000 = 4460. accept(500000, no VAT): 500000 - 277000 = 223000, 4460.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCatalog, seedCompany, seedProduction, type Role, type SeededCatalog, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { seedEstimateFixture, useAndConfirm } from './fixtures/estimate.js';
import { acceptPendingSteps } from './fixtures/steps.js';
import { useSeedCostBasis } from '../src/seed.js';

// S4: new companies are 'ht' (0727). This suite models an outside-VAT company, stock valued TTC: its pinned
// numbers include the VAT, so it seeds 'ttc' explicitly (the HT behaviour is in cost-basis-default.test.ts).
useSeedCostBasis('ttc');

let t: TestDb;
let T: SeededCompany; // basis ttc
let H: SeededCompany; // basis ht
let tCat: SeededCatalog;
let hCat: SeededCatalog;

beforeAll(async () => {
  t = await createTestDb();
  T = await seedCompany(t, 'Atelier TTC');
  H = await seedCompany(t, 'Atelier HT');
  tCat = await seedCatalog(t, T.companyId);
  hCat = await seedCatalog(t, H.companyId);
});

afterAll(async () => {
  await t.db.close();
});

function ctx(c: SeededCompany, role: Role, withDevice = false): UserCtx {
  return { userId: c.userIds[role], companyId: c.companyId, ...(withDevice ? { deviceId: c.deviceId } : {}) };
}

async function post(
  c: UserCtx,
  item: string,
  location: string,
  type: string,
  qty: string,
  total: number | null,
  vat: number | null,
): Promise<string> {
  const rows = await t.asUser(c, (q) =>
    q<{ id: string }>(
      `SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, $3::app.movement_type, $4::numeric, $5::bigint, 'test', NULL,
                                      NULL, now(), $6::bigint)::text AS id`,
      [item, location, type, qty, total, vat],
    ),
  );
  return rows[0]!.id;
}

async function movement(id: string): Promise<{ value: number; vat: number }> {
  const rows = await t.asAdmin((q) =>
    q<{ value: string; vat: string }>('SELECT value_centimes::text AS value, vat_centimes::text AS vat FROM stock_movements WHERE id = $1', [id]),
  );
  return { value: Number(rows[0]!.value), vat: Number(rows[0]!.vat) };
}

async function cmup(c: UserCtx, item: string): Promise<number | null> {
  const rows = await t.asUser(c, (q) => q<{ v: string | null }>('SELECT cmup_centimes::text AS v FROM item_cmup WHERE item_id = $1', [item]));
  return rows[0]?.v == null ? null : Number(rows[0].v);
}

async function lastPrice(c: UserCtx, item: string): Promise<number | null> {
  const rows = await t.asUser(c, (q) => q<{ v: string | null }>('SELECT app.item_last_purchase_price($1)::text AS v', [item]));
  return rows[0]?.v == null ? null : Number(rows[0].v);
}

async function basis(c: UserCtx): Promise<string> {
  const rows = await t.asUser(c, (q) => q<{ b: string }>('SELECT app.company_cost_basis()::text AS b'));
  return rows[0]!.b;
}

async function setBasis(c: UserCtx, b: string): Promise<unknown> {
  return t.asUser(c, (q) => q('SELECT app.set_company_cost_basis($1::app.cost_basis)', [b]));
}

describe('company cost basis', () => {
  it("a seeded (pre-0727) company is 'ttc'; a worker can read it; office cannot change it (forbidden_role)", async () => {
    expect(await basis(ctx(T, 'worker'))).toBe('ttc');
    expect(await basis(ctx(T, 'owner'))).toBe('ttc');
    await expect(setBasis(ctx(T, 'office'), 'ht')).rejects.toThrow('forbidden_role');
    expect(await basis(ctx(T, 'owner'))).toBe('ttc');
  });

  it("B's owner cannot change A's basis (not_member); changing B's own leaves A alone", async () => {
    const B = await seedCompany(t, 'Atelier B');
    await expect(setBasis({ userId: B.userIds.owner, companyId: T.companyId }, 'ht')).rejects.toThrow('not_member');
    await setBasis(ctx(B, 'owner'), 'ht');
    expect(await basis(ctx(B, 'owner'))).toBe('ht');
    expect(await basis(ctx(T, 'owner'))).toBe('ttc');
  });
});

describe('receipts on basis ttc (company T)', () => {
  it('receipt WOOD 10 for 120000, VAT 20000 -> value 120000, vat 20000; CMUP 12000; last price 12000', async () => {
    const id = await post(ctx(T, 'office'), tCat.wood, tCat.warehouse, 'receipt', '10', 120000, 20000);
    expect(await movement(id)).toEqual({ value: 120000, vat: 20000 });
    expect(await cmup(ctx(T, 'owner'), tCat.wood)).toBe(12000);
    expect(await lastPrice(ctx(T, 'owner'), tCat.wood)).toBe(12000);
  });

  it('issue 4 WOOD -> value -48000, vat 0', async () => {
    const id = await post(ctx(T, 'office'), tCat.wood, tCat.warehouse, 'issue_production', '4', null, 0);
    expect(await movement(id)).toEqual({ value: -48000, vat: 0 });
  });

  it('VAT above the total, negative VAT, NULL VAT, VAT on an issue -> invalid_movement', async () => {
    const office = ctx(T, 'office');
    await expect(post(office, tCat.wood, tCat.warehouse, 'receipt', '10', 120000, 120001)).rejects.toThrow('invalid_movement');
    await expect(post(office, tCat.wood, tCat.warehouse, 'receipt', '10', 120000, -1)).rejects.toThrow('invalid_movement');
    await expect(post(office, tCat.wood, tCat.warehouse, 'opening', '10', 120000, null)).rejects.toThrow('invalid_movement');
    await expect(post(office, tCat.wood, tCat.warehouse, 'issue_production', '1', null, 5)).rejects.toThrow('invalid_movement');
    // VAT equal to the total is allowed (bound is inclusive).
    const id = await post(office, tCat.screw, tCat.warehouse, 'opening', '1', 500, 500);
    expect(await movement(id)).toEqual({ value: 500, vat: 500 });
  });

  it('receipt with the old 10 arguments (no VAT) -> vat 0, value = total, CMUP and last price unchanged rules', async () => {
    const rows = await t.asUser(ctx(T, 'office'), (q) =>
      q<{ id: string }>(
        `SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt'::app.movement_type, 1000::numeric, 50000::bigint, 'test', NULL,
                                        NULL, now())::text AS id`,
        [tCat.screw, tCat.warehouse],
      ),
    );
    expect(await movement(rows[0]!.id)).toEqual({ value: 50000, vat: 0 });
    // SCREW: opening 1 for 500 + receipt 1000 for 50000 -> 1001 / 50500; last price = receipt 50.
    expect(await lastPrice(ctx(T, 'owner'), tCat.screw)).toBe(50);
    expect(await cmup(ctx(T, 'owner'), tCat.screw)).toBeCloseTo(50500 / 1001, 10);
  });

  it('the old 10-argument function is gone (one signature only)', async () => {
    const rows = await t.asAdmin((q) =>
      q<{ sig: string }>(
        `SELECT p.oid::regprocedure::text AS sig FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'app' AND p.proname = 'post_stock_movement'`,
      ),
    );
    expect(rows.length).toBe(1);
    expect(rows[0]!.sig).toBe(
      'app.post_stock_movement(uuid,uuid,uuid,app.movement_type,numeric,bigint,text,uuid,uuid,timestamp with time zone,bigint)',
    );
  });
});

describe('receipts on basis ht (company H)', () => {
  it('set ht before any movement; receipt 10 for 120000, VAT 20000 -> value 100000, vat 20000; CMUP 10000; last price 10000', async () => {
    await setBasis(ctx(H, 'owner'), 'ht');
    expect(await basis(ctx(H, 'worker'))).toBe('ht');
    const id = await post(ctx(H, 'office'), hCat.wood, hCat.warehouse, 'receipt', '10', 120000, 20000);
    expect(await movement(id)).toEqual({ value: 100000, vat: 20000 });
    expect(await cmup(ctx(H, 'owner'), hCat.wood)).toBe(10000);
    expect(await lastPrice(ctx(H, 'owner'), hCat.wood)).toBe(10000);
  });

  it("after that receipt: set_company_cost_basis('ttc') -> basis_locked, basis stays ht", async () => {
    await expect(setBasis(ctx(H, 'owner'), 'ttc')).rejects.toThrow('basis_locked');
    expect(await basis(ctx(H, 'owner'))).toBe('ht');
  });

  it('audit: one companies update row for the basis change, ttc -> ht, by the owner', async () => {
    const rows = await t.asUser(ctx(H, 'owner'), (q) =>
      q<{ old_b: string; new_b: string; user_id: string }>(
        `SELECT old_row ->> 'cost_basis' AS old_b, new_row ->> 'cost_basis' AS new_b, user_id::text AS user_id
           FROM audit_log
          WHERE table_name = 'companies' AND action = 'update' AND row_id = $1
            AND old_row ->> 'cost_basis' IS DISTINCT FROM new_row ->> 'cost_basis'`,
        [H.companyId],
      ),
    );
    expect(rows).toEqual([{ old_b: 'ttc', new_b: 'ht', user_id: H.userIds.owner }]);
  });
});

describe('estimate uses the company basis', () => {
  async function woodUnitPrice(c: SeededCompany, product: string, wood: string): Promise<number> {
    const rows = await t.asUser(ctx(c, 'owner'), (q) =>
      q<{ p: string }>('SELECT unit_price_centimes::text AS p FROM app.estimate_product_lines($1, 1) WHERE ref_id = $2', [
        product,
        wood,
      ]),
    );
    return Number(rows[0]!.p);
  }

  it('basis ttc: newest WOOD receipt 10 for 120000 incl. VAT 20000 -> wood unit price 12000 (TTC)', async () => {
    const E = await seedCompany(t, 'Atelier Estimation TTC');
    const fx = await seedEstimateFixture(t, E.companyId);
    await post(fx.office, fx.catalog.wood, fx.catalog.warehouse, 'receipt', '10', 120000, 20000);
    expect(await woodUnitPrice(E, fx.product, fx.catalog.wood)).toBe(12000);
  });

  it('basis ht: same receipt -> wood unit price 10000 (HT)', async () => {
    const E = await seedCompany(t, 'Atelier Estimation HT');
    await setBasis(ctx(E, 'owner'), 'ht');
    const fx = await seedEstimateFixture(t, E.companyId);
    await post(fx.office, fx.catalog.wood, fx.catalog.warehouse, 'receipt', '10', 120000, 20000);
    expect(await woodUnitPrice(E, fx.product, fx.catalog.wood)).toBe(10000);
  });
});

describe('project sale price with VAT and gross margin', () => {
  interface Actuals {
    total_cost_centimes: number;
    sale_price_centimes: number | null;
    sale_vat_centimes: number | null;
    gross_margin_centimes: number | null;
    gross_margin_bp: number | null;
  }

  async function actuals(c: UserCtx, project: string): Promise<Actuals> {
    const rows = await t.asUser(c, (q) =>
      q<Record<string, string | null>>(
        `SELECT a.total_cost_centimes::text, a.sale_price_centimes::text, a.sale_vat_centimes::text,
                a.gross_margin_centimes::text, a.gross_margin_bp::text
           FROM app.project_actuals($1) a`,
        [project],
      ),
    );
    const r = rows[0]!;
    const n = (v: string | null | undefined): number | null => (v == null ? null : Number(v));
    return {
      total_cost_centimes: Number(r.total_cost_centimes),
      sale_price_centimes: n(r.sale_price_centimes),
      sale_vat_centimes: n(r.sale_vat_centimes),
      gross_margin_centimes: n(r.gross_margin_centimes),
      gross_margin_bp: n(r.gross_margin_bp),
    };
  }

  async function createProject(c: UserCtx, name: string): Promise<string> {
    const rows = await t.asUser(c, (q) => q<{ id: string }>(`SELECT app.create_project($1, 'test/p.jpg')::text AS id`, [name]));
    return rows[0]!.id;
  }

  /** Plan 2 Task 8 actuals in a fresh company: materials 207000, labour 70000 -> cost 277000. */
  async function projectWithCost(name: string): Promise<{ C: SeededCompany; project: string }> {
    const C = await seedCompany(t, name);
    const cat = await seedCatalog(t, C.companyId);
    const prod = await seedProduction(t, C.companyId);
    const office = ctx(C, 'office', true);
    const worker = ctx(C, 'worker', true);
    const project = await createProject(office, 'Bureau Idrissi');
    await post(office, cat.wood, cat.warehouse, 'receipt', '10', 100000, 0);
    await post(office, cat.wood, cat.warehouse, 'receipt', '30', 360000, 0);
    const run = (
      await t.asUser(office, (q) =>
        q<{ id: string }>('SELECT app.create_production_run($1, 1::numeric, $2)::text AS id', [prod.product, project]),
      )
    )[0]!.id;
    await useAndConfirm(t, { office, worker }, run, cat.wood, cat.piece, '20', prod.e1);
    const ret = (
      await t.asUser(worker, (q) =>
        q<{ id: string }>(`SELECT app.propose_material_usage($1, $2, $3, $4, 2, 'returned', 'tap_count', $5)::text AS id`, [
          crypto.randomUUID(),
          run,
          cat.wood,
          cat.piece,
          prod.e1,
        ]),
      )
    )[0]!.id;
    await t.asUser(office, (q) => q('SELECT app.confirm_material_usage($1)', [ret]));
    const day = Date.UTC(2026, 2, 3, 7, 0, 0);
    const at = (m: number): string => new Date(day + m * 60_000).toISOString();
    const ev = (step: string, emp: string, kind: string, when: string): Promise<unknown> =>
      t.asUser(worker, (q) =>
        q('SELECT app.record_step_event($1, $2, $3, $4, $5::app.step_event_kind, $6::timestamptz)', [
          crypto.randomUUID(),
          run,
          step,
          emp,
          kind,
          when,
        ]),
      );
    await ev(prod.s1, prod.e1, 'start', at(0));
    await ev(prod.s1, prod.e1, 'finish', at(300));
    await ev(prod.s2, prod.e2, 'start', at(0));
    await ev(prod.s2, prod.e2, 'finish', at(600));
    await acceptPendingSteps(t, office, run);
    return { C, project };
  }

  it('accept_project(PRJ, 600000, 100000) -> sale 600000, VAT 100000, margin 223000, 4460 bp', async () => {
    const { C, project } = await projectWithCost('Atelier Projet TVA');
    await t.asUser(ctx(C, 'office'), (q) => q('SELECT app.accept_project($1, 600000, 100000)', [project]));
    expect(await actuals(ctx(C, 'owner'), project)).toEqual({
      total_cost_centimes: 277000,
      sale_price_centimes: 600000,
      sale_vat_centimes: 100000,
      gross_margin_centimes: 223000,
      gross_margin_bp: 4460,
    });
    const shown = await t.asUser(ctx(C, 'office'), (q) =>
      q<{ s: string; v: string }>(
        'SELECT sale_price_centimes::text AS s, sale_vat_centimes::text AS v FROM project_sale_prices WHERE id = $1',
        [project],
      ),
    );
    expect(shown).toEqual([{ s: '600000', v: '100000' }]);
    const budget = await t.asUser(ctx(C, 'owner'), (q) =>
      q<{ s: string; v: string }>(
        `SELECT planned_sale_price_centimes::text AS s, planned_sale_vat_centimes::text AS v
           FROM project_budgets WHERE project_id = $1`,
        [project],
      ),
    );
    expect(budget).toEqual([{ s: '600000', v: '100000' }]);
  });

  it('accept_project(PRJ2, 500000) without VAT -> margin as in Plan 2 (223000, 4460), VAT 0', async () => {
    const { C, project } = await projectWithCost('Atelier Projet sans TVA');
    await t.asUser(ctx(C, 'office'), (q) => q('SELECT app.accept_project($1, 500000)', [project]));
    expect(await actuals(ctx(C, 'owner'), project)).toEqual({
      total_cost_centimes: 277000,
      sale_price_centimes: 500000,
      sale_vat_centimes: 0,
      gross_margin_centimes: 223000,
      gross_margin_bp: 4460,
    });
  });

  it('VAT above the price, negative or NULL VAT -> invalid_amount; the project stays draft', async () => {
    const office = ctx(T, 'office');
    const p = await createProject(office, 'TVA fausse');
    await expect(t.asUser(office, (q) => q('SELECT app.accept_project($1, 500000, 500001)', [p]))).rejects.toThrow('invalid_amount');
    await expect(t.asUser(office, (q) => q('SELECT app.accept_project($1, 500000, -1)', [p]))).rejects.toThrow('invalid_amount');
    await expect(t.asUser(office, (q) => q('SELECT app.accept_project($1, 500000, NULL)', [p]))).rejects.toThrow('invalid_amount');
    const rows = await t.asAdmin((q) => q<{ s: string }>('SELECT status::text AS s FROM projects WHERE id = $1', [p]));
    expect(rows[0]!.s).toBe('draft');
  });

  it('a sale entirely of VAT (price = VAT) -> margin = -cost, bp NULL (base 0)', async () => {
    const owner = ctx(T, 'owner');
    const p = await createProject(owner, 'Tout TVA');
    await t.asUser(owner, (q) => q('SELECT app.accept_project($1, 1000, 1000)', [p]));
    expect(await actuals(owner, p)).toEqual({
      total_cost_centimes: 0,
      sale_price_centimes: 1000,
      sale_vat_centimes: 1000,
      gross_margin_centimes: 0,
      gross_margin_bp: null,
    });
  });
});

describe('VAT columns are not readable directly', () => {
  it('app_user has no SELECT on stock_movements.vat_centimes, projects.sale_vat_centimes, companies.cost_basis', async () => {
    for (const [table, column] of [
      ['stock_movements', 'vat_centimes'],
      ['projects', 'sale_vat_centimes'],
      ['companies', 'cost_basis'],
    ] as const) {
      const rows = await t.asAdmin((q) =>
        q<{ ok: boolean }>(`SELECT has_column_privilege('app_user', $1, $2, 'SELECT') AS ok`, [`public.${table}`, column]),
      );
      expect([table, column, rows[0]?.ok]).toEqual([table, column, false]);
    }
    await expect(t.asUser(ctx(T, 'owner'), (q) => q('SELECT vat_centimes FROM stock_movements'))).rejects.toThrow(/permission denied/);
  });

  // 0036: achats is the purchase-prices-only template (admin now holds stock_value.view).
  it('achats (purchase_prices.view) reads receipt VAT through stock_movement_values; office sees no rows', async () => {
    const admin = await t.asUser(ctx(T, 'achats'), (q) =>
      q<{ item: string; vat: string }>(
        `SELECT v.item_id::text AS item, v.vat_centimes::text AS vat FROM stock_movement_values v
          WHERE v.item_id = $1 ORDER BY v.vat_centimes DESC`,
        [tCat.wood],
      ),
    );
    // WOOD in T: one receipt (VAT 20000); the issue is hidden from a purchase-prices-only role.
    expect(admin).toEqual([{ item: tCat.wood, vat: '20000' }]);
    expect(await t.asUser(ctx(T, 'office'), (q) => q('SELECT vat_centimes FROM stock_movement_values'))).toEqual([]);
  });
});
