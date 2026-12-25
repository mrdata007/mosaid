// Plan 3 Task 4: confirming a usage line of a batch-tracked item without a batch splits it over the
// batches by FEFO (app.suggest_batches), one movement per batch, all with source_id = the usage;
// app.reverse_material_usage undoes a confirmed line (one reversal per movement, line rejected).
// Plus (lead's extra fix, 0022): the public app.post_stock_movement refuses the source types owned
// by the system, so a manual row cannot pose as a document row (and become unreversible).
//
// Hand-computed numbers (basis ttc): VARNISH tracks batches.
//   B1 expiry today + 75 days, receipt 5 for 50000; B2 expiry today + 225 days, receipt 10 for 100000
//   (relative to app.today(), so FEFO never sees them as expired whatever day the suite runs).
//   CMUP 150000 / 15 = 10000.
//   U1 used 8, no batch -> B1 -5 / -50000, B2 -3 / -30000 (left: 7 for 70000). Levels B1 0, B2 7.
//   U2 used 20, no batch -> 7 available < 20 -> needs_check / insufficient_stock, 0 movements.
//   U3 used 2 with batch B2 -> B2 -2 / -20000 (left: 5 for 50000). Level B2 5.
//   reverse U1 -> +5 / +50000 (B1), +3 / +30000 (B2). Levels B1 5, B2 8.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  seedCatalog,
  seedCompany,
  seedProduction,
  type Role,
  type SeededCatalog,
  type SeededCompany,
  type SeededProduction,
} from '../src/seed.js';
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
  const co = await seedCompany(t, `Atelier U${n}`);
  const cat = await seedCatalog(t, co.companyId);
  const prod = await seedProduction(t, co.companyId);
  return { co, cat, prod, as: (role) => ({ userId: co.userIds[role], companyId: co.companyId, deviceId: co.deviceId }) };
}

interface Varnish {
  item: string;
  b1: string;
  b2: string;
}

/** VARNISH (tracks batches): B1 (today + 75 d) 5 for 50000, B2 (today + 225 d) 10 for 100000, in the warehouse. */
async function seedVarnish(s: Co): Promise<Varnish> {
  const ids = await t.asAdmin(async (q) => {
    const item = (
      await q<{ id: string }>(
        `INSERT INTO items (company_id, code, name, photo_path, base_unit_id, tracks_batches)
         VALUES ($1, 'VARNISH', 'Vernis', 'test/varnish.jpg', $2, true) RETURNING id::text AS id`,
        [s.co.companyId, s.cat.piece],
      )
    )[0]!.id;
    // Expiry = app.today() + N days: always in the future, B1 always before B2.
    const batch = async (num: string, daysAhead: number): Promise<string> =>
      (
        await q<{ id: string }>(
          `INSERT INTO batches (company_id, item_id, batch_number, expiry_date)
           VALUES ($1, $2, $3, app.today() + $4::int) RETURNING id::text AS id`,
          [s.co.companyId, item, num, daysAhead],
        )
      )[0]!.id;
    // B2 created first, so FEFO really sorts by expiry, not by creation.
    const b2 = await batch('B2', 225);
    const b1 = await batch('B1', 75);
    return { item, b1, b2 };
  });
  for (const [batch, qty, value] of [
    [ids.b1, '5', 50000],
    [ids.b2, '10', 100000],
  ] as const) {
    await t.asUser(s.as('owner'), (q) =>
      q(`SELECT app.post_stock_movement_once(NULL, $1, $2, $3, 'receipt', $4::numeric, $5::bigint, 'test', NULL)`, [
        ids.item,
        s.cat.warehouse,
        batch,
        qty,
        value,
      ]),
    );
  }
  return ids;
}

async function newRun(s: Co): Promise<string> {
  return (await t.asUser(s.as('office'), (q) => q<{ id: string }>('SELECT app.create_production_run($1, 1)::text AS id', [s.prod.product])))[0]!
    .id;
}

