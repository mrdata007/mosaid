// W2-E Fabrication (0680-0682): returns of a lot-tracked material go back into the run's lot (or wait
// for the office to pick it), the office enters a line on the run, a run has a store, an open run can
// be cancelled, and a run whose finished item tracks lots closes with a lot number made on the spot.
//
// Hand-computed numbers (basis ttc). VARNISH tracks lots, piece:
//   B1 expiry today + 75 d: receipt 5 for 50000; B2 expiry today + 225 d: receipt 10 for 100000.
//   CMUP 150000 / 15 = 10000 a piece.
//   Scenario 1: used 3 (FEFO: B1 -3 / -30000) -> 12 for 120000; returned 1, no lot -> B1 +1 / +10000
//               (CMUP 120000 / 12 = 10000). Levels B1 3, B2 10; item 13 for 130000.
//   Scenario 2: used 8 (B1 -5, B2 -3) -> two lots out -> returned 1 waits (batch_required); the
//               office names B2 -> B2 +1 / +10000 (70000 / 7 = 10000).
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedCatalog, seedChair, seedCompany, seedProduction, type Role, type SeededCatalog, type SeededCompany, type SeededProduction } from '../src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';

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
  const co = await seedCompany(t, `Atelier W2E ${n}`);
  const cat = await seedCatalog(t, co.companyId);
  const prod = await seedProduction(t, co.companyId);
  return { co, cat, prod, as: (role) => ({ userId: co.userIds[role], companyId: co.companyId, deviceId: co.deviceId }) };
}

interface Varnish {
  item: string;
  b1: string;
  b2: string;
}

async function seedVarnish(s: Co): Promise<Varnish> {
  const ids = await t.asAdmin(async (q) => {
    const item = (
      await q<{ id: string }>(
        `INSERT INTO items (company_id, code, name, photo_path, base_unit_id, tracks_batches)
         VALUES ($1, 'VARNISH', 'Vernis', 'test/varnish.jpg', $2, true) RETURNING id::text AS id`,
        [s.co.companyId, s.cat.piece],
      )
    )[0]!.id;
    const batch = async (num: string, daysAhead: number): Promise<string> =>
      (
        await q<{ id: string }>(
          `INSERT INTO batches (company_id, item_id, batch_number, expiry_date)
           VALUES ($1, $2, $3, app.today() + $4::int) RETURNING id::text AS id`,
          [s.co.companyId, item, num, daysAhead],
        )
      )[0]!.id;
    return { item, b1: await batch('B1', 75), b2: await batch('B2', 225) };
  });
  for (const [batch, qty, value] of [
    [ids.b1, '5', 50000],
    [ids.b2, '10', 100000],
  ] as const) {
    await t.asUser(s.as('owner'), (q) =>
      q(`SELECT app.post_stock_movement_once(NULL, $1, $2, $3, 'receipt', $4::numeric, $5::bigint, 'test', NULL)`, [ids.item, s.cat.warehouse, batch, qty, value]),
    );
  }
  return ids;
}

async function receiveWood(s: Co, location: string, qty: string, value: number): Promise<void> {
  await t.asUser(s.as('owner'), (q) =>
    q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', $3::numeric, $4::bigint, 'test', NULL)`, [s.cat.wood, location, qty, value]),
  );
}

async function newRun(s: Co, location: string | null = null): Promise<string> {
  return (
    await t.asUser(s.as('office'), (q) =>
      q<{ id: string }>('SELECT app.create_production_run_once($1, $2, 1, NULL, $3)::text AS id', [crypto.randomUUID(), s.prod.product, location]),
    )
  )[0]!.id;
}

async function propose(s: Co, run: string, item: string, qty: string, direction: 'used' | 'returned' = 'used', location: string | null = null): Promise<string> {
  return (
    await t.asUser(s.as('worker'), (q) =>
      q<{ id: string }>(
        `SELECT app.propose_material_usage($1, $2, $3, $4, $5::numeric, $6::app.usage_direction, 'tap_count', $7, NULL, NULL, $8)::text AS id`,
        [crypto.randomUUID(), run, item, s.cat.piece, qty, direction, s.prod.e1, location],
      ),
    )
  )[0]!.id;
}

/** keep = the lot already on the line when none is named (usages.confirm without batchId); false = automatic. */
async function confirmLot(c: UserCtx, usage: string, batch: string | null = null, keep = true): Promise<string> {
  return (await t.asUser(c, (q) => q<{ s: string }>('SELECT app.confirm_material_usage_lot($1, NULL, $2, $3)::text AS s', [usage, batch, keep])))[0]!.s;
}

async function confirmOld(c: UserCtx, usage: string): Promise<string> {
  return (await t.asUser(c, (q) => q<{ s: string }>('SELECT app.confirm_material_usage($1)::text AS s', [usage])))[0]!.s;
}

