// X1-005 + R2-T05-002 (0402), loosened by 0410 (lead ruling + Ali 2026-11-21 on the PIN):
//   - Step-up PIN (401 pin_required with a stale PIN) only on the rare, high-stakes ops: employees.set_wage,
//     discount_limits.set, guarantees.mark_released / mark_called, amendments.approve,
//     decomptes.record_approved. The routine ones (stock.post, attendance.sheet_validate, price lists,
//     customer prices) ask no PIN.
//   - stock.post replay safety with clientEventId (same payload -> same id, no double post; other payload -> 400 invalid_event).
//   - Worker (production.draft) reads runs.list/get, stock.on_hand/items, batches.list, items.list qtyBase and
//     personal employees.faces again, never money (labour, value, unit cost, sale price: null). Still 403 on
//     items.get, stock.reorder, batches.suggest, members.pick, ai.budget, ai_connectors.settings.
//   - locations.list: chantier stores follow 0230 (hidden only from site-scoped callers): the worker sees them.
//   - tasks.list/get shows only the worker's own assigned task; shopfloor.board, usages.propose and shop
//     employees.faces still work.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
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
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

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
  return { ...c.ctx, pinVerifiedAt: c.ctx.isShop ? null : new Date(Date.now() - (c.fresh ? 0 : 61 * 60_000)) };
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
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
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

describe('X1-005 Part A: stale PIN -> 401 pin_required on the rare, high-stakes ops', () => {
  const staleOwner = () => tok('owner', false);
  const cases: [string, () => object][] = [
    ['employees.set_wage', () => ({ employeeId: prod.e1, hourlyCostCentimes: 5000 })],
    ['discount_limits.set', () => ({ roleId: A.roleIds.rep, userId: null, maxDiscountBp: 500 })],
    ['guarantees.mark_called', () => ({ guaranteeId: randomUUID(), note: 'called' })],
    ['amendments.approve', () => ({ amendmentId: randomUUID() })],
  ];
  // PIN reduction 2026-12-04: status tracking and recording the buyer's figures ask no PIN any more.
  const dropped: [string, () => object][] = [
    ['guarantees.mark_released', () => ({ guaranteeId: randomUUID() })],
    ['decomptes.record_approved', () => ({ decompteId: randomUUID(), approvedOn: '2026-03-10', buyerNetCumCentimes: 100 })],
  ];

  for (const [opName, payload] of cases) {
    it(`${opName} with stale PIN -> 401 pin_required`, async () => {
      const r = await call(opName, staleOwner(), payload());
      expect(r).toEqual({ status: 401, body: { code: 'pin_required' } });
    });
  }
  for (const [opName, payload] of dropped) {
    it(`${opName} with stale PIN is not asked (2026-12-04): the op runs (an unknown record -> 404)`, async () => {
      const r = await call(opName, staleOwner(), payload());
      expect(r).toEqual({ status: 404, body: { code: 'not_found' } });
    });
  }

  it('discount_limits.set refuses an expired business PIN without attempting to renew it', async () => {
    const token = 'discount-limit-owner';
    const renewStepUp = vi.fn(async () => undefined);
    const ctx = {
      userId: A.userIds.owner,
      companyId: A.companyId,
      deviceId: A.deviceId,
      isShop: false,
      stepUpRenewedAt: new Date(Date.now() - 61 * 60_000),
      renewStepUp,
    };
    const payload = { roleId: A.roleIds.rep, userId: null, maxDiscountBp: 500 };

    contexts.set(token, { ctx, fresh: false });
    expect(await call('discount_limits.set', token, payload)).toEqual({ status: 401, body: { code: 'pin_required' } });
    expect(renewStepUp).not.toHaveBeenCalled();

    contexts.set(token, { ctx, fresh: true });
    expect((await call('discount_limits.set', token, payload)).status).toBe(200);
    expect(renewStepUp).toHaveBeenCalledTimes(1);
  });

  // Ali 2026-11-21: routine ops never ask the PIN (their permission and the audit trail protect them).
  const routine: [string, () => object][] = [
    ['stock.post', () => ({ clientEventId: randomUUID(), itemId: cat.wood, locationId: cat.warehouse, type: 'receipt', qtyBase: 1, totalValueCentimes: 100 })],
    ['price_lists.save', () => ({ name: `Tarif ${randomUUID().slice(0, 8)}` })],
    ['price_lists.archive', () => ({ id: randomUUID() })],
    ['price_list_rules.save', () => ({ priceListId: randomUUID(), itemId: cat.wood, minQty: 1, fixedPriceCentimes: 1000 })],
    ['price_list_rules.delete', () => ({ id: randomUUID() })],
    ['customer_prices.save', () => ({ customerId: partners.customer, itemId: cat.wood, priceCentimes: 1000 })],
    ['customer_prices.delete', () => ({ id: randomUUID() })],
    ['customers.set_price_list', () => ({ customerId: partners.customer, priceListId: null })],
    ['attendance.sheet_validate', () => ({ sheetId: randomUUID() })],
  ];
  describe.each(routine)('%s', (opName, payload) => {
    it('a routine operation with a stale PIN answers without pin_required', async () => {
      const r = await call(opName, staleOwner(), payload());
      expect([opName, r.body.code]).not.toEqual([opName, 'pin_required']);
      expect(r.status).not.toBe(401);
    });
  });
});

