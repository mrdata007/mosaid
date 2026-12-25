// 1594 (Ali 2026-12-21): stock.post asks the PIN for a write-off (negative adjustment) above 5 000 DH of value at cost,
// decided in the database (pinGate amount, the 'stock_adjust' line of the stock counts). Through the API on the real
// database: at the limit without a PIN -> 200; one centime above -> 401 pin_required and nothing moves; a fresh PIN ->
// 200 and the window renewed; a positive adjustment / opening / receipt never ask; the day's PIN-free total across
// small write-offs; the AI channel refused even with a fresh PIN; the op is closed to every connector / AI tool.
// The gate itself: db/test/pin-stock-writeoff.test.ts. Test values only.
import { createHash, randomUUID } from 'node:crypto';
import { PIN_OPS_FROZEN } from '@erp/contract';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import { runBatch, type Session, type SessionResolver } from '../src/executor.js';
import { pinOp } from '../src/mcp/run.js';
import { REGISTRY } from '../src/registry/index.js';
import { buildServer } from '../src/server.js';
import { bearer, mirrorSessions, poolFor, testConfig } from './helpers.js';

type Pin = 'fresh' | 'stale' | 'none';
let t: TestDb;
let L: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;

const contexts = new Map<string, { ctx: Omit<Session, 'pinVerifiedAt'>; pin: Pin }>();
const raw: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  if (!c) return null;
  const at = c.pin === 'fresh' ? new Date() : c.pin === 'stale' ? new Date(Date.now() - 61 * 60_000) : null;
  return { ...c.ctx, pinVerifiedAt: at };
};
const sessions = mirrorSessions(raw);
/** fresh: PIN typed now; stale: typed 61 minutes ago; none: never typed on this session. */
const tok = (role: Role, pin: Pin): string => {
  const k = `${L.co.companyId}.${role}.${pin}`;
  contexts.set(k, { ctx: { userId: L.co.userIds[role], companyId: L.co.companyId, deviceId: L.co.deviceId, isShop: false }, pin });
  return k;
};
const owner = (pin: Pin) => tok('owner', pin);

type Body = { data?: unknown; code?: string };
async function op(name: string, token: string, payload: object = {}): Promise<{ status: number; body: Body }> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as Body };
}
const PIN = { status: 401, body: { code: 'pin_required' } };
const status = (r: { status: number; body: Body }) => (r.status === 200 ? 200 : `${r.status} ${r.body.code}`);
async function n(sql: string, params: unknown[] = []): Promise<number> {
  return Number((await t.asAdmin((q) => q<{ n: string }>(sql, params)))[0]!.n);
}
const level = () => n('SELECT coalesce(sum(qty_base), 0)::text AS n FROM stock_levels WHERE item_id = $1 AND location_id = $2', [L.cat.wood, L.cat.warehouse]);
const moves = () => n('SELECT count(*)::text AS n FROM stock_movements WHERE company_id = $1', [L.co.companyId]);
const total = (role: Role = 'owner') =>
  n(`SELECT coalesce(sum(total_centimes), 0)::text AS n FROM public.pin_free_totals WHERE company_id = $1 AND user_id = $2 AND family = 'stock_adjust'`,
    [L.co.companyId, L.co.userIds[role]]);
async function renewed(token: string): Promise<boolean> {
  const r = await t.asAdmin((q) => q<{ r: boolean }>(
    `SELECT step_up_renewed_at IS NOT NULL AS r FROM auth.sessions WHERE company_id = $1 AND user_id = $2 AND device_id = $3 AND pin_verified_at > now() - interval '5 minutes'
      ORDER BY pin_verified_at DESC LIMIT 1`, [L.co.companyId, contexts.get(token)!.ctx.userId, L.co.deviceId]));
  return r[0]?.r === true;
}

