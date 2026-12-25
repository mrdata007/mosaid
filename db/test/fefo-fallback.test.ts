// 0755: server-side FEFO fallback. A transfer (single, multi-line) or a scrap line for a lot-tracked item
// that arrives without a lot takes lots first-expiry-first, splits over lots, refuses only when short.
//   - one lot -> that lot; two lots -> split, earliest expiry first; short -> insufficient_stock, nothing moved
//   - transfer leaves expired lots out; scrap includes them (earliest expiry first)
//   - an untracked item and an explicit lot behave as before
//   - multi-line transfer: one stock_transfer_lines row per lot, replay returns the same transfer
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';
import { expectStockInvariants, levelOf, makeLotItem } from './stock-count-invariants.js';

let t: TestDb;
let L: InvoicingCo;
let dest = '';

const uuid = () => crypto.randomUUID();
const admin = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(sql, params));
const val = async <T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> => (await t.asUser(who, (q) => q<{ v: T }>(sql, params)))[0]!.v;

async function lot(item: string, number: string, daysOffset: number | null, qty: number): Promise<string> {
  const id = (await admin<{ id: string }>(
    `INSERT INTO batches (company_id, item_id, batch_number, expiry_date)
     VALUES ($1, $2, $3, CASE WHEN $4::int IS NULL THEN NULL ELSE app.today() + $4::int END) RETURNING id::text AS id`,
    [L.co.companyId, item, number, daysOffset],
  ))[0]!.id;
  await t.asUser(L.as('owner'), (q) =>
    q(`SELECT app.post_stock_movement_once(NULL, $1, $2, $3, 'receipt', $4, $5, 'test', NULL)`, [item, L.cat.warehouse, id, qty, qty * 1000]),
  );
  return id;
}

const transfer = (item: string, qty: number, batch: string | null = null, e = uuid()) =>
  val<string>(L.as('office'), 'SELECT app.transfer_stock_once($1, $2, $3, $4, $5, $6)::text AS v', [e, item, L.cat.warehouse, dest, batch, qty]);
const scrap = (item: string, qty: number, batch: string | null = null, e = uuid()) =>
  val<string>(L.as('office'), 'SELECT app.scrap_stock_once($1, $2, $3, $4, $5, $6)::text AS v', [e, item, L.cat.warehouse, batch, qty, 'périmé']);
const batchTransfer = (lines: object[], e = uuid()) =>
  val<string>(L.as('office'), 'SELECT app.transfer_stock_batch_once($1, $2, $3, $4::jsonb, NULL)::text AS v', [e, L.cat.warehouse, dest, JSON.stringify(lines)]);
const movesOf = async (item: string) => (await admin<{ n: number }>('SELECT count(*)::int AS n FROM stock_movements WHERE item_id = $1', [item]))[0]!.n;

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Grossiste FEFO');
  dest = (await admin<{ id: string }>(
    `INSERT INTO locations (company_id, kind, name) VALUES ($1, 'warehouse', 'Dépôt FEFO') RETURNING id::text AS id`,
    [L.co.companyId],
  ))[0]!.id;
}, 120_000);
afterAll(async () => {
  await t.db.close();
});

