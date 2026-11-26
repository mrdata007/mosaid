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
      q(`SELECT app.post_stock_movement($1, $2, $3, 'receipt', $4::numeric, $5::bigint, 'test', NULL)`, [ids.item, s.cat.warehouse, batch, qty, value]),
    );
  }
  return ids;
}

async function receiveWood(s: Co, location: string, qty: string, value: number): Promise<void> {
  await t.asUser(s.as('owner'), (q) =>
    q(`SELECT app.post_stock_movement($1, $2, NULL, 'receipt', $3::numeric, $4::bigint, 'test', NULL)`, [s.cat.wood, location, qty, value]),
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

async function confirmLot(c: UserCtx, usage: string, batch: string | null = null): Promise<string> {
  return (await t.asUser(c, (q) => q<{ s: string }>('SELECT app.confirm_material_usage_lot($1, NULL, $2)::text AS s', [usage, batch])))[0]!.s;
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

  it('run_usage_lots: the lots this run still has out first, then FEFO', async () => {
    const s = await fresh();
    const v = await seedVarnish(s);
    const run = await newRun(s);
    const before = await t.asUser(s.as('office'), (q) => q<{ b: string; o: string }>('SELECT batch_id::text AS b, out_qty::text AS o FROM app.run_usage_lots($1, $2)', [run, v.item]));
    expect(before).toEqual([
      { b: v.b1, o: '0.000' },
      { b: v.b2, o: '0.000' },
    ]);
    const used = await propose(s, run, v.item, '8');
    await confirmLot(s.as('office'), used);
    const after = await t.asUser(s.as('office'), (q) => q<{ b: string; o: string }>('SELECT batch_id::text AS b, out_qty::text AS o FROM app.run_usage_lots($1, $2)', [run, v.item]));
    expect(after).toEqual([
      { b: v.b1, o: '5.000' },
      { b: v.b2, o: '3.000' },
    ]);
    await expect(t.asUser(s.as('worker'), (q) => q('SELECT * FROM app.run_usage_lots($1, $2)', [run, v.item]))).rejects.toThrow('forbidden_role');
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

  it('the damaged store, or a store of another company -> invalid_movement; NULL -> as before', async () => {
    const s = await fresh();
    const b = await fresh();
    await expect(newRun(s, s.cat.damaged)).rejects.toThrow('invalid_movement');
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

  it('a closed run -> run_closed; 0 -> invalid_quantity; a worker -> forbidden_role', async () => {
    const s = await fresh();
    const run = await newRun(s);
    await expect(add(s, s.as('office'), crypto.randomUUID(), run, s.cat.wood, '0')).rejects.toThrow('invalid_quantity');
    await expect(add(s, s.as('worker'), crypto.randomUUID(), run, s.cat.wood, '1')).rejects.toThrow('forbidden_role');
    await t.asUser(s.as('office'), (q) => q('SELECT app.cancel_production_run($1, $2)', [run, 'erreur']));
    await expect(add(s, s.as('office'), crypto.randomUUID(), run, s.cat.wood, '1')).rejects.toThrow('run_closed');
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
  const close = (c: UserCtx, run: string, qty: string | null, location: string | null, batch: string | null, num: string | null, expiry: string | null) =>
    t.asUser(c, (q) => q('SELECT app.close_production_run_lot($1, $2::numeric, $3, $4, $5, $6::date)', [run, qty, location, batch, num, expiry]));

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
    await close(s.as('office'), r1, '1', null, null, 'L7', null);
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
