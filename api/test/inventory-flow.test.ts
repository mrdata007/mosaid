// Inventaire + Fabrication reads through the API: quantities, values, minutes and counts equal plain
// SQL on the same tables; values / minutes are null without stock_value.view / costs.view; the
// ledger needs stock.view_movements; another company's ids -> null / empty.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../../db/src/testing.js';
import { useAndConfirm } from '../../db/test/fixtures/estimate.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import { acceptPendingSteps } from '../../db/test/fixtures/steps.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let L: InvoicingCo;
let B: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let glue = '';
let early = '';
let late = '';
let run = '';

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tok = (c: InvoicingCo, role: Role) => {
  const k = `${c.co.companyId}.${role}`;
  contexts.set(k, { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false });
  return k;
};
const as = (c: InvoicingCo, role: Role): UserCtx => ({ userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId });
type Any = Record<string, never> & { [k: string]: never };
async function op(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: Any; code?: string } };
}
const data = async <T>(name: string, token: string, payload: object = {}): Promise<T> => {
  const r = await op(name, token, payload);
  if (r.status !== 200) throw new Error(`${name}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as unknown as T;
};
const sql = <T>(text: string, params: unknown[] = []) => t.asAdmin((q) => q<T & Record<string, unknown>>(text, params));

const DAY = Date.UTC(2026, 2, 10, 7, 0, 0);
const at = (m: number): string => new Date(DAY + m * 60_000).toISOString();

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Atelier L');
  B = await seedInvoicing(t, 'Atelier B');
  const owner = as(L, 'owner');
  const c = L.cat;
  await t.asUser(owner, async (q) => {
    await q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 10, 100000, 'test', NULL)`, [c.wood, c.warehouse]);
    await q('SELECT app.transfer_stock($1, $2, $3, NULL, 3)', [c.wood, c.warehouse, c.vehicle]);
    await q('SELECT app.transfer_stock($1, $2, $3, NULL, 1)', [c.wood, c.warehouse, c.damaged]);
  });
  await sql('UPDATE items SET min_qty_base = 20 WHERE id = $1', [c.wood]);
  // A batch-tracked item: 5 in a late batch, 4 in an early (expired) one.
  glue = (
    await sql<{ id: string }>(
      `INSERT INTO items (company_id, code, name, photo_path, base_unit_id, tracks_batches) VALUES ($1, 'GLUE', 'Colle', 'test/g.jpg', $2, true) RETURNING id::text AS id`,
      [L.co.companyId, c.piece],
    )
  )[0]!.id;
  const batch = `INSERT INTO batches (company_id, item_id, batch_number, expiry_date) VALUES ($1, $2, $3, $4::date) RETURNING id::text AS id`;
  late = (await sql<{ id: string }>(batch, [L.co.companyId, glue, 'LOT-B', '2030-01-01']))[0]!.id;
  early = (await sql<{ id: string }>(batch, [L.co.companyId, glue, 'LOT-A', '2020-01-01']))[0]!.id;
  await t.asUser(owner, async (q) => {
    await q(`SELECT app.post_stock_movement_once(NULL, $1, $2, $3, 'opening', 5, 5000, 'test', NULL)`, [glue, c.warehouse, late]);
    await q(`SELECT app.post_stock_movement_once(NULL, $1, $2, $3, 'opening', 4, 4000, 'test', NULL)`, [glue, c.warehouse, early]);
  });
  // A run of P: 2 wood used, E1 works one hour on S1, closed (2 chairs into the default warehouse).
  run = (await t.asUser(owner, (q) => q<{ id: string }>('SELECT app.create_production_run($1, 2)::text AS id', [L.prod.product])))[0]!.id;
  await useAndConfirm(t, { office: as(L, 'office'), worker: as(L, 'worker') }, run, c.wood, c.piece, '2', L.prod.e1);
  for (const [kind, m] of [
    ['start', 0],
    ['finish', 60],
  ] as const) {
    await t.asUser(as(L, 'worker'), (q) =>
      q('SELECT app.record_step_event($1, $2, $3, $4, $5::app.step_event_kind, $6::timestamptz)', [crypto.randomUUID(), run, L.prod.s1, L.prod.e1, kind, at(m)]),
    );
  }
  await acceptPendingSteps(t, as(L, 'office'), run);
  await t.asUser(owner, (q) => q('SELECT app.close_production_run($1)', [run]));

  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

