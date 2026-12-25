// 1606 (REVIEW STOP: stock): batch tracking of an item that has stock is switched by no path: app.save_item (product form),
// app.set_item_stock_settings (0594), a direct UPDATE. Two connections: batch-tracking-with-stock.concurrent.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';
import { expectStockInvariants } from './stock-count-invariants.js';

let t: TestDb;
let A: InvoicingCo;
let B: InvoicingCo;
let n = 0;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedInvoicing(t, 'Lots et stock');
  B = await seedInvoicing(t, 'Autre lots et stock');
}, 600_000);
afterAll(async () => {
  await t?.db.close();
});

const val = async <T>(c: InvoicingCo, sql: string, args: unknown[] = []): Promise<T> => (await t.asUser(c.as('owner'), (q) => q<{ v: T }>(sql, args)))[0]!.v;
const newItem = (c: InvoicingCo, tracks: boolean): Promise<string> =>
  val(c, 'SELECT app.save_item($1::jsonb)::text AS v', [JSON.stringify({ code: `LOT-${++n}`, name: `Article ${n}`, base_unit_id: c.cat.piece, tracks_batches: tracks })]);
const newBatch = async (c: InvoicingCo, item: string): Promise<string> =>
  (await t.asAdmin((q) => q<{ id: string }>(`INSERT INTO batches (company_id, item_id, batch_number) VALUES ($1, $2, 'L1') RETURNING id::text AS id`, [c.co.companyId, item])))[0]!.id;
const move = (c: InvoicingCo, item: string, batch: string | null, type: string, qty: number): Promise<string> =>
  val(c, `SELECT app.post_stock_movement_once(NULL, $1, $2, $3, $4::app.movement_type, $5, $6, 'test', NULL)::text AS v`, [item, c.cat.warehouse, batch, type, qty, type === 'receipt' ? qty * 100 : null]);
const save = (c: InvoicingCo, item: string, patch: Record<string, unknown>) => val(c, 'SELECT app.save_item($1::jsonb)::text AS v', [JSON.stringify({ id: item, ...patch })]);
const tracks = async (item: string) => (await t.asAdmin((q) => q<{ v: boolean }>('SELECT tracks_batches AS v FROM items WHERE id = $1', [item])))[0]!.v;

const PATHS: [string, (c: InvoicingCo, item: string, on: boolean) => Promise<unknown>][] = [
  ['app.save_item', (c, item, on) => save(c, item, { tracks_batches: on })],
  ['app.set_item_stock_settings', (c, item, on) => val(c, 'SELECT app.set_item_stock_settings($1, NULL, $2) AS v', [item, on])],
  ['a direct UPDATE', (_c, item, on) => t.asAdmin((q) => q('UPDATE items SET tracks_batches = $2 WHERE id = $1', [item, on]))],
];

describe.each(PATHS)('%s', (_name, set) => {
  it.each([false, true])('an item with stock (batches: %s) keeps its setting; the same value is accepted; at zero it changes, and back', async (was) => {
    const item = await newItem(A, was);
    const batch = was ? await newBatch(A, item) : null;
    await move(A, item, batch, 'receipt', 5);

    await expect(set(A, item, !was)).rejects.toThrow('invalid_transition');
    expect(await tracks(item)).toBe(was);
    await set(A, item, was);
    // the stock is still usable, down to nothing
    await move(A, item, batch, 'adjustment', -2);
    await expect(set(A, item, !was)).rejects.toThrow('invalid_transition');
    await move(A, item, batch, 'adjustment', -3);

    await set(A, item, !was);
    expect(await tracks(item)).toBe(!was);
    await set(A, item, was);
    expect(await tracks(item)).toBe(was);
    await expectStockInvariants(t, A.co.companyId);
  });

  it('an item that never moved changes freely', async () => {
    const item = await newItem(A, false);
    await set(A, item, true);
    expect(await tracks(item)).toBe(true);
  });
});

