// X1-005 + R2-T05-002 (0402):
//   - Step-up PIN (401 pin_required with stale PIN) on all newly gated money-touching ops.
//   - stock.post replay safety with clientEventId (same payload -> same id, no double post; other payload -> 400 invalid_event).
//   - Worker read rights: 403 forbidden_role on runs.list/get, stock.on_hand/items/reorder, items.get,
//     batches.list/suggest, members.pick, ai.budget, ai_connectors.settings, personal employees.faces;
//     items.list nulls qtyBase; locations.list hides chantier site stores; tasks.list/get shows only
//     worker's own assigned task; shopfloor.board, usages.propose, and shop employees.faces still work.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  seedCatalog,
  seedCompany,
  seedPartners,
  seedProduction,
  type Role,
  type SeededCatalog,
  type SeededCompany,
  type SeededPartners,
  type SeededProduction,
} from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig } from './helpers.js';

let t: TestDb;
let A: SeededCompany;
let cat: SeededCatalog;
let prod: SeededProduction;
let partners: SeededPartners;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let shopUser = '';
let runId = '';
let siteId = '';
let regProject = '';
let taskMine = '';
let taskOther = '';

const contexts = new Map<string, { ctx: Omit<Session, 'pinVerifiedAt'>; fresh: boolean }>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  if (!c) return null;
  return { ...c.ctx, pinVerifiedAt: c.ctx.isShop ? null : new Date(Date.now() - (c.fresh ? 0 : 10 * 60_000)) };
};
const tok = (role: Role, fresh = true): string => {
  const k = `${A.companyId}.${role}.${fresh}`;
  contexts.set(k, { ctx: { userId: A.userIds[role], companyId: A.companyId, deviceId: A.deviceId, isShop: false }, fresh });
  return k;
};
const SHOP = 'shop-x1-005';