async function moves(usage: string): Promise<[string, string | null, string, number][]> {
  const rows = await t.asAdmin((q) =>
    q<{ type: string; batch: string | null; qty: string; value: string }>(
      `SELECT movement_type::text AS type, batch_id::text AS batch, qty_base::text AS qty, value_centimes::text AS value
         FROM stock_movements WHERE source_type = 'material_usage' AND source_id = $1 AND reverses_id IS NULL ORDER BY seq`,
      [usage],
    ),
  );
  return rows.map((r) => [r.type, r.batch, r.qty, Number(r.value)]);
}

async function usageRow(usage: string): Promise<{ status: string; reason: string | null; batch: string | null; location: string }> {
  return (
    await t.asAdmin((q) =>
      q<{ status: string; reason: string | null; batch: string | null; location: string }>(
        `SELECT status::text, check_reason AS reason, batch_id::text AS batch, location_id::text AS location FROM material_usages WHERE id = $1`,
        [usage],
      ),
    )
  )[0]!;
}

async function level(item: string, location: string, batch: string | null): Promise<string> {
  const rows = await t.asAdmin((q) =>
    q<{ qty: string }>('SELECT qty_base::text AS qty FROM stock_levels WHERE item_id = $1 AND location_id = $2 AND batch_id IS NOT DISTINCT FROM $3::uuid', [item, location, batch]),
  );
  return rows[0]?.qty ?? 'none';
}

async function itemCost(item: string): Promise<[string, number]> {
  const r = (await t.asAdmin((q) => q<{ qty: string; value: string }>('SELECT total_qty_base::text AS qty, total_value_centimes::text AS value FROM item_costs WHERE item_id = $1', [item])))[0]!;
  return [r.qty, Number(r.value)];
}

describe('FAB-01: a return of a lot-tracked material', () => {
  it('goes back into the one lot the run took it from, valued at the CMUP to the centime', async () => {
    const s = await fresh();
    const v = await seedVarnish(s);
    const run = await newRun(s);
    const used = await propose(s, run, v.item, '3');
    expect(await confirmOld(s.as('office'), used)).toBe('confirmed');
    expect(await moves(used)).toEqual([['issue_production', v.b1, '-3.000', -30000]]);

    const back = await propose(s, run, v.item, '1', 'returned');
    // the old 2-argument function (usages.confirm without a lot) takes the same road
    expect(await confirmOld(s.as('office'), back)).toBe('confirmed');
    expect(await moves(back)).toEqual([['return_production', v.b1, '1.000', 10000]]);
    expect((await usageRow(back)).batch).toBe(v.b1);
    expect(await level(v.item, s.cat.warehouse, v.b1)).toBe('3.000');
    expect(await level(v.item, s.cat.warehouse, v.b2)).toBe('10.000');
    expect(await itemCost(v.item)).toEqual(['13.000', 130000]);
  });

  it('two lots out -> waits for the lot (batch_required, nothing posted); the office names B2 -> into B2', async () => {
    const s = await fresh();
    const v = await seedVarnish(s);
    const run = await newRun(s);
    const used = await propose(s, run, v.item, '8');
    expect(await confirmLot(s.as('office'), used)).toBe('confirmed');
    const back = await propose(s, run, v.item, '1', 'returned');
    expect(await confirmLot(s.as('office'), back)).toBe('needs_check');
    expect(await usageRow(back)).toMatchObject({ status: 'needs_check', reason: 'batch_required', batch: null });
    expect(await moves(back)).toEqual([]);

    expect(await confirmLot(s.as('office'), back, v.b2)).toBe('confirmed');
    expect(await moves(back)).toEqual([['return_production', v.b2, '1.000', 10000]]);
    expect(await usageRow(back)).toMatchObject({ status: 'confirmed', reason: null, batch: v.b2 });
    expect(await level(v.item, s.cat.warehouse, v.b2)).toBe('8.000');
  });

  it('nothing taken by the run, or more returned than taken -> batch_required', async () => {
    const s = await fresh();
    const v = await seedVarnish(s);
    const run = await newRun(s);
    const early = await propose(s, run, v.item, '1', 'returned');
    expect(await confirmLot(s.as('office'), early)).toBe('needs_check');
    expect((await usageRow(early)).reason).toBe('batch_required');

    const used = await propose(s, run, v.item, '2');
    expect(await confirmLot(s.as('office'), used)).toBe('confirmed');
    const tooMuch = await propose(s, run, v.item, '3', 'returned');
    expect(await confirmLot(s.as('office'), tooMuch)).toBe('needs_check');
    expect((await usageRow(tooMuch)).reason).toBe('batch_required');
  });

  it('a lot of another item -> not_found; a lot for an item without lots -> invalid_event; a worker -> forbidden_role', async () => {
    const s = await fresh();
    const v = await seedVarnish(s);
    const other = await t.asAdmin(
      async (q) =>
        (
          await q<{ id: string }>(
            `INSERT INTO items (company_id, code, name, photo_path, base_unit_id, tracks_batches) VALUES ($1, 'GLUE', 'Colle', 'test/g.jpg', $2, true) RETURNING id::text AS id`,
            [s.co.companyId, s.cat.piece],
          )
        )[0]!.id,
    );
    const otherLot = await t.asAdmin(
      async (q) => (await q<{ id: string }>(`INSERT INTO batches (company_id, item_id, batch_number) VALUES ($1, $2, 'G1') RETURNING id::text AS id`, [s.co.companyId, other]))[0]!.id,
    );
    const run = await newRun(s);
    const back = await propose(s, run, v.item, '1', 'returned');
    await expect(confirmLot(s.as('office'), back, otherLot)).rejects.toThrow('not_found');
    await receiveWood(s, s.cat.warehouse, '5', 5000);
    const wood = await propose(s, run, s.cat.wood, '1');
    await expect(confirmLot(s.as('office'), wood, v.b1)).rejects.toThrow('invalid_event');
    await expect(confirmLot(s.as('worker'), back, v.b1)).rejects.toThrow('forbidden_role');
    expect((await usageRow(back)).status).toBe('proposed');
  });

  it('run_usage_lots: current lots first (still out on the run, or in stock), then the empty ones', async () => {
    const s = await fresh();
    const v = await seedVarnish(s);
    // B0: the earliest expiry but no stock and never taken -> after the current lots
    const b0 = await t.asAdmin(
      async (q) =>
        (await q<{ id: string }>(`INSERT INTO batches (company_id, item_id, batch_number, expiry_date) VALUES ($1, $2, 'B0', app.today() + 10) RETURNING id::text AS id`, [s.co.companyId, v.item]))[0]!.id,
    );
    const run = await newRun(s);
    const lots = () =>
      t.asUser(s.as('office'), (q) => q<{ b: string; o: string; s: string }>('SELECT batch_id::text AS b, out_qty::text AS o, stock_qty::text AS s FROM app.run_usage_lots($1, $2)', [run, v.item]));
    expect(await lots()).toEqual([
      { b: v.b1, o: '0.000', s: '5.000' },
      { b: v.b2, o: '0.000', s: '10.000' },
      { b: b0, o: '0.000', s: '0.000' },
    ]);
    const used = await propose(s, run, v.item, '8');
    await confirmLot(s.as('office'), used);
    // B1 is empty now but still out on the run: it stays a current lot
    expect(await lots()).toEqual([
      { b: v.b1, o: '5.000', s: '0.000' },
      { b: v.b2, o: '3.000', s: '7.000' },
      { b: b0, o: '0.000', s: '0.000' },
    ]);
    await expect(t.asUser(s.as('worker'), (q) => q('SELECT * FROM app.run_usage_lots($1, $2)', [run, v.item]))).rejects.toThrow('forbidden_role');
  });
});

