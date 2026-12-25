// L3 Stock through the API (docs/specs/2026-11-25/L3-stock.md parts A and C): stock_counts.* (list, get, start,
// save_lines, refresh_line, cancel, post with PIN and stock.correct, staleLines), items.set_stock_settings,
// stock_lots.list. Answers parse against the contract (the executor checks every output).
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
  (await sql<{ q: string }>(
    'SELECT coalesce(sum(qty_base), 0)::text AS q FROM stock_levels WHERE item_id = $1 AND location_id = $2 AND batch_id IS NOT DISTINCT FROM $3::uuid',
    [item, loc, batch]))[0]!.q;
type Line = { id: string; itemId: string; batchId: string | null; expectedQtyBase: string; countedQtyBase: string | null; stale: boolean; valueCentimes: number | null };
type Sheet = { id: string; status: string; displayNumber: string | null; lines: Line[] };

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Atelier L3 API');
  B = await seedInvoicing(t, 'Autre L3 API');
  await t.asUser(L.as('owner'), (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 20, 200000, 'test', NULL)`, [L.cat.wood, L.cat.warehouse]));
  glue = (await sql<{ id: string }>(
    `INSERT INTO items (company_id, code, name, photo_path, base_unit_id, tracks_batches) VALUES ($1, 'GLUE', 'Colle', 'test/g.jpg', $2, true) RETURNING id::text AS id`,
    [L.co.companyId, L.cat.piece]))[0]!.id;
  lot = (await sql<{ id: string }>(`INSERT INTO batches (company_id, item_id, batch_number, expiry_date) VALUES ($1, $2, 'LOT-1', '2031-05-01') RETURNING id::text AS id`, [L.co.companyId, glue]))[0]!.id;
  await t.asUser(L.as('owner'), (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, $3, 'opening', 5, 5000, 'test', NULL)`, [glue, L.cat.warehouse, lot]));
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
}, 180_000);
afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('stock_counts', () => {
  it('start -> save -> post with PIN: exact levels, number, read back with values for stock_value.view only', async () => {
    const keeper = tok(L, 'production');
    const { countId } = await data<{ countId: string }>('stock_counts.start', keeper, { clientEventId: randomUUID(), locationId: L.cat.warehouse });
    const sheet = await data<Sheet>('stock_counts.get', keeper, { countId });
    expect(sheet.status).toBe('draft');
    const wood = sheet.lines.find((l) => l.itemId === L.cat.wood)!;
    const g = sheet.lines.find((l) => l.itemId === glue)!;
    expect([wood.expectedQtyBase, g.batchId, g.expectedQtyBase]).toEqual(['20.000', lot, '5.000']);
    expect(await data('stock_counts.save_lines', keeper, { countId, lines: [
      { lineId: wood.id, countedQtyBase: 19.5, reason: 'breakage' },
      { lineId: g.id, countedQtyBase: 5 },
    ] })).toEqual({ ok: true });
    // 4 decimals refused by the contract.
    expect(code(await op('stock_counts.save_lines', keeper, { countId, lines: [{ lineId: wood.id, countedQtyBase: 1.0001 }] }))).toEqual([400, 'invalid_input']);
    // Validation: stock.correct (production has stock.post only) and a fresh PIN.
    const body = { clientEventId: randomUUID(), countId };
    expect(code(await op('stock_counts.post', keeper, body))).toEqual([403, 'forbidden_role']);
    // PIN reduction 2026-12-04: the PIN only above 5 000 DH of differences at cost; this small count posts with a stale PIN
    const res = await data<{ posted: { countId: string; number: number; movements: number } }>('stock_counts.post', tok(L, 'owner', false), body);
    expect(res.posted).toMatchObject({ countId, movements: 1 });
    expect(await data('stock_counts.post', tok(L, 'owner'), body)).toEqual(res);
    expect(await level(L.cat.wood, L.cat.warehouse)).toBe('19.500');
    const done = await data<Sheet>('stock_counts.get', tok(L, 'owner'), { countId });
    expect(done.status).toBe('posted');
    expect(done.displayNumber).toMatch(/^INV-\d{4}-\d{4}$/);
    expect(done.lines.find((l) => l.itemId === L.cat.wood)!.valueCentimes).toBe(-5000);
    // magasin reads the sheet (stock.view_movements) but no values.
    const seen = await data<Sheet>('stock_counts.get', tok(L, 'magasin'), { countId });
    expect(seen.lines.every((l) => l.valueCentimes === null)).toBe(true);
    const page = await data<{ rows: { id: string; status: string; differenceCount: number }[]; total: number }>('stock_counts.list', tok(L, 'magasin'), { filters: ['posted'] });
    expect(page.rows.find((r) => r.id === countId)).toMatchObject({ status: 'posted', differenceCount: 1 });
  });

  it('staleLines when the stock moved; refresh_line; cancel; open sheet twice -> 409 invalid_transition', async () => {
    const o = tok(L, 'owner');
    const { countId } = await data<{ countId: string }>('stock_counts.start', o, { clientEventId: randomUUID(), locationId: L.cat.warehouse, itemIds: [L.cat.wood] });
    expect(code(await op('stock_counts.start', o, { clientEventId: randomUUID(), locationId: L.cat.warehouse }))).toEqual([409, 'invalid_transition']);
    const line = (await data<Sheet>('stock_counts.get', o, { countId })).lines[0]!;
    await data('stock_counts.save_lines', o, { countId, lines: [{ lineId: line.id, countedQtyBase: 10, reason: 'loss' }] });
    await t.asUser(L.as('owner'), (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 1, 10000, 'test', NULL)`, [L.cat.wood, L.cat.warehouse]));
    expect(await data('stock_counts.post', o, { clientEventId: randomUUID(), countId })).toEqual({ staleLines: [line.id] });
    expect((await data<Sheet>('stock_counts.get', o, { countId })).lines[0]!.stale).toBe(true);
    expect(await data('stock_counts.refresh_line', o, { countId, lineId: line.id })).toEqual({ expectedQtyBase: '20.500' });
    expect(await data('stock_counts.cancel', o, { countId })).toEqual({ ok: true });
    expect(code(await op('stock_counts.cancel', o, { countId }))).toEqual([409, 'already_decided']);
  });

  it('1618: a line counted without internet is refused when somebody counted it meanwhile', async () => {
    const o = tok(L, 'owner');
    const { countId } = await data<{ countId: string }>('stock_counts.start', o, { clientEventId: randomUUID(), locationId: L.cat.warehouse, itemIds: [L.cat.wood] });
    const lineId = (await data<Sheet>('stock_counts.get', o, { countId })).lines[0]!.id;
    const save = (countedQtyBase: number, seenCountedQtyBase?: number | null) =>
      op('stock_counts.save_lines', o, { countId, lines: [{ lineId, countedQtyBase, ...(seenCountedQtyBase === undefined ? {} : { seenCountedQtyBase }) }] });
    expect(code(await save(7, null))[0]).toBe(200);
    expect(code(await save(9, null))).toEqual([409, 'value_changed']);
    expect((await data<Sheet>('stock_counts.get', o, { countId })).lines[0]!.countedQtyBase).toBe('7.000');
    // the same line sent twice, then with what was seen, then without the check ("Garder mon chiffre")
    expect(code(await save(7, null))[0]).toBe(200);
    expect(code(await save(8, 7))[0]).toBe(200);
    expect(code(await save(9))[0]).toBe(200);
    await data('stock_counts.cancel', o, { countId });
    expect(code(await save(9, 9))).toEqual([409, 'already_decided']);
  });

  it('walls and rights: another company 404; no stock.post 403; reason missing 400 invalid_input; nothing counted empty_document', async () => {
    expect(code(await op('stock_counts.start', tok(B, 'owner'), { clientEventId: randomUUID(), locationId: L.cat.warehouse }))).toEqual([404, 'not_found']);
    expect(code(await op('stock_counts.start', tok(L, 'magasin'), { clientEventId: randomUUID(), locationId: L.cat.vehicle }))).toEqual([403, 'forbidden_role']);
    const o = tok(L, 'owner');
    const { countId } = await data<{ countId: string }>('stock_counts.start', o, { clientEventId: randomUUID(), locationId: L.cat.warehouse, itemIds: [L.cat.wood] });
    expect(code(await op('stock_counts.post', o, { clientEventId: randomUUID(), countId }))[1]).toBe('empty_document');
    const line = (await data<Sheet>('stock_counts.get', o, { countId })).lines[0]!;
    await data('stock_counts.save_lines', o, { countId, lines: [{ lineId: line.id, countedQtyBase: 1 }] });
    expect(code(await op('stock_counts.post', o, { clientEventId: randomUUID(), countId }))).toEqual([400, 'invalid_input']);
    expect(await data('stock_counts.get', tok(B, 'owner'), { countId })).toBeNull();
    expect(code(await op('stock_counts.get', tok(L, 'worker'), { countId }))).toEqual([403, 'forbidden_role']);
    await data('stock_counts.cancel', o, { countId });
  });
});

describe('items.set_stock_settings and stock_lots.list', () => {
  it('minimum and lot switch; lot switch with stock -> 409 invalid_transition', async () => {
    expect(await data('items.set_stock_settings', tok(L, 'production'), { itemId: L.cat.screw, minQtyBase: 12, tracksBatches: true })).toEqual({ ok: true });
    const row = (await sql<{ min: string; tracks: boolean }>('SELECT min_qty_base::text AS min, tracks_batches AS tracks FROM items WHERE id = $1', [L.cat.screw]))[0];
    expect(row).toEqual({ min: '12.000', tracks: true });
    expect(code(await op('items.set_stock_settings', tok(L, 'owner'), { itemId: L.cat.wood, minQtyBase: null, tracksBatches: true }))).toEqual([409, 'invalid_transition']);
    expect(code(await op('items.set_stock_settings', tok(L, 'magasin'), { itemId: L.cat.wood, minQtyBase: 1, tracksBatches: false }))).toEqual([403, 'forbidden_role']);
  });

  it('lots in FEFO order with their location', async () => {
    const page = await data<{ rows: { batchNumber: string; locationId: string; qtyBase: string; expired: boolean | null }[]; total: number }>(
      'stock_lots.list', tok(L, 'magasin'), {});
    expect(page.rows).toEqual([expect.objectContaining({ batchNumber: 'LOT-1', locationId: L.cat.warehouse, qtyBase: '5.000', expired: false })]);
    expect((await data<{ total: number }>('stock_lots.list', tok(L, 'magasin'), { filters: ['expired'] })).total).toBe(0);
  });
});
