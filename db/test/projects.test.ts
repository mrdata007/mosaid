// Task 8: projects, budget frozen on acceptance, actuals (materials, labour, gross margin), project
// link on runs and stock movements. Hand-computed numbers from the plan.
//
// Budget (company A, Task 7 fixture, overhead 0): add_estimate_to_budget(PRJ, P, 10)
//   material 310000 (wood 300000 + screw 10000), labour 70000 (S1 30000 + S2 40000), overhead 0.
// Actuals (company C, no Task 7 fixture): WOOD receipts 10 for 100000 + 30 for 360000 -> 40 / 460000,
//   CMUP 11500. used 20 -> -230000; returned 2 at CMUP (20 left, 230000) -> +23000; materials 207000.
//   E1 300 min x 6000/h = 30000, E2 600 min x 4000/h = 40000 -> labour 900 min, 70000.
//   total 277000; sale 500000; margin 223000; bp = 223000 x 10000 / 500000 = 4460.
//   Later run without project: used 4 WOOD at CMUP (22 left, 253000 -> 11500) = 46000.
//
// Visibility [Ali 2026-11-17: costs and profit owner-only] overrides the plan's "owner/office/checker"
// for budgets and actuals: owner only.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCatalog, seedCompany, seedProduction, type SeededCatalog, type SeededCompany, type SeededProduction } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { seedEstimateFixture, useAndConfirm, type EstimateFixture } from './fixtures/estimate.js';
import { acceptPendingSteps } from './fixtures/steps.js';

let t: TestDb;
let A: SeededCompany;
let B: SeededCompany;
let C: SeededCompany;
let fx: EstimateFixture;
let cCat: SeededCatalog;
let cProd: SeededProduction;
let PRJ = ''; // company A, budget from the fixture, accepted at 500000
let PRJC = ''; // company C, actuals

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'Atelier A');
  B = await seedCompany(t, 'Atelier B');
  C = await seedCompany(t, 'Atelier C');
  fx = await seedEstimateFixture(t, A.companyId);
  cCat = await seedCatalog(t, C.companyId);
  cProd = await seedProduction(t, C.companyId);
});

afterAll(async () => {
  await t.db.close();
});

type RoleName = keyof SeededCompany['userIds'];
function ctx(company: SeededCompany, role: RoleName, withDevice = false): UserCtx {
  return {
    userId: company.userIds[role],
    companyId: company.companyId,
    ...(withDevice ? { deviceId: company.deviceId } : {}),
  };
}

async function createProject(c: UserCtx, name: string, photo: string | null = 'test/project.jpg'): Promise<string> {
  const rows = await t.asUser(c, (q) => q<{ id: string }>('SELECT app.create_project($1, $2)::text AS id', [name, photo]));
  return rows[0]!.id;
}

async function totals(c: UserCtx, project: string): Promise<Record<string, number>> {
  const rows = await t.asUser(c, (q) =>
    q<{ kind: string; planned: string }>(
      'SELECT kind::text AS kind, planned_centimes::text AS planned FROM app.project_budget_totals($1)',
      [project],
    ),
  );
  return Object.fromEntries(rows.map((r) => [r.kind, Number(r.planned)]));
}

interface Actuals {
  materials_centimes: number | null;
  labour_minutes: number | null;
  labour_centimes: number | null;
  other_centimes: number | null;
  total_cost_centimes: number | null;
  sale_price_centimes: number | null;
  gross_margin_centimes: number | null;
  gross_margin_bp: number | null;
}

