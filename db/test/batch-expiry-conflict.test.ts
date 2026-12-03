// 1240 (WIRING_AUDIT P1-1, stock): a lot received again, or counted, with a DIFFERENT expiry is refused with
// batch_expiry_conflict (as run close, 0931) instead of silently keeping the old expiry.
//   Receipt: the whole receipt rolls back (no movement, still draft, lot keeps its expiry). Same expiry or no
//   expiry on the line -> the existing lot is reused.
//   Count save: same rule for a lot found by number; nothing saved on a refusal.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';
import { expectStockInvariants, makeLotItem } from './stock-count-invariants.js';

let t: TestDb;
let L: InvoicingCo;

const val = async <T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> => (await t.asUser(who, (q) => q<{ v: T }>(sql, params)))[0]!.v;
const admin = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(sql, params));

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Atelier P1-1');
}, 120_000);
afterAll(async () => {
  await t.db.close();
});

const lotsOf = (item: string) =>
  admin<{ n: string; e: string | null }>(
    'SELECT batch_number AS n, expiry_date::text AS e FROM batches WHERE item_id = $1 ORDER BY batch_number',
    [item],
  );
const movesOfItem = async (item: string) =>
  (await admin<{ n: number }>('SELECT count(*)::int AS n FROM stock_movements WHERE item_id = $1', [item]))[0]!.n;

describe('receipt', () => {
  const draftReceipt = async (item: string, batch: string, expiry: string | null): Promise<string> => {
    const r = await val<string>(L.as('magasin'), `SELECT app.draft_receipt($1, $2, 'test/bl.jpg', NULL, $3::jsonb, NULL)::text AS v`, [
      crypto.randomUUID(), L.p.supplier, JSON.stringify([{ item_id: item, unit_id: L.cat.piece, qty: 2 }]),
    ]);
    await t.asUser(L.as('admin'), (q) =>
      q('SELECT app.update_receipt_draft($1, $2::jsonb, $3::jsonb)', [r, '{}', JSON.stringify([
        { item_id: item, unit_id: L.cat.piece, qty: 2, line_total_centimes: 2000, vat_centimes: 333, batch_number: batch, expiry_date: expiry },
      ])]));
    return r;
  };
  const post = (r: string) => val<number>(L.as('admin'), 'SELECT app.post_receipt($1) AS v', [r]);
  const statusOf = async (r: string) => (await admin<{ s: string }>('SELECT status::text AS s FROM receipts WHERE id = $1', [r]))[0]!.s;

  it('lot L1 received with 2027-01-31, then again with 2027-03-31 -> batch_expiry_conflict, nothing posted, lot keeps its date', async () => {
    const item = await makeLotItem(t, L, 'LAIT-R');
    await post(await draftReceipt(item, 'L1', '2027-01-31'));
    expect(await movesOfItem(item)).toBe(1);
    const r2 = await draftReceipt(item, 'L1', '2027-03-31');
    await expect(post(r2)).rejects.toThrow('batch_expiry_conflict');
    expect(await statusOf(r2)).toBe('draft');
    expect(await movesOfItem(item)).toBe(1);
    expect(await lotsOf(item)).toEqual([{ n: 'L1', e: '2027-01-31' }]);
    await expectStockInvariants(t, L.co.companyId);
  });

  it('the same lot with the same expiry, or with none, reuses the lot and keeps its date', async () => {
    const item = await makeLotItem(t, L, 'LAIT-S');
    await post(await draftReceipt(item, 'L1', '2027-01-31'));
    const same = await draftReceipt(item, 'L1', '2027-01-31');
    await post(same);
    const none = await draftReceipt(item, 'L1', null);
    await post(none);
    expect([await statusOf(same), await statusOf(none)]).toEqual(['posted', 'posted']);
    expect(await movesOfItem(item)).toBe(3);
    expect(await lotsOf(item)).toEqual([{ n: 'L1', e: '2027-01-31' }]);
    await expectStockInvariants(t, L.co.companyId);
  });

  it('a lot stored without expiry: a line with an expiry is refused too (the stored date never changes silently)', async () => {
    const item = await makeLotItem(t, L, 'LAIT-N');
    await post(await draftReceipt(item, 'L0', null));
    const r2 = await draftReceipt(item, 'L0', '2027-05-31');
    await expect(post(r2)).rejects.toThrow('batch_expiry_conflict');
    expect(await statusOf(r2)).toBe('draft');
    expect(await lotsOf(item)).toEqual([{ n: 'L0', e: null }]);
  });
});

describe('stock count save lines', () => {
  const start = (location: string, items: string[]) =>
    val<string>(L.as('owner'), 'SELECT app.stock_count_start_once($1, $2, $3::uuid[], NULL)::text AS v', [crypto.randomUUID(), location, items]);
  const save = (count: string, lines: object[]) =>
    t.asUser(L.as('owner'), (q) => q('SELECT app.stock_count_save_lines($1, $2::jsonb)', [count, JSON.stringify(lines)]));
  const cancel = (count: string) => t.asUser(L.as('owner'), (q) => q('SELECT app.stock_count_cancel($1)', [count]));
  const countLines = async (count: string) =>
    (await admin<{ n: number }>('SELECT count(*)::int AS n FROM stock_count_lines WHERE count_id = $1', [count]))[0]!.n;

  it('a lot found by number with another expiry -> batch_expiry_conflict, nothing saved, lot keeps its date', async () => {
    const item = await makeLotItem(t, L, 'COLLE-C');
    await admin(`INSERT INTO batches (company_id, item_id, batch_number, expiry_date) VALUES ($1, $2, 'K1', '2028-06-30')`, [L.co.companyId, item]);
    const c = await start(L.cat.vehicle, [item]);
    const before = await countLines(c);
    await expect(save(c, [{ item_id: item, batch_number: 'K1', expiry_date: '2028-09-30', counted_qty_base: 2 }])).rejects.toThrow('batch_expiry_conflict');
    expect(await countLines(c)).toBe(before);
    expect(await lotsOf(item)).toEqual([{ n: 'K1', e: '2028-06-30' }]);
    await cancel(c);
  });

  it('the same lot with the same expiry, or with none, is that lot; a new number is created with its expiry', async () => {
    const item = await makeLotItem(t, L, 'COLLE-S');
    await admin(`INSERT INTO batches (company_id, item_id, batch_number, expiry_date) VALUES ($1, $2, 'K1', '2028-06-30')`, [L.co.companyId, item]);
    const c = await start(L.cat.vehicle, [item]);
    await save(c, [{ item_id: item, batch_number: 'K1', expiry_date: '2028-06-30', counted_qty_base: 2 }]);
    await save(c, [{ item_id: item, batch_number: 'K1', counted_qty_base: 3 }]);
    await save(c, [{ item_id: item, batch_number: 'K1', expiry_date: null, counted_qty_base: 3 }]);
    await save(c, [{ item_id: item, batch_number: 'K2', expiry_date: '2029-01-31', counted_qty_base: 1 }]);
    expect(await lotsOf(item)).toEqual([{ n: 'K1', e: '2028-06-30' }, { n: 'K2', e: '2029-01-31' }]);
    const k = await admin<{ b: string; q: string }>(
      `SELECT b.batch_number AS b, l.counted_qty_base::text AS q FROM stock_count_lines l JOIN batches b ON b.id = l.batch_id
        WHERE l.count_id = $1 ORDER BY b.batch_number`, [c]);
    expect(k).toEqual([{ b: 'K1', q: '3.000' }, { b: 'K2', q: '1.000' }]);
    await cancel(c);
  });
});
