// L3 Stock (0590 / 0591 / 0594), count sheets at the database. REVIEW STOP: stock moves.
// Spec docs/specs/2026-11-25/L3-stock.md, invariants (numbers refer to its list):
//   1 level = sum of its movements; 2 item_costs = sum of levels = sum of movements, value = sum of values;
//   3 nothing below zero; 4 after a post every counted line's level = the count (3 decimals); 5 zero
//   difference = no movement; 6 same event twice = one set of movements, other content -> invalid_event;
//   7 a movement between start and post -> nothing posted, line stale; 9 one open sheet per location;
//   14 last unit out -> value exactly 0; 15 site / inactive refused, posted immutable for every role;
//   16 other company -> not_found, no right -> forbidden_role; 17 FEFO unchanged; 18 lot switch refused with
//   stock; 19 ledger-live company: ledger checks clean after counts.
// Also: reasons, refresh, added lines and new lots, adjustments not reversible by stock.reverse, the old
// single-line count now needs stock.correct, lots list.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, expectLedgerClean, ledgerOn, type TestDb, type UserCtx } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';
import { expectStockInvariants, levelOf, makeLotItem } from './stock-count-invariants.js';

let t: TestDb;
let L: InvoicingCo;
let B: InvoicingCo;
let glue = '';

const uuid = () => crypto.randomUUID();
const val = async <T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> => (await t.asUser(who, (q) => q<{ v: T }>(sql, params)))[0]!.v;
const admin = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(sql, params));
const owner = () => L.as('owner');

const start = (who: UserCtx, location: string, items: string[] | null = null, e = uuid()) =>
  val<string>(who, 'SELECT app.stock_count_start_once($1, $2, $3::uuid[], NULL)::text AS v', [e, location, items]);
const save = (who: UserCtx, count: string, lines: object[]) =>
  t.asUser(who, (q) => q('SELECT app.stock_count_save_lines($1, $2::jsonb)', [count, JSON.stringify(lines)]));
const post = (who: UserCtx, count: string, e = uuid()) =>
  val<{ posted?: { countId: string; number: number; year: number; movements: number }; staleLines?: string[] }>(
    who, 'SELECT app.stock_count_post_once($1, $2) AS v', [e, count]);
const lines = (count: string) =>
  admin<{ id: string; item_id: string; batch_id: string | null; expected: string; counted: string | null; stale: boolean; movement_id: string | null; added: boolean }>(
    `SELECT id::text, item_id::text, batch_id::text, expected_qty_base::text AS expected, counted_qty_base::text AS counted, stale,
            movement_id::text, added FROM stock_count_lines WHERE count_id = $1 ORDER BY item_id, batch_id NULLS FIRST`,
    [count],
  );
const lineOf = async (count: string, item: string, batch: string | null = null) =>
  (await lines(count)).find((l) => l.item_id === item && l.batch_id === batch)!;