describe('0755 FEFO fallback', () => {
  it('single lot: a transfer without a lot takes it', async () => {
    const item = await makeLotItem(t, L, 'FEFO-ONE');
    const a = await lot(item, 'ONE-A', 30, 10);
    await transfer(item, 4);
    expect([await levelOf(t, item, L.cat.warehouse, a), await levelOf(t, item, dest, a)]).toEqual(['6.000', '4.000']);
  });

  it('two lots: split, earliest expiry first; replay does not move twice; short stock refused with nothing moved', async () => {
    const item = await makeLotItem(t, L, 'FEFO-TWO');
    const late = await lot(item, 'TWO-LATE', 90, 5);
    const soon = await lot(item, 'TWO-SOON', 10, 3);
    const e = uuid();
    const first = await transfer(item, 6, null, e);
    expect(first).toMatch(/^[0-9a-f-]{36}$/);
    expect(await transfer(item, 6, null, e)).toBe(first);
    expect([await levelOf(t, item, L.cat.warehouse, soon), await levelOf(t, item, dest, soon)]).toEqual(['0.000', '3.000']);
    expect([await levelOf(t, item, L.cat.warehouse, late), await levelOf(t, item, dest, late)]).toEqual(['2.000', '3.000']);
    expect(await movesOf(item)).toBe(2 + 4); // 2 receipts + 2 lots x (out + in)
    // The split is ONE document with a line per lot, and the returned id is that document (transfers.get shows both lots).
    const doc = await admin<{ position: number; batch_id: string; qty_base: string }>(
      `SELECT position, batch_id::text, qty_base::text FROM stock_transfer_lines WHERE transfer_id = $1 ORDER BY position`, [first]);
    expect(doc).toEqual([{ position: 1, batch_id: soon, qty_base: '3.000' }, { position: 2, batch_id: late, qty_base: '3.000' }]);
    const n = await movesOf(item);
    await expect(transfer(item, 3)).rejects.toThrow('insufficient_stock'); // only 2 left
    expect(await movesOf(item)).toBe(n);
    await expectStockInvariants(t, L.co.companyId);
  });

  it('no lot named: an inactive source store is invalid_movement before any lot is picked', async () => {
    const item = await makeLotItem(t, L, 'FEFO-INACTIVE');
    await lot(item, 'IN-A', 10, 3);
    const closed = (await admin<{ id: string }>(
      `INSERT INTO locations (company_id, kind, name, active) VALUES ($1, 'warehouse', 'Dépôt fermé FEFO', false) RETURNING id::text AS id`,
      [L.co.companyId],
    ))[0]!.id;
    await expect(
      val(L.as('office'), 'SELECT app.transfer_stock_once($1, $2, $3, $4, NULL, 1)::text AS v', [uuid(), item, closed, dest]),
    ).rejects.toThrow('invalid_movement');
  });

  it('a transfer leaves expired lots out; an explicit lot still moves them', async () => {
    const item = await makeLotItem(t, L, 'FEFO-EXP');
    const expired = await lot(item, 'EXP-OLD', -5, 4);
    const good = await lot(item, 'EXP-GOOD', 20, 2);
    await expect(transfer(item, 3)).rejects.toThrow('insufficient_stock'); // 2 good only
    await transfer(item, 2);
    expect(await levelOf(t, item, dest, good)).toBe('2.000');
    await transfer(item, 1, expired);
    expect(await levelOf(t, item, dest, expired)).toBe('1.000');
  });

  it('scrap without a lot: expired lots first, split, short refused', async () => {
    const item = await makeLotItem(t, L, 'FEFO-SCRAP');
    const expired = await lot(item, 'SCR-OLD', -2, 3);
    const good = await lot(item, 'SCR-GOOD', 40, 5);
    const damaged = L.cat.damaged;
    const first = await scrap(item, 4);
    expect(first).toMatch(/^[0-9a-f-]{36}$/);
    expect([await levelOf(t, item, damaged, expired), await levelOf(t, item, damaged, good)]).toEqual(['3.000', '1.000']);
    await expect(scrap(item, 5)).rejects.toThrow('insufficient_stock'); // 4 left
    await scrap(item, 4);
    expect(await levelOf(t, item, L.cat.warehouse, good)).toBe('0.000');
    await expectStockInvariants(t, L.co.companyId);
  });

  it('untracked item and an explicit lot behave as before', async () => {
    await t.asUser(L.as('owner'), (q) =>
      q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 5, 5000, 'test', NULL)`, [L.cat.screw, L.cat.warehouse]),
    );
    await transfer(L.cat.screw, 2);
    expect(await levelOf(t, L.cat.screw, dest)).toBe('2.000');
    await expect(transfer(L.cat.screw, 9)).rejects.toThrow('insufficient_stock');
    const item = await makeLotItem(t, L, 'FEFO-EXPLICIT');
    const a = await lot(item, 'EX-A', 10, 3);
    const b = await lot(item, 'EX-B', 50, 3);
    await transfer(item, 2, b); // not first-expiry: the named lot is honoured
    expect([await levelOf(t, item, dest, a), await levelOf(t, item, dest, b)]).toEqual(['0.000', '2.000']);
    await expect(transfer(item, 1, uuid())).rejects.toThrow(); // unknown lot still refused
  });

  it('multi-line transfer: FEFO per line, one stock_transfer_lines row per lot, replay-safe, short rolls back', async () => {
    const item = await makeLotItem(t, L, 'FEFO-BATCH');
    const soon = await lot(item, 'BT-SOON', 5, 2);
    const late = await lot(item, 'BT-LATE', 60, 6);
    const plain = (await admin<{ id: string }>(
      `INSERT INTO items (company_id, code, name, photo_path, base_unit_id) VALUES ($1, 'FEFO-PLAIN', 'Simple', 'test/p.jpg', $2) RETURNING id::text AS id`,
      [L.co.companyId, L.cat.piece],
    ))[0]!.id;
    await t.asUser(L.as('owner'), (q) =>
      q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 5, 5000, 'test', NULL)`, [plain, L.cat.warehouse]),
    );
    const lines = [{ item_id: item, qty_base: 5 }, { item_id: plain, qty_base: 1 }, { item_id: item, qty_base: 2 }];
    const ev = uuid();
    const tid = await batchTransfer(lines, ev);
    expect(await batchTransfer(lines, ev)).toBe(tid);
    const rows = await admin<{ position: number; batch_id: string | null; qty_base: string }>(
      `SELECT position, batch_id::text, qty_base::text FROM stock_transfer_lines WHERE transfer_id = $1 ORDER BY position`,
      [tid],
    );
    expect(rows).toEqual([
      { position: 1, batch_id: soon, qty_base: '2.000' },
      { position: 2, batch_id: late, qty_base: '3.000' },
      { position: 3, batch_id: null, qty_base: '1.000' },
      { position: 4, batch_id: late, qty_base: '2.000' },
    ]);
    expect([await levelOf(t, item, L.cat.warehouse, soon), await levelOf(t, item, L.cat.warehouse, late)]).toEqual(['0.000', '1.000']);
    // Second line of the next call is short: the whole transfer is refused, nothing moved.
    const before = await movesOf(item);
    await expect(batchTransfer([{ item_id: plain, qty_base: 1 }, { item_id: item, qty_base: 2 }])).rejects.toThrow('insufficient_stock');
    expect(await movesOf(item)).toBe(before);
    expect(await levelOf(t, plain, L.cat.warehouse)).toBe('4.000');
    await expectStockInvariants(t, L.co.companyId);
  });
});
