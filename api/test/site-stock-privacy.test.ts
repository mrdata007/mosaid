// 0170 through the API: every read that exposes site store quantities, for a site-scoped caller
// (the chef_chantier template, member of site A; a member-only custom role) versus office roles
// (owner, magasin, admin: unchanged). Site B's store never shows up for the chief, its quantity is not
// in the chief's totals; the office roles still see both sites.
//   stock.on_hand, stock.moves, stock.items, items.get, items.list, stock.reorder, transfers.list,
//   transfers.get, batches.list, batches.suggest; locationId of site B -> 404 for the chief (0104).
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb, type UserCtx } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig } from './helpers.js';

let t: TestDb;
let C: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let storeA = '';
let storeB = '';
let glue = '';
let lot = '';
let transferA = '';
let transferB = '';
let pointeur = ''; // member-only custom role (stock.view_movements, no site code), member of A

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tokUser = (userId: string) => {
  const k = `${C.co.companyId}.${userId}`;
  contexts.set(k, { userId, companyId: C.co.companyId, deviceId: C.co.deviceId, isShop: false });
  return k;
};
const tok = (role: Role) => tokUser(C.co.userIds[role]);
async function call(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await call(name, token, payload);
  if (r.status !== 200) throw new Error(`${name} ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}
type Page<R> = { rows: R[]; total: number };
const as = (role: Role): UserCtx => ({ userId: C.co.userIds[role], companyId: C.co.companyId });
const OFFICE: Role[] = ['owner', 'magasin', 'admin'];
const chiefs = () => [tok('chef_chantier'), tokUser(pointeur)];

beforeAll(async () => {
  t = await createTestDb();
  C = await seedInvoicing(t, 'BTP Khenifra');
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions });
  await app.ready();
  const o = tok('owner');
  const siteA = (await data<{ id: string }>('chantiers.create', o, { clientEventId: randomUUID(), name: 'Villa Aguelmam', siteMode: 'suivi', lots: [] })).id;
  const siteB = (await data<{ id: string }>('chantiers.create', o, { clientEventId: randomUUID(), name: 'Pont Oum Er-Rbia', siteMode: 'suivi', lots: [] })).id;
  storeA = (await data<{ siteLocationId: string }>('chantiers.get', o, { projectId: siteA })).siteLocationId;
  storeB = (await data<{ siteLocationId: string }>('chantiers.get', o, { projectId: siteB })).siteLocationId;
  // a batch-tracked item: one lot, 6 at site A, 9 at site B, 5 at the depot
  glue = (
    await t.asAdmin((q) =>
      q<{ id: string }>(`INSERT INTO items (company_id, code, name, photo_path, base_unit_id, tracks_batches) VALUES ($1, 'COLLE', 'Colle', 'test/c.jpg', $2, true) RETURNING id::text AS id`, [
        C.co.companyId,
        C.cat.piece,
      ]),
    )
  )[0]!.id;
  lot = (await t.asAdmin((q) => q<{ id: string }>(`INSERT INTO batches (company_id, item_id, batch_number) VALUES ($1, $2, 'LOT-K') RETURNING id::text AS id`, [C.co.companyId, glue])))[0]!.id;
  await t.asUser(as('owner'), async (q) => {
    await q(`SELECT app.post_stock_movement($1, $2, NULL, 'receipt', 100, 100000, 'test', NULL)`, [C.cat.wood, C.cat.warehouse]);
    await q(`SELECT app.post_stock_movement($1, $2, $3, 'opening', 20, 2000, 'test', NULL)`, [glue, C.cat.warehouse, lot]);
    await q('SELECT app.transfer_stock($1, $2, $3, NULL, 7)', [C.cat.wood, C.cat.warehouse, storeA]);
    await q('SELECT app.transfer_stock($1, $2, $3, NULL, 11)', [C.cat.wood, C.cat.warehouse, storeB]);
    await q('SELECT app.transfer_stock($1, $2, $3, $4, 6)', [glue, C.cat.warehouse, storeA, lot]);
    await q('SELECT app.transfer_stock($1, $2, $3, $4, 9)', [glue, C.cat.warehouse, storeB, lot]);
  });
  const tid = async (loc: string) =>
    (await t.asAdmin((q) => q<{ id: string }>(`SELECT transfer_id::text AS id FROM stock_movements WHERE location_id = $1 AND item_id = $2 AND movement_type = 'transfer_in'`, [loc, C.cat.wood])))[0]!.id;
  transferA = await tid(storeA);
  transferB = await tid(storeB);
  const role = (await t.asUser(as('owner'), (q) => q<{ id: string }>(`SELECT app.create_role('Pointeur K')::text AS id`)))[0]!.id;
  await t.asUser(as('owner'), (q) => q(`SELECT app.set_role_permissions($1, '{stock.view_movements}')`, [role]));
  pointeur = (await t.asUser(as('owner'), (q) => q<{ id: string }>(`SELECT app.create_member('Pointeur K', '+212600000981', $1, $2)::text AS id`, [role, `file:${randomUUID()}`])))[0]!.id;
  await data('chantiers.set_members', o, {
    projectId: siteA,
    members: [
      { userId: C.co.userIds.chef_chantier, role: 'chef' },
      { userId: pointeur, role: 'lecture' },
    ],
  });
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('stock.on_hand', () => {
  it('chief: site A and depot, never site B; office: both sites', async () => {
    for (const k of chiefs()) {
      const locs = (await data<Page<{ locationId: string }>>('stock.on_hand', k, { limit: 80 })).rows.map((r) => r.locationId);
      expect(locs).toContain(storeA);
      expect(locs).toContain(C.cat.warehouse);
      expect(locs).not.toContain(storeB);
      expect(await call('stock.on_hand', k, { locationId: storeB })).toEqual({ status: 404, body: { code: 'not_found' } });
    }
    for (const r of OFFICE) {
      const locs = (await data<Page<{ locationId: string }>>('stock.on_hand', tok(r), { limit: 80 })).rows.map((x) => x.locationId);
      expect([r, locs.includes(storeA), locs.includes(storeB)]).toEqual([r, true, true]);
      expect((await data<Page<{ qtyBase: string }>>('stock.on_hand', tok(r), { locationId: storeB, search: { field: 'item', text: 'wood' } })).rows.map((x) => x.qtyBase)).toEqual(['11.000']);
    }
  });
});

describe('stock.moves', () => {
  it('chief: no row of site B; office: rows of both sites', async () => {
    for (const k of chiefs()) {
      const p = await data<Page<{ locationId: string | null }>>('stock.moves', k, { limit: 80 });
      expect(p.rows.some((r) => r.locationId === storeA)).toBe(true);
      expect(p.rows.some((r) => r.locationId === storeB)).toBe(false);
      expect(await call('stock.moves', k, { locationId: storeB })).toEqual({ status: 404, body: { code: 'not_found' } });
    }
    for (const r of OFFICE) {
      const p = await data<Page<{ locationId: string | null }>>('stock.moves', tok(r), { limit: 80 });
      expect([r, p.rows.some((x) => x.locationId === storeB)]).toEqual([r, true]);
    }
  });
});

describe('stock.items / items.get / items.list (totals)', () => {
  it('chief: wood = depot 82 + site A 7 = 89; office: 100', async () => {
    const qty = async (k: string) => {
      const items = (await data<Page<{ id: string; qtyBase: string; usableQtyBase: string }>>('stock.items', k, { limit: 80 })).rows.find((r) => r.id === C.cat.wood)!;
      const one = await data<{ qtyBase: string; usableQtyBase: string; movesIn: number | null }>('items.get', k, { itemId: C.cat.wood });
      const list = (await data<{ id: string; qtyBase: string }[]>('items.list', k)).find((r) => r.id === C.cat.wood)!;
      return [items.qtyBase, items.usableQtyBase, one.qtyBase, one.usableQtyBase, list.qtyBase, one.movesIn];
    };
    expect(await qty(tok('chef_chantier'))).toEqual(['89.000', '89.000', '89.000', '89.000', '89.000', 2]); // receipt + transfer in to A
    for (const r of OFFICE) expect([r, ...(await qty(tok(r)))]).toEqual([r, '100.000', '100.000', '100.000', '100.000', '100.000', 3]);
  });
});

describe('stock.reorder', () => {
  it('min 95: the chief sees 89 (below), office roles see 100 (not below)', async () => {
    await t.asAdmin((q) => q('UPDATE items SET min_qty_base = 95 WHERE id = $1', [C.cat.wood]));
    try {
      const find = async (k: string) => (await data<{ itemId: string; qtyBase: string }[]>('stock.reorder', k)).find((r) => r.itemId === C.cat.wood)?.qtyBase ?? null;
      expect(await find(tok('chef_chantier'))).toBe('89.000');
      for (const r of OFFICE) expect([r, await find(tok(r))]).toEqual([r, null]);
    } finally {
      await t.asAdmin((q) => q('UPDATE items SET min_qty_base = 0 WHERE id = $1', [C.cat.wood]));
    }
  });
});

describe('transfers.list / transfers.get', () => {
  it('chief: the depot -> A transfer only; office: both', async () => {
    for (const k of chiefs()) {
      const ids = (await data<Page<{ id: string }>>('transfers.list', k, { limit: 80 })).rows.map((r) => r.id);
      expect(ids).toContain(transferA);
      expect(ids).not.toContain(transferB);
      expect(await data('transfers.get', k, { transferId: transferB })).toBeNull();
      expect(await data<{ id: string } | null>('transfers.get', k, { transferId: transferA })).toMatchObject({ id: transferA, qtyBase: '7.000' });
    }
    for (const r of OFFICE) {
      const ids = (await data<Page<{ id: string }>>('transfers.list', tok(r), { limit: 80 })).rows.map((x) => x.id);
      expect([r, ids.includes(transferA), ids.includes(transferB)]).toEqual([r, true, true]);
      expect(await data<{ id: string } | null>('transfers.get', tok(r), { transferId: transferB })).toMatchObject({ id: transferB, qtyBase: '11.000' });
    }
  });
});

describe('batches.list / batches.suggest', () => {
  it('chief: the lot = depot 5 + A 6 = 11, nothing to suggest in store B; office: 20 and B offered', async () => {
    const lotQty = async (k: string) => (await data<Page<{ id: string; qtyBase: string }>>('batches.list', k, { limit: 80 })).rows.find((r) => r.id === lot)!.qtyBase;
    const suggestB = (k: string) => data<{ batchId: string; qtyBase: string }[]>('batches.suggest', k, { itemId: glue, locationId: storeB, qtyBase: 4 });
    for (const k of chiefs()) {
      expect(await lotQty(k)).toBe('11.000');
      expect(await suggestB(k)).toEqual([]);
      expect(await data<{ batchId: string; qtyBase: string }[]>('batches.suggest', k, { itemId: glue, locationId: storeA, qtyBase: 4 })).toMatchObject([{ batchId: lot, qtyBase: '4.000' }]);
    }
    for (const r of OFFICE) {
      expect([r, await lotQty(tok(r))]).toEqual([r, '20.000']);
      expect([r, (await suggestB(tok(r))).map((x) => [x.batchId, x.qtyBase])]).toEqual([r, [[lot, '4.000']]]);
    }
  });
});