const receiveAt = (c: InvoicingCo, item: string, location: string, qty: number, value: number, batch: string | null = null) =>
  t.asUser(c.as('owner'), (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, $3, 'receipt', $4, $5, 'test', NULL)`, [item, location, batch, qty, value]));
const moveCount = async (c: InvoicingCo) => (await admin<{ n: number }>('SELECT count(*)::int AS n FROM stock_movements WHERE company_id = $1', [c.co.companyId]))[0]!.n;

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Atelier L3 count');
  B = await seedInvoicing(t, 'Autre L3 count');
  await receiveAt(L, L.cat.wood, L.cat.warehouse, 20, 200000);
  await receiveAt(L, L.cat.screw, L.cat.warehouse, 7.5, 7500);
  glue = await makeLotItem(t, L, 'GLUE');
}, 120_000);
afterAll(async () => {
  await t.db.close();
});

describe('start', () => {
  it('scope all: one line per (item, batch) with stock there, expected = the level now; one open sheet per location (9)', async () => {
    const c = await start(owner(), L.cat.warehouse);
    const ls = await lines(c);
    expect(ls.map((l) => [l.item_id, l.expected])).toEqual(
      expect.arrayContaining([[L.cat.wood, '20.000'], [L.cat.screw, '7.500']]),
    );
    expect(ls.every((l) => l.counted === null && !l.added && !l.stale)).toBe(true);
    await expect(start(owner(), L.cat.warehouse)).rejects.toThrow('invalid_transition');
    // Another location is free.
    const v = await start(owner(), L.cat.vehicle);
    expect((await lines(v)).length).toBe(0);
    await t.asUser(owner(), (q) => q('SELECT app.stock_count_cancel($1)', [c]));
    await t.asUser(owner(), (q) => q('SELECT app.stock_count_cancel($1)', [v]));
    await expect(t.asUser(owner(), (q) => q('SELECT app.stock_count_cancel($1)', [v]))).rejects.toThrow('already_decided');
  });

  it('chosen items: their lines only; an untracked item with no stock there gets one line expected 0', async () => {
    const c = await start(owner(), L.cat.vehicle, [L.cat.wood]);
    expect((await lines(c)).map((l) => [l.item_id, l.batch_id, l.expected])).toEqual([[L.cat.wood, null, '0.000']]);
    await t.asUser(owner(), (q) => q('SELECT app.stock_count_cancel($1)', [c]));
  });

  it('same event + same content -> the same sheet; other content -> invalid_event', async () => {
    const e = uuid();
    const c = await start(owner(), L.cat.vehicle, [L.cat.wood], e);
    expect(await start(owner(), L.cat.vehicle, [L.cat.wood], e)).toBe(c);
    await expect(start(owner(), L.cat.vehicle, [L.cat.screw], e)).rejects.toThrow('invalid_event');
    await t.asUser(owner(), (q) => q('SELECT app.stock_count_cancel($1)', [c]));
  });

  it('site and inactive locations refused (15); other company not_found, no stock.post forbidden_role (16)', async () => {
    const archived = (await admin<{ id: string }>(
      `INSERT INTO locations (company_id, kind, name, active) VALUES ($1, 'warehouse', 'Ancien', false) RETURNING id::text AS id`, [L.co.companyId]))[0]!.id;
    await expect(start(owner(), archived)).rejects.toThrow('invalid_movement');
    const site = await val<string>(owner(), `SELECT app.create_chantier_once($1, NULL, 'Villa', NULL, '{}'::jsonb, 'suivi', NULL)::text AS v`, [uuid()]);
    const store = (await admin<{ id: string }>(`SELECT id::text FROM locations WHERE project_id = $1 AND kind = 'site'`, [site]))[0]!.id;
    await expect(start(owner(), store)).rejects.toThrow('invalid_movement');
    await expect(start(B.as('owner'), L.cat.warehouse)).rejects.toThrow('not_found');
    await expect(start(L.as('magasin'), L.cat.warehouse)).rejects.toThrow('forbidden_role');
    await expect(start(owner(), L.cat.warehouse, [B.cat.wood])).rejects.toThrow('not_found');
  });
});

describe('post', () => {
  it('posts only differences, with exact quantities; zero difference -> no movement; number; invariants (1-5)', async () => {
    const c = await start(owner(), L.cat.warehouse);
    const wood = await lineOf(c, L.cat.wood);
    const screw = await lineOf(c, L.cat.screw);
    const n0 = await moveCount(L);
    await save(L.as('production'), c, [
      { line_id: wood.id, counted_qty_base: 17.125, reason: 'breakage' },
      { line_id: screw.id, counted_qty_base: 7.5 },
    ]);
    const res = await post(owner(), c);
    expect(res.posted).toMatchObject({ countId: c, movements: 1 });
    expect(res.posted!.number).toBeGreaterThanOrEqual(1);
    expect(await moveCount(L)).toBe(n0 + 1);
    expect(await levelOf(t, L.cat.wood, L.cat.warehouse)).toBe('17.125');
    expect(await levelOf(t, L.cat.screw, L.cat.warehouse)).toBe('7.500');
    const after = await lines(c);
    expect(after.find((l) => l.item_id === L.cat.screw)!.movement_id).toBeNull();
    const m = (await admin<{ type: string; qty: string; source_type: string; source_id: string }>(
      `SELECT movement_type::text AS type, qty_base::text AS qty, source_type, source_id::text FROM stock_movements WHERE id = $1`,
      [after.find((l) => l.item_id === L.cat.wood)!.movement_id]))[0]!;
    expect(m).toEqual({ type: 'adjustment', qty: '-2.875', source_type: 'stock_count_line', source_id: wood.id });
    // Value out at CMUP: 200000 for 20 -> 2.875 * 10000 = 28750.
    expect((await admin<{ v: string }>('SELECT total_value_centimes::text AS v FROM item_costs WHERE item_id = $1', [L.cat.wood]))[0]!.v).toBe('171250');
    await expectStockInvariants(t, L.co.companyId);
    // A posted sheet: no new open sheet blocks, a second post answers already_decided.
    await expect(post(owner(), c)).rejects.toThrow('already_decided');
    await expect(save(owner(), c, [{ line_id: wood.id, counted_qty_base: 1 }])).rejects.toThrow('already_decided');
    await expect(t.asUser(owner(), (q) => q('SELECT app.stock_count_cancel($1)', [c]))).rejects.toThrow('invalid_transition');
  });

  it('uncounted lines are left alone; no counted line -> empty_document', async () => {
    const c = await start(owner(), L.cat.warehouse);
    await expect(post(owner(), c)).rejects.toThrow('empty_document');
    const screw = await lineOf(c, L.cat.screw);
    await save(owner(), c, [{ line_id: screw.id, counted_qty_base: 8, reason: 'count' }]);
    const before = await levelOf(t, L.cat.wood, L.cat.warehouse);
    expect((await post(owner(), c)).posted!.movements).toBe(1);
    expect(await levelOf(t, L.cat.wood, L.cat.warehouse)).toBe(before);
    expect(await levelOf(t, L.cat.screw, L.cat.warehouse)).toBe('8.000');
    await expectStockInvariants(t, L.co.companyId);
  });

  it('a difference needs a reason; "other" needs a note (invalid_input); bad reason -> invalid_event', async () => {
    const c = await start(owner(), L.cat.warehouse);
    const screw = await lineOf(c, L.cat.screw);
    await save(owner(), c, [{ line_id: screw.id, counted_qty_base: 9 }]);
    await expect(post(owner(), c)).rejects.toThrow('invalid_input');
    await save(owner(), c, [{ line_id: screw.id, reason: 'other' }]);
    await expect(post(owner(), c)).rejects.toThrow('invalid_input');
    await expect(save(owner(), c, [{ line_id: screw.id, reason: 'vacances' }])).rejects.toThrow('invalid_event');
    await expect(save(owner(), c, [{ line_id: screw.id, counted_qty_base: -1 }])).rejects.toThrow('invalid_quantity');
    await save(owner(), c, [{ line_id: screw.id, note: 'carton retrouvé' }]);
    expect((await post(owner(), c)).posted!.movements).toBe(1);
    expect(await levelOf(t, L.cat.screw, L.cat.warehouse)).toBe('9.000');
  });

  it('same event twice: one set of movements, same answer; other content -> invalid_event (6)', async () => {
    const c = await start(owner(), L.cat.warehouse);
    await save(owner(), c, [{ line_id: (await lineOf(c, L.cat.screw)).id, counted_qty_base: 10, reason: 'count' }]);
    const e = uuid();
    const a = await post(owner(), c, e);
    const n = await moveCount(L);
    expect(await post(owner(), c, e)).toEqual(a);
    expect(await moveCount(L)).toBe(n);
    const c2 = await start(owner(), L.cat.vehicle, [L.cat.wood]);
    await expect(post(owner(), c2, e)).rejects.toThrow('invalid_event');
    await t.asUser(owner(), (q) => q('SELECT app.stock_count_cancel($1)', [c2]));
  });

  it('a movement between start and post: nothing posted, the line is stale; refresh re-reads it (7)', async () => {
    const c = await start(owner(), L.cat.warehouse);
    const wood = await lineOf(c, L.cat.wood);
    const screw = await lineOf(c, L.cat.screw);
    await save(owner(), c, [
      { line_id: wood.id, counted_qty_base: 1, reason: 'loss' },
      { line_id: screw.id, counted_qty_base: 3, reason: 'loss' },
    ]);
    await receiveAt(L, L.cat.wood, L.cat.warehouse, 2, 20000);
    const n = await moveCount(L);
    const woodLevel = await levelOf(t, L.cat.wood, L.cat.warehouse);
    const res = await post(owner(), c);
    expect(res).toEqual({ staleLines: [wood.id] });
    expect(await moveCount(L)).toBe(n);
    expect(await levelOf(t, L.cat.wood, L.cat.warehouse)).toBe(woodLevel);
    expect((await lineOf(c, L.cat.wood)).stale).toBe(true);
    expect((await admin<{ s: string; n: number | null }>('SELECT status AS s, number AS n FROM stock_counts WHERE id = $1', [c]))[0]).toEqual({ s: 'draft', n: null });
    // Refresh: expected = the level now, count cleared.
    const fresh = await val<string>(owner(), 'SELECT app.stock_count_refresh_line($1, $2)::text AS v', [c, wood.id]);
    expect(fresh).toBe(woodLevel);
    expect(await lineOf(c, L.cat.wood)).toMatchObject({ expected: woodLevel, counted: null, stale: false });
    await save(owner(), c, [{ line_id: wood.id, counted_qty_base: Number(woodLevel) - 1, reason: 'theft' }]);
    expect((await post(owner(), c)).posted!.movements).toBe(2);
    expect(await levelOf(t, L.cat.screw, L.cat.warehouse)).toBe('3.000');
    await expectStockInvariants(t, L.co.companyId);
  });

  it('post needs stock.correct: stock.post alone -> forbidden_role; other company -> not_found (16)', async () => {
    const c = await start(L.as('production'), L.cat.warehouse);
    await save(L.as('production'), c, [{ line_id: (await lineOf(c, L.cat.screw)).id, counted_qty_base: 3 }]);
    await expect(post(L.as('production'), c)).rejects.toThrow('forbidden_role');
    await expect(post(L.as('admin'), c)).rejects.toThrow('forbidden_role');
    await expect(post(B.as('owner'), c)).rejects.toThrow('not_found');
    await expect(save(B.as('owner'), c, [])).rejects.toThrow('not_found');
    expect((await post(owner(), c)).posted!.movements).toBe(0);
  });

  it('posted sheets and lines are immutable for every role, app_owner included (15)', async () => {
    const c = (await admin<{ id: string }>(`SELECT id::text FROM stock_counts WHERE company_id = $1 AND status = 'posted' LIMIT 1`, [L.co.companyId]))[0]!.id;
    await expect(admin(`UPDATE stock_counts SET note = 'x' WHERE id = $1`, [c])).rejects.toThrow('immutable_row');
    await expect(admin(`UPDATE stock_count_lines SET counted_qty_base = coalesce(counted_qty_base, 0) + 1 WHERE count_id = $1`, [c])).rejects.toThrow('immutable_row');
    await expect(admin(`DELETE FROM stock_count_lines WHERE count_id = $1`, [c])).rejects.toThrow('immutable_row');
    await expect(admin(`DELETE FROM stock_counts WHERE id = $1`, [c])).rejects.toThrow('immutable_row');
    // app_user cannot write the tables at all.
    await expect(t.asUser(owner(), (q) => q(`UPDATE stock_counts SET note = 'x' WHERE id = $1`, [c]))).rejects.toThrow(/permission denied/);
  });

  it('a count adjustment is reversed only by a new count, never by stock.reverse', async () => {
    const m = (await admin<{ id: string }>(`SELECT id::text FROM stock_movements WHERE company_id = $1 AND source_type = 'stock_count_line' LIMIT 1`, [L.co.companyId]))[0]!.id;
    await expect(val(owner(), `SELECT app.reverse_stock_movement_once($1, $2, 'erreur')::text AS v`, [uuid(), m])).rejects.toThrow('invalid_movement');
    await expect(t.asUser(owner(), (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'adjustment', 1, NULL, 'stock_count_line', NULL)`, [L.cat.wood, L.cat.warehouse]))).rejects.toThrow('invalid_movement');
  });

  it('the last unit out leaves the item value at exactly 0 (14)', async () => {
    const c = await start(owner(), L.cat.warehouse, [L.cat.screw]);
    await save(owner(), c, [{ line_id: (await lineOf(c, L.cat.screw)).id, counted_qty_base: 0, reason: 'expiry' }]);
    await post(owner(), c);
    expect(await levelOf(t, L.cat.screw, L.cat.warehouse)).toBe('0.000');
    expect((await admin<{ q: string; v: string }>('SELECT total_qty_base::text AS q, total_value_centimes::text AS v FROM item_costs WHERE item_id = $1', [L.cat.screw]))[0]).toEqual({ q: '0.000', v: '0' });
    await expectStockInvariants(t, L.co.companyId);
  });
});