describe('PR #65 review: the stored lot and "Automatique"', () => {
  it('8 with B1 (5) stored on the line: kept -> short (needs_check, B1 kept); Automatique -> FEFO B1 5 + B2 3, lot cleared', async () => {
    const s = await fresh();
    const v = await seedVarnish(s);
    const run = await newRun(s);
    const u = await propose(s, run, v.item, '8');
    await t.asAdmin((q) => q('UPDATE material_usages SET batch_id = $1 WHERE id = $2', [v.b1, u]));
    expect(await confirmLot(s.as('office'), u)).toBe('needs_check');
    expect(await usageRow(u)).toMatchObject({ status: 'needs_check', reason: 'insufficient_stock', batch: v.b1 });
    expect(await confirmLot(s.as('office'), u, null, false)).toBe('confirmed');
    expect(await moves(u)).toEqual([
      ['issue_production', v.b1, '-5.000', -50000],
      ['issue_production', v.b2, '-3.000', -30000],
    ]);
    expect(await usageRow(u)).toMatchObject({ status: 'confirmed', batch: null });
    expect(await itemCost(v.item)).toEqual(['7.000', 70000]);
  });

  it('Automatique on a line that then waits keeps the cleared lot (the next confirm without a lot stays automatic)', async () => {
    const s = await fresh();
    const v = await seedVarnish(s);
    const run = await newRun(s);
    const u = await propose(s, run, v.item, '20');
    await t.asAdmin((q) => q('UPDATE material_usages SET batch_id = $1 WHERE id = $2', [v.b2, u]));
    expect(await confirmLot(s.as('office'), u, null, false)).toBe('needs_check');
    expect(await usageRow(u)).toMatchObject({ reason: 'insufficient_stock', batch: null });
  });
});

