// Release-bar API flow tests: PRODUCTION (Workshop profile)
// Covers workflow catalogue gaps for:
//   - Full workshop lifecycle through HTTP: product & steps -> launch run -> shop-floor steps -> material consumption -> close & finished output in stock
//   - Labour + material cost calculation & costs.view / stock_value.view privacy wall across all roles
// Synthetic Moroccan test values only.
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
let W: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let shopUser = '';

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_conn, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: c.isShop ? null : new Date() } : null;
};
const tok = (role: Role): string => {
  const k = `${W.co.companyId}.${role}`;
  contexts.set(k, { userId: W.co.userIds[role], companyId: W.co.companyId, deviceId: W.co.deviceId, isShop: false });
  return k;
};
const shop = (): string => {
  const k = `${W.co.companyId}.shop`;
  contexts.set(k, { userId: shopUser, companyId: W.co.companyId, deviceId: W.co.deviceId, isShop: true });
  return k;
};

async function op(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await op(name, token, payload);
  if (r.status !== 200) throw new Error(`${name} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}
const stockQty = async (itemId: string, locId: string) =>
  (
    await t.asAdmin((q) =>
      q<{ q: string }>('SELECT coalesce(sum(qty_base), 0)::text AS q FROM stock_levels WHERE item_id = $1 AND location_id = $2', [itemId, locId]),
    )
  )[0]!.q;

beforeAll(async () => {
  t = await createTestDb();
  W = await seedInvoicing(t, 'Atelier Menuiserie Atlas (test workshop)', { live: true });
  shopUser = (
    await t.asUser(W.as('owner'), (q) => q<{ id: string }>(`SELECT app.create_shop_account('Atelier Tablette', $1)::text AS id`, [W.co.roleIds.worker]))
  )[0]!.id;
  // Seed 20 WOOD @ 100 DH/pc (total 200 000 centimes -> CMUP = 10 000 centimes/pc).
  // Seeded employee E1 hourly cost = 6 000 centimes/h (60 DH/h); E2 = 4 000 centimes/h (40 DH/h).
  await t.asUser(W.as('owner'), (q) =>
    q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'opening', 20, 200000, 'test', NULL)`, [W.cat.wood, W.cat.warehouse]),
  );
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
}, 300_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
});

