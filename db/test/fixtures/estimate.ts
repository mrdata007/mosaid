// Estimate fixture (Plan 2, Task 7), built only through the real app.* functions.
// Prices: WOOD receipts 10 for 100000 then 60 for 720000 -> last price 12000; SCREW 1000 for 50000 -> 50.
// E1 (6000/h) does only S1, E2 (4000/h) only S2. Each run on its own day, so no overlap split.
//
// | Run | Qty | WOOD | SCREW | S1 min | S2 min |
// | R1  | 2   | 4    | 40    | 60     | 120    |
// | R2  | 1   | 3    | 16    | 40     | 50     |
// | R3  | 4   | 10   | 96    | 100    | 280    |
// | R4  | 1   | 9    | 100   | 300    | 300    |  abnormal
import { seedCatalog, seedProduction, type SeededCatalog, type SeededProduction } from '../../src/seed.js';
import type { TestDb, UserCtx } from '../../src/testing.js';
import { acceptPendingSteps } from './steps.js';

export interface EstimateFixture {
  product: string;
  runIds: string[];
  catalog: SeededCatalog;
  production: SeededProduction;
  office: UserCtx;
  worker: UserCtx;
}

export interface EstimateFixtureOptions {
  /** Runs while every run is still open (to add usages through the real functions). */
  beforeClose?: (f: EstimateFixture) => Promise<void>;
  /** Indexes of the runs to close; default all four. R4 is flagged abnormal either way. */
  closeRuns?: number[];
}

const RUNS = [
  { qty: '2', wood: '4', screw: '40', s1: 60, s2: 120 },
  { qty: '1', wood: '3', screw: '16', s1: 40, s2: 50 },
  { qty: '4', wood: '10', screw: '96', s1: 100, s2: 280 },
  { qty: '1', wood: '9', screw: '100', s1: 300, s2: 300 },
] as const;

export async function seedEstimateFixture(
  t: TestDb,
  companyId: string,
  opts: EstimateFixtureOptions = {},
): Promise<EstimateFixture> {
  const catalog = await seedCatalog(t, companyId);
  const production = await seedProduction(t, companyId);

  const people = await t.asAdmin((q) =>
    q<{ role: string; user_id: string; device_id: string }>(
      `SELECT r.template_key AS role, m.user_id::text AS user_id,
              (SELECT d.id::text FROM enrolled_devices d WHERE d.company_id = m.company_id ORDER BY d.enrolled_at LIMIT 1) AS device_id
         FROM memberships m JOIN company_roles r ON r.company_id = m.company_id AND r.id = m.role_id
        WHERE m.company_id = $1 AND r.template_key IN ('office', 'worker') AND m.active`,
      [companyId],
    ),
  );
  const who = (role: string): UserCtx => {
    const p = people.find((x) => x.role === role);
    if (!p) throw new Error(`fixture_needs_${role}`);
    return { userId: p.user_id, companyId, deviceId: p.device_id };
  };
  const office = who('office');
  const worker = who('worker');

  const receipt = (item: string, qty: string, value: number): Promise<unknown> =>
    t.asUser(office, (q) =>
      q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', $3::numeric, $4::bigint, 'fixture', NULL)`, [
        item,
        catalog.warehouse,
        qty,
        value,
      ]),
    );
  await receipt(catalog.wood, '10', 100000);
  await receipt(catalog.wood, '60', 720000);
  await receipt(catalog.screw, '1000', 50000);

  const runIds: string[] = [];
  for (const [i, r] of RUNS.entries()) {
    const run = (
      await t.asUser(office, (q) => q<{ id: string }>('SELECT app.create_production_run($1, $2::numeric)::text AS id', [production.product, r.qty]))
    )[0]!.id;
    runIds.push(run);

    const day = new Date(Date.UTC(2026, 1, 2 + i, 7, 0, 0)); // 08:00 Casablanca (UTC+1)
    const at = (minutes: number): string => new Date(day.getTime() + minutes * 60_000).toISOString();
    const ev = (step: string, employee: string, kind: string, deviceAt: string): Promise<unknown> =>
      t.asUser(worker, (q) =>
        q('SELECT app.record_step_event($1, $2, $3, $4, $5::app.step_event_kind, $6::timestamptz)', [
          crypto.randomUUID(),
          run,
          step,
          employee,
          kind,
          deviceAt,
        ]),
      );
    await ev(production.s1, production.e1, 'start', at(0));
    await ev(production.s1, production.e1, 'finish', at(r.s1));
    await ev(production.s2, production.e2, 'start', at(0));
    await ev(production.s2, production.e2, 'finish', at(r.s2));
    // Fixed past dates arrive more than 12 h late -> past_event; the office accepts them.
    await acceptPendingSteps(t, office, run);

    for (const [item, qty] of [
      [catalog.wood, r.wood],
      [catalog.screw, r.screw],
    ] as const) {
      await useAndConfirm(t, { office, worker }, run, item, catalog.piece, qty, production.e1);
    }
  }

  const fixture: EstimateFixture = { product: production.product, runIds, catalog, production, office, worker };
  if (opts.beforeClose) await opts.beforeClose(fixture);

  for (const i of opts.closeRuns ?? [0, 1, 2, 3]) {
    await t.asUser(office, (q) => q('SELECT app.close_production_run($1)', [runIds[i]]));
  }
  await t.asUser(office, (q) => q(`SELECT app.set_run_abnormal($1, true, 'fixture: abnormal run')`, [runIds[3]]));
  return fixture;
}

/** Worker proposes a 'used' line, office confirms it (posts stock). Throws if not confirmed. */
export async function useAndConfirm(
  t: TestDb,
  who: { office: UserCtx; worker: UserCtx },
  run: string,
  item: string,
  unit: string,
  qty: string,
  employee: string,
): Promise<void> {
  const usage = (
    await t.asUser(who.worker, (q) =>
      q<{ id: string }>(
        `SELECT app.propose_material_usage($1, $2, $3, $4, $5::numeric, 'used', 'tap_count', $6)::text AS id`,
        [crypto.randomUUID(), run, item, unit, qty, employee],
      ),
    )
  )[0]!.id;
  const status = (
    await t.asUser(who.office, (q) => q<{ s: string }>('SELECT app.confirm_material_usage($1)::text AS s', [usage]))
  )[0]!.s;
  if (status !== 'confirmed') throw new Error(`fixture_usage_${status}`);
}