describe('lots', () => {
  it('per lot; an expected lot, a lot found (new number, created), an added item; FEFO unchanged (17)', async () => {
    const lotA = (await admin<{ id: string }>(`INSERT INTO batches (company_id, item_id, batch_number, expiry_date) VALUES ($1, $2, 'A', '2030-01-01') RETURNING id::text AS id`, [L.co.companyId, glue]))[0]!.id;
    const lotB = (await admin<{ id: string }>(`INSERT INTO batches (company_id, item_id, batch_number, expiry_date) VALUES ($1, $2, 'B', '2029-01-01') RETURNING id::text AS id`, [L.co.companyId, glue]))[0]!.id;
    await receiveAt(L, glue, L.cat.vehicle, 5, 5000, lotA);
    await receiveAt(L, glue, L.cat.vehicle, 4, 4000, lotB);
    const c = await start(owner(), L.cat.vehicle);
    expect((await lines(c)).filter((l) => l.item_id === glue).map((l) => l.batch_id).sort()).toEqual([lotA, lotB].sort());
    // A lot-tracked item needs its lot; an untracked one takes none.
    await expect(save(owner(), c, [{ item_id: glue, counted_qty_base: 1 }])).rejects.toThrow('batch_required');
    await expect(save(owner(), c, [{ item_id: L.cat.wood, batch_id: lotA, counted_qty_base: 1 }])).rejects.toThrow('invalid_movement');
    await save(owner(), c, [
      { line_id: (await lineOf(c, glue, lotA)).id, counted_qty_base: 5 },
      { line_id: (await lineOf(c, glue, lotB)).id, counted_qty_base: 3.5, reason: 'breakage' },
      { item_id: glue, batch_number: 'C', expiry_date: '2028-06-30', counted_qty_base: 2, reason: 'count' },
      { item_id: L.cat.wood, counted_qty_base: 1, reason: 'entry_error' },
    ]);
    const lotC = (await admin<{ id: string }>(`SELECT id::text FROM batches WHERE item_id = $1 AND batch_number = 'C'`, [glue]))[0]!.id;
    expect(await lineOf(c, glue, lotC)).toMatchObject({ added: true, expected: '0.000', counted: '2.000' });
    // An added line can be removed; an expected one cannot.
    const woodLine = await lineOf(c, L.cat.wood);
    expect(woodLine.added).toBe(true);
    await expect(save(owner(), c, [{ line_id: (await lineOf(c, glue, lotA)).id, remove: true }])).rejects.toThrow('invalid_event');
    await save(owner(), c, [{ line_id: woodLine.id, remove: true }]);
    expect((await post(owner(), c)).posted!.movements).toBe(2);
    expect(await levelOf(t, glue, L.cat.vehicle, lotA)).toBe('5.000');
    expect(await levelOf(t, glue, L.cat.vehicle, lotB)).toBe('3.500');
    expect(await levelOf(t, glue, L.cat.vehicle, lotC)).toBe('2.000');
    const fefo = await t.asUser(owner(), (q) => q<{ b: string }>('SELECT batch_id::text AS b FROM app.suggest_batches($1, $2, 100)', [glue, L.cat.vehicle]));
    expect(fefo.map((r) => r.b)).toEqual([lotC, lotB, lotA]);
    await expectStockInvariants(t, L.co.companyId);
  });

  it('lots list: one row per (lot, location) in FEFO order; expired / expiring filters', async () => {
    const old = (await admin<{ id: string }>(`INSERT INTO batches (company_id, item_id, batch_number, expiry_date) VALUES ($1, $2, 'OLD', app.today() - 1) RETURNING id::text AS id`, [L.co.companyId, glue]))[0]!.id;
    const soon = (await admin<{ id: string }>(`INSERT INTO batches (company_id, item_id, batch_number, expiry_date) VALUES ($1, $2, 'SOON', app.today() + 10) RETURNING id::text AS id`, [L.co.companyId, glue]))[0]!.id;
    await receiveAt(L, glue, L.cat.warehouse, 1, 1000, old);
    await receiveAt(L, glue, L.cat.warehouse, 1, 1000, soon);
    const list = (f: string[]) =>
      t.asUser(L.as('magasin'), (q) => q<{ total: number; list: { batchNumber: string; locationId: string; expired: boolean }[] | null }>(
        `SELECT * FROM app.stock_lots_list($1::text[], NULL, NULL, NULL, 'expiry', 'asc', 0, 80, false, NULL)`, [f]));
    const all = (await list([]))[0]!;
    expect(all.list!.map((r) => r.batchNumber)).toEqual(['OLD', 'SOON', 'C', 'B', 'A']);
    expect(all.list![0]!.expired).toBe(true);
    expect((await list(['expired']))[0]!.list!.map((r) => r.batchNumber)).toEqual(['OLD']);
    expect((await list(['expiring']))[0]!.list!.map((r) => r.batchNumber)).toEqual(['SOON']);
    await expect(t.asUser(L.as('worker'), (q) => q(`SELECT * FROM app.stock_lots_list('{}', NULL, NULL, NULL, 'expiry', 'asc', 0, 80, false, NULL)`))).rejects.toThrow('forbidden_role');
  });
});