describe('FAB-07.1: the run has a store', () => {
  it('a run made for the van store: shop lines sent there, the office entry defaults to it', async () => {
    const s = await fresh();
    await receiveWood(s, s.cat.vehicle, '10', 10000);
    const run = await newRun(s, s.cat.vehicle);
    const loc = (await t.asAdmin((q) => q<{ l: string }>('SELECT location_id::text AS l FROM production_runs WHERE id = $1', [run])))[0]!.l;
    expect(loc).toBe(s.cat.vehicle);
    const line = await propose(s, run, s.cat.wood, '2', 'used', s.cat.vehicle);
    expect(await confirmLot(s.as('office'), line)).toBe('confirmed');
    expect(await level(s.cat.wood, s.cat.vehicle, null)).toBe('8.000');
  });

  it('the damaged store, a chantier site store, or a store of another company -> invalid_movement; NULL -> as before', async () => {
    const s = await fresh();
    const b = await fresh();
    await expect(newRun(s, s.cat.damaged)).rejects.toThrow('invalid_movement');
    const prj = (await t.asUser(s.as('office'), (q) => q<{ id: string }>(`SELECT app.create_project('Villa', 'test/v.jpg')::text AS id`)))[0]!.id;
    const site = (
      await t.asAdmin((q) =>
        q<{ id: string }>(`INSERT INTO locations (company_id, kind, name, project_id, site_mode) VALUES ($1, 'site', 'Chantier Villa', $2, 'suivi') RETURNING id::text AS id`, [s.co.companyId, prj]),
      )
    )[0]!.id;
    await expect(newRun(s, site)).rejects.toThrow('invalid_movement');
    await expect(newRun(s, b.cat.warehouse)).rejects.toThrow('invalid_movement');
    const run = await newRun(s, null);
    const loc = (await t.asAdmin((q) => q<{ l: string | null }>('SELECT location_id::text AS l FROM production_runs WHERE id = $1', [run])))[0]!.l;
    expect(loc).toBeNull();
  });

  it('replay: the same event and store -> the same run; another store -> invalid_event', async () => {
    const s = await fresh();
    const ev = crypto.randomUUID();
    const call = (loc: string) =>
      t.asUser(s.as('office'), (q) => q<{ id: string }>('SELECT app.create_production_run_once($1, $2, 1, NULL, $3)::text AS id', [ev, s.prod.product, loc]));
    const a = (await call(s.cat.vehicle))[0]!.id;
    expect((await call(s.cat.vehicle))[0]!.id).toBe(a);
    await expect(call(s.cat.warehouse)).rejects.toThrow('invalid_event');
  });
});