async function propose(s: Co, run: string, item: string, qty: string, direction: 'used' | 'returned' = 'used'): Promise<string> {
  return (
    await t.asUser(s.as('worker'), (q) =>
      q<{ id: string }>(`SELECT app.propose_material_usage($1, $2, $3, $4, $5::numeric, $6::app.usage_direction, 'tap_count', $7)::text AS id`, [
        crypto.randomUUID(),
        run,
        item,
        s.cat.piece,
        qty,
        direction,
        s.prod.e1,
      ]),
    )
  )[0]!.id;
}

async function confirm(c: UserCtx, usage: string): Promise<string> {
  return (await t.asUser(c, (q) => q<{ s: string }>('SELECT app.confirm_material_usage($1)::text AS s', [usage])))[0]!.s;
}

async function reverseUsage(c: UserCtx, usage: string, reason: string | null = 'erreur de saisie'): Promise<unknown> {
  return t.asUser(c, (q) => q('SELECT app.reverse_material_usage($1, $2)', [usage, reason]));
}

interface Move {
  id: string;
  type: string;
  batch: string | null;
  qty: string;
  value: number;
  project: string | null;
  reverses: string | null;
}
async function moves(usage: string): Promise<Move[]> {
  const rows = await t.asAdmin((q) =>
    q<Omit<Move, 'value'> & { value: string }>(
      `SELECT id::text, movement_type::text AS type, batch_id::text AS batch, qty_base::text AS qty, value_centimes::text AS value,
              project_id::text AS project, reverses_id::text AS reverses
         FROM stock_movements WHERE source_type = 'material_usage' AND source_id = $1 ORDER BY seq`,
      [usage],
    ),
  );
  return rows.map((r) => ({ ...r, value: Number(r.value) }));
}

async function level(s: Co, item: string, batch: string): Promise<string> {
  const rows = await t.asAdmin((q) =>
    q<{ qty: string }>('SELECT qty_base::text AS qty FROM stock_levels WHERE item_id = $1 AND location_id = $2 AND batch_id = $3', [
      item,
      s.cat.warehouse,
      batch,
    ]),
  );
  return rows[0]?.qty ?? 'none';
}

async function usageRow(usage: string): Promise<{ status: string; reason: string | null; qty: string | null; move: string | null }> {
  const rows = await t.asAdmin((q) =>
    q<{ status: string; reason: string | null; qty: string | null; move: string | null }>(
      `SELECT status::text, check_reason AS reason, qty_base::text AS qty, stock_movement_id::text AS move FROM material_usages WHERE id = $1`,
      [usage],
    ),
  );
  return rows[0]!;
}