describe('stock settings (0594)', () => {
  const set = (who: UserCtx, item: string, min: number | null, tracks: boolean) =>
    t.asUser(who, (q) => q('SELECT app.set_item_stock_settings($1, $2, $3)', [item, min, tracks]));
  const item = (id: string) =>
    admin<{ min: string | null; tracks: boolean; name: string }>('SELECT min_qty_base::text AS min, tracks_batches AS tracks, name FROM items WHERE id = $1', [id]);

  it('stock.post or catalog.edit sets the minimum; nothing else changes; magasin -> forbidden_role', async () => {
    await set(L.as('production'), L.cat.wood, 4.5, false);
    expect((await item(L.cat.wood))[0]).toEqual({ min: '4.500', tracks: false, name: 'Planche bois' });
    await set(L.as('office'), L.cat.wood, null, false);
    expect((await item(L.cat.wood))[0]!.min).toBeNull();
    await expect(set(L.as('magasin'), L.cat.wood, 1, false)).rejects.toThrow('forbidden_role');
    await expect(set(L.as('production'), L.cat.wood, -1, false)).rejects.toThrow('invalid_quantity');
    await expect(set(L.as('production'), L.cat.wood, 1.0001, false)).rejects.toThrow('invalid_quantity');
    await expect(set(B.as('owner'), L.cat.wood, 1, false)).rejects.toThrow('not_found');
  });

  it('lot tracking switches only while the item has zero stock everywhere (18)', async () => {
    expect(Number(await levelOf(t, L.cat.wood, L.cat.warehouse))).toBeGreaterThan(0);
    await expect(set(owner(), L.cat.wood, null, true)).rejects.toThrow('invalid_transition');
    expect((await item(L.cat.wood))[0]!.tracks).toBe(false);
    // SCREW was counted to 0 everywhere above: it may switch, and back.
    await set(owner(), L.cat.screw, null, true);
    expect((await item(L.cat.screw))[0]!.tracks).toBe(true);
    await set(owner(), L.cat.screw, null, false);
  });
});

