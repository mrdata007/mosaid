// Review fixes on Plan 3 Block 1 (0020-0023), migration 0027:
//   1. assign_run_to_project also checks the run's CURRENT project: a run cannot leave a closed or
//      cancelled project (its costs stay frozen there) -> project_closed.
//   2. The manual reversal (app.reverse_stock_movement) refuses a movement whose project is closed or
//      cancelled -> project_closed. (Document cancel paths keep their own rules.)
//   3. FEFO never draws an expired batch (expiry_date < app.today()). If the good stock is short but
//      the expired stock would cover the rest -> needs_check / expired_only.
//   4. The public app.post_stock_movement accepts only a source_type matching ^[a-z0-9_]{1,40}$ that
//      is not a system type -> otherwise invalid_movement (no look-alike tricks).
//   5. close_production_run refuses the 'damaged' location for finished goods -> invalid_movement.
//
// Hand-computed numbers:
//   WOOD 10 for 120000 (CMUP 12000); run on PRJ uses 4 -> PRJ materials 48000.
//   VARNISH (tracks batches): OLD expired yesterday, 5 for 50000; TODAY expires today, 1 for 10000;
//   GOOD expires in a year, 3 for 30000. CMUP 90000 / 9 = 10000.
//     use 3 -> TODAY -1 / -10000, GOOD -2 / -20000 (OLD skipped although it expires first).
//     use 4 -> good stock left 1 < 4, expired 5 covers it -> needs_check / expired_only, nothing posted.
//     use 1 -> GOOD -1 / -10000. Good stock now 0.
//     use 1 -> needs_check / expired_only. use 7 -> 0 good + 5 expired < 7 -> insufficient_stock.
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
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { useAndConfirm } from './fixtures/estimate.js';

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
  const co = await seedCompany(t, `Atelier F${n}`);
  const cat = await seedCatalog(t, co.companyId);
  const prod = await seedProduction(t, co.companyId);
  return { co, cat, prod, as: (role) => ({ userId: co.userIds[role], companyId: co.companyId, deviceId: co.deviceId }) };
}

const call = (c: UserCtx, sql: string, params: unknown[] = []): Promise<unknown> => t.asUser(c, (q) => q(sql, params));

async function receiveWood(s: Co): Promise<void> {
  await call(s.as('owner'), `SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 10, 120000, 'test', NULL)`, [
    s.cat.wood,
    s.cat.warehouse,
  ]);
}

async function newProject(s: Co, name: string): Promise<string> {
  const id = (
    await t.asUser(s.as('office'), (q) => q<{ id: string }>(`SELECT app.create_project($1, 'test/p.jpg')::text AS id`, [name]))
  )[0]!.id;
  await call(s.as('office'), 'SELECT app.accept_project($1, 500000)', [id]);
  return id;
}

async function newRun(s: Co, project: string | null): Promise<string> {
  return (
    await t.asUser(s.as('office'), (q) =>
      q<{ id: string }>('SELECT app.create_production_run($1, 1, $2)::text AS id', [s.prod.product, project]),
    )
  )[0]!.id;
}

async function materials(s: Co, p: string): Promise<string> {
  return (
    await t.asUser(s.as('owner'), (q) => q<{ m: string }>('SELECT materials_centimes::text AS m FROM app.project_actuals($1)', [p]))
  )[0]!.m;
}

async function movementProjects(s: Co, item: string): Promise<(string | null)[]> {
  const rows = await t.asAdmin((q) =>
    q<{ p: string | null }>(
      `SELECT project_id::text AS p FROM stock_movements WHERE company_id = $1 AND item_id = $2 AND movement_type <> 'receipt' ORDER BY seq`,
      [s.co.companyId, item],
    ),
  );
  return rows.map((r) => r.p);
}

async function runProject(run: string): Promise<string | null> {
  return (await t.asAdmin((q) => q<{ p: string | null }>('SELECT project_id::text AS p FROM production_runs WHERE id = $1', [run])))[0]!.p;
}

