// 0150: the shop-floor screen. app.finish_step_done (Terminé) and app.shopfloor_board (one read).
// A shop phone account (worker role, draft only) taps through a run; a material line stays proposed
// (stock does not move); the board shows names / photos / who / done and nothing of another company.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import type { Role } from '../src/seed.js';

let t: TestDb;
let L: InvoicingCo;
let B: InvoicingCo;
let shop: UserCtx;
let run = '';
const as = (c: InvoicingCo, r: Role): UserCtx => ({ userId: c.co.userIds[r], companyId: c.co.companyId, deviceId: c.co.deviceId });
// Now-ish device times (a past time > 12 h waits for the office, 0011): minutes from a base 30 min ago.
const base = Date.now() - 30 * 60_000;
const at = (m: number) => new Date(base + m * 60_000).toISOString();

interface BoardStep {
  step_id: string;
  position: number;
  name: string;
  photo_path: string;
  running: string[];
  done: boolean;
}
interface BoardRow {
  run_id: string;
  product_name: string;
  product_photo_path: string;
  quantity: string;
  steps: BoardStep[];
}
const board = (who: UserCtx) =>
  t.asUser(who, (q) =>
    q<BoardRow>('SELECT run_id::text, product_name, product_photo_path, quantity::text, steps FROM app.shopfloor_board()'),
  );
const stepOf = async (who: UserCtx, stepId: string) => (await board(who)).find((r) => r.run_id === run)!.steps.find((s) => s.step_id === stepId)!;
const tap = (who: UserCtx, id: string, step: string, emp: string, kind: 'start' | 'finish', m: number) =>
  t.asUser(who, (q) =>
    q<{ id: string }>('SELECT app.record_step_event($1, $2, $3, $4, $5::app.step_event_kind, $6::timestamptz)::text AS id', [id, run, step, emp, kind, at(m)]),
  );
const done = (who: UserCtx, id: string, step: string, emp: string, m: number) =>
  t.asUser(who, (q) => q<{ id: string }>('SELECT app.finish_step_done($1, $2, $3, $4, $5::timestamptz)::text AS id', [id, run, step, emp, at(m)]));

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Atelier SF');
  B = await seedInvoicing(t, 'Atelier SG');
  const shopId = (
    await t.asUser(as(L, 'owner'), (q) => q<{ id: string }>(`SELECT app.create_shop_account('Atelier', $1)::text AS id`, [L.co.roleIds.worker]))
  )[0]!.id;
  shop = { userId: shopId, companyId: L.co.companyId };
  run = (await t.asUser(as(L, 'owner'), (q) => q<{ id: string }>('SELECT app.create_production_run($1, 3)::text AS id', [L.prod.product])))[0]!.id;
});
afterAll(async () => {
  await t.db.close();
});

