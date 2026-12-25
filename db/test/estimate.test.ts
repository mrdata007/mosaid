// Task 7: deterministic cost estimate with range. Numbers hand-computed in the plan (fixture table
// in test/fixtures/estimate.ts). Per unit: R1 32000, R2 44133.33, R3 38366.67 (R4 abnormal, excluded).
// Medians: wood 2.5, screw 20, S1 30 min, S2 60 min. p10 = 33273.33, p90 = 42980.00.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCompany, type SeededCompany } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { seedEstimateFixture, useAndConfirm, type EstimateFixture } from './fixtures/estimate.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let fx: EstimateFixture;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  B = await seedCompany(t, 'Atelier B');
  fx = await seedEstimateFixture(t, A.companyId);
});

afterAll(async () => {
  await t.db.close();
});

type RoleName = keyof SeededCompany['userIds'];
function ctx(company: SeededCompany, role: RoleName): UserCtx {
  return { userId: company.userIds[role], companyId: company.companyId };
}

interface Estimate {
  n_runs: number;
  materials_centimes: number | null;
  labour_centimes: number | null;
  overhead_centimes: number | null;
  total_centimes: number | null;
  low_centimes: number | null;
  high_centimes: number | null;
  missing_price_item_ids: string[];
}

async function estimate(c: UserCtx, product: string, qty: string): Promise<Estimate> {
  const rows = await t.asUser(c, (q) =>
    q<Record<string, string | number | null> & { missing: string[] | null }>(
      `SELECT e.n_runs, e.materials_centimes::text, e.labour_centimes::text, e.overhead_centimes::text,
              e.total_centimes::text, e.low_centimes::text, e.high_centimes::text,
              e.missing_price_item_ids::text[] AS missing
         FROM app.estimate_product_cost($1, $2::numeric) e`,
      [product, qty],
    ),
  );
  const r = rows[0]!;
  const n = (v: string | number | null | undefined): number | null => (v === null || v === undefined ? null : Number(v));
  return {
    n_runs: Number(r.n_runs),
    materials_centimes: n(r.materials_centimes),
    labour_centimes: n(r.labour_centimes),
    overhead_centimes: n(r.overhead_centimes),
    total_centimes: n(r.total_centimes),
    low_centimes: n(r.low_centimes),
    high_centimes: n(r.high_centimes),
    missing_price_item_ids: r.missing ?? [],
  };
}

interface Line {
  kind: string;
  ref_id: string;
  median_per_unit: number;
  unit_price_centimes: number | null;
  amount_centimes: number | null;
}
async function lines(c: UserCtx, product: string, qty: string): Promise<Line[]> {
  const rows = await t.asUser(c, (q) =>
    q<{ kind: string; ref_id: string; median_per_unit: string; unit_price_centimes: string | null; amount_centimes: string | null }>(
      `SELECT kind, ref_id::text, median_per_unit::text, unit_price_centimes::text, amount_centimes::text
         FROM app.estimate_product_lines($1, $2::numeric)`,
      [product, qty],
    ),
  );
  return rows.map((r) => ({
    kind: r.kind,
    ref_id: r.ref_id,
    median_per_unit: Number(r.median_per_unit),
    unit_price_centimes: r.unit_price_centimes === null ? null : Number(r.unit_price_centimes),
    amount_centimes: r.amount_centimes === null ? null : Number(r.amount_centimes),
  }));
}

const owner = (): UserCtx => ctx(A, 'owner');

const BASE: Estimate = {
  n_runs: 3,
  materials_centimes: 310000,
  labour_centimes: 70000,
  overhead_centimes: 0,
  total_centimes: 380000,
  low_centimes: 332733,
  high_centimes: 429800,
  missing_price_item_ids: [],
};

/** A fresh company with the fixture (and options), returns its owner context and fixture. */
async function otherCompany(
  name: string,
  opts: Parameters<typeof seedEstimateFixture>[2],
): Promise<{ c: UserCtx; f: EstimateFixture; company: SeededCompany }> {
  const company = await seedCompany(t, name);
  const f = await seedEstimateFixture(t, company.companyId, opts);
  return { c: ctx(company, 'owner'), f, company };
}