/** stock.post of the planks (10 DH each at cost): a negative adjustment is a write-off. */
const adjust = (pin: Pin, qtyBase: number) =>
  op('stock.post', owner(pin), { clientEventId: randomUUID(), itemId: L.cat.wood, locationId: L.cat.warehouse, type: 'adjustment', qtyBase });

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Atelier Rebut PIN API', { live: true });
  await t.asAdmin(async (q) => {
    await q(`INSERT INTO auth.device_secrets (device_id, secret_hash, is_shop) VALUES ($1, $2, false) ON CONFLICT DO NOTHING`,
      [L.co.deviceId, createHash('sha256').update(L.co.deviceId).digest('hex')]);
    await q('INSERT INTO auth.credentials (user_id) SELECT m.user_id FROM memberships m WHERE m.company_id = $1 ON CONFLICT DO NOTHING', [L.co.companyId]);
  });
  // 10 000 planks at 10 DH: 1 000 centimes each (operator mode: the test harness)
  await t.asUser(L.as('owner'), (q) =>
    q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'opening', 10000, 10000000, 'test_opening', NULL, NULL)`, [L.cat.wood, L.cat.warehouse]));
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions });
  await app.ready();
});
afterAll(async () => {
  await app?.close();
  await t?.db.close();
});
beforeEach(async () => {
  await t.asAdmin((q) => q('DELETE FROM public.pin_free_totals WHERE company_id = $1', [L.co.companyId]));
});

describe('stock.post in the PIN policy', () => {
  it('pinGate amount (decided by the database, never the executor); closed to every connector / voice / AI tool', () => {
    const e = REGISTRY.get('stock.post')!;
    expect([e.op.stepUp, e.op.pinGate, e.op.shop]).toEqual([false, 'amount', false]);
    expect(PIN_OPS_FROZEN.has('stock.post')).toBe(true);
    expect(pinOp('stock.post', e)).toBe(true);
  });
});

describe('AMOUNT: a write-off above 5 000 DH at cost', () => {
  it('500 planks (5 000 DH) without a PIN pass; 500,001 -> 401 and nothing moves, also with a 61-minute-old PIN; a fresh PIN passes and renews', async () => {
    const start = await level();
    expect(status(await adjust('none', -500))).toBe(200);
    expect(await level()).toBe(start - 500);
    await t.asAdmin((q) => q('DELETE FROM public.pin_free_totals WHERE company_id = $1', [L.co.companyId]));
    const n0 = await moves();
    expect(await adjust('none', -500.001)).toEqual(PIN);
    expect(await adjust('stale', -500.001)).toEqual(PIN);
    expect([await level(), await moves(), await total()]).toEqual([start - 500, n0, 0]);
    expect(status(await adjust('fresh', -500.001))).toBe(200);
    expect(await renewed(owner('fresh'))).toBe(true);
    expect(await level()).toBe(start - 1000.001);
  });

  it('a positive adjustment, an opening and a receipt of any value: no PIN asked, nothing counted', async () => {
    expect(status(await adjust('none', 5_000))).toBe(200);
    for (const type of ['opening', 'receipt'] as const) {
      expect(status(await op('stock.post', owner('none'), {
        clientEventId: randomUUID(), itemId: L.cat.screw, locationId: L.cat.warehouse, type, qtyBase: 100, totalValueCentimes: 9_000_000,
      }))).toBe(200);
    }
    expect(await total()).toBe(0);
  });

  it('the day\'s PIN-free total: three write-offs of 2 000 DH -> the third asks the PIN, nothing of it written; a replay of the first neither asks nor counts', async () => {
    const first = { clientEventId: randomUUID(), itemId: L.cat.wood, locationId: L.cat.warehouse, type: 'adjustment', qtyBase: -200 };
    const r1 = await op('stock.post', owner('none'), first);
    expect(status(r1)).toBe(200);
    expect(status(await adjust('none', -200))).toBe(200);
    expect(await total()).toBe(400_000);
    const n0 = await moves();
    expect(await adjust('none', -200)).toEqual(PIN);
    expect([await moves(), await total()]).toEqual([n0, 400_000]);
    const again = await op('stock.post', owner('none'), first);
    expect(again.body.data).toEqual(r1.body.data);
    expect(await total()).toBe(400_000);
  });
});

describe('the AI channel', () => {
  it('a write-off of one plank on the AI channel is refused even with a fresh PIN (401 pin_required), nothing written', async () => {
    const n0 = await moves();
    const run = runBatch({ pool, sessions, now: () => new Date(), aiChannel: true }, owner('fresh'), { name: 'agent.message', stepUp: false, shop: false }, {},
      async (tx) => tx.attempt(() => tx.run(REGISTRY.get('stock.post')!, { clientEventId: randomUUID(), itemId: L.cat.wood, locationId: L.cat.warehouse, type: 'adjustment', qtyBase: -1 })),
      { commit: true, allowEntry: () => true });
    await expect(run).rejects.toMatchObject({ status: 401, code: 'pin_required' });
    expect(await moves()).toBe(n0);
  });
});