async function countMoves(s: Co): Promise<number> {
  return (
    await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM stock_movements WHERE company_id = $1', [s.co.companyId]))
  )[0]!.n;
}

// ---------------------------------------------------------------------------------------------
// Fix 1
// ---------------------------------------------------------------------------------------------

describe('fix 1: a run cannot leave a closed or cancelled project', () => {
  for (const ending of ['closed', 'cancelled'] as const) {
    it(`run on a ${ending} PRJ -> assign to an open project -> project_closed; run, movements and PRJ materials unchanged`, async () => {
      const s = await fresh();
      await receiveWood(s);
      const prj = await newProject(s, 'Salon');
      const other = await newProject(s, 'Cuisine');
      const run = await newRun(s, prj);
      await useAndConfirm(t, { office: s.as('office'), worker: s.as('worker') }, run, s.cat.wood, s.cat.piece, '4', s.prod.e1);
      await call(s.as('office'), 'SELECT app.close_production_run($1)', [run]);
      if (ending === 'closed') await call(s.as('owner'), 'SELECT app.close_project($1)', [prj]);
      else await call(s.as('owner'), 'SELECT app.cancel_project($1, $2)', [prj, 'client parti']);
      expect(await materials(s, prj)).toBe('48000');

      await expect(call(s.as('owner'), 'SELECT app.assign_run_to_project($1, $2)', [run, other])).rejects.toThrow('project_closed');

      expect(await runProject(run)).toBe(prj);
      expect(await movementProjects(s, s.cat.wood)).toEqual([prj]);
      expect(await materials(s, prj)).toBe('48000');
      expect(await materials(s, other)).toBe('0');
    });
  }

  it('a run on an open project still moves (sanity)', async () => {
    const s = await fresh();
    await receiveWood(s);
    const prj = await newProject(s, 'Salon');
    const other = await newProject(s, 'Cuisine');
    const run = await newRun(s, prj);
    await useAndConfirm(t, { office: s.as('office'), worker: s.as('worker') }, run, s.cat.wood, s.cat.piece, '4', s.prod.e1);
    await call(s.as('owner'), 'SELECT app.assign_run_to_project($1, $2)', [run, other]);
    expect(await runProject(run)).toBe(other);
    expect(await materials(s, prj)).toBe('0');
    expect(await materials(s, other)).toBe('48000');
  });
});

// ---------------------------------------------------------------------------------------------
// Fix 2
// ---------------------------------------------------------------------------------------------

describe('fix 2: manual reversal refused on a closed or cancelled project', () => {
  for (const ending of ['closed', 'cancelled'] as const) {
    it(`manual issue on a ${ending} PRJ -> reverse_stock_movement -> project_closed; no reversal row, level and materials unchanged`, async () => {
      const s = await fresh();
      await receiveWood(s);
      const prj = await newProject(s, 'Salon');
      const move = (
        await t.asUser(s.as('owner'), (q) =>
          q<{ id: string }>(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'issue_production', 2, NULL, 'chantier', NULL, $3)::text AS id`, [
            s.cat.wood,
            s.cat.warehouse,
            prj,
          ]),
        )
      )[0]!.id;
      expect(await materials(s, prj)).toBe('24000');
      if (ending === 'closed') await call(s.as('owner'), 'SELECT app.close_project($1)', [prj]);
      else await call(s.as('owner'), 'SELECT app.cancel_project($1, $2)', [prj, 'client parti']);
      const before = await countMoves(s);

      await expect(call(s.as('owner'), 'SELECT app.reverse_stock_movement($1, $2)', [move, 'erreur'])).rejects.toThrow('project_closed');

      expect(await countMoves(s)).toBe(before);
      expect(await materials(s, prj)).toBe('24000');
      const lvl = await t.asAdmin((q) =>
        q<{ qty: string }>('SELECT qty_base::text AS qty FROM stock_levels WHERE item_id = $1 AND location_id = $2', [s.cat.wood, s.cat.warehouse]),
      );
      expect(lvl[0]!.qty).toBe('8.000');
    });
  }

  it('after reopening the project, the same reversal goes through', async () => {
    const s = await fresh();
    await receiveWood(s);
    const prj = await newProject(s, 'Salon');
    const move = (
      await t.asUser(s.as('owner'), (q) =>
        q<{ id: string }>(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'issue_production', 2, NULL, 'chantier', NULL, $3)::text AS id`, [
          s.cat.wood,
          s.cat.warehouse,
          prj,
        ]),
      )
    )[0]!.id;
    await call(s.as('owner'), 'SELECT app.close_project($1)', [prj]);
    await expect(call(s.as('owner'), 'SELECT app.reverse_stock_movement($1, $2)', [move, 'erreur'])).rejects.toThrow('project_closed');
    await call(s.as('owner'), 'SELECT app.reopen_project($1)', [prj]);
    await call(s.as('owner'), 'SELECT app.reverse_stock_movement($1, $2)', [move, 'erreur']);
    expect(await materials(s, prj)).toBe('0');
  });
});