describe('the old single-line count follows the sheet rule (decision 6)', () => {
  it('count_stock_once needs stock.correct', async () => {
    const q = (who: UserCtx) => val(who, 'SELECT app.count_stock_once($1, $2, $3, NULL, 1)::text AS v', [uuid(), L.cat.wood, L.cat.warehouse]);
    await expect(q(L.as('production'))).rejects.toThrow('forbidden_role');
    await q(owner());
    expect(await levelOf(t, L.cat.wood, L.cat.warehouse)).toBe('1.000');
  });
});

describe('ledger-live company (19)', () => {
  it('counts post through the engine: ledger checks stay at zero difference', async () => {
    const G = await seedInvoicing(t, 'Livre L3 count');
    await ledgerOn(t, G.co.companyId, '2025-01-01');
    await t.asAdmin((q) => q(`UPDATE ledger_settings SET stock_posting = 'per_move' WHERE company_id = $1`, [G.co.companyId]));
    await receiveAt(G, G.cat.wood, G.cat.warehouse, 10, 100000);
    const c = await start(G.as('owner'), G.cat.warehouse);
    await save(G.as('owner'), c, [{ line_id: (await lines(c)).find((l) => l.item_id === G.cat.wood)!.id, counted_qty_base: 12, reason: 'count' }]);
    await post(G.as('owner'), c);
    const c2 = await start(G.as('owner'), G.cat.warehouse);
    await save(G.as('owner'), c2, [{ line_id: (await lines(c2)).find((l) => l.item_id === G.cat.wood)!.id, counted_qty_base: 0, reason: 'loss' }]);
    await post(G.as('owner'), c2);
    await expectStockInvariants(t, G.co.companyId);
    const stock = await t.asUser(G.as('owner'), (q) =>
      q<{ code: string; diff: string }>(`SELECT code, diff_centimes::text AS diff FROM app.ledger_checks() WHERE code LIKE 'stock%'`));
    expect(stock.length).toBeGreaterThan(0);
    expect(stock.every((r) => Number(r.diff) === 0)).toBe(true);
    await expectLedgerClean(t, G.as('owner'));
  });
});