describe('estimate engine', () => {
  it('estimate(P, 10), overhead 0 -> 3 runs, materials 310000, labour 70000, total 380000, range 332733..429800', async () => {
    expect(await estimate(owner(), fx.product, '10')).toEqual(BASE);
  });

  it('estimate_product_lines(P, 10) -> 4 rows; wood 2.5 x 12000 = 300000; S2 60 min x 4000/h = 40000', async () => {
    const ls = await lines(owner(), fx.product, '10');
    expect(ls.length).toBe(4);
    const byRef = Object.fromEntries(ls.map((l) => [l.ref_id, l]));
    expect(byRef[fx.catalog.wood]).toEqual({
      kind: 'material',
      ref_id: fx.catalog.wood,
      median_per_unit: 2.5,
      unit_price_centimes: 12000,
      amount_centimes: 300000,
    });
    expect(byRef[fx.catalog.screw]).toMatchObject({ kind: 'material', median_per_unit: 20, unit_price_centimes: 50, amount_centimes: 10000 });
    expect(byRef[fx.production.s1]).toMatchObject({ kind: 'step', median_per_unit: 30, unit_price_centimes: 6000, amount_centimes: 30000 });
    expect(byRef[fx.production.s2]).toEqual({
      kind: 'step',
      ref_id: fx.production.s2,
      median_per_unit: 60,
      unit_price_centimes: 4000,
      amount_centimes: 40000,
    });
  });

  it('overhead_bp 1000 -> overhead 38000, total 418000, low 366007, high 472780', async () => {
    await t.asUser(owner(), (q) => q('SELECT app.set_company_overhead_bp(1000)'));
    expect(await estimate(owner(), fx.product, '10')).toEqual({
      ...BASE,
      overhead_centimes: 38000,
      total_centimes: 418000,
      low_centimes: 366007,
      high_centimes: 472780,
    });
    await t.asUser(owner(), (q) => q('SELECT app.set_company_overhead_bp(0)'));
    expect(await estimate(owner(), fx.product, '10')).toEqual(BASE);
  });

  it('un-flag R4 -> 4 runs and materials != 310000 (R4 was excluded); flag again -> back to 380000', async () => {
    const office = ctx(A, 'office');
    await t.asUser(office, (q) => q('SELECT app.set_run_abnormal($1, false, NULL)', [fx.runIds[3]]));
    const with4 = await estimate(owner(), fx.product, '10');
    expect(with4.n_runs).toBe(4);
    expect(with4.materials_centimes).not.toBe(310000);
    // wood median over {2, 3, 2.5, 9} = 2.75 -> 330000; screw median over {20, 16, 24, 100} = 22 -> 11000.
    expect(with4.materials_centimes).toBe(341000);
    await t.asUser(office, (q) => q(`SELECT app.set_run_abnormal($1, true, 'again')`, [fx.runIds[3]]));
    expect(await estimate(owner(), fx.product, '10')).toEqual(BASE);
  });

  it("WOOD's CMUP is not 12000, yet the wood line uses the last purchase price 12000", async () => {
    const rows = await t.asUser(owner(), (q) =>
      q<{ v: string }>('SELECT cmup_centimes::text AS v FROM item_cmup WHERE item_id = $1', [fx.catalog.wood]),
    );
    expect(Number(rows[0]!.v)).not.toBe(12000);
    const wood = (await lines(owner(), fx.product, '10')).find((l) => l.ref_id === fx.catalog.wood);
    expect(wood?.unit_price_centimes).toBe(12000);
  });

  it('GLUE used 1 in R1 only (price 2000) -> per unit 0.5, 0, 0 -> median 0 -> no GLUE line, total unchanged', async () => {
    let glue = '';
    const { c } = await otherCompany('Atelier Glue', {
      beforeClose: async (f) => {
        glue = (
          await t.asAdmin((q) =>
            q<{ id: string }>(
              `INSERT INTO items (company_id, code, name, photo_path, base_unit_id) VALUES ($1, 'GLUE', 'Colle', 'g.jpg', $2) RETURNING id::text AS id`,
              [f.office.companyId, f.catalog.piece],
            ),
          )
        )[0]!.id;
        await t.asUser(f.office, (q) =>
          q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 10, 20000, 'test', NULL)`, [glue, f.catalog.warehouse]),
        );
        await useAndConfirm(t, f, f.runIds[0]!, glue, f.catalog.piece, '1', f.production.e1);
      },
    });
    expect(await estimate(c, (await productOf(c)), '10')).toEqual(BASE);
    expect((await lines(c, await productOf(c), '10')).map((l) => l.ref_id)).not.toContain(glue);
  });

  it('an item used in every run but never purchased -> all amounts NULL, its id in missing_price_item_ids', async () => {
    let nopr = '';
    const { c } = await otherCompany('Atelier NoPrice', {
      beforeClose: async (f) => {
        nopr = (
          await t.asAdmin((q) =>
            q<{ id: string }>(
              `INSERT INTO items (company_id, code, name, photo_path, base_unit_id) VALUES ($1, 'NOPR', 'Sans prix', 'n.jpg', $2) RETURNING id::text AS id`,
              [f.office.companyId, f.catalog.piece],
            ),
          )
        )[0]!.id;
        // Found stock (positive adjustment, valued 0): no receipt, no opening -> no purchase price.
        await t.asUser(f.office, (q) =>
          q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'adjustment', 40, NULL, 'test', NULL)`, [nopr, f.catalog.warehouse]),
        );
        for (const run of f.runIds) await useAndConfirm(t, f, run, nopr, f.catalog.piece, '1', f.production.e1);
      },
    });
    expect(await estimate(c, await productOf(c), '10')).toEqual({
      n_runs: 3,
      materials_centimes: null,
      labour_centimes: null,
      overhead_centimes: null,
      total_centimes: null,
      low_centimes: null,
      high_centimes: null,
      missing_price_item_ids: [nopr],
    });
    const noprLine = (await lines(c, await productOf(c), '10')).find((l) => l.ref_id === nopr);
    expect(noprLine).toMatchObject({ unit_price_centimes: null, amount_centimes: null });
  });

  it('a product with no closed run -> n_runs 0, amounts NULL, no lines', async () => {
    const lonely = (
      await t.asAdmin((q) =>
        q<{ id: string }>(`INSERT INTO products (company_id, name, photo_path) VALUES ($1, 'Q', 'q.jpg') RETURNING id::text AS id`, [
          A.companyId,
        ]),
      )
    )[0]!.id;
    expect(await estimate(owner(), lonely, '10')).toEqual({
      n_runs: 0,
      materials_centimes: null,
      labour_centimes: null,
      overhead_centimes: null,
      total_centimes: null,
      low_centimes: null,
      high_centimes: null,
      missing_price_item_ids: [],
    });
    expect(await lines(owner(), lonely, '10')).toEqual([]);
  });

  it('only R1 closed -> total = low = high = 320000', async () => {
    const { c } = await otherCompany('Atelier R1', { closeRuns: [0] });
    const e = await estimate(c, await productOf(c), '10');
    expect(e).toMatchObject({ n_runs: 1, total_centimes: 320000, low_centimes: 320000, high_centimes: 320000 });
  });

  it('owner only: worker, office, checker -> forbidden_role; B owner on A product -> n_runs 0', async () => {
    for (const role of ['worker', 'office', 'checker'] as const) {
      await expect(estimate(ctx(A, role), fx.product, '10')).rejects.toThrow('forbidden_role');
      await expect(lines(ctx(A, role), fx.product, '10')).rejects.toThrow('forbidden_role');
    }
    await expect(estimate(ctx(B, 'office'), fx.product, '10')).rejects.toThrow('forbidden_role');
    const fromB = await estimate(ctx(B, 'owner'), fx.product, '10');
    expect(fromB).toMatchObject({ n_runs: 0, total_centimes: null });
    expect(await lines(ctx(B, 'owner'), fx.product, '10')).toEqual([]);
  });

  it('a quantity of 0 or less -> invalid_quantity', async () => {
    await expect(estimate(owner(), fx.product, '0')).rejects.toThrow('invalid_quantity');
    await expect(lines(owner(), fx.product, '-1')).rejects.toThrow('invalid_quantity');
  });
});

async function productOf(c: UserCtx): Promise<string> {
  const rows = await t.asAdmin((q) =>
    q<{ id: string }>(`SELECT id::text FROM products WHERE company_id = $1 AND name = 'P'`, [c.companyId]),
  );
  return rows[0]!.id;
}