// ---------------------------------------------------------------------------------------------
// Fix 3
// ---------------------------------------------------------------------------------------------

interface Varnish {
  item: string;
  old: string;
  today: string;
  good: string;
}

/** VARNISH: OLD (expired yesterday) 5 / 50000, TODAY (expires today) 1 / 10000, GOOD (+1 year) 3 / 30000. */
async function seedVarnish(s: Co): Promise<Varnish> {
  const ids = await t.asAdmin(async (q) => {
    const item = (
      await q<{ id: string }>(
        `INSERT INTO items (company_id, code, name, photo_path, base_unit_id, tracks_batches)
         VALUES ($1, 'VARNISH', 'Vernis', 'test/varnish.jpg', $2, true) RETURNING id::text AS id`,
        [s.co.companyId, s.cat.piece],
      )
    )[0]!.id;
    const batch = async (num: string, days: number): Promise<string> =>
      (
        await q<{ id: string }>(
          `INSERT INTO batches (company_id, item_id, batch_number, expiry_date) VALUES ($1, $2, $3, app.today() + $4::int) RETURNING id::text AS id`,
          [s.co.companyId, item, num, days],
        )
      )[0]!.id;
    const good = await batch('GOOD', 365);
    const old = await batch('OLD', -1);
    const today = await batch('TODAY', 0);
    return { item, old, today, good };
  });
  for (const [batch, qty, value] of [
    [ids.old, '5', 50000],
    [ids.today, '1', 10000],
    [ids.good, '3', 30000],
  ] as const) {
    await call(s.as('owner'), `SELECT app.post_stock_movement_once(NULL, $1, $2, $3, 'receipt', $4::numeric, $5::bigint, 'test', NULL)`, [
      ids.item,
      s.cat.warehouse,
      batch,
      qty,
      value,
    ]);
  }
  return ids;
}

async function propose(s: Co, run: string, item: string, qty: string): Promise<string> {
  return (
    await t.asUser(s.as('worker'), (q) =>
      q<{ id: string }>(`SELECT app.propose_material_usage($1, $2, $3, $4, $5::numeric, 'used', 'tap_count', $6)::text AS id`, [
        crypto.randomUUID(),
        run,
        item,
        s.cat.piece,
        qty,
        s.prod.e1,
      ]),
    )
  )[0]!.id;
}

async function confirm(s: Co, usage: string): Promise<string> {
  return (await t.asUser(s.as('office'), (q) => q<{ s: string }>('SELECT app.confirm_material_usage($1)::text AS s', [usage])))[0]!.s;
}