type Page<R> = { rows: R[]; total: number; groups: { key: string | null; count: number }[]; totals: { count: number } | null };

describe('Inventaire reads', () => {
  it('stock.on_hand: one row per level, quantities = stock_levels; groups by location; B sees nothing of L', async () => {
    const p = await data<Page<{ itemId: string; locationId: string; qtyBase: string }>>('stock.on_hand', tok(L, 'worker'), {
      search: { field: 'item', text: 'wood' },
    });
    const want = await sql<{ location_id: string; q: string }>(
      'SELECT location_id::text, qty_base::text AS q FROM stock_levels WHERE item_id = $1 ORDER BY location_id',
      [L.cat.wood],
    );
    expect(p.rows.map((r) => [r.locationId, r.qtyBase]).sort()).toEqual(want.map((w) => [w.location_id, w.q]).sort());
    expect(Object.fromEntries(p.rows.map((r) => [r.locationId, r.qtyBase]))).toMatchObject({
      [L.cat.warehouse]: '4.000',
      [L.cat.vehicle]: '3.000',
      [L.cat.damaged]: '1.000',
    });
    const all = await data<Page<unknown>>('stock.on_hand', tok(L, 'owner'), { groupBy: 'location', filters: ['in_stock'] });
    const n = await sql<{ n: number }>('SELECT count(*)::int AS n FROM stock_levels WHERE company_id = $1 AND qty_base > 0', [L.co.companyId]);
    expect(all.total).toBe(n[0]!.n);
    expect(all.groups.reduce((s, g) => s + g.count, 0)).toBe(n[0]!.n);
    const other = await data<Page<{ itemId: string }>>('stock.on_hand', tok(B, 'owner'), {});
    expect(other.rows.some((r) => r.itemId === L.cat.wood)).toBe(false);
  });

  it('stock.items: totals per item, usable = without damaged, belowMin from low_stock_items, value only with stock_value.view', async () => {
    const find = async (role: Role) =>
      (await data<Page<{ id: string; qtyBase: string; usableQtyBase: string; belowMin: boolean; valueCentimes: number | null }>>(
        'stock.items',
        tok(L, role),
        { search: { field: 'code', text: 'WOOD' } },
      )).rows[0]!;
    const own = await find('owner');
    const ic = await sql<{ v: string }>('SELECT total_value_centimes::text AS v FROM item_costs WHERE item_id = $1', [L.cat.wood]);
    expect(own).toMatchObject({ id: L.cat.wood, qtyBase: '8.000', usableQtyBase: '7.000', belowMin: true, valueCentimes: Number(ic[0]!.v) });
    expect((await find('admin')).valueCentimes).toBeNull();
    expect((await find('worker')).valueCentimes).toBeNull();
    const low = await data<Page<{ id: string }>>('stock.items', tok(L, 'worker'), { filters: ['below_min'] });
    expect(low.rows.map((r) => r.id)).toEqual([L.cat.wood]);
    // stock.reorder stays closed to the worker (0402, kept by the 0410 ruling); magasin reads it.
    expect(await op('stock.reorder', tok(L, 'worker'))).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    const reorder = await data<{ itemId: string; qtyBase: string; minQtyBase: string }[]>('stock.reorder', tok(L, 'magasin'));
    expect(reorder).toEqual([expect.objectContaining({ itemId: L.cat.wood, qtyBase: '7.000', minQtyBase: '20.000' })]);
    expect(await data<unknown[]>('stock.reorder', tok(B, 'owner'))).toEqual([]);
  });

  it('stock.moves: ledger = stock_movements; values by permission; worker -> 403; B -> empty', async () => {
    const own = await data<Page<{ type: string; valueCentimes: number | null }>>('stock.moves', tok(L, 'owner'), { limit: 80 });
    const n = await sql<{ n: number }>('SELECT count(*)::int AS n FROM stock_movements WHERE company_id = $1', [L.co.companyId]);
    expect(own.total).toBe(n[0]!.n);
    expect(own.rows.every((r) => r.valueCentimes !== null)).toBe(true);
    const tr = await data<Page<{ type: string }>>('stock.moves', tok(L, 'owner'), { filters: ['transfers'], groupBy: 'type' });
    expect(tr.total).toBe(4);
    expect(tr.groups.map((g) => [g.key, g.count]).sort()).toEqual([
      ['to_damaged', 2],
      ['transfer_in', 1],
      ['transfer_out', 1],
    ]);
    // admin: purchase_prices.view shows receipt / opening values, not the others.
    const adm = await data<Page<{ type: string; valueCentimes: number | null }>>('stock.moves', tok(L, 'admin'), { limit: 80 });
    for (const r of adm.rows) expect([r.type, r.valueCentimes !== null]).toEqual([r.type, ['receipt', 'opening'].includes(r.type)]);
    const mag = await data<Page<{ valueCentimes: number | null }>>('stock.moves', tok(L, 'magasin'), {});
    expect(mag.rows.every((r) => r.valueCentimes === null)).toBe(true);
    expect(await op('stock.moves', tok(L, 'worker'))).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect((await data<Page<unknown>>('stock.moves', tok(B, 'owner'))).total).toBe(
      (await sql<{ n: number }>('SELECT count(*)::int AS n FROM stock_movements WHERE company_id = $1', [B.co.companyId]))[0]!.n,
    );
  });

  it('transfers.list: one row per transfer, from / to, to_damaged filter', async () => {
    const p = await data<Page<{ fromLocationId: string; toLocationId: string; qtyBase: string; toDamaged: boolean }>>('transfers.list', tok(L, 'magasin'));
    expect(p.rows.map((r) => [r.fromLocationId, r.toLocationId, r.qtyBase, r.toDamaged]).sort()).toEqual(
      [
        [L.cat.warehouse, L.cat.vehicle, '3.000', false],
        [L.cat.warehouse, L.cat.damaged, '1.000', true],
      ].sort(),
    );
    expect((await data<Page<unknown>>('transfers.list', tok(L, 'owner'), { filters: ['to_damaged'] })).total).toBe(1);
    expect(await op('transfers.list', tok(L, 'worker'))).toMatchObject({ status: 403 });
    expect((await data<Page<unknown>>('transfers.list', tok(B, 'owner'))).total).toBe(0);
  });

  it('batches.list in FEFO order with quantities; expired filter; batches.suggest = app.suggest_batches', async () => {
    const p = await data<Page<{ id: string; qtyBase: string }>>('batches.list', tok(L, 'worker'), { search: { field: 'item', text: 'colle' } });
    expect(p.rows.map((r) => [r.id, r.qtyBase])).toEqual([
      [early, '4.000'],
      [late, '5.000'],
    ]);
    expect((await data<Page<{ id: string }>>('batches.list', tok(L, 'worker'), { filters: ['expired'] })).rows.map((r) => r.id)).toEqual([early]);
    // batches.suggest stays closed to the worker (only batches.list came back in 0410); magasin reads it.
    expect(await op('batches.suggest', tok(L, 'worker'), { itemId: glue, locationId: L.cat.warehouse, qtyBase: 6 })).toMatchObject({ status: 403 });
    const s = await data<{ batchId: string; qtyBase: string }[]>('batches.suggest', tok(L, 'magasin'), { itemId: glue, locationId: L.cat.warehouse, qtyBase: 6 });
    // The early batch is expired: the database never offers it (0027), so 6 asked -> 5 from the late one.
    expect(s.map((x) => [x.batchId, x.qtyBase])).toEqual([[late, '5.000']]);
    const direct = await t.asUser(as(L, 'magasin'), (q) =>
      q<{ b: string; q: string }>('SELECT batch_id::text AS b, qty_base::text AS q FROM app.suggest_batches($1, $2, 6)', [glue, L.cat.warehouse]),
    );
    expect(s.map((x) => [x.batchId, x.qtyBase])).toEqual(direct.map((d) => [d.b, d.q]));
    expect(await data<unknown[]>('batches.suggest', tok(B, 'owner'), { itemId: glue, locationId: L.cat.warehouse, qtyBase: 6 })).toEqual([]);
    expect((await data<Page<unknown>>('batches.list', tok(B, 'owner'))).total).toBe(0);
  });
});

