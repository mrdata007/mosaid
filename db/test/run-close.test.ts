// Plan 3 Task 3: closing a run freezes its minutes and labour (run_step_totals) and, when the product
// has a stock item, puts the finished goods into stock (production_output, design D2):
//   value = net confirmed materials of the run + frozen labour, no overhead, project_id NULL
//   (the run's materials and labour already reach its project; the output must not cancel them).
//
// Hand-computed numbers:
//   Freeze: E1 6000/h, R1 S1 08:00-09:00 -> 60 min, 6000. R1 closed. E1 on R2 S1 08:00-09:00 the same
//     day -> the overlap split gives each run 30 min / 3000 live; R1 keeps its frozen 60 / 6000.
//   Finished goods: WOOD 10 for 120000 (CMUP 12000); run R qty 2 on PRJ; used 4 WOOD -> -48000;
//     E1 60 min -> 6000. Output CHAIR +2 for 48000 + 6000 = 54000, CMUP 27000.
//     project_actuals(PRJ): materials 48000, labour 6000, total 54000.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  seedCatalog,
  seedChair,
  seedCompany,
  seedProduction,
  type Role,
  type SeededCatalog,
  type SeededCompany,
  type SeededProduction,
} from '../src/seed.js';
import { copyFileSync, mkdtempSync, readdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { openPglite, type Db } from '../src/db.js';
import { migrate } from '../src/migrate.js';
import { createTestDb, MIGRATIONS_DIR, type TestDb, type UserCtx } from '../src/testing.js';
import { seedEstimateFixture, useAndConfirm } from './fixtures/estimate.js';
import { acceptPendingSteps } from './fixtures/steps.js';

let t: TestDb;

beforeAll(async () => {
  t = await createTestDb();
});

afterAll(async () => {
  await t.db.close();
});

interface Co {
  co: SeededCompany;
  cat: SeededCatalog;
  prod: SeededProduction;
  as: (role: Role) => UserCtx;
}

let n = 0;
async function fresh(): Promise<Co> {
  n += 1;
  const co = await seedCompany(t, `Atelier R${n}`);
  const cat = await seedCatalog(t, co.companyId);
  const prod = await seedProduction(t, co.companyId);
  return { co, cat, prod, as: (role) => ({ userId: co.userIds[role], companyId: co.companyId, deviceId: co.deviceId }) };
}

async function newRun(c: UserCtx, product: string, qty: string, project: string | null = null): Promise<string> {
  const rows = await t.asUser(c, (q) =>
    q<{ id: string }>('SELECT app.create_production_run($1, $2::numeric, $3)::text AS id', [product, qty, project]),
  );
  return rows[0]!.id;
}

const DAY = Date.UTC(2026, 2, 10, 7, 0, 0); // 08:00 Casablanca
const at = (m: number): string => new Date(DAY + m * 60_000).toISOString();

/** E works on run / step from minute `from` to minute `to` of DAY; the office accepts the late taps. */
async function work(s: Co, run: string, step: string, employee: string, from: number, to: number): Promise<void> {
  for (const [kind, m] of [
    ['start', from],
    ['finish', to],
  ] as const) {
    await t.asUser(s.as('worker'), (q) =>
      q('SELECT app.record_step_event($1, $2, $3, $4, $5::app.step_event_kind, $6::timestamptz)', [
        crypto.randomUUID(),
        run,
        step,
        employee,
        kind,
        at(m),
      ]),
    );
  }
  await acceptPendingSteps(t, s.as('office'), run);
}

async function close(c: UserCtx, run: string, qty: string | null = null, location: string | null = null, batch: string | null = null): Promise<unknown> {
  return t.asUser(c, (q) => q('SELECT app.close_production_run($1, $2::numeric, $3::uuid, $4::uuid)', [run, qty, location, batch]));
}

async function stepMinutes(c: UserCtx, run: string): Promise<{ minutes: number; labour: number }[]> {
  const rows = await t.asUser(c, (q) =>
    q<{ minutes: string; labour: string }>(
      'SELECT minutes::text, labour_centimes::text AS labour FROM app.run_step_minutes($1) ORDER BY step_id, employee_id',
      [run],
    ),
  );
  return rows.map((r) => ({ minutes: Number(r.minutes), labour: Number(r.labour) }));
}

async function asAppOwner(sql: string, params: unknown[] = []): Promise<unknown> {
  return t.asAdmin(async (q) => {
    await q('SET LOCAL ROLE app_owner');
    return q(sql, params);
  });
}

async function actuals(c: UserCtx, project: string): Promise<{ materials: number; labour: number; total: number; minutes: number }> {
  const rows = await t.asUser(c, (q) =>
    q<{ materials: string; labour: string; total: string; minutes: string }>(
      `SELECT a.materials_centimes::text AS materials, a.labour_centimes::text AS labour,
              a.total_cost_centimes::text AS total, a.labour_minutes::text AS minutes
         FROM app.project_actuals($1) a`,
      [project],
    ),
  );
  const r = rows[0]!;
  return { materials: Number(r.materials), labour: Number(r.labour), total: Number(r.total), minutes: Number(r.minutes) };
}

interface Output {
  type: string;
  item: string;
  qty: string;
  value: number;
  project: string | null;
  location: string;
  batch: string | null;
  source_type: string;
  source_id: string;
}
async function outputRows(companyId: string): Promise<Output[]> {
  const rows = await t.asAdmin((q) =>
    q<Omit<Output, 'value'> & { value: string }>(
      `SELECT movement_type::text AS type, item_id::text AS item, qty_base::text AS qty, value_centimes::text AS value,
              project_id::text AS project, location_id::text AS location, batch_id::text AS batch, source_type, source_id::text
         FROM stock_movements WHERE company_id = $1 AND movement_type = 'production_output' ORDER BY seq`,
      [companyId],
    ),
  );
  return rows.map((r) => ({ ...r, value: Number(r.value) }));
}

describe('freeze at close', () => {
  it('R1 60 min / 6000 frozen at close; a later overlapping interval on R2 splits R2 only (30 / 3000)', async () => {
    const s = await fresh();
    const owner = s.as('owner');
    const R1 = await newRun(s.as('office'), s.prod.product, '1');
    await work(s, R1, s.prod.s1, s.prod.e1, 0, 60);
    expect(await stepMinutes(owner, R1)).toEqual([{ minutes: 60, labour: 6000 }]);

    await close(s.as('office'), R1);
    const R2 = await newRun(s.as('office'), s.prod.product, '1');
    await work(s, R2, s.prod.s1, s.prod.e1, 0, 60);

    expect(await stepMinutes(owner, R1)).toEqual([{ minutes: 60, labour: 6000 }]);
    expect(await stepMinutes(owner, R2)).toEqual([{ minutes: 30, labour: 3000 }]);
    // Without the freeze R1 would now read 30 min (the live split).
    const live = await t.asAdmin((q) =>
      q<{ m: string }>('SELECT sum(minutes)::text AS m FROM app._interval_minutes($1) WHERE run_id = $2', [s.co.companyId, R1]),
    );
    expect(Number(live[0]!.m)).toBe(30);

    const frozen = await t.asAdmin((q) =>
      q<{ step_id: string; employee_id: string; minutes: string; labour: string }>(
        'SELECT step_id::text, employee_id::text, minutes::text, labour_centimes::text AS labour FROM run_step_totals WHERE run_id = $1',
        [R1],
      ),
    );
    expect(frozen.length).toBe(1);
    expect(frozen[0]).toMatchObject({ step_id: s.prod.s1, employee_id: s.prod.e1, labour: '6000' });
    expect(Number(frozen[0]!.minutes)).toBe(60);
    const r2Frozen = await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM run_step_totals WHERE run_id = $1', [R2]));
    expect(r2Frozen[0]!.n).toBe(0);

    await expect(asAppOwner('UPDATE run_step_totals SET labour_centimes = 1 WHERE run_id = $1', [R1])).rejects.toThrow('immutable_row');
    await expect(asAppOwner('DELETE FROM run_step_totals WHERE run_id = $1', [R1])).rejects.toThrow('immutable_row');
  });

  it('run_step_totals: costs.view reads it (owner); office sees 0 rows; app_user cannot write it', async () => {
    const s = await fresh();
    const R = await newRun(s.as('office'), s.prod.product, '1');
    await work(s, R, s.prod.s1, s.prod.e1, 0, 30);
    await close(s.as('office'), R);
    const count = async (role: Role): Promise<number> =>
      (await t.asUser(s.as(role), (q) => q<{ n: number }>('SELECT count(*)::int AS n FROM run_step_totals')))[0]!.n;
    expect(await count('owner')).toBe(1);
    expect(await count('office')).toBe(0);
    await expect(
      t.asUser(s.as('owner'), (q) => q(`INSERT INTO run_step_totals SELECT * FROM run_step_totals WHERE run_id = $1`, [R])),
    ).rejects.toThrow(/permission denied/);
  });

  it('estimate fixture unchanged: estimate(P, 10) 380000 (310000 + 70000), range 332733..429800; 8 frozen rows', async () => {
    const s = await seedCompany(t, 'Atelier Estimate');
    const fx = await seedEstimateFixture(t, s.companyId);
    const rows = await t.asUser({ userId: s.userIds.owner, companyId: s.companyId }, (q) =>
      q<{ m: string; l: string; o: string; total: string; low: string; high: string; n: number }>(
        `SELECT e.materials_centimes::text AS m, e.labour_centimes::text AS l, e.overhead_centimes::text AS o,
                e.total_centimes::text AS total, e.low_centimes::text AS low, e.high_centimes::text AS high, e.n_runs AS n
           FROM app.estimate_product_cost($1, 10) e`,
        [fx.product],
      ),
    );
    expect(rows[0]).toEqual({ m: '310000', l: '70000', o: '0', total: '380000', low: '332733', high: '429800', n: 3 });
    const frozen = await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM run_step_totals WHERE company_id = $1', [s.companyId]));
    expect(frozen[0]!.n).toBe(8); // 4 closed runs x (S1/E1, S2/E2)
  });

  it('project_actuals unchanged by the close: 207000 / 900 min / 70000 / 277000 before and after', async () => {
    const s = await fresh();
    const office = s.as('office');
    const owner = s.as('owner');
    const prj = (await t.asUser(office, (q) => q<{ id: string }>(`SELECT app.create_project('Bureau', 'test/b.jpg')::text AS id`)))[0]!.id;
    await t.asUser(office, (q) => q('SELECT app.accept_project($1, 500000)', [prj]));
    for (const [qty, value] of [
      ['10', 100000],
      ['30', 360000],
    ] as const) {
      await t.asUser(office, (q) =>
        q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', $3::numeric, $4::bigint, 'test', NULL)`, [s.cat.wood, s.cat.warehouse, qty, value]),
      );
    }
    const run = await newRun(office, s.prod.product, '1', prj);
    await useAndConfirm(t, { office, worker: s.as('worker') }, run, s.cat.wood, s.cat.piece, '20', s.prod.e1);
    const ret = (
      await t.asUser(s.as('worker'), (q) =>
        q<{ id: string }>(`SELECT app.propose_material_usage($1, $2, $3, $4, 2, 'returned', 'tap_count', $5)::text AS id`, [
          crypto.randomUUID(),
          run,
          s.cat.wood,
          s.cat.piece,
          s.prod.e1,
        ]),
      )
    )[0]!.id;
    await t.asUser(office, (q) => q('SELECT app.confirm_material_usage($1)', [ret]));
    await work(s, run, s.prod.s1, s.prod.e1, 0, 300);
    await work(s, run, s.prod.s2, s.prod.e2, 0, 600);

    const expected = { materials: 207000, labour: 70000, total: 277000, minutes: 900 };
    expect(await actuals(owner, prj)).toEqual(expected);
    await close(office, run);
    expect(await actuals(owner, prj)).toEqual(expected);
    expect(await outputRows(s.co.companyId)).toEqual([]); // P has no stock item here
  });
});

describe('finished goods into stock', () => {
  /** P linked to CHAIR; WOOD 10 for 120000; run qty 2 on PRJ; 4 WOOD used (-48000); E1 60 min. */
  async function chairSetup(): Promise<Co & { chair: string; run: string; prj: string }> {
    const s = await fresh();
    const office = s.as('office');
    const chair = await seedChair(t, s.co.companyId, s.cat, s.prod.product);
    await t.asUser(office, (q) =>
      q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 10, 120000, 'test', NULL)`, [s.cat.wood, s.cat.warehouse]),
    );
    const prj = (await t.asUser(office, (q) => q<{ id: string }>(`SELECT app.create_project('Salle', 'test/s.jpg')::text AS id`)))[0]!.id;
    const run = await newRun(office, s.prod.product, '2', prj);
    await useAndConfirm(t, { office, worker: s.as('worker') }, run, s.cat.wood, s.cat.piece, '4', s.prod.e1);
    await work(s, run, s.prod.s1, s.prod.e1, 0, 60);
    return { ...s, chair, run, prj };
  }

  it('close -> one production_output: CHAIR +2 for 54000, project NULL; CMUP 27000; level 2 in the default warehouse; project 48000 + 6000', async () => {
    const s = await chairSetup();
    await close(s.as('office'), s.run);
    const out = await outputRows(s.co.companyId);
    expect(out).toEqual([
      {
        type: 'production_output',
        item: s.chair,
        qty: '2.000',
        value: 54000,
        project: null,
        location: s.cat.warehouse,
        batch: null,
        source_type: 'production_run',
        source_id: s.run,
      },
    ]);
    const cmup = await t.asUser(s.as('owner'), (q) => q<{ v: string }>('SELECT cmup_centimes::text AS v FROM item_cmup WHERE item_id = $1', [s.chair]));
    expect(Number(cmup[0]!.v)).toBe(27000);
    const level = await t.asAdmin((q) =>
      q<{ qty: string }>('SELECT qty_base::text AS qty FROM stock_levels WHERE item_id = $1 AND location_id = $2', [s.chair, s.cat.warehouse]),
    );
    expect(level[0]!.qty).toBe('2.000');
    const runRow = await t.asAdmin((q) =>
      q<{ status: string; output_qty: string; ok: boolean }>(
        `SELECT r.status::text, r.output_qty::text,
                r.output_movement_id = (SELECT m.id FROM stock_movements m WHERE m.movement_type = 'production_output' AND m.source_id = r.id) AS ok
           FROM production_runs r WHERE r.id = $1`,
        [s.run],
      ),
    );
    expect(runRow[0]).toEqual({ status: 'closed', output_qty: '2.000', ok: true });
    expect(await actuals(s.as('owner'), s.prj)).toMatchObject({ materials: 48000, labour: 6000, total: 54000 });
  });

  it('close_production_run(R, 1) on the same set-up (run flagged abnormal) -> CHAIR +1 for 54000', async () => {
    const s = await chairSetup();
    await t.asUser(s.as('office'), (q) => q(`SELECT app.set_run_abnormal($1, true, 'chute')`, [s.run]));
    await close(s.as('office'), s.run, '1');
    const out = await outputRows(s.co.companyId);
    expect(out.map((o) => [o.item, o.qty, o.value])).toEqual([[s.chair, '1.000', 54000]]);
  });

  it('p_output_qty 0 -> invalid_quantity, run still open; product without a stock item -> no output row', async () => {
    const s = await chairSetup();
    await expect(close(s.as('office'), s.run, '0')).rejects.toThrow('invalid_quantity');
    await expect(close(s.as('office'), s.run, '-1')).rejects.toThrow('invalid_quantity');
    const st = await t.asAdmin((q) => q<{ s: string }>('SELECT status::text AS s FROM production_runs WHERE id = $1', [s.run]));
    expect(st[0]!.s).toBe('open');
    expect(await outputRows(s.co.companyId)).toEqual([]);

    const p = await fresh();
    const run = await newRun(p.as('office'), p.prod.product, '2');
    await close(p.as('office'), run);
    expect(await outputRows(p.co.companyId)).toEqual([]);
    const r = await t.asAdmin((q) =>
      q<{ s: string; q: string | null; m: string | null }>(
        'SELECT status::text AS s, output_qty::text AS q, output_movement_id::text AS m FROM production_runs WHERE id = $1',
        [run],
      ),
    );
    expect(r[0]).toEqual({ s: 'closed', q: null, m: null });
  });

  it('batch-tracked CHAIR: no batch -> batch_required; with a batch and the vehicle location -> level there', async () => {
    const s = await chairSetup();
    await t.asAdmin((q) => q('UPDATE items SET tracks_batches = true WHERE id = $1', [s.chair]));
    await expect(close(s.as('office'), s.run)).rejects.toThrow('batch_required');
    const batch = (
      await t.asAdmin((q) =>
        q<{ id: string }>(`INSERT INTO batches (company_id, item_id, batch_number) VALUES ($1, $2, 'C1') RETURNING id::text AS id`, [
          s.co.companyId,
          s.chair,
        ]),
      )
    )[0]!.id;
    await close(s.as('office'), s.run, null, s.cat.vehicle, batch);
    const out = await outputRows(s.co.companyId);
    expect(out.map((o) => [o.location, o.batch, o.qty, o.value])).toEqual([[s.cat.vehicle, batch, '2.000', 54000]]);
  });

  it('a production_output row cannot be reversed by hand (owned by the run)', async () => {
    const s = await chairSetup();
    await close(s.as('office'), s.run);
    const id = (
      await t.asAdmin((q) => q<{ id: string }>(`SELECT output_movement_id::text AS id FROM production_runs WHERE id = $1`, [s.run]))
    )[0]!.id;
    await expect(t.asUser(s.as('owner'), (q) => q(`SELECT app.reverse_stock_movement($1, 'non')`, [id]))).rejects.toThrow('invalid_movement');
  });
});

describe('permissions and isolation', () => {
  it('set_role_permissions(X, {production.manage}) -> production.manage, stock.post, stock.view_movements', async () => {
    const s = await fresh();
    const owner = s.as('owner');
    const x = (await t.asUser(owner, (q) => q<{ id: string }>(`SELECT app.create_role('Chef atelier')::text AS id`)))[0]!.id;
    const got = await t.asUser(owner, (q) => q<{ p: string[] }>(`SELECT app.set_role_permissions($1, '{production.manage}') AS p`, [x]));
    expect(got[0]!.p).toEqual(['production.manage', 'stock.post', 'stock.view_movements']);
  });

  it("worker -> forbidden_role; B's office on A's run -> not_found", async () => {
    const a = await fresh();
    const b = await fresh();
    const run = await newRun(a.as('office'), a.prod.product, '1');
    await expect(close(a.as('worker'), run)).rejects.toThrow('forbidden_role');
    await expect(close(b.as('office'), run)).rejects.toThrow('not_found');
    const st = await t.asAdmin((q) => q<{ s: string }>('SELECT status::text AS s FROM production_runs WHERE id = $1', [run]));
    expect(st[0]!.s).toBe('open');
  });
});

describe('backfill of runs closed before 0021', () => {
  it('a run closed under 0020 gets its frozen row when 0021 is applied (60 min / 6000)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'db-0021-'));
    const files = readdirSync(MIGRATIONS_DIR).filter((f) => /^\d{4}_.*\.sql$/.test(f)).sort();
    for (const f of files.filter((x) => x < '0021')) copyFileSync(join(MIGRATIONS_DIR, f), join(dir, f));
    const db = await openPglite();
    try {
      await migrate(db, dir);
      const old = wrap(db);
      const co = await seedCompany(old, 'Atelier Ancien');
      const prod = await seedProduction(old, co.companyId);
      const office: UserCtx = { userId: co.userIds.office, companyId: co.companyId, deviceId: co.deviceId };
      const worker: UserCtx = { userId: co.userIds.worker, companyId: co.companyId, deviceId: co.deviceId };
      const run = (
        await old.asUser(office, (q) => q<{ id: string }>('SELECT app.create_production_run($1, 1)::text AS id', [prod.product]))
      )[0]!.id;
      for (const [kind, m] of [
        ['start', 0],
        ['finish', 60],
      ] as const) {
        await old.asUser(worker, (q) =>
          q('SELECT app.record_step_event($1, $2, $3, $4, $5::app.step_event_kind, $6::timestamptz)', [
            crypto.randomUUID(),
            run,
            prod.s1,
            prod.e1,
            kind,
            at(m),
          ]),
        );
      }
      await acceptPendingSteps(old, office, run);
      await old.asUser(office, (q) => q('SELECT app.close_production_run($1)', [run]));

      copyFileSync(join(MIGRATIONS_DIR, files.find((f) => f.startsWith('0021'))!), join(dir, files.find((f) => f.startsWith('0021'))!));
      expect(await migrate(db, dir)).toEqual(['0021']);
      const rows = await db.query<{ step_id: string; employee_id: string; minutes: string; labour: string }>(
        'SELECT step_id::text, employee_id::text, minutes::text, labour_centimes::text AS labour FROM run_step_totals WHERE run_id = $1',
        [run],
      );
      expect(rows.length).toBe(1);
      expect(rows[0]).toMatchObject({ step_id: prod.s1, employee_id: prod.e1, labour: '6000' });
      expect(Number(rows[0]!.minutes)).toBe(60);
    } finally {
      await db.close();
    }
  });
});

/** A TestDb over an already-open database (same transaction rules as src/testing.ts). */
function wrap(db: Db): TestDb {
  const tx = async <T>(setup: [string, unknown[]][], fn: (q: Db['query']) => Promise<T>): Promise<T> => {
    await db.exec('BEGIN');
    try {
      for (const [sql, params] of setup) await db.query(sql, params);
      const res = await fn(db.query.bind(db));
      await db.exec('COMMIT');
      return res;
    } catch (err) {
      await db.exec('ROLLBACK');
      throw err;
    }
  };
  return {
    db,
    asAdmin: (fn) => tx([], fn),
    asUser: (c, fn) =>
      tx(
        [
          ['SET LOCAL ROLE app_user', []],
          [`SELECT set_config('app.user_id', $1, true)`, [c.userId]],
          [`SELECT set_config('app.company_id', $1, true)`, [c.companyId]],
          [`SELECT set_config('app.device_id', $1, true)`, [c.deviceId ?? '']],
        ],
        fn,
      ),
  };
}

it('counts an overlapping start before its finish without charging open time', async () => {
  const s = await fresh();
  const first = await newRun(s.as('office'), s.prod.product, '1');
  const second = await newRun(s.as('office'), s.prod.product, '1');
  const tap = async (kind: 'start' | 'finish', minute: number) => {
    await t.asUser(s.as('worker'), q => q('SELECT app.record_step_event($1,$2,$3,$4,$5,$6)',
      [crypto.randomUUID(), second, s.prod.s1, s.prod.e1, kind, at(minute)]));
    await acceptPendingSteps(t, s.as('office'), second);
  };
  await tap('start', 30);
  await work(s, first, s.prod.s1, s.prod.e1, 0, 90);
  await close(s.as('office'), first);
  await expect(close(s.as('office'), second)).rejects.toThrow('run_not_closable');
  await tap('finish', 120);
  await close(s.as('office'), second);
  for (const run of [first, second]) {
    expect(await stepMinutes(s.as('owner'), run)).toEqual([{ minutes: 60, labour: 6000 }]);
    expect(await t.asAdmin(q => q('SELECT daily_labour FROM run_step_totals WHERE run_id=$1', [run])))
      .toEqual([{ daily_labour: { '2026-03-10': 6000 } }]);
  }
});

it.each([
  { ageHours: 24, minutes: 240 }, // Forgotten yesterday. All four hours belong to A.
  { ageHours: 12, minutes: 240 }, // B expires exactly at 08:00.
  { ageHours: 10, minutes: 180 }, // Split 08:00–10:00, then full time until noon.
  { ageHours: 1, minutes: 120 },  // Recent start. Both runs cover the entire shift.
])('limits open work to 12 hours when run B started $ageHours h before 08:00', async ({ ageHours, minutes }) => {
  const s = await fresh();
  const office = s.as('office');
  const owner = s.as('owner');
  const [project] = await t.asUser(office, q => q<{ id: string }>("SELECT app.create_project('Bureau', 'test/b.jpg') AS id"));
  await t.asUser(office, q => q('SELECT app.accept_project($1, 500000)', [project!.id]));
  const a = await newRun(office, s.prod.product, '1', project!.id);
  const b = await newRun(office, s.prod.product, '1');
  await t.asUser(s.as('worker'), q => q("SELECT app.record_step_event($1,$2,$3,$4,'start',$5)",
    [crypto.randomUUID(), b, s.prod.s1, s.prod.e1, at(-60 * ageHours)]));
  await acceptPendingSteps(t, office, b);
  await work(s, a, s.prod.s1, s.prod.e1, 0, 240);

  const labour = minutes * 100; // 6,000 centimes per hour
  expect(await stepMinutes(owner, a)).toEqual([{ minutes, labour }]);
  expect(await stepMinutes(owner, b)).toEqual([]);
  expect(await actuals(owner, project!.id)).toMatchObject({ minutes, labour });
  await close(office, a);
  expect(await stepMinutes(owner, a)).toEqual([{ minutes, labour }]);
  expect(await t.asAdmin(q => q('SELECT daily_labour FROM run_step_totals WHERE run_id=$1', [a])))
    .toEqual([{ daily_labour: { '2026-03-10': labour } }]);
  await expect(close(office, b)).rejects.toThrow('run_not_closable');
});