describe('stock that does not fit the setting: switching is the way out', () => {
  const SETTERS = PATHS.slice(0, 2);
  const deliver = async (item: string, qty: number): Promise<string> => {
    const dn = await val<string>(A, 'SELECT app.create_delivery_note($1, $2::jsonb, NULL, NULL, $3)::text AS v', [A.p.customer, JSON.stringify([{ item_id: item, qty }]), A.cat.warehouse]);
    await val(A, 'SELECT app.post_delivery_note($1) AS v', [dn]);
    return dn;
  };
  const cancel = (dn: string) => val(A, `SELECT app.cancel_delivery_note_once(NULL, $1, 'erreur') AS v`, [dn]);
  const qty = async (item: string) => (await t.asAdmin((q) => q<{ v: number }>('SELECT coalesce(sum(qty_base), 0)::int AS v FROM stock_levels WHERE item_id = $1', [item])))[0]!.v;

  it.each(SETTERS.flatMap(([name, set]) => [false, true].map((was) => [name, was, set] as const)))(
    '%s (batches: %s): delivered, switched at zero, the note cancelled -> switched back, held again, delivered again', async (_name, was, set) => {
      const item = await newItem(A, was);
      const batch = was ? await newBatch(A, item) : null;
      await move(A, item, batch, 'receipt', 5);
      const dn = await deliver(item, 5);
      await set(A, item, !was);
      await cancel(dn);
      expect(await qty(item)).toBe(5);
      await expect(deliver(item, 5)).rejects.toThrow();

      await set(A, item, was);
      // it fits again: held like any other product
      await expect(set(A, item, !was)).rejects.toThrow('invalid_transition');
      await deliver(item, 5);
      expect(await qty(item)).toBe(0);
      await expectStockInvariants(t, A.co.companyId);
    });

  it.each(SETTERS)('%s: mixed stock is cleared part by part, whichever setting is on', async (_name, set) => {
    const item = await newItem(A, false);
    await move(A, item, null, 'receipt', 5);
    const dn = await deliver(item, 5);
    await set(A, item, true);
    const batch = await newBatch(A, item);
    await move(A, item, batch, 'receipt', 3);
    await cancel(dn);
    expect(await qty(item)).toBe(8);

    await set(A, item, false); // the 5 without a batch
    await set(A, item, true); // still mixed: free both ways
    await set(A, item, false);
    await deliver(item, 5);
    await set(A, item, true); // the 3 of the batch
    await expect(set(A, item, false)).rejects.toThrow('invalid_transition');
    await deliver(item, 3);
    expect(await qty(item)).toBe(0);
    await expectStockInvariants(t, A.co.companyId);
  });
});

describe('around the guard', () => {
  it('a receipt reversed back to zero frees the setting', async () => {
    const item = await newItem(A, false);
    const receipt = await move(A, item, null, 'receipt', 5);
    await expect(save(A, item, { tracks_batches: true })).rejects.toThrow('invalid_transition');
    await val(A, `SELECT app.reverse_stock_movement($1, 'essai')::text AS v`, [receipt]);
    await save(A, item, { tracks_batches: true });
    expect(await tracks(item)).toBe(true);
  });

  it('a refused switch writes nothing else of the save; the other fields save as before with the unchanged value', async () => {
    const item = await newItem(A, false);
    await move(A, item, null, 'receipt', 1);
    await expect(save(A, item, { name: 'Renommé', tracks_batches: true })).rejects.toThrow('invalid_transition');
    const name = async () => (await t.asAdmin((q) => q<{ v: string }>('SELECT name AS v FROM items WHERE id = $1', [item])))[0]!.v;
    expect(await name()).not.toBe('Renommé');
    await save(A, item, { name: 'Renommé', tracks_batches: false });
    expect(await name()).toBe('Renommé');
  });

  it('the stock of one company never locks the item of another', async () => {
    const mine = await newItem(A, false);
    const theirs = await newItem(B, false);
    await move(A, mine, null, 'receipt', 5);
    await save(B, theirs, { tracks_batches: true });
    expect(await tracks(theirs)).toBe(true);
    await expect(save(B, mine, { tracks_batches: true })).rejects.toThrow('not_found');
    expect(await tracks(mine)).toBe(false);
  });
});