describe('Fabrication reads', () => {
  type RunGet = {
    status: string;
    outputQty: string;
    minutes: number | null;
    labourCentimes: number | null;
    outputValueCentimes: number | null;
    steps: { stepId: string; minutes: number | null }[];
    work: { minutes: number; labourCentimes: number | null }[];
    usages: { qtyBase: string; status: string; valueCentimes: number | null }[];
  };

  it('runs.get: minutes for every member, labour only with costs.view, output value with costs.view AND stock_value.view', async () => {
    const own = await data<RunGet>('runs.get', tok(L, 'owner'), { runId: run });
    const sm = await t.asUser(as(L, 'owner'), (q) =>
      q<{ m: string; l: string }>('SELECT sum(minutes)::text AS m, sum(labour_centimes)::text AS l FROM app.run_step_minutes($1)', [run]),
    );
    expect(own).toMatchObject({ status: 'closed', outputQty: '2.000', minutes: Number(sm[0]!.m), labourCentimes: Number(sm[0]!.l) });
    expect(own.minutes).toBe(60);
    expect(own.steps.find((s) => s.stepId === L.prod.s1)!.minutes).toBe(60);
    expect(own.steps.find((s) => s.stepId === L.prod.s2)!.minutes).toBe(0);
    expect(own.work).toHaveLength(1);
    expect(own.usages).toEqual([expect.objectContaining({ qtyBase: '2.000', status: 'confirmed' })]);
    expect(own.usages[0]!.valueCentimes).toBeLessThan(0);
    const out = await sql<{ v: string }>(
      'SELECT m.value_centimes::text AS v FROM production_runs r JOIN stock_movements m ON m.id = r.output_movement_id WHERE r.id = $1',
      [run],
    );
    expect(own.outputValueCentimes).toBe(Number(out[0]!.v));

    // finance: costs.view AND (0230, with ledger.view) stock_value.view -> labour and output value like the owner.
    const fin = await data<RunGet>('runs.get', tok(L, 'finance'), { runId: run });
    expect([fin.minutes, fin.labourCentimes, fin.outputValueCentimes]).toEqual([60, Number(sm[0]!.l), Number(out[0]!.v)]);
    const times = await t.asUser(as(L, 'worker'), (q) => q<{ m: string }>('SELECT sum(minutes)::text AS m FROM app.run_step_times($1)', [run]));
    expect(Number(times[0]!.m)).toBe(Number(sm[0]!.m));
    for (const role of ['admin', 'worker', 'magasin'] as const) {
      const r = await data<RunGet>('runs.get', tok(L, role), { runId: run });
      expect([role, r.minutes, r.steps.find((x) => x.stepId === L.prod.s1)!.minutes, r.work.map((w) => w.minutes)]).toEqual([role, 60, 60, [60]]);
      expect([role, r.labourCentimes, r.work.map((w) => w.labourCentimes), r.outputValueCentimes]).toEqual([role, null, [null], null]);
      expect(JSON.stringify(r)).not.toMatch(/"labourCentimes":d/);
    }
    expect((await data<RunGet>('runs.get', tok(L, 'admin'), { runId: run })).usages[0]!.valueCentimes).toBeNull();
    expect(await data('runs.get', tok(B, 'owner'), { runId: run })).toBeNull();
  });

  it('runs.list counts = production_runs; products.get = product, steps, stock item, run counts; B -> null', async () => {
    const p = await data<Page<{ id: string }>>('runs.list', tok(L, 'worker'), { filters: ['closed'], groupBy: 'status' });
    const n = await sql<{ n: number }>(`SELECT count(*)::int AS n FROM production_runs WHERE company_id = $1 AND status = 'closed'`, [L.co.companyId]);
    expect(p.total).toBe(n[0]!.n);
    expect(p.rows.map((r) => r.id)).toContain(run);
    expect((await data<Page<unknown>>('runs.list', tok(B, 'owner'))).total).toBe(0);
    const g = await data<{ steps: { id: string }[]; stockItem: { id: string }; runs: { closed: number; open: number } }>('products.get', tok(L, 'worker'), {
      productId: L.prod.product,
    });
    expect(g.steps.map((s) => s.id)).toEqual([L.prod.s1, L.prod.s2]);
    expect(g.stockItem.id).toBe(L.chair);
    expect(g.runs).toMatchObject({ closed: 1, open: 0 });
    expect(await data('products.get', tok(B, 'owner'), { productId: L.prod.product })).toBeNull();
  });
});
