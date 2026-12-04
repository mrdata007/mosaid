// Shop floor (0150) through the API, as the shared shop phone (shop session, worker role = draft only):
//   - the screen's reads: shopfloor.board, employees.faces, items.list (no price), units.list
//   - steps.record start / finish (Pause) and steps.done (Terminé, replay-safe on clientEventId)
//   - usages.propose: a proposed line; stock unchanged until the office confirms it
//   - every office op refused to the shop session (403 forbidden_role), and shopfloor.board refused
//     to a member without production.draft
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
let run = '';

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
type Board = { runId: string; productName: string; productPhotoPath: string; steps: { stepId: string; name: string; running: string[]; done: boolean }[] }[];
const now = () => new Date().toISOString();
const stepOf = async (stepId: string) => (await data<Board>('shopfloor.board', shop())).find((r) => r.runId === run)!.steps.find((s) => s.stepId === stepId)!;
const stock = () =>
  t.asUser(C.as('owner'), (q) => q<{ q: string }>('SELECT coalesce(sum(qty_base), 0)::text AS q FROM stock_levels WHERE item_id = $1', [C.cat.wood]));

beforeAll(async () => {
  t = await createTestDb();
  C = await seedInvoicing(t, 'Menuiserie Fès');
  shopUser = (
    await t.asUser(C.as('owner'), (q) => q<{ id: string }>(`SELECT app.create_shop_account('Atelier', $1)::text AS id`, [C.co.roleIds.worker]))
  )[0]!.id;
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig({}), sessions: mirrorSessions(sessions) });
  await app.ready();
  run = (await data<{ id: string }>('runs.create', tok('owner'), { clientEventId: randomUUID(), productId: C.prod.product, quantity: 2 })).id;
});
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('shop floor as the shop phone', () => {
  it('reads: board (names, photos, steps), faces, items without price, units', async () => {
    const b = await data<Board>('shopfloor.board', shop());
    const r = b.find((x) => x.runId === run)!;
    expect(r.productPhotoPath).toBe('test/p.jpg');
    expect(r.steps.map((s) => [s.stepId, s.name, s.running, s.done])).toEqual([
      [C.prod.s1, 'S1', [], false],
      [C.prod.s2, 'S2', [], false],
    ]);
    const faces = await data<{ id: string }[]>('employees.faces', shop());
    expect(faces.map((f) => f.id)).toEqual(expect.arrayContaining([C.prod.e1, C.prod.e2]));
    const items = await data<{ id: string; salePriceCentimes: number | null }[]>('items.list', shop());
    expect(items.find((i) => i.id === C.cat.wood)?.salePriceCentimes).toBeNull();
    expect((await call('units.list', shop())).status).toBe(200);
  });

  it('Commencer -> on it; Pause -> off, not done; Terminé -> done; replay of Terminé = same event', async () => {
    await data('steps.record', shop(), { clientEventId: randomUUID(), runId: run, stepId: C.prod.s1, employeeId: C.prod.e1, kind: 'start', deviceAt: now() });
    expect(await stepOf(C.prod.s1)).toMatchObject({ running: [C.prod.e1], done: false });
    await data('steps.record', shop(), { clientEventId: randomUUID(), runId: run, stepId: C.prod.s1, employeeId: C.prod.e1, kind: 'finish', deviceAt: now() });
    expect(await stepOf(C.prod.s1)).toMatchObject({ running: [], done: false });
    await data('steps.record', shop(), { clientEventId: randomUUID(), runId: run, stepId: C.prod.s1, employeeId: C.prod.e1, kind: 'start', deviceAt: now() });
    const body = { clientEventId: randomUUID(), runId: run, stepId: C.prod.s1, employeeId: C.prod.e1, deviceAt: now() };
    const a = await data<{ id: string }>('steps.done', shop(), body);
    expect(await stepOf(C.prod.s1)).toMatchObject({ running: [], done: true });
    expect(await data<{ id: string }>('steps.done', shop(), body)).toEqual(a);
  });

  it('material used: a proposed line, stock unchanged; the office confirms -> stock moves', async () => {
    const before = await stock();
    const id = (
      await data<{ id: string }>('usages.propose', shop(), {
        clientEventId: randomUUID(),
        runId: run,
        itemId: C.cat.wood,
        unitId: C.cat.piece,
        qty: 1,
        direction: 'returned',
        employeeId: C.prod.e1,
      })
    ).id;
    expect(await stock()).toEqual(before);
    const waiting = await data<{ id: string; status: string }[]>('usages.to_confirm', tok('owner'));
    expect(waiting.find((w) => w.id === id)?.status).toBe('proposed');
    await data('usages.confirm', tok('owner'), { usageId: id });
    expect(Number((await stock())[0]!.q)).toBe(Number(before[0]!.q) + 1);
  });

  it('office ops are refused to the shop session (403 forbidden_role)', async () => {
    for (const [name, body] of [
      ['usages.to_confirm', {}],
      ['usages.confirm', { usageId: randomUUID() }],
      ['runs.close', { runId: run }],
      ['runs.create', { productId: C.prod.product, quantity: 1 }],
      ['steps.decide', { eventId: randomUUID(), accept: true }],
      ['runs.list', {}],
    ] as const) {
      const r = await call(name, shop(), body);
      expect([name, r.status, r.body.code]).toEqual([name, 403, 'forbidden_role']);
    }
  });

  it('shopfloor.board / steps.done need production.draft (ventes, checker: 403)', async () => {
    for (const r of ['ventes', 'checker'] as const) {
      expect((await call('shopfloor.board', tok(r))).status).toBe(403);
      const d = await call('steps.done', tok(r), { clientEventId: randomUUID(), runId: run, stepId: C.prod.s2, employeeId: C.prod.e1, deviceAt: now() });
      expect(d.status).toBe(403);
    }
  });
});