describe('FEFO split on confirm, then reversal (one scenario, in order)', () => {
  let s: Co;
  let v: Varnish;
  let run: string;
  let u1: string;
  let u2: string;
  let u3: string;
  let prj: string;

  beforeAll(async () => {
    s = await fresh();
    v = await seedVarnish(s);
    run = await newRun(s);
  });

  it('usage 8, no batch -> confirmed; 2 movements (B1 -5 / -50000, B2 -3 / -30000); levels B1 0, B2 7', async () => {
    u1 = await propose(s, run, v.item, '8');
    expect(await confirm(s.as('office'), u1)).toBe('confirmed');
    const m = await moves(u1);
    expect(m.map((x) => [x.type, x.batch, x.qty, x.value])).toEqual([
      ['issue_production', v.b1, '-5.000', -50000],
      ['issue_production', v.b2, '-3.000', -30000],
    ]);
    const row = await usageRow(u1);
    expect(row).toEqual({ status: 'confirmed', reason: null, qty: '8.000', move: m[0]!.id });
    expect(await level(s, v.item, v.b1)).toBe('0.000');
    expect(await level(s, v.item, v.b2)).toBe('7.000');
  });

  it('usage 20, no batch -> needs_check / insufficient_stock, 0 movements, levels unchanged', async () => {
    u2 = await propose(s, run, v.item, '20');
    expect(await confirm(s.as('office'), u2)).toBe('needs_check');
    expect(await usageRow(u2)).toEqual({ status: 'needs_check', reason: 'insufficient_stock', qty: null, move: null });
    expect(await moves(u2)).toEqual([]);
    expect(await level(s, v.item, v.b1)).toBe('0.000');
    expect(await level(s, v.item, v.b2)).toBe('7.000');
  });

  it('usage 2 with batch B2 on the draft -> 1 movement (B2, -2, -20000)', async () => {
    u3 = await propose(s, run, v.item, '2');
    // No batch picker on the draft yet (not in this plan): the batch is set on the row directly.
    await t.asAdmin((q) => q('UPDATE material_usages SET batch_id = $1 WHERE id = $2', [v.b2, u3]));
    expect(await confirm(s.as('office'), u3)).toBe('confirmed');
    const m = await moves(u3);
    expect(m.map((x) => [x.type, x.batch, x.qty, x.value])).toEqual([['issue_production', v.b2, '-2.000', -20000]]);
    expect(await level(s, v.item, v.b2)).toBe('5.000');
  });

  it('assign_run_to_project moves both movements of the first usage (2 rows get the project)', async () => {
    prj = (await t.asUser(s.as('office'), (q) => q<{ id: string }>(`SELECT app.create_project('Cuisine', 'test/c.jpg')::text AS id`)))[0]!.id;
    await t.asUser(s.as('owner'), (q) => q('SELECT app.assign_run_to_project($1, $2)', [run, prj]));
    const m = await moves(u1);
    expect(m.length).toBe(2);
    expect(m.map((x) => x.project)).toEqual([prj, prj]);
  });

  it('worker -> forbidden_role; blank reason -> invalid_event; a line not confirmed -> invalid_transition; nothing changes', async () => {
    await expect(reverseUsage(s.as('worker'), u1)).rejects.toThrow('forbidden_role');
    await expect(reverseUsage(s.as('office'), u1, '  ')).rejects.toThrow('invalid_event');
    await expect(reverseUsage(s.as('office'), u1, null)).rejects.toThrow('invalid_event');
    await expect(reverseUsage(s.as('office'), u2)).rejects.toThrow('invalid_transition');
    expect((await moves(u1)).length).toBe(2);
    expect((await usageRow(u1)).status).toBe('confirmed');
  });

  it("B's office on A's usage -> not_found", async () => {
    const b = await fresh();
    await expect(reverseUsage(b.as('office'), u1)).rejects.toThrow('not_found');
    expect((await usageRow(u1)).status).toBe('confirmed');
  });

  it('reverse_material_usage(first usage) -> 2 reversal rows (+5 / +50000, +3 / +30000) on the project; usage rejected; levels B1 5, B2 8', async () => {
    const before = await moves(u1);
    await reverseUsage(s.as('office'), u1);
    const m = await moves(u1);
    expect(m.length).toBe(4);
    expect(m.slice(2).map((x) => [x.type, x.batch, x.qty, x.value, x.project, x.reverses])).toEqual([
      ['reversal', v.b1, '5.000', 50000, prj, before[0]!.id],
      ['reversal', v.b2, '3.000', 30000, prj, before[1]!.id],
    ]);
    expect(await usageRow(u1)).toEqual({ status: 'rejected', reason: null, qty: null, move: null });
    expect(await level(s, v.item, v.b1)).toBe('5.000');
    expect(await level(s, v.item, v.b2)).toBe('8.000');
    // The audit row keeps what the line was before.
    const audit = await t.asAdmin((q) =>
      q<{ old: string; new: string }>(
        `SELECT old_row->>'status' AS old, new_row->>'status' AS new FROM audit_log
          WHERE table_name = 'material_usages' AND row_id = $1 AND action = 'update' ORDER BY at DESC, id DESC LIMIT 1`,
        [u1],
      ),
    );
    expect(audit[0]).toEqual({ old: 'confirmed', new: 'rejected' });
    // Reversing again: the line is no longer confirmed.
    await expect(reverseUsage(s.as('office'), u1)).rejects.toThrow('invalid_transition');
    expect((await moves(u1)).length).toBe(4);
  });

  it('after the run is closed -> run_closed, nothing changes', async () => {
    await t.asUser(s.as('office'), (q) => q('SELECT app.reject_material_usage($1)', [u2]));
    await t.asUser(s.as('office'), (q) => q('SELECT app.close_production_run($1)', [run]));
    await expect(reverseUsage(s.as('office'), u3)).rejects.toThrow('run_closed');
    expect((await usageRow(u3)).status).toBe('confirmed');
    expect((await moves(u3)).length).toBe(1);
    expect(await level(s, v.item, v.b2)).toBe('8.000');
  });
});