async function actuals(c: UserCtx, project: string): Promise<Actuals> {
  const rows = await t.asUser(c, (q) =>
    q<Record<string, string | null>>(
      `SELECT a.materials_centimes::text, a.labour_minutes::text, a.labour_centimes::text, a.other_centimes::text,
              a.total_cost_centimes::text, a.sale_price_centimes::text, a.gross_margin_centimes::text,
              a.gross_margin_bp::text
         FROM app.project_actuals($1) a`,
      [project],
    ),
  );
  const r = rows[0]!;
  const n = (v: string | null | undefined): number | null => (v === null || v === undefined ? null : Number(v));
  return {
    materials_centimes: n(r.materials_centimes),
    labour_minutes: n(r.labour_minutes),
    labour_centimes: n(r.labour_centimes),
    other_centimes: n(r.other_centimes),
    total_cost_centimes: n(r.total_cost_centimes),
    sale_price_centimes: n(r.sale_price_centimes),
    gross_margin_centimes: n(r.gross_margin_centimes),
    gross_margin_bp: n(r.gross_margin_bp),
  };
}

async function asAppOwner(sql: string, params: unknown[] = []): Promise<unknown> {
  return t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_owner');
    return q(sql, params);
  });
}

async function newRun(c: UserCtx, product: string, qty: string, project: string | null): Promise<string> {
  const rows = await t.asUser(c, (q) =>
    q<{ id: string }>('SELECT app.create_production_run($1, $2::numeric, $3)::text AS id', [product, qty, project]),
  );
  return rows[0]!.id;
}

describe('projects: numbering and photo', () => {
  it('create_project twice -> numbers 1, 2 in the current (Casablanca) year; no photo -> rejected', async () => {
    const N = await seedCompany(t, 'Atelier N');
    const p1 = await createProject(ctx(N, 'office'), 'Cuisine Benali');
    const p2 = await createProject(ctx(N, 'owner'), 'Placard Alaoui');
    const rows = await t.asAdmin((q) =>
      q<{ id: string; number: number; year: number; status: string; this_year: number }>(
        `SELECT id::text, number, year, status::text,
                extract(year FROM (now() AT TIME ZONE 'Africa/Casablanca'))::int AS this_year
           FROM projects WHERE company_id = $1 ORDER BY number`,
        [N.companyId],
      ),
    );
    expect(rows.map((r) => [r.id, r.number, r.status])).toEqual([
      [p1, 1, 'draft'],
      [p2, 2, 'draft'],
    ]);
    expect(rows.every((r) => r.year === r.this_year)).toBe(true);

    await expect(createProject(ctx(N, 'owner'), 'Sans photo', null)).rejects.toThrow();
    await expect(createProject(ctx(N, 'owner'), 'Photo vide', '  ')).rejects.toThrow();
    // A rejected project gives its number back (same transaction).
    expect(await createProject(ctx(N, 'owner'), 'Troisième')).toBeTruthy();
    const last = await t.asAdmin((q) =>
      q<{ m: number }>('SELECT max(number) AS m FROM projects WHERE company_id = $1', [N.companyId]),
    );
    expect(last[0]!.m).toBe(3);
  });

  it('worker and checker cannot create a project (forbidden_role)', async () => {
    for (const role of ['worker', 'checker'] as const) {
      await expect(createProject(ctx(A, role), 'Non')).rejects.toThrow('forbidden_role');
    }
  });
});

