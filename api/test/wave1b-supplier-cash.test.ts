// Wave 1b (retest 2026-11-26): a supplier payment in cash (Espèces) takes the company's till the way a customer
// cash payment does (0626): the designated or only till, "Caisse principale" when none, refused when several are
// active and none is designated; the PIN (step-up) is asked as for customer cash.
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
let pool: DbPool;
let app: ReturnType<typeof buildServer>;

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
async function op<T = unknown>(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: T; code?: string } };
}
const owner = (c: InvoicingCo, sql: string, args: unknown[] = []) => t.asUser(c.as('owner'), (q) => q<{ id: string }>(sql, args));
const today = async () => (await t.asAdmin((q) => q<{ day: string }>('SELECT app.today()::text AS day')))[0]!.day;
const pay = async (c: InvoicingCo, extra: object = {}, role: Role = 'finance') =>
  op<{ id: string }>('supplier_payments.record', tok(c, role), {
    clientEventId: randomUUID(), supplierId: c.p.supplier, method: 'cash', amountCentimes: 5_000, paidOn: await today(), allocations: [], ...extra,
  });
const movements = (c: InvoicingCo) =>
  t.asAdmin((q) => q<{ register_id: string; kind: string; n: string }>(`SELECT register_id::text AS register_id, kind, count(*)::text AS n FROM cash_movements WHERE company_id=$1 AND kind='payment_out' GROUP BY 1,2`, [c.co.companyId]));
const registers = (c: InvoicingCo) => t.asAdmin((q) => q<{ id: string }>('SELECT id::text AS id FROM cash_registers WHERE company_id=$1', [c.co.companyId]));

beforeAll(async () => {
  t = await createTestDb();
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
}, 60_000);
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('supplier cash payment (Espèces) and the till', () => {
  it('no till at all: under 10 000 DH no PIN is asked (2026-12-04), the payment is refused (insufficient_cash) and no empty till is left behind; above it the PIN is asked first', async () => {
    const c = await seedInvoicing(t, 'Atelier cash 0', { live: true });
    expect((await op('supplier_payments.record', tok(c, 'finance', false), { clientEventId: randomUUID(), supplierId: c.p.supplier, method: 'cash', amountCentimes: 100, paidOn: await today() })).body.code).toBe('insufficient_cash');
    expect((await op('supplier_payments.record', tok(c, 'finance', false), { clientEventId: randomUUID(), supplierId: c.p.supplier, method: 'cash', amountCentimes: 1_000_001, paidOn: await today() })).body.code).toBe('pin_required');
    expect(await registers(c)).toEqual([]);
    const r = await pay(c);
    expect(r.body.code).toBe('insufficient_cash');
    expect(await registers(c)).toEqual([]);
    expect(await movements(c)).toEqual([]);
  });

  it('the only active till is used without choosing it; the money leaves that till', async () => {
    const c = await seedInvoicing(t, 'Atelier cash 1', { live: true });
    const [till] = await owner(c, "SELECT app.create_cash_register('Caisse A') AS id");
    await owner(c, "SELECT app.post_cash_movement($1,'opening',100000,$2)", [till!.id, await today()]);
    const r = await pay(c);
    expect(r.status).toBe(200);
    expect(await movements(c)).toEqual([{ register_id: till!.id, kind: 'payment_out', n: '1' }]);
    // more than the till holds: refused, nothing written
    expect((await pay(c, { amountCentimes: 1_000_000 })).body.code).toBe('insufficient_cash');
    expect(await movements(c)).toEqual([{ register_id: till!.id, kind: 'payment_out', n: '1' }]);
  });

  it('several active tills and none designated: refused with cash_default_required, nothing written; once the owner designates one, it is used', async () => {
    const c = await seedInvoicing(t, 'Atelier cash 2', { live: true });
    const [a] = await owner(c, "SELECT app.create_cash_register('Caisse A') AS id");
    const [b] = await owner(c, "SELECT app.create_cash_register('Caisse B') AS id");
    for (const id of [a!.id, b!.id]) await owner(c, "SELECT app.post_cash_movement($1,'opening',100000,$2)", [id, await today()]);
    await t.asAdmin((q) => q('UPDATE cash_registers SET is_default = false WHERE company_id=$1', [c.co.companyId]));
    const refused = await pay(c);
    expect(refused.body.code).toBe('cash_default_required');
    expect(await movements(c)).toEqual([]);
    // a till named by the caller is still used as chosen
    const chosen = await pay(c, { cashRegisterId: b!.id });
    expect(chosen.status).toBe(200);
    expect(await movements(c)).toEqual([{ register_id: b!.id, kind: 'payment_out', n: '1' }]);
    await owner(c, 'SELECT app.set_default_cash_register_once(gen_random_uuid(),$1) AS id', [a!.id]);
    expect((await pay(c)).status).toBe(200);
    expect((await movements(c)).find((m) => m.register_id === a!.id)).toMatchObject({ n: '1' });
  });
});