async function usageMoves(usage: string): Promise<[string | null, string, number][]> {
  const rows = await t.asAdmin((q) =>
    q<{ batch: string | null; qty: string; value: string }>(
      `SELECT batch_id::text AS batch, qty_base::text AS qty, value_centimes::text AS value
         FROM stock_movements WHERE source_type = 'material_usage' AND source_id = $1 ORDER BY seq`,
      [usage],
    ),
  );
  return rows.map((r) => [r.batch, r.qty, Number(r.value)]);
}

async function usageState(usage: string): Promise<{ status: string; reason: string | null }> {
  return (
    await t.asAdmin((q) =>
      q<{ status: string; reason: string | null }>('SELECT status::text, check_reason AS reason FROM material_usages WHERE id = $1', [usage]),
    )
  )[0]!;
}

async function batchLevel(s: Co, item: string, batch: string): Promise<string> {
  return (
    await t.asAdmin((q) =>
      q<{ qty: string }>('SELECT qty_base::text AS qty FROM stock_levels WHERE item_id = $1 AND location_id = $2 AND batch_id = $3', [
        item,
        s.cat.warehouse,
        batch,
      ]),
    )
  )[0]!.qty;
}

describe('fix 3: FEFO skips expired batches (one scenario, in order)', () => {
  let s: Co;
  let v: Varnish;
  let run: string;

  beforeAll(async () => {
    s = await fresh();
    v = await seedVarnish(s);
    run = await newRun(s, null);
  });

  it('suggest_batches(10) lists TODAY 1 and GOOD 3 only; OLD (expired, earliest) is not offered', async () => {
    const rows = await t.asUser(s.as('office'), (q) =>
      q<{ batch: string; qty: string }>('SELECT batch_id::text AS batch, qty_base::text AS qty FROM app.suggest_batches($1, $2, 10)', [
        v.item,
        s.cat.warehouse,
      ]),
    );
    expect(rows.map((r) => [r.batch, r.qty])).toEqual([
      [v.today, '1.000'],
      [v.good, '3.000'],
    ]);
  });

  it('use 3 -> TODAY -1 / -10000, GOOD -2 / -20000; OLD untouched', async () => {
    const u = await propose(s, run, v.item, '3');
    expect(await confirm(s, u)).toBe('confirmed');
    expect(await usageMoves(u)).toEqual([
      [v.today, '-1.000', -10000],
      [v.good, '-2.000', -20000],
    ]);
    expect(await batchLevel(s, v.item, v.old)).toBe('5.000');
  });

  it('use 4 -> 1 good left, expired covers the rest -> needs_check / expired_only, nothing posted', async () => {
    const u = await propose(s, run, v.item, '4');
    expect(await confirm(s, u)).toBe('needs_check');
    expect(await usageState(u)).toEqual({ status: 'needs_check', reason: 'expired_only' });
    expect(await usageMoves(u)).toEqual([]);
    expect(await batchLevel(s, v.item, v.good)).toBe('1.000');
    expect(await batchLevel(s, v.item, v.old)).toBe('5.000');
  });

  it('use 1 -> GOOD -1 / -10000', async () => {
    const u = await propose(s, run, v.item, '1');
    expect(await confirm(s, u)).toBe('confirmed');
    expect(await usageMoves(u)).toEqual([[v.good, '-1.000', -10000]]);
  });

  it('only expired stock left: use 1 -> needs_check / expired_only; OLD never drawn', async () => {
    const u = await propose(s, run, v.item, '1');
    expect(await confirm(s, u)).toBe('needs_check');
    expect(await usageState(u)).toEqual({ status: 'needs_check', reason: 'expired_only' });
    expect(await usageMoves(u)).toEqual([]);
    expect(await batchLevel(s, v.item, v.old)).toBe('5.000');
  });

  it('more than all the stock incl. expired: use 7 -> needs_check / insufficient_stock', async () => {
    const u = await propose(s, run, v.item, '7');
    expect(await confirm(s, u)).toBe('needs_check');
    expect(await usageState(u)).toEqual({ status: 'needs_check', reason: 'insufficient_stock' });
    expect(await usageMoves(u)).toEqual([]);
    expect(await batchLevel(s, v.item, v.old)).toBe('5.000');
  });
});

