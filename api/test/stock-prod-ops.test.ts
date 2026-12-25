// SP1 through the API (0102): runs.create / products.save_with_steps / deliveries.create|post|cancel /
// stock.count once per clientEventId (same content -> the first answer, other -> invalid_event),
// FEFO fallback (0755) on stock.transfer / stock.scrap, batch_required on stock.count, transfers.get, names on runs.list /
// runs.get / usages.to_confirm; company wall, permissions (403), PIN (401), plan gate (read-only
// trial -> 403 account_read_only).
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
let L: InvoicingCo;
let B: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let glue = '';
let lot = '';

const contexts = new Map<string, { ctx: Omit<Session, 'pinVerifiedAt'>; fresh: boolean }>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c.ctx, pinVerifiedAt: new Date(Date.now() - (c.fresh ? 0 : 61 * 60_000)) } : null;
};
const tok = (c: InvoicingCo, role: Role, fresh = true) => {
  const k = `${c.co.companyId}.${role}.${fresh}`;
  contexts.set(k, { ctx: { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false }, fresh });
  return k;
};
type Res = { status: number; body: { data?: unknown; code?: string } };
async function op(name: string, token: string, payload: object = {}): Promise<Res> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as Res['body'] };
}
const data = async <T>(name: string, token: string, payload: object = {}): Promise<T> => {
  const r = await op(name, token, payload);
  if (r.status !== 200) throw new Error(`${name}: ${r.status} ${r.body.code}`);
  return r.body.data as T;
};
const code = (r: Res) => [r.status, r.body.code];
const sql = <T>(text: string, params: unknown[] = []) => t.asAdmin((q) => q<T & Record<string, unknown>>(text, params));
const level = async (item: string, loc: string, batch: string | null = null) =>
  (
    await sql<{ q: string }>(
      'SELECT coalesce(sum(qty_base), 0)::text AS q FROM stock_levels WHERE item_id = $1 AND location_id = $2 AND batch_id IS NOT DISTINCT FROM $3::uuid',
      [item, loc, batch],
    )
  )[0]!.q;
