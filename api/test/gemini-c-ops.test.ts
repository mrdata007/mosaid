// Gemini money / stock review, group C, through the API:
//   H7   stock.post: clientEventId (same request twice -> one movement, same id), PIN step-up, value caps
//   H11  deadlock / serialization / statement timeout -> a clean retryable 'busy' (409 / 503), not a 500
//   M8   runs.get: a FEFO usage over two batches shows the value of BOTH movements
//   M10a the money / wage / stock ops listed in the review ask for the PIN
import { randomUUID } from 'node:crypto';
import { ALL_OPS } from '@erp/contract';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import { mapDbError } from '../src/errors.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig } from './helpers.js';

let t: TestDb;
let L: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let glue = '';

const contexts = new Map<string, { ctx: Omit<Session, 'pinVerifiedAt'>; fresh: boolean }>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c.ctx, pinVerifiedAt: new Date(Date.now() - (c.fresh ? 0 : 6 * 60_000)) } : null;
};
const tok = (role: Role, fresh = true) => {
  const k = `${L.co.companyId}.${role}.${fresh}`;
  contexts.set(k, { ctx: { userId: L.co.userIds[role], companyId: L.co.companyId, deviceId: L.co.deviceId, isShop: false }, fresh });
  return k;
};
type Res = { status: number; body: { data?: Record<string, unknown>; code?: string } };
async function op(name: string, token: string, payload: object = {}): Promise<Res> {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as Res['body'] };
}
const sql = <T>(text: string, params: unknown[] = []) => t.asAdmin((q) => q<T & Record<string, unknown>>(text, params));
const moves = async () => (await sql<{ n: number }>('SELECT count(*)::int AS n FROM stock_movements WHERE company_id = $1', [L.co.companyId]))[0]!.n;
const code = (r: Res) => [r.status, r.body.code];

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Atelier Gemini C');
  glue = (
    await sql<{ id: string }>(
      `INSERT INTO items (company_id, code, name, photo_path, base_unit_id, tracks_batches) VALUES ($1, 'GLUE', 'Colle', 'test/g.jpg', $2, true) RETURNING id::text AS id`,
      [L.co.companyId, L.cat.piece],
    )
  )[0]!.id;
  const batch = `INSERT INTO batches (company_id, item_id, batch_number, expiry_date) VALUES ($1, $2, $3, $4::date) RETURNING id::text AS id`;
  const early = (await sql<{ id: string }>(batch, [L.co.companyId, glue, 'LOT-A', '2030-01-01']))[0]!.id;
  const late = (await sql<{ id: string }>(batch, [L.co.companyId, glue, 'LOT-B', '2031-01-01']))[0]!.id;
  await t.asUser(L.as('owner'), async (q) => {
    await q(`SELECT app.post_stock_movement($1, $2, $3, 'opening', 4, 4000, 'test', NULL)`, [glue, L.cat.warehouse, early]);
    await q(`SELECT app.post_stock_movement($1, $2, $3, 'opening', 5, 5000, 'test', NULL)`, [glue, L.cat.warehouse, late]);
  });
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions });
  await app.ready();
}, 400_000);
afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
});