describe('release-production: workshop BOM/steps -> launch -> consumption -> output -> costs.view wall', () => {
  it('runs a full workshop production order through HTTP and values finished output at exact material + labour cost while enforcing costs.view', async () => {
    const owner = tok('owner');
    const prodRole = tok('production');
    const finance = tok('finance');
    const admin = tok('admin');
    const worker = tok('worker');
    const magasin = tok('magasin');

    // 1. Production manager launches a run of 2 chairs (product P is linked to CHAIR finished item)
    expect(await op('runs.create', worker, { clientEventId: randomUUID(), productId: W.prod.product, quantity: 2 })).toMatchObject({
      status: 403,
      body: { code: 'forbidden_role' },
    });
    const { id: runId } = await data<{ id: string }>('runs.create', prodRole, {
      clientEventId: randomUUID(),
      productId: W.prod.product,
      quantity: 2,
    });

    // Appears on shop-floor board
    const board = await data<{ runId: string; quantity: string; steps: { stepId: string }[] }[]>('shopfloor.board', shop());
    expect(board.find((r) => r.runId === runId)).toMatchObject({ runId, quantity: '2.000' });

    // 2. Shop phone taps start/finish on S1 (60 min by E1 @ 60 DH/h = 6 000 centimes) & S2 (30 min by E2 @ 40 DH/h = 2 000 centimes)
    const t0 = Date.UTC(2026, 4, 12, 8, 0, 0);
    const iso = (mins: number) => new Date(t0 + mins * 60_000).toISOString();
    await data('steps.record', shop(), { clientEventId: randomUUID(), runId, stepId: W.prod.s1, employeeId: W.prod.e1, kind: 'start', deviceAt: iso(0) });
    await data('steps.done', shop(), { clientEventId: randomUUID(), runId, stepId: W.prod.s1, employeeId: W.prod.e1, deviceAt: iso(60) });
    await data('steps.record', shop(), { clientEventId: randomUUID(), runId, stepId: W.prod.s2, employeeId: W.prod.e2, kind: 'start', deviceAt: iso(60) });
    await data('steps.done', shop(), { clientEventId: randomUUID(), runId, stepId: W.prod.s2, employeeId: W.prod.e2, deviceAt: iso(90) });

    // Accept any pending step events through HTTP (e.g. past_event flagged needs_check)
    const pendingSteps = await t.asAdmin((q) =>
      q<{ id: string }>(`SELECT id::text AS id FROM step_events WHERE run_id = $1 AND needs_check ORDER BY device_at, id`, [runId]),
    );
    for (const ev of pendingSteps) {
      await data('steps.decide', prodRole, { eventId: ev.id, accept: true });
    }

    // 3. Shop phone proposes consuming 4 WOOD (4 x 10 000 = 40 000 centimes); production confirms
    const { id: usageId } = await data<{ id: string }>('usages.propose', shop(), {
      clientEventId: randomUUID(),
      runId,
      itemId: W.cat.wood,
      unitId: W.cat.piece,
      qty: 4,
      direction: 'used',
      employeeId: W.prod.e1,
    });
    expect(await op('usages.confirm', worker, { usageId })).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    expect(await data('usages.confirm', prodRole, { usageId })).toEqual({ status: 'confirmed' });
    expect(await stockQty(W.cat.wood, W.cat.warehouse)).toBe('16.000');

    // 4. Close run -> 2 CHAIR enter stock at material (40 000) + labour (6 000 + 2 000 = 8 000) = 48 000 centimes (24 000/chair)
    expect(Number(await stockQty(W.chair, W.cat.warehouse))).toBe(0);
    await data('runs.close', prodRole, { runId, outputQty: 2 });
    expect(await stockQty(W.chair, W.cat.warehouse)).toBe('2.000');

    type RunDetail = {
      status: string;
      outputQty: string;
      minutes: number;
      labourCentimes: number | null;
      outputValueCentimes: number | null;
      usages: { qtyBase: string; status: string; valueCentimes: number | null }[];
      work: { minutes: number; labourCentimes: number | null }[];
    };

    // 5. Owner & finance see exact costs (labour = 8 000, material = -40 000, output = 48 000)
    for (const privileged of [owner, finance]) {
      const r = await data<RunDetail>('runs.get', privileged, { runId });
      expect(r).toMatchObject({
        status: 'closed',
        outputQty: '2.000',
        minutes: 90,
        labourCentimes: 8000,
        outputValueCentimes: 48000,
      });
      expect(r.usages[0]).toMatchObject({ qtyBase: '4.000', status: 'confirmed', valueCentimes: -40000 });
    }

    // 6. Admin, production, worker, and magasin see minutes & quantities ONLY (zero cost leakage)
    for (const restricted of [admin, prodRole, worker, magasin]) {
      const r = await data<RunDetail>('runs.get', restricted, { runId });
      expect(r).toMatchObject({ status: 'closed', outputQty: '2.000', minutes: 90, labourCentimes: null, outputValueCentimes: null });
      expect(r.usages[0]!.valueCentimes).toBeNull();
      expect(r.work.every((w) => w.labourCentimes === null)).toBe(true);
    }

    // Finished CHAIR CMUP in stock.by_location = 24 000 centimes/pc (owner only)
    const chairLoc = await data<{ qtyBase: string; valueCentimes: number; unitCostCentimes: number }[]>('stock.by_location', owner, {
      itemIds: [W.chair],
    });
    expect(chairLoc[0]).toMatchObject({ qtyBase: '2.000', valueCentimes: 48000, unitCostCentimes: 24000 });
  });
});