// ---------------------------------------------------------------------------------------------
// Fix 4
// ---------------------------------------------------------------------------------------------

describe('fix 4: public post_stock_movement accepts only plain source types', () => {
  const REFUSED: [string, string | null][] = [
    ['tab after', 'receipt_line\t'],
    ['tab before', '\treceipt_line'],
    ['newline after', 'receipt_line\n'],
    ['newline inside', 'receipt\n_line'],
    ['NBSP after', 'receipt_line '],
    ['NBSP before', ' receipt_line'],
    ['zero-width space inside', 'receipt​_line'],
    ['zero-width joiner after', 'receipt_line‍'],
    ['BOM before', '﻿receipt_line'],
    ['fullwidth letters', 'ｒｅｃｅｉｐｔ_line'],
    ['fullwidth underscore', 'receipt＿line'],
    ['upper case', 'Receipt_Line'],
    ['spaces', ' receipt_line '],
    ['plain system type', 'receipt_line'],
    ['another system type', 'stock_correction'],
    ['free label with a tab', 'inventaire\t'],
    ['free label with NBSP', 'inventaire '],
    ['hyphen', 'inventaire-2026'],
    ['accent', 'inventé'],
    ['empty', ''],
    ['41 characters', 'a'.repeat(41)],
    ['NULL', null],
  ];

  it('each look-alike / bad label -> invalid_movement, no row; plain labels (1 and 40 chars) still post', async () => {
    const s = await fresh();
    const post = (source: string | null): Promise<unknown> =>
      call(s.as('owner'), `SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 1, 100, $3, NULL)`, [s.cat.wood, s.cat.warehouse, source]);
    for (const [label, source] of REFUSED) {
      await expect(post(source), label).rejects.toThrow('invalid_movement');
    }
    expect(await countMoves(s)).toBe(0);
    for (const ok of ['inventaire', 'a', 'x'.repeat(40), 'compte_2026']) await post(ok);
    expect(await countMoves(s)).toBe(4);
  });
});

// ---------------------------------------------------------------------------------------------
// Fix 5
// ---------------------------------------------------------------------------------------------

describe('fix 5: finished goods never go to the damaged location', () => {
  it('close_production_run(run, NULL, damaged) -> invalid_movement; run stays open, no output; warehouse then works', async () => {
    const s = await fresh();
    const chair = await seedChair(t, s.co.companyId, s.cat, s.prod.product);
    const run = await newRun(s, null);
    await expect(call(s.as('office'), 'SELECT app.close_production_run($1, NULL, $2)', [run, s.cat.damaged])).rejects.toThrow(
      'invalid_movement',
    );
    const state = async (): Promise<{ status: string; out: string | null }> =>
      (
        await t.asAdmin((q) =>
          q<{ status: string; out: string | null }>('SELECT status::text, output_movement_id::text AS out FROM production_runs WHERE id = $1', [run]),
        )
      )[0]!;
    expect(await state()).toEqual({ status: 'open', out: null });
    expect(await countMoves(s)).toBe(0);
    // G11 (0931): nothing is recorded against this run, so the close needs a typed cost (else run_no_cost)
    await call(s.as('office'), 'SELECT app.close_production_run($1, NULL, $2, NULL, 1000)', [run, s.cat.warehouse]);
    expect((await state()).status).toBe('closed');
    const out = await t.asAdmin((q) =>
      q<{ loc: string; item: string }>(
        `SELECT location_id::text AS loc, item_id::text AS item FROM stock_movements WHERE company_id = $1 AND movement_type = 'production_output'`,
        [s.co.companyId],
      ),
    );
    expect(out).toEqual([{ loc: s.cat.warehouse, item: chair }]);
  });
});