async function call(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await call(name, token, payload);
  if (r.status !== 200) throw new Error(`${name}: ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}

beforeAll(async () => {
  t = await createTestDb();
  A = await seedCompany(t, 'X1-005 Co');
  cat = await seedCatalog(t, A.companyId);
  prod = await seedProduction(t, A.companyId);
  partners = await seedPartners(t, A);
  await t.asAdmin(async (q) => {
    const u = await q<{ id: string }>(`INSERT INTO users (display_name, is_shop_account) VALUES ('Shop X1-005', true) RETURNING id::text AS id`);
    shopUser = u[0]!.id;
    await q('INSERT INTO memberships (company_id, user_id, role_id) VALUES ($1, $2, $3)', [A.companyId, shopUser, A.roleIds.worker]);
  });
  contexts.set(SHOP, { ctx: { userId: shopUser, companyId: A.companyId, deviceId: A.deviceId, isShop: true }, fresh: false });

  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions });
  await app.ready();

  const owner = tok('owner', true);
  // Seed stock, a production run, a chantier (creates a 'site' location), and a project with 2 tasks.
  await data('stock.post', owner, {
    clientEventId: randomUUID(),
    itemId: cat.wood,
    locationId: cat.warehouse,
    type: 'opening',
    qtyBase: 50,
    totalValueCentimes: 50_000,
  });
  runId = (await data<{ id: string }>('runs.create', owner, { productId: prod.product, quantity: 2 })).id;
  siteId = (await data<{ id: string }>('chantiers.create', owner, { clientEventId: randomUUID(), name: 'Chantier Privé' })).id;
  regProject = (await data<{ id: string }>('projects.create', owner, { clientEventId: randomUUID(), name: 'Projet Atelier' })).id;

  const workerEmp = (
    await data<{ id: string }>('employees.save', owner, {
      displayName: 'Ouvrier Assigné',
      facePhotoPath: `file:${randomUUID()}`,
      userId: A.userIds.worker,
    })
  ).id;
  taskMine = (await data<{ id: string }>('tasks.create', owner, { clientEventId: randomUUID(), projectId: regProject, title: 'Ma tâche', assigneeIds: [workerEmp] })).id;
  taskOther = (await data<{ id: string }>('tasks.create', owner, { clientEventId: randomUUID(), projectId: regProject, title: 'Autre tâche', assigneeIds: [prod.e1] })).id;
});

afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('X1-005 Part A: stale PIN -> 401 pin_required on all money-touching ops', () => {
  const staleOwner = () => tok('owner', false);
  const cases: [string, () => object][] = [
    ['employees.set_wage', () => ({ employeeId: prod.e1, hourlyCostCentimes: 5000 })],
    ['stock.post', () => ({ clientEventId: randomUUID(), itemId: cat.wood, locationId: cat.warehouse, type: 'receipt', qtyBase: 1, totalValueCentimes: 100 })],
    ['discount_limits.set', () => ({ roleId: A.roleIds.rep, userId: null, maxDiscountBp: 500 })],
    ['price_lists.save', () => ({ name: 'Tarif Stale' })],
    ['price_lists.archive', () => ({ id: randomUUID() })],
    ['price_list_rules.save', () => ({ priceListId: randomUUID(), itemId: cat.wood, minQty: 1, fixedPriceCentimes: 1000 })],
    ['price_list_rules.delete', () => ({ id: randomUUID() })],
    ['customer_prices.save', () => ({ customerId: partners.customer, itemId: cat.wood, priceCentimes: 1000 })],
    ['customer_prices.delete', () => ({ id: randomUUID() })],
    ['customers.set_price_list', () => ({ customerId: partners.customer, priceListId: null })],
    ['attendance.sheet_validate', () => ({ sheetId: randomUUID() })],
    ['guarantees.mark_released', () => ({ guaranteeId: randomUUID() })],
    ['guarantees.mark_called', () => ({ guaranteeId: randomUUID(), note: 'called' })],
    ['amendments.approve', () => ({ amendmentId: randomUUID() })],
    ['decomptes.record_approved', () => ({ decompteId: randomUUID(), approvedOn: '2026-03-10', buyerNetCumCentimes: 100 })],
  ];

  for (const [opName, payload] of cases) {
    it(`${opName} with stale PIN -> 401 pin_required`, async () => {
      const r = await call(opName, staleOwner(), payload());
      expect(r).toEqual({ status: 401, body: { code: 'pin_required' } });
    });
  }
});

describe('R2-T05-002: stock.post replay safety with clientEventId', () => {
  it('replaying same clientEventId + same body returns same movement id without double-posting; different body -> 400 invalid_event', async () => {
    const owner = tok('owner', true);
    const ev = randomUUID();
    const body = { clientEventId: ev, itemId: cat.wood, locationId: cat.warehouse, type: 'receipt', qtyBase: 10, totalValueCentimes: 10_000 };

    const first = await data<{ id: string }>('stock.post', owner, body);
    const again = await data<{ id: string }>('stock.post', owner, body);
    expect(again.id).toBe(first.id);

    // Total wood qty should be 50 (initial) + 10 (posted once) = 60, not 70.
    const items = await data<{ id: string; qtyBase: string | null }[]>('items.list', owner, {});
    expect(Number(items.find((i) => i.id === cat.wood)!.qtyBase)).toBe(60);

    // Same clientEventId with different qty -> 400 invalid_event.
    const diff = await call('stock.post', owner, { ...body, qtyBase: 11 });
    expect(diff).toEqual({ status: 400, body: { code: 'invalid_event' } });
  });
});

describe('X1-005 Part B: worker read rights restricted to job essentials', () => {
  const workerForbidden: [string, () => object][] = [
    ['runs.list', () => ({})],
    ['runs.get', () => ({ runId })],
    ['stock.on_hand', () => ({})],
    ['stock.items', () => ({})],
    ['items.get', () => ({ itemId: cat.wood })],
    ['stock.reorder', () => ({})],
    ['batches.list', () => ({})],
    ['batches.suggest', () => ({ itemId: cat.wood, locationId: cat.warehouse, qtyBase: 1 })],
    ['members.pick', () => ({ q: null })],
    ['ai.budget', () => ({})],
    ['ai_connectors.settings', () => ({})],
    ['employees.faces', () => ({})],
  ];

  for (const [opName, payload] of workerForbidden) {
    it(`personal worker -> 403 forbidden_role on ${opName}`, async () => {
      const r = await call(opName, tok('worker', true), payload());
      expect(r).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    });
  }

  it('items.list: worker gets catalog metadata with qtyBase=null and salePriceCentimes=null; owner gets qtyBase', async () => {
    const wItems = await data<{ id: string; name: string; qtyBase: string | null; salePriceCentimes: number | null }[]>('items.list', tok('worker', true), {});
    const wWood = wItems.find((i) => i.id === cat.wood)!;
    expect(wWood).toBeTruthy();
    expect(wWood.qtyBase).toBeNull();
    expect(wWood.salePriceCentimes).toBeNull();

    const oItems = await data<{ id: string; qtyBase: string | null }[]>('items.list', tok('owner', true), {});
    expect(Number(oItems.find((i) => i.id === cat.wood)!.qtyBase)).toBeGreaterThan(0);
  });

  it('locations.list: worker never sees chantier site stores; owner does', async () => {
    const wLocs = await data<{ id: string; kind: string }[]>('locations.list', tok('worker', true), {});
    expect(wLocs.some((l) => l.kind === 'site')).toBe(false);

    const oLocs = await data<{ id: string; kind: string }[]>('locations.list', tok('owner', true), {});
    expect(oLocs.some((l) => l.kind === 'site')).toBe(true);
    expect(siteId).toBeTruthy();
  });

  it('tasks.list & tasks.get: worker sees only own assigned task, never sibling tasks on the same project', async () => {
    const w = tok('worker', true);
    const list = await data<{ rows: { id: string }[]; total: number }>('tasks.list', w, {});
    expect(list.rows.map((r) => r.id)).toEqual([taskMine]);
    expect(list.total).toBe(1);

    expect(await data('tasks.get', w, { taskId: taskMine })).toMatchObject({ id: taskMine, title: 'Ma tâche' });
    expect(await data('tasks.get', w, { taskId: taskOther })).toBeNull();
  });

  it('worker still works on shopfloor.board & usages.propose; shop phone still reads employees.faces', async () => {
    const w = tok('worker', true);
    const board = await data<{ runId: string }[]>('shopfloor.board', w, {});
    expect(board.some((r) => r.runId === runId)).toBe(true);

    const proposed = await data<{ id: string }>('usages.propose', w, {
      clientEventId: randomUUID(),
      runId,
      itemId: cat.wood,
      unitId: cat.piece,
      qty: 1,
      direction: 'used',
      employeeId: prod.e1,
    });
    expect(proposed.id).toBeTruthy();

    // Shared shop phone can still list employee faces for "Qui êtes-vous ?".
    const faces = await data<{ id: string }[]>('employees.faces', SHOP, {});
    expect(faces.length).toBeGreaterThan(0);
  });
});