describe('H7 stock.post', () => {
  it('same clientEventId twice -> one movement, same answer; other content -> invalid_event; stale PIN -> pin_required', async () => {
    const body = { clientEventId: randomUUID(), itemId: L.cat.wood, locationId: L.cat.warehouse, type: 'opening', qtyBase: 3, totalValueCentimes: 3000 };
    const n = await moves();
    const r = await op('stock.post', tok('owner'), body);
    expect(r.status).toBe(200);
    expect(await op('stock.post', tok('owner'), body)).toEqual(r);
    expect(await moves()).toBe(n + 1);
    expect(code(await op('stock.post', tok('owner'), { ...body, qtyBase: 4 }))).toEqual([400, 'invalid_event']);
    expect(code(await op('stock.post', tok('owner', false), { ...body, clientEventId: randomUUID() }))).toEqual([401, 'pin_required']);
    expect(code(await op('stock.post', tok('owner'), { ...body, clientEventId: undefined }))).toEqual([400, 'invalid_input']);
  });

  it('a value above 1e12 centimes -> 400 invalid_input (contract), a project on a receipt -> 400 invalid_movement', async () => {
    const base = { itemId: L.cat.wood, locationId: L.cat.warehouse, type: 'receipt', qtyBase: 1 };
    expect(code(await op('stock.post', tok('owner'), { ...base, clientEventId: randomUUID(), totalValueCentimes: 1_000_000_000_001 }))).toEqual([400, 'invalid_input']);
    const prj = (await t.asUser(L.as('owner'), (q) => q<{ v: string }>(`SELECT app.create_project('API H7', 'test/p.jpg')::text AS v`)))[0]!.v;
    expect(code(await op('stock.post', tok('owner'), { ...base, clientEventId: randomUUID(), totalValueCentimes: 100, projectId: prj }))).toEqual([
      400,
      'invalid_movement',
    ]);
  });
});

describe('H11 retryable database errors', () => {
  it('40P01 / 40001 -> 409 busy; 57014 -> 503 busy; other unknown codes stay unmapped', () => {
    expect(mapDbError({ code: '40P01', message: 'deadlock detected' })).toEqual({ status: 409, code: 'busy' });
    expect(mapDbError({ code: '40001', message: 'could not serialize access' })).toEqual({ status: 409, code: 'busy' });
    expect(mapDbError({ code: '57014', message: 'canceling statement due to statement timeout' })).toEqual({ status: 503, code: 'busy' });
    expect(mapDbError({ code: '23505', message: 'duplicate key' })).toBeNull();
  });
});

describe('M8 runs.get usage value', () => {
  it('a usage of 6 GLUE drawn from two batches (4 + 2): valueCentimes is the value of both movements', async () => {
    const run = (await t.asUser(L.as('owner'), (q) => q<{ v: string }>('SELECT app.create_production_run($1, 1)::text AS v', [L.prod.product])))[0]!.v;
    const usage = await op('usages.propose', tok('owner'), {
      clientEventId: randomUUID(),
      runId: run,
      itemId: glue,
      unitId: L.cat.piece,
      qty: 6,
      direction: 'used',
      employeeId: L.prod.e1,
      locationId: L.cat.warehouse,
    });
    expect(usage.status).toBe(200);
    const id = usage.body.data!.id as string;
    expect((await op('usages.confirm', tok('owner'), { usageId: id })).body.data).toEqual({ status: 'confirmed' });
    const total = (
      await sql<{ v: string; n: number }>(
        `SELECT sum(value_centimes)::text AS v, count(*)::int AS n FROM stock_movements WHERE source_type = 'material_usage' AND source_id = $1`,
        [id],
      )
    )[0]!;
    expect(total.n).toBe(2);
    const got = await op('runs.get', tok('owner'), { runId: run });
    const u = (got.body.data!.usages as { id: string; valueCentimes: number | null }[]).find((x) => x.id === id)!;
    expect(u.valueCentimes).toBe(Number(total.v));
  });
});

describe('M10a PIN step-up', () => {
  it('the ops named in the review ask for the PIN', () => {
    const names = [
      'stock.post',
      'runs.close',
      'usages.confirm',
      'usages.reverse',
      'employees.set_wage',
      'workers.save',
      'workers.accept',
      'projects.accept',
      'timesheets.validate',
      'guarantees.save',
      'guarantees.request_release',
      'guarantees.mark_released',
      'guarantees.mark_called',
      'guarantees.request_check',
    ];
    const byName = new Map(ALL_OPS.map((o) => [o.name, o]));
    for (const n of names) expect([n, byName.get(n)?.stepUp]).toEqual([n, true]);
  });

  it('usages.confirm with a stale PIN -> 401 pin_required', async () => {
    expect(code(await op('usages.confirm', tok('owner', false), { usageId: randomUUID() }))).toEqual([401, 'pin_required']);
  });
});