describe('app.shopfloor_board', () => {
  it('shop phone: the open run with product name / photo and both steps in order, nobody on them, not done', async () => {
    const rows = await board(shop);
    const r = rows.find((x) => x.run_id === run)!;
    expect(Number(r.quantity)).toBe(3);
    expect(r.product_name.length).toBeGreaterThan(0);
    expect(r.product_photo_path.length).toBeGreaterThan(0);
    expect(r.steps.map((s) => [s.step_id, s.position, s.name, s.photo_path, s.running, s.done])).toEqual([
      [L.prod.s1, 1, 'S1', 'test/s1.jpg', [], false],
      [L.prod.s2, 2, 'S2', 'test/s2.jpg', [], false],
    ]);
  });

  it('start -> running; pause (finish) -> not running, not done; Terminé -> done; a new start reopens it', async () => {
    await tap(shop, crypto.randomUUID(), L.prod.s1, L.prod.e1, 'start', 0);
    expect(await stepOf(shop, L.prod.s1)).toMatchObject({ running: [L.prod.e1], done: false });
    await tap(shop, crypto.randomUUID(), L.prod.s1, L.prod.e1, 'finish', 5);
    expect(await stepOf(shop, L.prod.s1)).toMatchObject({ running: [], done: false });
    await tap(shop, crypto.randomUUID(), L.prod.s1, L.prod.e1, 'start', 6);
    const doneId = crypto.randomUUID();
    const first = await done(shop, doneId, L.prod.s1, L.prod.e1, 10);
    expect(await stepOf(shop, L.prod.s1)).toMatchObject({ running: [], done: true });
    // replay: same id -> same event, still one row
    expect(await done(shop, doneId, L.prod.s1, L.prod.e1, 10)).toEqual(first);
    const n = await t.asUser(as(L, 'owner'), (q) =>
      q<{ n: string }>('SELECT count(*)::text AS n FROM step_events WHERE client_event_id = $1', [doneId]),
    );
    expect(n).toEqual([{ n: '1' }]);
    await tap(shop, crypto.randomUUID(), L.prod.s1, L.prod.e1, 'start', 12);
    expect(await stepOf(shop, L.prod.s1)).toMatchObject({ running: [L.prod.e1], done: false });
    await done(shop, crypto.randomUUID(), L.prod.s1, L.prod.e1, 14);
    expect(await stepOf(shop, L.prod.s1)).toMatchObject({ running: [], done: true });
  });

  it('two people on a step: one says Terminé while the other is still on it -> not done until nobody is on it', async () => {
    await tap(shop, crypto.randomUUID(), L.prod.s2, L.prod.e1, 'start', 15);
    await tap(shop, crypto.randomUUID(), L.prod.s2, L.prod.e2, 'start', 16);
    await done(shop, crypto.randomUUID(), L.prod.s2, L.prod.e1, 18);
    expect(await stepOf(shop, L.prod.s2)).toMatchObject({ running: [L.prod.e2], done: false });
    await tap(shop, crypto.randomUUID(), L.prod.s2, L.prod.e2, 'finish', 19);
    expect(await stepOf(shop, L.prod.s2)).toMatchObject({ running: [], done: true });
  });

  it('a done mark counts only on a finish written for that run / step / employee by the caller', async () => {
    // A start's id replayed through finish_step_done: returns the start, marks nothing (constraint: finish only).
    const startId = crypto.randomUUID();
    await tap(shop, startId, L.prod.s2, L.prod.e1, 'start', 20);
    await done(shop, startId, L.prod.s2, L.prod.e1, 21);
    const rows = await t.asUser(as(L, 'owner'), (q) =>
      q<{ kind: string; marks_done: boolean }>('SELECT kind::text, marks_done FROM step_events WHERE client_event_id = $1', [startId]),
    );
    expect(rows).toEqual([{ kind: 'start', marks_done: false }]);
    // Terminé with no open start: stored as no_open_start (out of the sequence) -> does not make the step done.
    await tap(shop, crypto.randomUUID(), L.prod.s2, L.prod.e1, 'finish', 22);
    await done(shop, crypto.randomUUID(), L.prod.s2, L.prod.e2, 23);
    expect(await stepOf(shop, L.prod.s2)).toMatchObject({ running: [], done: false });
  });

  it('a material line from the shop phone stays proposed; stock does not move', async () => {
    const qty = () =>
      t.asUser(as(L, 'owner'), (q) => q<{ q: string }>('SELECT coalesce(sum(qty_base), 0)::text AS q FROM stock_levels WHERE item_id = $1', [L.cat.wood]));
    const before = await qty();
    const id = (
      await t.asUser(shop, (q) =>
        q<{ id: string }>(
          `SELECT app.propose_material_usage($1, $2, $3, $4, 2, 'used', 'tap_count', $5, NULL, NULL, NULL)::text AS id`,
          [crypto.randomUUID(), run, L.cat.wood, L.cat.piece, L.prod.e1],
        ),
      )
    )[0]!.id;
    const u = await t.asUser(as(L, 'owner'), (q) => q<{ status: string }>('SELECT status::text FROM material_usages WHERE id = $1', [id]));
    expect(u).toEqual([{ status: 'proposed' }]);
    expect(await qty()).toEqual(before);
  });

  it('shop phone cannot confirm a line, close the run or read labour', async () => {
    await expect(t.asUser(shop, (q) => q('SELECT app.close_production_run($1)', [run]))).rejects.toThrow(/forbidden_role/);
    await expect(t.asUser(shop, (q) => q('SELECT * FROM app.run_step_minutes($1)', [run]))).rejects.toThrow(/forbidden_role/);
    await expect(t.asUser(shop, (q) => q('SELECT * FROM app.usages_to_confirm()'))).rejects.toThrow(/forbidden_role/);
  });

  it('without production.draft (checker, ventes) -> forbidden_role, for both functions', async () => {
    for (const r of ['checker', 'ventes'] as const) {
      await expect(board(as(L, r))).rejects.toThrow(/forbidden_role/);
      await expect(done(as(L, r), crypto.randomUUID(), L.prod.s1, L.prod.e1, 25)).rejects.toThrow(/forbidden_role/);
    }
  });

  it('another company: its board has none of our runs; our run / step / employee ids -> not_found', async () => {
    expect((await board(as(B, 'owner'))).some((r) => r.run_id === run)).toBe(false);
    await expect(done(as(B, 'worker'), crypto.randomUUID(), L.prod.s1, L.prod.e1, 26)).rejects.toThrow(/not_found/);
  });

  it('marks_done is written only through finish_step_done: no UPDATE for app_user; a start can never carry it', async () => {
    await expect(t.asUser(shop, (q) => q('UPDATE step_events SET marks_done = true WHERE run_id = $1', [run]))).rejects.toThrow(/permission denied/);
    await expect(
      t.asAdmin((q) =>
        q(
          `INSERT INTO step_events (company_id, client_event_id, run_id, step_id, employee_id, kind, device_at, hourly_cost_centimes, created_by, marks_done)
           VALUES ($1, gen_random_uuid(), $2, $3, $4, 'start', now(), 0, $5, true)`,
          [L.co.companyId, run, L.prod.s1, L.prod.e1, L.co.userIds.owner],
        ),
      ),
    ).rejects.toThrow(/step_events_marks_done_check/);
  });

  it('a closed run leaves the board', async () => {
    // nobody on a step any more (closing waits for running steps)
    const open = (await board(shop)).find((r) => r.run_id === run)!;
    for (const s of open.steps) for (const e of s.running) await tap(shop, crypto.randomUUID(), s.step_id, e, 'finish', 27);
    // the office decides the waiting material line first (a run does not close while a line waits)
    const waiting = await t.asUser(as(L, 'owner'), (q) => q<{ id: string }>('SELECT id::text FROM app.usages_to_confirm()'));
    for (const w of waiting) await t.asUser(as(L, 'owner'), (q) => q('SELECT app.reject_material_usage($1)', [w.id]));
    await t.asUser(as(L, 'owner'), (q) => q('SELECT app.close_production_run($1)', [run]));
    expect((await board(shop)).some((r) => r.run_id === run)).toBe(false);
  });
});
