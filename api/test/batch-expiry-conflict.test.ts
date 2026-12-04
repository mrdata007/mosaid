// 1240 (WIRING_AUDIT P1-1): a lot received again, or counted, with another expiry -> 409 batch_expiry_conflict
// through the real ops (receipts.post, stock_counts.save_lines); nothing written, the lot keeps its date.
// Fictitious data only.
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
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let milk = '';

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_c, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tok = (role: Role) => {
  const k = `${L.co.companyId}.${role}`;
  contexts.set(k, { userId: L.co.userIds[role], companyId: L.co.companyId, deviceId: L.co.deviceId, isShop: false });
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
const sql = <T>(text: string, params: unknown[] = []) => t.asAdmin((q) => q<T & Record<string, unknown>>(text, params));
const expiryOf = async (n: string) =>
  (await sql<{ e: string | null }>('SELECT expiry_date::text AS e FROM batches WHERE item_id = $1 AND batch_number = $2', [milk, n]))[0]!.e;
const moves = async () => (await sql<{ n: number }>('SELECT count(*)::int AS n FROM stock_movements WHERE item_id = $1', [milk]))[0]!.n;

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Epicerie P1-1 API');
  milk = (await sql<{ id: string }>(
    `INSERT INTO items (company_id, code, name, photo_path, base_unit_id, tracks_batches) VALUES ($1, 'LAIT', 'Lait', 'test/l.jpg', $2, true) RETURNING id::text AS id`,
    [L.co.companyId, L.cat.piece]))[0]!.id;
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
}, 180_000);
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

async function receipt(batchNumber: string, expiryDate: string | null): Promise<string> {
  const o = tok('owner');
  const line = { itemId: milk, unitId: L.cat.piece, qty: 3, batchNumber, expiryDate };
  const { id } = await data<{ id: string }>('receipts.draft', o, { clientEventId: randomUUID(), supplierId: L.p.supplier, lines: [line] });
  await data('receipts.update', o, { clientEventId: randomUUID(), receiptId: id, lines: [{ ...line, lineTotalCentimes: 3000, vatCentimes: 500 }] });
  return id;
}

describe('batch_expiry_conflict through the API', () => {
  it('receipts.post: the same lot with another expiry -> 409 batch_expiry_conflict, receipt stays draft, nothing moved', async () => {
    const o = tok('owner');
    await data('receipts.post', o, { clientEventId: randomUUID(), receiptId: await receipt('LT-1', '2027-04-30') });
    const second = await receipt('LT-1', '2027-08-31');
    const r = await op('receipts.post', o, { clientEventId: randomUUID(), receiptId: second });
    expect([r.status, r.body]).toEqual([409, { code: 'batch_expiry_conflict' }]);
    expect((await sql<{ s: string }>('SELECT status::text AS s FROM receipts WHERE id = $1', [second]))[0]!.s).toBe('draft');
    expect(await moves()).toBe(1);
    expect(await expiryOf('LT-1')).toBe('2027-04-30');
    // The same date is accepted.
    await data('receipts.update', o, { clientEventId: randomUUID(), receiptId: second, lines: [
      { itemId: milk, unitId: L.cat.piece, qty: 3, batchNumber: 'LT-1', expiryDate: '2027-04-30', lineTotalCentimes: 3000, vatCentimes: 500 },
    ] });
    await data('receipts.post', o, { clientEventId: randomUUID(), receiptId: second });
    expect(await moves()).toBe(2);
  });

  it('stock_counts.save_lines: a lot found by number with another expiry -> 409 batch_expiry_conflict', async () => {
    const o = tok('owner');
    const { countId } = await data<{ countId: string }>('stock_counts.start', o, { clientEventId: randomUUID(), locationId: L.cat.vehicle, itemIds: [milk] });
    const r = await op('stock_counts.save_lines', o, { countId, lines: [{ itemId: milk, batchNumber: 'LT-1', expiryDate: '2027-12-31', countedQtyBase: 1 }] });
    expect([r.status, r.body]).toEqual([409, { code: 'batch_expiry_conflict' }]);
    expect(await expiryOf('LT-1')).toBe('2027-04-30');
    await data('stock_counts.save_lines', o, { countId, lines: [{ itemId: milk, batchNumber: 'LT-1', expiryDate: '2027-04-30', countedQtyBase: 1 }] });
    await data('stock_counts.cancel', o, { countId });
  });
});