const count = async (table: string, c: InvoicingCo) => (await sql<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE company_id = $1`, [c.co.companyId]))[0]!.n;
const photo = () => `file:${randomUUID()}`;

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Atelier SP1');
  B = await seedInvoicing(t, 'Autre SP1');
  await t.asUser(L.as('owner'), (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 20, 200000, 'test', NULL)`, [L.cat.wood, L.cat.warehouse]));
  glue = (
    await sql<{ id: string }>(
      `INSERT INTO items (company_id, code, name, photo_path, base_unit_id, tracks_batches) VALUES ($1, 'GLUE', 'Colle', 'test/g.jpg', $2, true) RETURNING id::text AS id`,
      [L.co.companyId, L.cat.piece],
    )
  )[0]!.id;
  lot = (await sql<{ id: string }>(`INSERT INTO batches (company_id, item_id, batch_number) VALUES ($1, $2, 'LOT-1') RETURNING id::text AS id`, [L.co.companyId, glue]))[0]!.id;
  await t.asUser(L.as('owner'), (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, $3, 'opening', 5, 5000, 'test', NULL)`, [glue, L.cat.warehouse, lot]));
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('runs.create with clientEventId', () => {
  it('same content -> the same run id; other content -> invalid_event; runs.list / runs.get carry projectName and unitCode', async () => {
    const who = tok(L, 'production');
    const body = { clientEventId: randomUUID(), productId: L.prod.product, quantity: 3 };
    const n = await count('production_runs', L);
    const a = await op('runs.create', who, body);
    expect(a.status).toBe(200);
    expect(await op('runs.create', who, body)).toEqual(a);
    expect(code(await op('runs.create', who, { ...body, quantity: 4 }))).toEqual([400, 'invalid_event']);
    expect(await count('production_runs', L)).toBe(n + 1);
    const id = (a.body.data as { id: string }).id;
    const list = await data<{ rows: { id: string; projectName: string | null; unitCode: string | null }[] }>('runs.list', who, {});
    const row = list.rows.find((r) => r.id === id)!;
    // The seeded product P puts the chair item into stock (base unit piece).
    expect(row).toMatchObject({ projectName: null, unitCode: 'piece' });
    expect(await data('runs.get', who, { runId: id })).toMatchObject({ id, projectName: null, unitCode: 'piece' });
  });

  it('without clientEventId it still works (older callers); another company and roles without production.manage refused', async () => {
    expect((await op('runs.create', tok(L, 'owner'), { productId: L.prod.product, quantity: 1 })).status).toBe(200);
    expect(code(await op('runs.create', tok(B, 'owner'), { clientEventId: randomUUID(), productId: L.prod.product, quantity: 1 }))).toEqual([404, 'not_found']);
    expect(code(await op('runs.create', tok(L, 'magasin'), { clientEventId: randomUUID(), productId: L.prod.product, quantity: 1 }))).toEqual([403, 'forbidden_role']);
  });
});

describe('products.save_with_steps', () => {
  it('product and steps in one call; replay returns the same ids and adds nothing; other content -> invalid_event', async () => {
    const who = tok(L, 'owner');
    const body = { clientEventId: randomUUID(), product: { name: 'Banc', photoPath: photo() }, steps: [{ name: 'Couper', photoPath: photo() }, { name: 'Vernir', photoPath: photo() }] };
    const a = await op('products.save_with_steps', who, body);
    expect(a.status).toBe(200);
    const d = a.body.data as { productId: string; stepIds: string[] };
    expect(d.stepIds).toHaveLength(2);
    const steps = await count('product_steps', L);
    expect(await op('products.save_with_steps', who, body)).toEqual(a);
    expect(await count('product_steps', L)).toBe(steps);
    expect(code(await op('products.save_with_steps', who, { ...body, steps: body.steps.slice(0, 1) }))).toEqual([400, 'invalid_event']);
    // Reorder + rename in one write; steps null leaves the steps alone.
    const r = await data<{ stepIds: string[] }>('products.save_with_steps', who, {
      clientEventId: randomUUID(),
      product: { id: d.productId, name: 'Banc long' },
      steps: [{ id: d.stepIds[1] }, { id: d.stepIds[0] }],
    });
    expect(r.stepIds).toEqual([d.stepIds[1], d.stepIds[0]]);
    const n = await data<{ stepIds: string[] }>('products.save_with_steps', who, { clientEventId: randomUUID(), product: { id: d.productId, active: true }, steps: null });
    expect(n.stepIds).toEqual(r.stepIds);
  });

  it('a refused step leaves no product; catalog.edit; another company -> not_found', async () => {
    const who = tok(L, 'owner');
    const n = await count('products', L);
    const r = await op('products.save_with_steps', who, { clientEventId: randomUUID(), product: { name: 'Orphelin', photoPath: photo() }, steps: [{ name: 'Sans photo' }] });
    expect(code(r)).toEqual([400, 'invalid_event']);
    expect(await count('products', L)).toBe(n);
    expect(code(await op('products.save_with_steps', tok(L, 'worker'), { clientEventId: randomUUID(), product: { name: 'X', photoPath: photo() }, steps: [] }))).toEqual([403, 'forbidden_role']);
    expect(code(await op('products.save_with_steps', tok(B, 'owner'), { clientEventId: randomUUID(), product: { id: L.prod.product, name: 'Volé' }, steps: null }))).toEqual([404, 'not_found']);
  });
});

describe('deliveries.create / post / cancel with clientEventId', () => {
  it('create once, post once (stock out once, same number), cancel once (stock back once); PIN on post / cancel', async () => {
    const who = tok(L, 'ventes');
    const before = await level(L.cat.wood, L.cat.warehouse);
    const create = { clientEventId: randomUUID(), customerId: L.p.customer, lines: [{ itemId: L.cat.wood, qty: 2 }], locationId: L.cat.warehouse };
    const c = await op('deliveries.create', who, create);
    expect(c.status).toBe(200);
    expect(await op('deliveries.create', who, create)).toEqual(c);
    expect(code(await op('deliveries.create', who, { ...create, lines: [{ itemId: L.cat.wood, qty: 3 }] }))).toEqual([400, 'invalid_event']);
    const dn = (c.body.data as { id: string }).id;
    const post = { clientEventId: randomUUID(), deliveryNoteId: dn };
    // PIN reduction 2026-12-04: posting asks no PIN (a 61-minute-old PIN posts); cancelling a POSTED note still asks it (WHEN)
    const p = await op('deliveries.post', tok(L, 'ventes', false), post);
    expect(p.status).toBe(200);
    expect(await op('deliveries.post', who, post)).toEqual(p);
    expect(Number(await level(L.cat.wood, L.cat.warehouse))).toBe(Number(before) - 2);
    const cancel = { clientEventId: randomUUID(), deliveryNoteId: dn, reason: 'erreur client' };
    expect(code(await op('deliveries.cancel', tok(L, 'ventes', false), { ...cancel, clientEventId: randomUUID() }))).toEqual([401, 'pin_required']);
    expect(Number(await level(L.cat.wood, L.cat.warehouse))).toBe(Number(before) - 2);
    expect((await op('deliveries.cancel', who, cancel)).status).toBe(200);
    expect((await op('deliveries.cancel', who, cancel)).status).toBe(200);
    expect(code(await op('deliveries.cancel', who, { ...cancel, reason: 'autre' }))).toEqual([400, 'invalid_event']);
    expect(code(await op('deliveries.cancel', who, { ...cancel, clientEventId: post.clientEventId }))).toEqual([400, 'invalid_event']);
    expect(await level(L.cat.wood, L.cat.warehouse)).toBe(before);
  });

  it('another company cannot post or cancel L note; roles without the code -> 403', async () => {
    const dn = (await data<{ id: string }>('deliveries.create', tok(L, 'ventes'), { clientEventId: randomUUID(), customerId: L.p.customer, lines: [{ itemId: L.cat.wood, qty: 1 }], locationId: L.cat.warehouse })).id;
    expect(code(await op('deliveries.post', tok(B, 'owner'), { clientEventId: randomUUID(), deliveryNoteId: dn }))).toEqual([404, 'not_found']);
    expect(code(await op('deliveries.cancel', tok(B, 'owner'), { clientEventId: randomUUID(), deliveryNoteId: dn, reason: 'x' }))).toEqual([404, 'not_found']);
    expect(code(await op('deliveries.create', tok(L, 'worker'), { clientEventId: randomUUID(), customerId: L.p.customer, lines: [{ itemId: L.cat.wood, qty: 1 }] }))).toEqual([403, 'forbidden_role']);
    expect(code(await op('deliveries.post', tok(L, 'worker'), { clientEventId: randomUUID(), deliveryNoteId: dn }))).toEqual([403, 'forbidden_role']);
    // PIN reduction 2026-12-04 (WHEN): a DRAFT note is cancelled without a PIN
    expect(await op('deliveries.cancel', tok(L, 'ventes', false), { clientEventId: randomUUID(), deliveryNoteId: dn, reason: 'brouillon inutile' })).toEqual({ status: 200, body: { data: { ok: true } } });
  });
});

describe('batches on stock.transfer / stock.scrap; transfers.get', () => {
  it('tracked item without batch -> FEFO pick, short stock refused (0755); with its batch -> moved; transfers.get returns the row, null for another company', async () => {
    const who = tok(L, 'owner');
    const base = { itemId: glue, fromLocationId: L.cat.warehouse, toLocationId: L.cat.vehicle, qtyBase: 1 };
    expect(code(await op('stock.transfer', who, { ...base, clientEventId: randomUUID(), qtyBase: 100 }))[1]).toBe('insufficient_stock');
    expect(code(await op('stock.scrap', who, { clientEventId: randomUUID(), itemId: glue, fromLocationId: L.cat.warehouse, qtyBase: 100, reason: 'cassé' }))[1]).toBe('insufficient_stock');
    const tr = await data<{ transferId: string }>('stock.transfer', who, { ...base, clientEventId: randomUUID(), batchId: lot });
    expect([await level(glue, L.cat.warehouse, lot), await level(glue, L.cat.vehicle, lot)]).toEqual(['4.000', '1.000']);
    const got = await data<Record<string, unknown>>('transfers.get', who, { transferId: tr.transferId });
    expect(got).toMatchObject({ id: tr.transferId, itemId: glue, fromLocationId: L.cat.warehouse, toLocationId: L.cat.vehicle, batchId: lot, batchNumber: 'LOT-1', qtyBase: '1.000', toDamaged: false, reason: null });
    const listed = (await data<{ rows: Record<string, unknown>[] }>('transfers.list', who, {})).rows.find((r) => r.id === tr.transferId);
    expect(got).toEqual(listed);
    expect(await data('transfers.get', tok(B, 'owner'), { transferId: tr.transferId })).toBeNull();
    expect(await data('transfers.get', who, { transferId: randomUUID() })).toBeNull();
    expect(code(await op('transfers.get', tok(L, 'worker'), { transferId: tr.transferId }))).toEqual([403, 'forbidden_role']);
  });
});

describe('stock.count', () => {
  it('one adjustment once; same count -> movementId null; other content -> invalid_event; PIN; batch_required', async () => {
    const who = tok(L, 'owner');
    const lvl = Number(await level(L.cat.wood, L.cat.warehouse));
    const body = { clientEventId: randomUUID(), itemId: L.cat.wood, locationId: L.cat.warehouse, countedQtyBase: lvl + 2 };
    // PIN reduction 2026-12-04: a small difference (2 planks) asks no PIN: a 61-minute-old PIN counts
    const a = await op('stock.count', tok(L, 'owner', false), body);
    expect(a.status).toBe(200);
    const m = (a.body.data as { movementId: string | null }).movementId;
    expect(m).not.toBeNull();
    const n = await count('stock_movements', L);
    expect(await op('stock.count', who, body)).toEqual(a);
    expect(code(await op('stock.count', who, { ...body, countedQtyBase: lvl }))).toEqual([400, 'invalid_event']);
    expect(await data('stock.count', who, { ...body, clientEventId: randomUUID() })).toEqual({ movementId: null });
    expect(await count('stock_movements', L)).toBe(n);
    expect(Number(await level(L.cat.wood, L.cat.warehouse))).toBe(lvl + 2);
    expect(code(await op('stock.count', who, { clientEventId: randomUUID(), itemId: glue, locationId: L.cat.warehouse, countedQtyBase: 1 }))[1]).toBe('batch_required');
    expect(await data('stock.count', who, { clientEventId: randomUUID(), itemId: glue, locationId: L.cat.warehouse, batchId: lot, countedQtyBase: 4 })).toEqual({ movementId: null });
    expect(code(await op('stock.count', who, { ...body, clientEventId: randomUUID(), countedQtyBase: -1 }))).toEqual([400, 'invalid_input']);
  });

  it('company wall and permissions: B cannot count L stock; roles without stock.post -> 403', async () => {
    const n = await count('stock_movements', L);
    expect(code(await op('stock.count', tok(B, 'owner'), { clientEventId: randomUUID(), itemId: L.cat.wood, locationId: L.cat.warehouse, countedQtyBase: 0 }))).toEqual([404, 'not_found']);
    for (const role of ['magasin', 'worker', 'finance'] as const) {
      expect([role, code(await op('stock.count', tok(L, role), { clientEventId: randomUUID(), itemId: L.cat.wood, locationId: L.cat.warehouse, countedQtyBase: 0 }))]).toEqual([role, [403, 'forbidden_role']]);
    }
    expect(await count('stock_movements', L)).toBe(n);
  });

  it('plan gate: a read-only trial refuses the new writes (account_read_only), nothing moved', async () => {
    const n = await count('stock_movements', L);
    const runs = await count('production_runs', L);
    await sql(`UPDATE companies SET plan_state = 'trial', trial_ends_on = app._casablanca_day(now()) - 1 WHERE id = $1`, [L.co.companyId]);
    try {
      const who = tok(L, 'owner');
      expect(code(await op('stock.count', who, { clientEventId: randomUUID(), itemId: L.cat.wood, locationId: L.cat.warehouse, countedQtyBase: 0 }))).toEqual([403, 'account_read_only']);
      expect(code(await op('runs.create', who, { clientEventId: randomUUID(), productId: L.prod.product, quantity: 1 }))).toEqual([403, 'account_read_only']);
      expect(code(await op('products.save_with_steps', who, { clientEventId: randomUUID(), product: { id: L.prod.product, name: 'Y' }, steps: null }))).toEqual([403, 'account_read_only']);
      expect(code(await op('deliveries.create', who, { clientEventId: randomUUID(), customerId: L.p.customer, lines: [{ itemId: L.cat.wood, qty: 1 }] }))).toEqual([403, 'account_read_only']);
      // Reads still answer.
      expect((await op('transfers.get', who, { transferId: randomUUID() })).status).toBe(200);
    } finally {
      await sql(`UPDATE companies SET plan_state = 'active' WHERE id = $1`, [L.co.companyId]);
    }
    expect([await count('stock_movements', L), await count('production_runs', L)]).toEqual([n, runs]);
  });
});

describe('usages.to_confirm names', () => {
  it('rows carry the run number / year, item code / name, unit and location name', async () => {
    const run = (await data<{ id: string }>('runs.create', tok(L, 'owner'), { clientEventId: randomUUID(), productId: L.prod.product, quantity: 1 })).id;
    await data('usages.propose', tok(L, 'production'), {
      clientEventId: randomUUID(), runId: run, itemId: L.cat.wood, unitId: L.cat.piece, qty: 2, direction: 'used', employeeId: L.prod.e1, locationId: L.cat.warehouse,
    });
    const r = (await sql<{ number: number; year: number }>('SELECT number, year FROM production_runs WHERE id = $1', [run]))[0]!;
    const rows = await data<Record<string, unknown>[]>('usages.to_confirm', tok(L, 'owner'));
    const row = rows.find((x) => x.runId === run)!;
    expect(row).toMatchObject({ runNumber: r.number, runYear: r.year, itemCode: 'WOOD', unitCode: 'piece', proposedQtyBase: '2.000' });
    expect(typeof row.itemName).toBe('string');
    expect(typeof row.locationName).toBe('string');
    expect(await data<unknown[]>('usages.to_confirm', tok(B, 'owner'))).toEqual([]);
  });
});