describe('FAB-07.2: the office enters a line on the run', () => {
  const add = (s: Co, c: UserCtx, ev: string, run: string, item: string, qty: string, direction = 'used', location: string | null = null, batch: string | null = null) =>
    t.asUser(c, (q) =>
      q<{ id: string; status: string }>(
        `SELECT usage_id::text AS id, usage_status::text AS status FROM app.add_material_usage($1, $2, $3, $4, $5::numeric, $6::app.usage_direction, $7, $8, $9)`,
        [ev, run, item, s.cat.piece, qty, direction, s.prod.e1, location, batch],
      ),
    );

  it('confirmed at once in the run store; the same event again -> the same line, no second movement', async () => {
    const s = await fresh();
    await receiveWood(s, s.cat.vehicle, '10', 10000);
    const run = await newRun(s, s.cat.vehicle);
    const ev = crypto.randomUUID();
    const [a] = await add(s, s.as('office'), ev, run, s.cat.wood, '4');
    expect(a!.status).toBe('confirmed');
    expect((await usageRow(a!.id)).location).toBe(s.cat.vehicle);
    const [again] = await add(s, s.as('office'), ev, run, s.cat.wood, '4');
    expect(again).toEqual(a);
    expect(await moves(a!.id)).toEqual([['issue_production', null, '-4.000', -4000]]);
    expect(await level(s.cat.wood, s.cat.vehicle, null)).toBe('6.000');
  });

  it('short stock -> needs_check (the line waits); a lot named -> used as given', async () => {
    const s = await fresh();
    const v = await seedVarnish(s);
    const run = await newRun(s);
    const [short] = await add(s, s.as('office'), crypto.randomUUID(), run, s.cat.wood, '1');
    expect(short!.status).toBe('needs_check');
    expect((await usageRow(short!.id)).reason).toBe('insufficient_stock');
    const [lot] = await add(s, s.as('office'), crypto.randomUUID(), run, v.item, '2', 'used', null, v.b2);
    expect(lot!.status).toBe('confirmed');
    expect(await moves(lot!.id)).toEqual([['issue_production', v.b2, '-2.000', -20000]]);
  });

  it('replay: the same event with other content -> invalid_event (nothing written); an id held by a shop line -> invalid_event, no raw unique violation', async () => {
    const s = await fresh();
    await receiveWood(s, s.cat.warehouse, '10', 10000);
    const run = await newRun(s);
    const ev = crypto.randomUUID();
    const [a] = await add(s, s.as('office'), ev, run, s.cat.wood, '2');
    await expect(add(s, s.as('office'), ev, run, s.cat.wood, '3')).rejects.toThrow('invalid_event');
    await expect(add(s, s.as('office'), ev, run, s.cat.wood, '2', 'returned')).rejects.toThrow('invalid_event');
    expect((await add(s, s.as('office'), ev, run, s.cat.wood, '2'))[0]).toEqual(a);
    expect(await level(s.cat.wood, s.cat.warehouse, null)).toBe('8.000');
    const shopEv = crypto.randomUUID();
    await t.asUser(s.as('worker'), (q) =>
      q(`SELECT app.propose_material_usage($1, $2, $3, $4, 1, 'used', 'tap_count', $5)`, [shopEv, run, s.cat.wood, s.cat.piece, s.prod.e1]),
    );
    await expect(add(s, s.as('office'), shopEv, run, s.cat.wood, '5')).rejects.toThrow('invalid_event');
  });

  it('1617 (#155): an archived employee -> not_found, a damaged or site store -> invalid_movement; a line already recorded still replays', async () => {
    const s = await fresh();
    await receiveWood(s, s.cat.warehouse, '10', 10000);
    const run = await newRun(s);
    const { damaged, site } = await t.asAdmin(async (q) => {
      const store = async (kind: string, project: string | null) =>
        (await q<{ id: string }>(`INSERT INTO locations (company_id, name, kind, project_id, site_mode) VALUES ($1, $2::text, $2::text::app.location_kind, $3::uuid, CASE WHEN $3::uuid IS NOT NULL THEN 'suivi' END) RETURNING id::text AS id`, [s.co.companyId, kind, project]))[0]!.id;
      const known = await q<{ id: string; kind: string }>(`SELECT id::text, kind::text FROM locations WHERE company_id = $1 AND kind = 'damaged'`, [s.co.companyId]);
      const project = (await q<{ id: string }>(`INSERT INTO projects (company_id, number, year, name, photo_path, created_by) VALUES ($1, 9001, 2026, 'Chantier test', 'test/p.jpg', $2) RETURNING id::text AS id`, [s.co.companyId, s.co.userIds.owner]))[0]!.id;
      return { damaged: known[0]?.id ?? (await store('damaged', null)), site: await store('site', project) };
    });
    for (const place of [damaged, site]) {
      await expect(add(s, s.as('office'), crypto.randomUUID(), run, s.cat.wood, '1', 'used', place)).rejects.toThrow('invalid_movement');
    }
    const ev = crypto.randomUUID();
    const [line] = await add(s, s.as('office'), ev, run, s.cat.wood, '2');
    expect(line!.status).toBe('confirmed');
    await t.asAdmin((q) => q('UPDATE employees SET active = false WHERE id = $1', [s.prod.e1]));
    for (const direction of ['used', 'returned']) {
      await expect(add(s, s.as('office'), crypto.randomUUID(), run, s.cat.wood, '1', direction)).rejects.toThrow('not_found');
    }
    expect((await add(s, s.as('office'), ev, run, s.cat.wood, '2'))[0]).toEqual(line);
    expect(await level(s.cat.wood, s.cat.warehouse, null)).toBe('8.000');
    expect(await t.asAdmin((q) => q('SELECT id FROM material_usages WHERE run_id = $1', [run]))).toHaveLength(1);
  });

  it('a closed run -> run_closed; 0 -> invalid_quantity; a worker -> forbidden_role', async () => {
    const s = await fresh();
    const run = await newRun(s);
    await expect(add(s, s.as('office'), crypto.randomUUID(), run, s.cat.wood, '0')).rejects.toThrow('invalid_quantity');
    await expect(add(s, s.as('worker'), crypto.randomUUID(), run, s.cat.wood, '1')).rejects.toThrow('forbidden_role');
    await t.asUser(s.as('office'), (q) => q('SELECT app.cancel_production_run($1, $2)', [run, 'erreur']));
    await expect(add(s, s.as('office'), crypto.randomUUID(), run, s.cat.wood, '1')).rejects.toThrow('run_closed');
  });
});