describe('R2-T05-002: stock.post replay safety with clientEventId', () => {
  it('replaying same clientEventId + same body returns same movement id without double-posting; different body -> 400 invalid_event', async () => {
    const owner = tok('owner', true);
    const ev = randomUUID();
    const body = { clientEventId: ev, itemId: cat.wood, locationId: cat.warehouse, type: 'receipt', qtyBase: 10, totalValueCentimes: 10_000 };
    const woodQty = async () => Number((await data<{ id: string; qtyBase: string | null }[]>('items.list', owner, {})).find((i) => i.id === cat.wood)!.qtyBase);
    const before = await woodQty();

    const first = await data<{ id: string }>('stock.post', owner, body);
    const again = await data<{ id: string }>('stock.post', owner, body);
    expect(again.id).toBe(first.id);

    // Posted once: + 10, not + 20 (the routine stock.post cases above may have added stock before).
    expect(await woodQty()).toBe(before + 10);

    // Same clientEventId with different qty -> 400 invalid_event.
    const diff = await call('stock.post', owner, { ...body, qtyBase: 11 });
    expect(diff).toEqual({ status: 400, body: { code: 'invalid_event' } });
  });
});

describe('X1-005 Part B: worker read rights restricted to job essentials', () => {
  const workerForbidden: [string, () => object][] = [
    ['items.get', () => ({ itemId: cat.wood })],
    ['stock.reorder', () => ({})],
    ['batches.suggest', () => ({ itemId: cat.wood, locationId: cat.warehouse, qtyBase: 1 })],
    ['members.pick', () => ({ q: null })],
    ['ai.budget', () => ({})],
    ['ai_connectors.settings', () => ({})],
  ];

  for (const [opName, payload] of workerForbidden) {
    it(`personal worker -> 403 forbidden_role on ${opName}`, async () => {
      const r = await call(opName, tok('worker', true), payload());
      expect(r).toEqual({ status: 403, body: { code: 'forbidden_role' } });
    });
  }

  it('items.list: worker gets the quantity (0410) but salePriceCentimes=null; owner gets the same quantity', async () => {
    const wItems = await data<{ id: string; name: string; qtyBase: string | null; salePriceCentimes: number | null }[]>('items.list', tok('worker', true), {});
    const wWood = wItems.find((i) => i.id === cat.wood)!;
    expect(wWood).toBeTruthy();
    expect(Number(wWood.qtyBase)).toBeGreaterThan(0);
    expect(wWood.salePriceCentimes).toBeNull();
    const oWood = (await data<{ id: string; qtyBase: string | null }[]>('items.list', tok('owner', true), {})).find((i) => i.id === cat.wood)!;
    expect(wWood.qtyBase).toBe(oWood.qtyBase);

    const oItems = await data<{ id: string; qtyBase: string | null }[]>('items.list', tok('owner', true), {});
    expect(Number(oItems.find((i) => i.id === cat.wood)!.qtyBase)).toBeGreaterThan(0);
  });

  it('locations.list (0410 = 0230): the worker, rh and driver see the chantier store like the owner (not site-scoped)', async () => {
    for (const role of ['worker', 'rh', 'driver'] as const) {
      const locs = await data<{ id: string; kind: string }[]>('locations.list', tok(role, true), {});
      expect([role, locs.some((l) => l.kind === 'site')]).toEqual([role, true]);
    }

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

  it('worker reads run and stock QUANTITIES but never money (labour, value, unit cost, sale price)', async () => {
    const w = tok('worker', true);
    const money = /"\w*Centimes":-?\d/; // every money field present must be null
    const runs = await data<{ rows: { id: string; quantity: string }[] }>('runs.list', w, {});
    expect(runs.rows.find((r) => r.id === runId)).toMatchObject({ quantity: '2.000' });
    expect(JSON.stringify(runs)).not.toMatch(money);
    const run = await data<{ id: string; quantity: string; labourCentimes: number | null; outputValueCentimes: number | null; work: { labourCentimes: number | null }[] }>('runs.get', w, { runId });
    expect(run).toMatchObject({ id: runId, quantity: '2.000', labourCentimes: null, outputValueCentimes: null });
    expect(run.work.every((x) => x.labourCentimes === null)).toBe(true);
    expect(JSON.stringify(run)).not.toMatch(money);
    // The owner sees the same run with its labour figure (costs.view): the mask is per caller.
    expect((await data<{ labourCentimes: number | null }>('runs.get', tok('owner', true), { runId })).labourCentimes).not.toBeNull();

    const onHand = await data<{ rows: { itemId: string; locationId: string; qtyBase: string }[] }>('stock.on_hand', w, {});
    expect(Number(onHand.rows.find((r) => r.itemId === cat.wood && r.locationId === cat.warehouse)!.qtyBase)).toBeGreaterThan(0);
    expect(JSON.stringify(onHand)).not.toMatch(money);
    const items = await data<{ rows: { id: string; qtyBase: string; valueCentimes: number | null; unitCostCentimes: number | null; salePriceCentimes: number | null }[] }>('stock.items', w, {});
    const wood = items.rows.find((r) => r.id === cat.wood)!;
    expect(Number(wood.qtyBase)).toBeGreaterThan(0);
    expect([wood.valueCentimes, wood.unitCostCentimes, wood.salePriceCentimes]).toEqual([null, null, null]);
    expect(JSON.stringify(items)).not.toMatch(money);
    const ownWood = (await data<{ rows: { id: string; valueCentimes: number | null }[] }>('stock.items', tok('owner', true), {})).rows.find((r) => r.id === cat.wood)!;
    expect(ownWood.valueCentimes).not.toBeNull();
    const batches = await data<{ rows: unknown[] }>('batches.list', w, {});
    expect(JSON.stringify(batches)).not.toMatch(money);

    // The poste "Qui êtes-vous" picker on a personal worker login (0410).
    const faces = await data<{ id: string }[]>('employees.faces', w, {});
    expect(faces.length).toBeGreaterThan(0);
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