describe('project budget (company A, Task 7 fixture)', () => {
  it('add_estimate_to_budget(PRJ, P, 10) -> material 310000, labour 70000, overhead 0; lines carry n_runs 3', async () => {
    PRJ = await createProject(ctx(A, 'office'), 'Dressing Tazi');
    await t.asUser(ctx(A, 'owner'), (q) => q('SELECT app.add_estimate_to_budget($1, $2, 10)', [PRJ, fx.product]));
    expect(await totals(ctx(A, 'owner'), PRJ)).toEqual({ material: 310000, labour: 70000, overhead: 0, other: 0 });

    const lines = await t.asUser(ctx(A, 'owner'), (q) =>
      q<{ kind: string; item_id: string | null; step_id: string | null; planned_qty: string | null; planned: string; n_runs: number }>(
        `SELECT kind::text, item_id::text, step_id::text, planned_qty::text, planned_centimes::text AS planned, n_runs
           FROM project_budget_lines WHERE project_id = $1`,
        [PRJ],
      ),
    );
    expect(lines.length).toBe(5); // wood, screw, S1, S2, overhead
    expect(lines.every((l) => l.n_runs === 3)).toBe(true);
    expect(lines.find((l) => l.item_id === fx.catalog.wood)).toMatchObject({ kind: 'material', planned_qty: '25.000', planned: '300000' });
    expect(lines.find((l) => l.step_id === fx.production.s2)).toMatchObject({ kind: 'labour', planned_qty: '600.000', planned: '40000' });
    expect(lines.find((l) => l.kind === 'overhead')).toMatchObject({ planned: '0' });
  });

  it('budgets are owner only: office cannot add an estimate or read totals', async () => {
    await expect(
      t.asUser(ctx(A, 'office'), (q) => q('SELECT app.add_estimate_to_budget($1, $2, 10)', [PRJ, fx.product])),
    ).rejects.toThrow('forbidden_role');
    await expect(totals(ctx(A, 'office'), PRJ)).rejects.toThrow('forbidden_role');
  });

  it('accept_project(PRJ, 500000) -> status accepted, frozen_at set, sale price on project and budget', async () => {
    await t.asUser(ctx(A, 'office'), (q) => q('SELECT app.accept_project($1, 500000)', [PRJ]));
    const rows = await t.asAdmin((q) =>
      q<{ status: string; sale: string; planned_sale: string; frozen: boolean; accepted: boolean }>(
        `SELECT p.status::text, p.sale_price_centimes::text AS sale, b.planned_sale_price_centimes::text AS planned_sale,
                b.frozen_at IS NOT NULL AS frozen, p.accepted_at IS NOT NULL AS accepted
           FROM projects p JOIN project_budgets b ON b.project_id = p.id WHERE p.id = $1`,
        [PRJ],
      ),
    );
    expect(rows[0]).toEqual({ status: 'accepted', sale: '500000', planned_sale: '500000', frozen: true, accepted: true });
    await expect(t.asUser(ctx(A, 'office'), (q) => q('SELECT app.accept_project($1, 600000)', [PRJ]))).rejects.toThrow(
      'already_decided',
    );
  });

  it('after acceptance: update a line -> budget_frozen; add estimate again -> budget_frozen; delete as app_owner -> budget_frozen', async () => {
    await expect(
      t.asUser(ctx(A, 'owner'), (q) => q('UPDATE project_budget_lines SET planned_centimes = 1 WHERE project_id = $1', [PRJ])),
    ).rejects.toThrow('budget_frozen');
    await expect(
      t.asUser(ctx(A, 'owner'), (q) => q('SELECT app.add_estimate_to_budget($1, $2, 10)', [PRJ, fx.product])),
    ).rejects.toThrow('budget_frozen');
    await expect(asAppOwner('DELETE FROM project_budget_lines WHERE project_id = $1', [PRJ])).rejects.toThrow('budget_frozen');
    await expect(asAppOwner('UPDATE project_budget_lines SET planned_centimes = 1 WHERE project_id = $1', [PRJ])).rejects.toThrow(
      'budget_frozen',
    );
    await expect(
      asAppOwner(
        `INSERT INTO project_budget_lines (company_id, project_id, kind, planned_centimes) VALUES ($1, $2, 'other', 5)`,
        [A.companyId, PRJ],
      ),
    ).rejects.toThrow('budget_frozen');
    await expect(asAppOwner('UPDATE project_budgets SET planned_sale_price_centimes = 1 WHERE project_id = $1', [PRJ])).rejects.toThrow(
      'budget_frozen',
    );
    await expect(asAppOwner('DELETE FROM project_budgets WHERE project_id = $1', [PRJ])).rejects.toThrow('budget_frozen');
    expect(await totals(ctx(A, 'owner'), PRJ)).toEqual({ material: 310000, labour: 70000, overhead: 0, other: 0 });
  });

  it('before acceptance the owner may edit a line; a very different new run changes the estimate, not the frozen budget', async () => {
    // Editable before freeze.
    const draft = await createProject(ctx(A, 'office'), 'Brouillon');
    await t.asUser(ctx(A, 'owner'), (q) => q('SELECT app.add_estimate_to_budget($1, $2, 1)', [draft, fx.product]));
    await t.asUser(ctx(A, 'owner'), (q) =>
      q(`UPDATE project_budget_lines SET planned_centimes = 7 WHERE project_id = $1 AND kind = 'overhead'`, [draft]),
    );
    expect((await totals(ctx(A, 'owner'), draft)).overhead).toBe(7);

    // New run of P: 1 unit, 30 wood, 100 screws, no step time -> medians move.
    const run = await newRun(fx.office, fx.product, '1', null);
    await useAndConfirm(t, fx, run, fx.catalog.wood, fx.catalog.piece, '30', fx.production.e1);
    await useAndConfirm(t, fx, run, fx.catalog.screw, fx.catalog.piece, '100', fx.production.e1);
    await t.asUser(fx.office, (q) => q('SELECT app.close_production_run($1)', [run]));
    const est = await t.asUser(ctx(A, 'owner'), (q) =>
      q<{ n: number; total: string }>('SELECT n_runs AS n, total_centimes::text AS total FROM app.estimate_product_cost($1, 10)', [
        fx.product,
      ]),
    );
    expect(est[0]!.n).toBe(4);
    expect(Number(est[0]!.total)).not.toBe(380000);
    expect(await totals(ctx(A, 'owner'), PRJ)).toEqual({ material: 310000, labour: 70000, overhead: 0, other: 0 });
  });
});