describe('split planned work and remove untouched orders', () => {
  it('replays the split migration without duplicating its constraints or child index', async () => {
    await t.db.exec(readFileSync(new URL('../migrations/1516_split_run.sql', import.meta.url), 'utf8'));
    expect(await t.asAdmin(q => q(`SELECT conname, convalidated FROM pg_constraint
      WHERE conrelid = 'public.production_runs'::regclass AND conname IN ('production_runs_split_fk', 'production_runs_split_reason')
      ORDER BY conname`))).toEqual([
      { conname: 'production_runs_split_fk', convalidated: true },
      { conname: 'production_runs_split_reason', convalidated: true },
    ]);
    expect(await t.asAdmin(q => q(`SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'production_runs'
      AND indexname = 'production_runs_split_children'`))).toHaveLength(1);
  });

  const split = (ctx: UserCtx, run: string, qty = '0.125', reason = ' deuxième série ', event: string | null = crypto.randomUUID(), expected = '1') =>
    t.asUser(ctx, (q) => q<{ id: string }>('SELECT app.split_production_run_once($1, $2, $3, $4, $5) AS id', [event, run, expected, qty, reason]));
  const remove = (ctx: UserCtx, run: string, expected = '1') =>
    t.asUser(ctx, (q) => q("SELECT app.cancel_production_run($1, 'doublon', $2)", [run, expected]));

  it('keeps product, project, store, history and total, with exactly one child on replay and no stock movement', async () => {
    const s = await fresh();
    const ctx = s.as('office');
    const project = (await t.asUser(ctx, (q) => q<{ id: string }>("SELECT app.create_project('Série', 'test/s.jpg') AS id")))[0]!.id;
    const run = (await t.asUser(ctx, (q) => q<{ id: string }>('SELECT app.create_production_run_once(NULL, $1, 1, $2, $3) AS id', [s.prod.product, project, s.cat.warehouse])))[0]!.id;
    const event = crypto.randomUUID();
    const first = await split(ctx, run, '0.125', ' deuxième série ', event);
    expect(await split(ctx, run, '0.125', 'deuxième série', event)).toEqual(first);
    await expect(split(ctx, run, '0.2', 'deuxième série', event)).rejects.toThrow('invalid_event');
    await expect(split(ctx, run)).rejects.toThrow('invalid_transition');
    await expect(remove(ctx, run)).rejects.toThrow('invalid_transition');
    const common = { product_id: s.prod.product, project_id: project, location_id: s.cat.warehouse, status: 'open' };
    expect(await t.asUser(ctx, (q) => q('SELECT id, product_id, project_id, location_id, status, quantity::text, split_from_id, split_reason FROM production_runs WHERE project_id = $1 AND company_id = $2 ORDER BY number', [project, s.co.companyId]))).toEqual([
      { ...common, id: run, quantity: '0.875', split_from_id: null, split_reason: null },
      { ...common, id: first[0]!.id, quantity: '0.125', split_from_id: run, split_reason: 'deuxième série' },
    ]);
    await remove(ctx, first[0]!.id, '0.125');
    expect(await t.asUser(ctx, (q) => q('SELECT status, cancel_reason FROM production_runs WHERE id = $1 AND company_id = $2', [first[0]!.id, s.co.companyId]))).toEqual([{ status: 'cancelled', cancel_reason: 'doublon' }]);
    expect(await t.asAdmin((q) => q('SELECT id FROM stock_movements WHERE company_id = $1', [s.co.companyId]))).toEqual([]);
  });

  it('rejects ambiguous quantities, missing reason or event, foreign orders and shop staff', async () => {
    const s = await fresh();
    const ctx = s.as('office');
    const run = await newRun(s);
    for (const qty of ['0', '-1', '0.0001', '0.4999', '1', '2']) await expect(split(ctx, run, qty)).rejects.toThrow('invalid_event');
    for (const why of [' ', 'x'.repeat(501)]) await expect(split(ctx, run, '0.1', why)).rejects.toThrow('invalid_event');
    await expect(split(ctx, run, '0.1', 'test', null)).rejects.toThrow('invalid_event');
    for (const action of [split, remove]) {
      await expect(action(s.as('worker'), run)).rejects.toThrow('forbidden_role');
      await expect(action((await fresh()).as('office'), run)).rejects.toThrow('not_found');
    }
    await remove(ctx, run);
    await expect(split(ctx, run)).rejects.toThrow('invalid_transition');
  });

  it('never splits or removes closed, flagged, tapped or consumed orders, including pending material', async () => {
    const s = await fresh();
    const ctx = s.as('office');
    const run = await newRun(s);
    const flagged = await newRun(s);
    const started = await newRun(s);
    const closed = await newRun(s);
    await t.asUser(ctx, (q) => q('SELECT app.close_production_run($1)', [closed]));
    await t.asUser(ctx, (q) => q("SELECT app.set_run_abnormal($1, true, 'anomalie')", [flagged]));
    await t.asUser(s.as('worker'), (q) => q("SELECT app.record_step_event($1, $2, $3, $4, 'start', now())", [crypto.randomUUID(), started, s.prod.s1, s.prod.e1]));
    await receiveWood(s, s.cat.warehouse, '2', 200);
    const usage = await propose(s, run, s.cat.wood, '1');
    for (const id of [flagged, closed, started, run]) {
      await expect(split(ctx, id)).rejects.toThrow('invalid_transition');
      await expect(remove(ctx, id)).rejects.toThrow('invalid_transition');
    }
    await confirmLot(ctx, usage);
    await expect(split(ctx, run)).rejects.toThrow('invalid_transition');
    await expect(remove(ctx, run)).rejects.toThrow('invalid_transition');
    expect(await level(s.cat.wood, s.cat.warehouse, null)).toBe('1.000');
  });
});