describe('FEFO details', () => {
  // W2-E (0681, FAB-01): no longer refused with invalid_movement. FEFO is still for use only; a return goes back into
  // the lot the run took it from, and when the run took none the line waits for the office to pick the lot.
  it('a returned line of a batch-tracked item without a batch, the run having taken none: needs_check / batch_required, nothing posted', async () => {
    const s = await fresh();
    const v = await seedVarnish(s);
    const run = await newRun(s);
    const u = await propose(s, run, v.item, '1', 'returned');
    expect(await confirm(s.as('office'), u)).toBe('needs_check');
    expect((await usageRow(u)).reason).toBe('batch_required');
    expect(await moves(u)).toEqual([]);
  });

  it('a non-batch item still posts one movement (WOOD 10 / 120000, used 4 -> -4 / -48000)', async () => {
    const s = await fresh();
    await t.asUser(s.as('owner'), (q) =>
      q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 10, 120000, 'test', NULL)`, [s.cat.wood, s.cat.warehouse]),
    );
    const run = await newRun(s);
    const u = await propose(s, run, s.cat.wood, '4');
    expect(await confirm(s.as('office'), u)).toBe('confirmed');
    expect((await moves(u)).map((x) => [x.batch, x.qty, x.value])).toEqual([[null, '-4.000', -48000]]);
  });
});

describe('public post_stock_movement: system source types refused (extra fix)', () => {
  const SYSTEM = [
    'material_usage',
    'production_run',
    'stock_correction',
    'transfer',
    'receipt_line',
    'delivery_note_line',
    'invoice_line',
    'supplier_invoice_line',
  ];

  it('each system source type (also with other case / spaces) -> invalid_movement, no row; a free label still posts', async () => {
    const s = await fresh();
    const owner = s.as('owner');
    const post = (source: string): Promise<unknown> =>
      t.asUser(owner, (q) =>
        q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 1, 100, $3, NULL)`, [s.cat.wood, s.cat.warehouse, source]),
      );
    for (const source of [...SYSTEM, ' Receipt_Line ', 'MATERIAL_USAGE']) {
      await expect(post(source), source).rejects.toThrow('invalid_movement');
    }
    const count = async (): Promise<number> =>
      (await t.asAdmin((q) => q<{ n: number }>('SELECT count(*)::int AS n FROM stock_movements WHERE company_id = $1', [s.co.companyId])))[0]!.n;
    expect(await count()).toBe(0);
    await post('inventaire');
    expect(await count()).toBe(1);
  });

  it('confirm_material_usage still posts its own material_usage rows (through the internal function)', async () => {
    const s = await fresh();
    await t.asUser(s.as('owner'), (q) =>
      q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 10, 120000, 'test', NULL)`, [s.cat.wood, s.cat.warehouse]),
    );
    const run = await newRun(s);
    const u = await propose(s, run, s.cat.wood, '1');
    expect(await confirm(s.as('office'), u)).toBe('confirmed');
    expect((await moves(u)).length).toBe(1);
  });
});