describe('project actuals (company C, clean numbers)', () => {
  it('materials 207000, labour 900 min / 70000, total 277000, sale 500000, margin 223000 = 4460 bp', async () => {
    const office = ctx(C, 'office', true);
    const worker = ctx(C, 'worker', true);
    PRJC = await createProject(office, 'Bureau Idrissi');
    await t.asUser(office, (q) => q('SELECT app.accept_project($1, 500000)', [PRJC]));

    for (const [qty, value] of [
      ['10', 100000],
      ['30', 360000],
    ] as const) {
      await t.asUser(office, (q) =>
        q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', $3::numeric, $4::bigint, 'test', NULL)`, [
          cCat.wood,
          cCat.warehouse,
          qty,
          value,
        ]),
      );
    }

    const run = await newRun(office, cProd.product, '1', PRJC);
    await useAndConfirm(t, { office, worker }, run, cCat.wood, cCat.piece, '20', cProd.e1);
    const ret = (
      await t.asUser(worker, (q) =>
        q<{ id: string }>(
          `SELECT app.propose_material_usage($1, $2, $3, $4, 2, 'returned', 'tap_count', $5)::text AS id`,
          [crypto.randomUUID(), run, cCat.wood, cCat.piece, cProd.e1],
        ),
      )
    )[0]!.id;
    expect((await t.asUser(office, (q) => q<{ s: string }>('SELECT app.confirm_material_usage($1)::text AS s', [ret])))[0]!.s).toBe(
      'confirmed',
    );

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
    await ev(cProd.s1, cProd.e1, 'start', at(0));
    await ev(cProd.s1, cProd.e1, 'finish', at(300));
    await ev(cProd.s2, cProd.e2, 'start', at(0));
    await ev(cProd.s2, cProd.e2, 'finish', at(600));
    await acceptPendingSteps(t, office, run); // fixed past dates -> past_event until accepted

    expect(await actuals(ctx(C, 'owner'), PRJC)).toEqual({
      materials_centimes: 207000,
      labour_minutes: 900,
      labour_centimes: 70000,
      other_centimes: 0,
      total_cost_centimes: 277000,
      sale_price_centimes: 500000,
      gross_margin_centimes: 223000,
      gross_margin_bp: 4460,
    });
  });

  it("E1's hourly cost changed to 9000 afterwards -> labour still 70000", async () => {
    await t.asUser(ctx(C, 'owner'), (q) => q('SELECT app.set_employee_hourly_cost($1, 9000)', [cProd.e1]));
    expect(await actuals(ctx(C, 'owner'), PRJC)).toMatchObject({ labour_centimes: 70000, total_cost_centimes: 277000 });
  });

  it('a run without project (usage -46000) does not count; assign_run_to_project -> materials +46000, movement linked', async () => {
    const office = ctx(C, 'office');
    const worker = ctx(C, 'worker');
    const run = await newRun(office, cProd.product, '1', null);
    await useAndConfirm(t, { office, worker }, run, cCat.wood, cCat.piece, '4', cProd.e1);
    const move = await t.asAdmin((q) =>
      q<{ id: string; v: string; p: string | null }>(
        `SELECT m.id::text, m.value_centimes::text AS v, m.project_id::text AS p
           FROM stock_movements m JOIN material_usages u ON u.stock_movement_id = m.id WHERE u.run_id = $1`,
        [run],
      ),
    );
    expect(move[0]).toMatchObject({ v: '-46000', p: null });
    expect((await actuals(ctx(C, 'owner'), PRJC)).materials_centimes).toBe(207000);

    // Owner only [review fix 0011]: office -> forbidden_role.
    await expect(t.asUser(office, (q) => q('SELECT app.assign_run_to_project($1, $2)', [run, PRJC]))).rejects.toThrow('forbidden_role');
    await t.asUser(ctx(C, 'owner'), (q) => q('SELECT app.assign_run_to_project($1, $2)', [run, PRJC]));
    expect(await actuals(ctx(C, 'owner'), PRJC)).toMatchObject({ materials_centimes: 253000, total_cost_centimes: 323000 });
    const after = await t.asAdmin((q) =>
      q<{ mp: string | null; rp: string | null }>(
        `SELECT (SELECT project_id::text FROM stock_movements WHERE id = $1) AS mp,
                (SELECT project_id::text FROM production_runs WHERE id = $2) AS rp`,
        [move[0]!.id, run],
      ),
    );
    expect(after[0]).toEqual({ mp: PRJC, rp: PRJC });
  });

  it('a project with no sale price -> margin and gross_margin_bp NULL', async () => {
    const draft = await createProject(ctx(C, 'office'), 'Sans prix');
    expect(await actuals(ctx(C, 'owner'), draft)).toEqual({
      materials_centimes: 0,
      labour_minutes: 0,
      labour_centimes: 0,
      other_centimes: 0,
      total_cost_centimes: 0,
      sale_price_centimes: null,
      gross_margin_centimes: null,
      gross_margin_bp: null,
    });
  });
});