describe('FAB-07.3: cancel an open run', () => {
  const cancel = (c: UserCtx, run: string, reason: string | null) => t.asUser(c, (q) => q('SELECT app.cancel_production_run($1, $2)', [run, reason]));
  const runRow = async (run: string) =>
    (
      await t.asAdmin((q) =>
        q<{ status: string; reason: string | null; at: string | null }>('SELECT status::text, cancel_reason AS reason, cancelled_at::text AS at FROM production_runs WHERE id = $1', [run]),
      )
    )[0]!;

  it('refused with a confirmed line (run_has_usage); after the reversal it cancels and the waiting lines are rejected', async () => {
    const s = await fresh();
    await receiveWood(s, s.cat.warehouse, '10', 10000);
    const run = await newRun(s);
    const used = await propose(s, run, s.cat.wood, '2');
    await confirmLot(s.as('office'), used);
    const waiting = await propose(s, run, s.cat.wood, '1');
    await expect(cancel(s.as('office'), run, 'créé par erreur')).rejects.toThrow('run_has_usage');
    await t.asUser(s.as('office'), (q) => q('SELECT app.reverse_material_usage($1, $2)', [used, 'erreur']));
    await cancel(s.as('office'), run, '  créé par erreur  ');
    expect(await runRow(run)).toMatchObject({ status: 'cancelled', reason: 'créé par erreur' });
    expect((await runRow(run)).at).not.toBeNull();
    expect((await usageRow(waiting)).status).toBe('rejected');
    expect(await level(s.cat.wood, s.cat.warehouse, null)).toBe('10.000');
    await expect(cancel(s.as('office'), run, 'encore')).rejects.toThrow('invalid_transition');
  });

  it('the time worked stays in the project labour (60 min x 60 DH = 6000); a step event still waiting is rejected', async () => {
    const s = await fresh();
    const prj = (await t.asUser(s.as('office'), (q) => q<{ id: string }>(`SELECT app.create_project('Cuisine', 'test/c.jpg')::text AS id`)))[0]!.id;
    const run = (
      await t.asUser(s.as('office'), (q) => q<{ id: string }>('SELECT app.create_production_run_once($1, $2, 1, $3, NULL)::text AS id', [crypto.randomUUID(), s.prod.product, prj]))
    )[0]!.id;
    const tap = (step: string, kind: 'start' | 'finish', at: number) =>
      t.asUser(s.as('worker'), (q) =>
        q<{ id: string }>(`SELECT app.record_step_event($1, $2, $3, $4, $5::app.step_event_kind, $6::timestamptz)::text AS id`, [
          crypto.randomUUID(),
          run,
          step,
          s.prod.e1,
          kind,
          new Date(at).toISOString(),
        ]),
      );
    const now = Date.now();
    await tap(s.prod.s1, 'start', now - 70 * 60_000);
    await tap(s.prod.s1, 'finish', now - 10 * 60_000);
    // sent 13-14 h late: waits for the office (past_event)
    const late = (await tap(s.prod.s2, 'start', now - 14 * 3_600_000))[0]!.id;
    await tap(s.prod.s2, 'finish', now - 13 * 3_600_000);
    const labour = async () => Number((await t.asUser(s.as('owner'), (q) => q<{ l: string }>('SELECT labour_centimes::text AS l FROM app.project_actuals($1)', [prj])))[0]!.l);
    expect(await labour()).toBe(6000);
    await cancel(s.as('office'), run, 'Commande annulée par le client');
    expect((await runRow(run)).status).toBe('cancelled');
    expect(await labour()).toBe(6000);
    const ev = (await t.asAdmin((q) => q<{ d: string | null; n: boolean }>('SELECT decision AS d, needs_check AS n FROM step_events WHERE id = $1', [late])))[0]!;
    expect(ev).toEqual({ d: 'rejected', n: false });
    const waiting = (await t.asAdmin((q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM step_events WHERE run_id = $1 AND needs_check`, [run])))[0]!.n;
    expect(waiting).toBe(0);
    // an office decision afterwards cannot add the late hour back
    await expect(t.asUser(s.as('office'), (q) => q('SELECT app.decide_step_event($1, true)', [late]))).rejects.toThrow();
    expect(await labour()).toBe(6000);
  });

  it('blank reason -> invalid_event; a worker -> forbidden_role; a closed run -> invalid_transition', async () => {
    const s = await fresh();
    const run = await newRun(s);
    await expect(cancel(s.as('office'), run, '   ')).rejects.toThrow('invalid_event');
    await expect(cancel(s.as('office'), run, null)).rejects.toThrow('invalid_event');
    await expect(cancel(s.as('worker'), run, 'x')).rejects.toThrow('forbidden_role');
    expect((await runRow(run)).status).toBe('open');
    await t.asUser(s.as('office'), (q) => q('SELECT app.close_production_run($1)', [run]));
    await expect(cancel(s.as('office'), run, 'x')).rejects.toThrow('invalid_transition');
  });
});

describe('FAB-02: close a run whose finished item tracks lots', () => {
  // G11 (0931): `declared` = a typed total cost, for a run with nothing recorded against it (else run_no_cost)
  const close = (c: UserCtx, run: string, qty: string | null, location: string | null, batch: string | null, num: string | null, expiry: string | null, declared?: number) =>
    declared === undefined
      ? t.asUser(c, (q) => q('SELECT app.close_production_run_lot($1, $2::numeric, $3, $4, $5, $6::date)', [run, qty, location, batch, num, expiry]))
      : t.asUser(c, (q) => q('SELECT app.close_production_run_lot($1, $2::numeric, $3, $4, $5, $6::date, $7::bigint)', [run, qty, location, batch, num, expiry, declared]));

  async function lotChair(s: Co): Promise<string> {
    const chair = await seedChair(t, s.co.companyId, s.cat, s.prod.product);
    await t.asAdmin((q) => q('UPDATE items SET tracks_batches = true WHERE id = $1', [chair]));
    return chair;
  }

  it('a new lot number with its expiry: the lot is made and the output goes into it at materials + labour', async () => {
    const s = await fresh();
    const chair = await lotChair(s);
    await receiveWood(s, s.cat.warehouse, '10', 12345);
    const run = await newRun(s, s.cat.vehicle);
    const used = await propose(s, run, s.cat.wood, '3');
    await confirmLot(s.as('office'), used);
    // 3 of 10 for 12345: outbound value as the database computes it (no labour: no step taps)
    const mat = -(await moves(used))[0]![3];
    await close(s.as('office'), run, '2', null, null, ' LOT-2026-01 ', '2027-06-30');
    const out = (
      await t.asAdmin((q) =>
        q<{ b: string; n: string; e: string; qty: string; value: string; loc: string }>(
          `SELECT b.id::text AS b, b.batch_number AS n, b.expiry_date::text AS e, m.qty_base::text AS qty, m.value_centimes::text AS value, m.location_id::text AS loc
             FROM production_runs r JOIN stock_movements m ON m.id = r.output_movement_id JOIN batches b ON b.id = m.batch_id WHERE r.id = $1`,
          [run],
        ),
      )
    )[0]!;
    expect(out).toMatchObject({ n: 'LOT-2026-01', e: '2027-06-30', qty: '2.000', loc: s.cat.vehicle });
    expect(Number(out.value)).toBe(mat);
    expect(await level(chair, s.cat.vehicle, out.b)).toBe('2.000');
  });

  it('an existing lot: same or no expiry -> reused; another expiry -> batch_expiry_conflict, run still open, nothing made', async () => {
    const s = await fresh();
    const chair = await lotChair(s);
    const lot = await t.asAdmin(
      async (q) =>
        (await q<{ id: string }>(`INSERT INTO batches (company_id, item_id, batch_number, expiry_date) VALUES ($1, $2, 'L7', '2027-01-31') RETURNING id::text AS id`, [s.co.companyId, chair]))[0]!
          .id,
    );
    const r1 = await newRun(s);
    await expect(close(s.as('office'), r1, '1', null, null, 'L7', '2027-02-01')).rejects.toThrow('batch_expiry_conflict');
    expect((await t.asAdmin((q) => q<{ s: string }>('SELECT status::text AS s FROM production_runs WHERE id = $1', [r1])))[0]!.s).toBe('open');
    await close(s.as('office'), r1, '1', null, null, 'L7', null, 1000);
    expect(await level(chair, s.cat.warehouse, lot)).toBe('1.000');
    const count = (await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM batches WHERE item_id = $1', [chair])))[0]!.n;
    expect(count).toBe(1);
  });

  it('no lot for a lot item -> batch_required (no new lot); a number for an item without lots, or with a lot id -> invalid_event', async () => {
    const s = await fresh();
    const chair = await lotChair(s);
    const run = await newRun(s);
    await expect(close(s.as('office'), run, '1', null, null, null, null)).rejects.toThrow('batch_required');
    await expect(close(s.as('office'), run, '1', null, null, null, '2027-01-01')).rejects.toThrow('invalid_event');
    const lot = await t.asAdmin(async (q) => (await q<{ id: string }>(`INSERT INTO batches (company_id, item_id, batch_number) VALUES ($1, $2, 'X1') RETURNING id::text AS id`, [s.co.companyId, chair]))[0]!.id);
    await expect(close(s.as('office'), run, '1', null, lot, 'X2', null)).rejects.toThrow('invalid_event');
    await t.asAdmin((q) => q('UPDATE items SET tracks_batches = false WHERE id = $1', [chair]));
    await expect(close(s.as('office'), run, '1', null, null, 'X3', null)).rejects.toThrow('invalid_event');
    await expect(close(s.as('worker'), run, '1', null, null, null, null)).rejects.toThrow('forbidden_role');
  });
});
