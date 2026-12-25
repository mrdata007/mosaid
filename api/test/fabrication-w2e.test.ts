// W2-E Fabrication through the API (0680-0682): a run made for a store (the board gives it to the
// phone, runs.get names it), the office enters a line on the run (usages.add), the lots picker
// (usages.lots), a return confirmed into the run's lot, close with a new lot number (runs.close
// outputBatchNumber + outputExpiryDate), cancel (runs.cancel) and the refusal codes, runs.get without
// inactive steps that have no minutes, products.get stockItem.tracksBatches.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let C: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let shopUser = '';
let varnish = '';
let lot1 = '';

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: c.isShop ? null : new Date() } : null;
};
const tokFor = (userId: string, shop = false) => {
  const k = `${userId}.${shop}`;
  contexts.set(k, { userId, companyId: C.co.companyId, deviceId: C.co.deviceId, isShop: shop });
  return k;
};
const tok = (role: Role) => tokFor(C.co.userIds[role]);
const shop = () => tokFor(shopUser, true);
async function call(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await call(name, token, payload);
  if (r.status !== 200) throw new Error(`${name} ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}
const newRun = async (locationId: string | null = null) =>
  (await data<{ id: string }>('runs.create', tok('owner'), { clientEventId: randomUUID(), productId: C.prod.product, quantity: 1, locationId })).id;

beforeAll(async () => {
  t = await createTestDb();
  C = await seedInvoicing(t, 'Atelier Bois W2E');
  shopUser = (await t.asUser(C.as('owner'), (q) => q<{ id: string }>(`SELECT app.create_shop_account('Atelier', $1)::text AS id`, [C.co.roleIds.worker])))[0]!.id;
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig({}), sessions: mirrorSessions(sessions) });
  await app.ready();
  // VARNISH tracks lots: L1 5 pieces for 5000 in the van store
  const ids = await t.asAdmin(async (q) => {
    const item = (
      await q<{ id: string }>(
        `INSERT INTO items (company_id, code, name, photo_path, base_unit_id, tracks_batches) VALUES ($1, 'VARNISH', 'Vernis', 'test/v.jpg', $2, true) RETURNING id::text AS id`,
        [C.co.companyId, C.cat.piece],
      )
    )[0]!.id;
    const b = (await q<{ id: string }>(`INSERT INTO batches (company_id, item_id, batch_number, expiry_date) VALUES ($1, $2, 'L1', app.today() + 90) RETURNING id::text AS id`, [C.co.companyId, item]))[0]!.id;
    return { item, b };
  });
  varnish = ids.item;
  lot1 = ids.b;
  await t.asUser(C.as('owner'), (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, $3, 'receipt', 5, 5000, 'test', NULL)`, [varnish, C.cat.vehicle, lot1]));
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('W2-E fabrication ops', () => {
  it('a run for the van store: the board and runs.get give the store', async () => {
    const run = await newRun(C.cat.vehicle);
    const board = await data<{ runId: string; locationId: string | null }[]>('shopfloor.board', shop());
    expect(board.find((r) => r.runId === run)?.locationId).toBe(C.cat.vehicle);
    const r = await data<{ locationId: string | null; locationName: string | null; cancelReason: string | null }>('runs.get', tok('owner'), { runId: run });
    expect(r.locationId).toBe(C.cat.vehicle);
    expect(r.locationName).not.toBeNull();
    expect(r.cancelReason).toBeNull();
    expect((await call('runs.create', tok('owner'), { productId: C.prod.product, quantity: 1, locationId: C.cat.damaged })).body.code).toBe('invalid_movement');
  });

  it('office entry, the lot picker and a return into the run lot (usages.add / usages.lots / usages.confirm)', async () => {
    const run = await newRun(C.cat.vehicle);
    const used = await data<{ id: string; status: string }>('usages.add', tok('owner'), {
      clientEventId: randomUUID(),
      runId: run,
      itemId: varnish,
      unitId: C.cat.piece,
      qty: 2,
      direction: 'used',
      employeeId: C.prod.e1,
    });
    expect(used.status).toBe('confirmed');
    const lots = await data<{ batchId: string; batchNumber: string; outQtyBase: string }[]>('usages.lots', tok('owner'), { runId: run, itemId: varnish });
    // 5 received in the van, 2 out on the run: 3 left in stock
    expect(lots).toEqual([expect.objectContaining({ batchId: lot1, batchNumber: 'L1', outQtyBase: '2.000', stockQtyBase: '3.000' })]);
    // the shop phone returns 1 into the run's store; the office confirms without naming the lot
    const back = (
      await data<{ id: string }>('usages.propose', shop(), {
        clientEventId: randomUUID(),
        runId: run,
        itemId: varnish,
        unitId: C.cat.piece,
        qty: 1,
        direction: 'returned',
        employeeId: C.prod.e1,
        locationId: C.cat.vehicle,
      })
    ).id;
    expect(await data<{ status: string }>('usages.confirm', tok('owner'), { usageId: back })).toEqual({ status: 'confirmed' });
    const level = await t.asAdmin((q) => q<{ q: string }>('SELECT qty_base::text AS q FROM stock_levels WHERE item_id = $1 AND batch_id = $2 AND location_id = $3', [varnish, lot1, C.cat.vehicle]));
    expect(level[0]!.q).toBe('4.000');
    // a lot for an item without lots
    const wood = (
      await data<{ id: string }>('usages.propose', shop(), { clientEventId: randomUUID(), runId: run, itemId: C.cat.wood, unitId: C.cat.piece, qty: 1, direction: 'returned', employeeId: C.prod.e1 })
    ).id;
    expect((await call('usages.confirm', tok('owner'), { usageId: wood, batchId: lot1 })).body.code).toBe('invalid_event');
    // the shop phone may not use the office ops
    for (const [name, body] of [
      ['usages.lots', { runId: run, itemId: varnish }],
      ['usages.add', { clientEventId: randomUUID(), runId: run, itemId: varnish, unitId: C.cat.piece, qty: 1, direction: 'used', employeeId: C.prod.e1 }],
      ['runs.cancel', { runId: run, reason: 'x' }],
    ] as const) {
      expect((await call(name, shop(), body)).status).toBe(403);
    }
  });

  it('runs.split links both orders, refuses shop and stale removal, and never replays twice', async () => {
    const runId = await newRun(C.cat.vehicle);
    const body = { clientEventId: randomUUID(), runId, expectedQuantity: 1, quantity: 0.125, reason: ' seconde série ' };
    expect((await call('runs.split', shop(), body)).status).toBe(403);
    expect((await call('runs.split', tok('owner'), { ...body, reason: ' ' })).body.code).toBe('invalid_input');
    const { id } = await data<{ id: string }>('runs.split', tok('owner'), body);
    expect(await data('runs.split', tok('owner'), body)).toEqual({ id });
    expect(await data('runs.get', tok('owner'), { runId })).toMatchObject({
      quantity: '0.875', canReplan: true, splitChildren: [{ id, quantity: '0.125', status: 'open' }],
    });
    expect(await data('runs.get', tok('owner'), { runId: id })).toMatchObject({
      quantity: '0.125', locationId: C.cat.vehicle, splitFromId: runId, splitReason: 'seconde série',
    });
    const remove = { runId, reason: 'annulé', untouchedQuantity: 1 };
    expect((await call('runs.cancel', tok('owner'), remove)).status).toBe(409);
    await data('runs.cancel', tok('owner'), { ...remove, untouchedQuantity: 0.875 });
    expect(await data('runs.get', tok('owner'), { runId })).toMatchObject({ status: 'cancelled', canReplan: false });
  });

  it('usages.confirm: batchId absent keeps the lot on the line, null = automatic; usages.to_confirm gives the stored lot', async () => {
    const run = await newRun(C.cat.vehicle);
    const u = (
      await data<{ id: string }>('usages.propose', shop(), {
        clientEventId: randomUUID(), runId: run, itemId: varnish, unitId: C.cat.piece, qty: 9, direction: 'used', employeeId: C.prod.e1, locationId: C.cat.vehicle,
      })
    ).id;
    await t.asAdmin((q) => q('UPDATE material_usages SET batch_id = $1 WHERE id = $2', [lot1, u]));
    const waiting = await data<{ id: string; batchId: string | null }[]>('usages.to_confirm', tok('owner'));
    expect(waiting.find((w) => w.id === u)?.batchId).toBe(lot1);
    // 9 > what L1 holds: short with the stored lot, and still short (only one lot) automatically, the lot cleared
    expect(await data<{ status: string }>('usages.confirm', tok('owner'), { usageId: u })).toEqual({ status: 'needs_check' });
    expect((await t.asAdmin((q) => q<{ b: string | null }>('SELECT batch_id::text AS b FROM material_usages WHERE id = $1', [u])))[0]!.b).toBe(lot1);
    expect(await data<{ status: string }>('usages.confirm', tok('owner'), { usageId: u, batchId: null })).toEqual({ status: 'needs_check' });
    expect((await t.asAdmin((q) => q<{ b: string | null }>('SELECT batch_id::text AS b FROM material_usages WHERE id = $1', [u])))[0]!.b).toBeNull();
    await data('usages.reject', tok('owner'), { usageId: u });
  });

  it('runs.cancel: a confirmed line -> 409 run_has_usage; a clean run -> cancelled with its reason; again -> invalid_transition', async () => {
    const busy = await newRun();
    await data('usages.add', tok('owner'), { clientEventId: randomUUID(), runId: busy, itemId: C.cat.wood, unitId: C.cat.piece, qty: 1, direction: 'returned', employeeId: C.prod.e1 });
    const refused = await call('runs.cancel', tok('owner'), { runId: busy, reason: 'erreur' });
    expect([refused.status, refused.body.code]).toEqual([409, 'run_has_usage']);
    const run = await newRun();
    await data('runs.cancel', tok('owner'), { runId: run, reason: ' créé deux fois ' });
    const r = await data<{ status: string; cancelReason: string | null }>('runs.get', tok('owner'), { runId: run });
    expect(r).toMatchObject({ status: 'cancelled', cancelReason: 'créé deux fois' });
    expect((await call('runs.cancel', tok('owner'), { runId: run, reason: 'x' })).body.code).toBe('invalid_transition');
    expect((await call('runs.cancel', tok('owner'), { runId: run, reason: '  ' })).body.code).toBe('invalid_input');
  });

  it('runs.close with a new lot number + expiry on a lot-tracked finished item; another expiry -> 409 batch_expiry_conflict', async () => {
    const chair = await t.asAdmin(async (q) => {
      const id = (
        await q<{ id: string }>(
          `INSERT INTO items (company_id, code, name, photo_path, base_unit_id, tracks_batches) VALUES ($1, 'TABLE', 'Table', 'test/t.jpg', $2, true) RETURNING id::text AS id`,
          [C.co.companyId, C.cat.piece],
        )
      )[0]!.id;
      await q('UPDATE products SET stock_item_id = $1 WHERE id = $2', [id, C.prod.product]);
      return id;
    });
    const p = await data<{ stockItem: { id: string; tracksBatches: boolean } | null }>('products.get', tok('owner'), { productId: C.prod.product });
    expect(p.stockItem).toMatchObject({ id: chair, tracksBatches: true });
    const run = await newRun();
    expect((await call('runs.close', tok('owner'), { runId: run, outputQty: 1 })).body.code).toBe('batch_required');
    expect((await call('runs.close', tok('owner'), { runId: run, outputQty: 1, outputExpiryDate: '2027-01-01' })).body.code).toBe('invalid_input');
    // G11 (0931): nothing recorded against this run -> 409 run_no_cost (no lot made); with a typed cost it closes at that value
    const noCost = await call('runs.close', tok('owner'), { runId: run, outputQty: 1, outputBatchNumber: 'TB-01', outputExpiryDate: '2027-03-31' });
    expect([noCost.status, noCost.body.code]).toEqual([409, 'run_no_cost']);
    expect((await call('runs.close', tok('owner'), { runId: run, outputQty: 1, outputBatchNumber: 'TB-01', declaredCostCentimes: 0 })).body.code).toBe('invalid_input');
    await data('runs.close', tok('owner'), { runId: run, outputQty: 1, outputBatchNumber: 'TB-01', outputExpiryDate: '2027-03-31', declaredCostCentimes: 25000 });
    expect((await data<{ outputValueCentimes: number | null }>('runs.get', tok('owner'), { runId: run })).outputValueCentimes).toBe(25000);
    const lot = await t.asAdmin((q) => q<{ e: string; q: string }>(`SELECT b.expiry_date::text AS e, l.qty_base::text AS q FROM batches b JOIN stock_levels l ON l.batch_id = b.id WHERE b.item_id = $1 AND b.batch_number = 'TB-01'`, [chair]));
    expect(lot).toEqual([{ e: '2027-03-31', q: '1.000' }]);
    const again = await newRun();
    const conflict = await call('runs.close', tok('owner'), { runId: again, outputQty: 1, outputBatchNumber: 'TB-01', outputExpiryDate: '2027-04-30' });
    expect([conflict.status, conflict.body.code]).toEqual([409, 'batch_expiry_conflict']);
    await t.asAdmin((q) => q('UPDATE products SET stock_item_id = NULL WHERE id = $1', [C.prod.product]));
  });

  it('runs.list: search by project name (the Fabrication button of the project form)', async () => {
    const prj = (await t.asUser(C.as('owner'), (q) => q<{ id: string }>(`SELECT app.create_project('Cuisine Cèdre', 'test/c.jpg')::text AS id`)))[0]!.id;
    const run = (await data<{ id: string }>('runs.create', tok('owner'), { clientEventId: randomUUID(), productId: C.prod.product, quantity: 1, projectId: prj })).id;
    // by the project's id (exact), not its name
    const page = await data<{ rows: { id: string }[] }>('runs.list', tok('owner'), { filters: [], search: { field: 'project', text: prj } });
    expect(page.rows.map((r) => r.id)).toEqual([run]);
    const byName = await data<{ rows: { id: string }[] }>('runs.list', tok('owner'), { filters: [], search: { field: 'project', text: 'cèdre' } });
    expect(byName.rows).toEqual([]);
    // the project form counts them (production.manage / production.confirm), null for the others
    expect((await data<{ runCount: number | null }>('projects.get', tok('owner'), { projectId: prj })).runCount).toBe(1);
    expect((await data<{ runCount: number | null }>('projects.get', tok('ventes'), { projectId: prj })).runCount).toBeNull();
  });

  it('runs.get: an inactive step without minutes is left out; work rows come in step order', async () => {
    const run = await newRun();
    // S2 then S1 work (S2 first in time), then S2 deactivated: it has minutes, so it stays
    for (const step of [C.prod.s2, C.prod.s1]) {
      await data('steps.record', shop(), { clientEventId: randomUUID(), runId: run, stepId: step, employeeId: C.prod.e1, kind: 'start', deviceAt: new Date(Date.now() - 120_000).toISOString() });
      await data('steps.record', shop(), { clientEventId: randomUUID(), runId: run, stepId: step, employeeId: C.prod.e1, kind: 'finish', deviceAt: new Date(Date.now() - 60_000).toISOString() });
    }
    const s3 = await t.asAdmin(
      async (q) =>
        (await q<{ id: string }>(`INSERT INTO product_steps (company_id, product_id, position, name, photo_path, active) VALUES ($1, $2, 3, 'S3', 'test/s3.jpg', false) RETURNING id::text AS id`, [C.co.companyId, C.prod.product]))[0]!.id,
    );
    const r = await data<{ steps: { stepId: string }[]; work: { stepId: string }[] }>('runs.get', tok('owner'), { runId: run });
    expect(r.steps.map((s) => s.stepId)).not.toContain(s3);
    expect(r.steps.map((s) => s.stepId)).toEqual([C.prod.s1, C.prod.s2]);
    expect(r.work.map((w) => w.stepId)).toEqual([C.prod.s1, C.prod.s2]);
  });
});