describe('project visibility and isolation', () => {
  it("A's worker: project_actuals -> forbidden_role; budget lines -> 0 rows; office / checker likewise (owner only)", async () => {
    for (const role of ['worker', 'office', 'checker'] as const) {
      await expect(actuals(ctx(A, role), PRJ)).rejects.toThrow('forbidden_role');
      await expect(totals(ctx(A, role), PRJ)).rejects.toThrow('forbidden_role');
      const lines = await t.asUser(ctx(A, role), (q) => q('SELECT id FROM project_budget_lines'));
      const budgets = await t.asUser(ctx(A, role), (q) => q('SELECT project_id FROM project_budgets'));
      expect([role, lines.length, budgets.length]).toEqual([role, 0, 0]);
    }
  });

  it('privileged roles see projects; unprivileged worker sees 0 rows; sale price only owner / office / checker', async () => {
    const workerSeen = await t.asUser(ctx(A, 'worker'), (q) =>
      q<{ id: string }>('SELECT id::text, name, photo_path, status FROM projects WHERE id = $1', [PRJ]),
    );
    expect(workerSeen.length).toBe(0);
    const officeSeen = await t.asUser(ctx(A, 'office'), (q) =>
      q<{ id: string }>('SELECT id::text, name, photo_path, status FROM projects WHERE id = $1', [PRJ]),
    );
    expect(officeSeen.length).toBe(1);
    await expect(t.asUser(ctx(A, 'worker'), (q) => q('SELECT sale_price_centimes FROM projects'))).rejects.toThrow(
      /permission denied/,
    );
    expect(await t.asUser(ctx(A, 'worker'), (q) => q('SELECT * FROM project_sale_prices'))).toEqual([]);
    for (const role of ['owner', 'office', 'checker'] as const) {
      const rows = await t.asUser(ctx(A, role), (q) =>
        q<{ s: string }>('SELECT sale_price_centimes::text AS s FROM project_sale_prices WHERE id = $1', [PRJ]),
      );
      expect([role, rows[0]?.s]).toEqual([role, '500000']);
    }
  });

  it("B's office cannot see, accept or assign to A's project; B's owner gets not_found on A's actuals", async () => {
    const office = ctx(B, 'office');
    expect(await t.asUser(office, (q) => q('SELECT id FROM projects WHERE id = $1', [PRJ]))).toEqual([]);
    expect(await t.asUser(office, (q) => q('SELECT id FROM project_sale_prices WHERE id = $1', [PRJ]))).toEqual([]);
    await expect(t.asUser(office, (q) => q('SELECT app.accept_project($1, 1)', [PRJ]))).rejects.toThrow('not_found');
    await expect(
      t.asUser(ctx(B, 'owner'), (q) => q('SELECT app.assign_run_to_project($1, $2)', [fx.runIds[0], PRJ])),
    ).rejects.toThrow('not_found');
    await expect(actuals(ctx(B, 'owner'), PRJ)).rejects.toThrow('not_found');
    await expect(totals(ctx(B, 'owner'), PRJ)).rejects.toThrow('not_found');
    await expect(
      t.asUser(ctx(B, 'owner'), (q) => q('SELECT app.add_estimate_to_budget($1, $2, 10)', [PRJ, fx.product])),
    ).rejects.toThrow('not_found');
    // A's own office cannot point a run at B's world either: a project id from another company.
    const bProject = await createProject(ctx(B, 'office'), 'Projet B');
    await expect(
      t.asUser(ctx(A, 'owner'), (q) => q('SELECT app.assign_run_to_project($1, $2)', [fx.runIds[0], bProject])),
    ).rejects.toThrow('not_found');
    await expect(newRun(fx.office, fx.product, '1', bProject)).rejects.toThrow();
  });

  it('worker cannot accept or assign; office cannot assign (owner only) -> forbidden_role', async () => {
    await expect(t.asUser(ctx(A, 'worker'), (q) => q('SELECT app.accept_project($1, 1)', [PRJ]))).rejects.toThrow('forbidden_role');
    await expect(
      t.asUser(ctx(A, 'worker'), (q) => q('SELECT app.assign_run_to_project($1, $2)', [fx.runIds[0], PRJ])),
    ).rejects.toThrow('forbidden_role');
    await expect(
      t.asUser(ctx(A, 'office'), (q) => q('SELECT app.assign_run_to_project($1, $2)', [fx.runIds[0], PRJ])),
    ).rejects.toThrow('forbidden_role');
  });

  it('add_estimate_to_budget with no closed run -> no_estimate; bad quantity -> invalid_quantity', async () => {
    const lonely = (
      await t.asAdmin((q) =>
        q<{ id: string }>(`INSERT INTO products (company_id, name, photo_path) VALUES ($1, 'Q', 'q.jpg') RETURNING id::text AS id`, [
          A.companyId,
        ]),
      )
    )[0]!.id;
    const p = await createProject(ctx(A, 'office'), 'Vide');
    await expect(t.asUser(ctx(A, 'owner'), (q) => q('SELECT app.add_estimate_to_budget($1, $2, 10)', [p, lonely]))).rejects.toThrow(
      'no_estimate',
    );
    await expect(t.asUser(ctx(A, 'owner'), (q) => q('SELECT app.add_estimate_to_budget($1, $2, 0)', [p, fx.product]))).rejects.toThrow(
      'invalid_quantity',
    );
  });
});
