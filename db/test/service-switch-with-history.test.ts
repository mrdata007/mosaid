// 1606 (REVIEW STOP: stock): goods do not become a service, nor the reverse, once the item has stock, a movement or a document line.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb } from '../src/testing.js';
import { createInvoice, seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
let A: InvoicingCo;
let B: InvoicingCo;
let n = 0;

beforeAll(async () => {
  t = await createTestDb();
  A = await seedInvoicing(t, 'Type et historique');
  B = await seedInvoicing(t, 'Autre type et historique');
}, 600_000);
afterAll(async () => {
  await t?.db.close();
});

type Type = 'stockable' | 'consumable' | 'service';
const val = async <T>(c: InvoicingCo, sql: string, args: unknown[] = []): Promise<T> => (await t.asUser(c.as('owner'), (q) => q<{ v: T }>(sql, args)))[0]!.v;
const save = (c: InvoicingCo, p: object) => val<string>(c, 'SELECT app.save_item($1::jsonb)::text AS v', [JSON.stringify(p)]);
const newItem = (c: InvoicingCo, type: Type | null) => save(c, { code: `TYP-${++n}`, name: `Article ${n}`, base_unit_id: c.cat.piece, ...(type ? { item_type: type } : {}) });
const typeOf = async (item: string) => (await t.asAdmin((q) => q<{ v: Type | null }>('SELECT item_type AS v FROM items WHERE id = $1', [item])))[0]!.v;
const direct = (item: string, type: Type) => t.asAdmin((q) => q('UPDATE items SET item_type = $2 WHERE id = $1', [item, type]));
const move = (c: InvoicingCo, item: string, type: string, qty: number) =>
  val<string>(c, `SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, $3::app.movement_type, $4, $5, 'test', NULL)::text AS v`, [item, c.cat.warehouse, type, qty, type === 'opening' ? 1000 : null]);
const sale = (item: string) => [{ item_id: item, qty: 1, unit_price_centimes: 10000, vat_rate_bp: 2000 }];
const buy = (c: InvoicingCo, item: string) => [{ item_id: item, unit_id: c.cat.piece, qty: 1, line_total_centimes: 12000, vat_centimes: 2000 }];

/** A draft of each document with one line of the item, and the table of its lines (credit notes: the invoice's and the bill's). */
const DOCUMENTS: [string, string, (c: InvoicingCo, item: string) => Promise<unknown>][] = [
  ['a customer order', 'sales_order_lines', (c, item) => val(c, 'SELECT app.create_sales_order($1, $2::jsonb)::text AS v', [c.p.customer, JSON.stringify(sale(item))])],
  ['a supplier order', 'purchase_order_lines', (c, item) => val(c, 'SELECT app.create_purchase_order($1, $2::jsonb)::text AS v', [c.p.supplier, JSON.stringify(buy(c, item))])],
  ['a delivery note', 'delivery_note_lines', (c, item) => val(c, 'SELECT app.create_delivery_note($1, $2::jsonb, NULL, NULL, $3)::text AS v', [c.p.customer, JSON.stringify([{ item_id: item, qty: 1 }]), c.cat.warehouse])],
  ['a receipt', 'receipt_lines', (c, item) => val(c, `SELECT app.draft_receipt(gen_random_uuid(), $1, 'test/bl.jpg', NULL, $2::jsonb, NULL)::text AS v`, [c.p.supplier, JSON.stringify([{ item_id: item, unit_id: c.cat.piece, qty: 1 }])])],
  ['an invoice', 'invoice_lines', (c, item) => createInvoice(t, c.as('office'), c.p.customer, sale(item))],
  ['a supplier bill', 'supplier_invoice_lines', (c, item) => val(c, `SELECT app.propose_supplier_invoice(gen_random_uuid(), 'test/f.jpg', NULL, $1::jsonb, $2::jsonb, 'invoice')::text AS v`, [
    JSON.stringify({ supplier_id: c.p.supplier, supplier_ref: `F-${++n}`, invoice_date: '2026-01-15', total_centimes: 12000, vat_centimes: 2000 }), JSON.stringify(buy(c, item))])],
];

describe('with history: refused across the service line, whoever writes it', () => {
  it.each([['stockable', 'service'], ['service', 'stockable'], ['service', 'consumable']] as const)('a line on an order: %s -> %s', async (was, to) => {
    const item = await newItem(A, was);
    await DOCUMENTS[0]![2](A, item);
    await expect(save(A, { id: item, name: 'Renommé', item_type: to })).rejects.toThrow('item_type_in_use');
    await expect(direct(item, to)).rejects.toThrow('item_type_in_use');
    expect(await typeOf(item)).toBe(was);
    // the same value, and the rest of the product, save as before
    await save(A, { id: item, name: 'Renommé', item_type: was });
  });

  it.each(DOCUMENTS)('a line on %s holds the type', async (_name, table, make) => {
    const item = await newItem(A, 'stockable');
    await make(A, item);
    expect((await t.asAdmin((q) => q<{ n: number }>(`SELECT count(*)::int AS n FROM ${table} WHERE item_id = $1`, [item])))[0]!.n).toBe(1);
    await expect(save(A, { id: item, item_type: 'service' })).rejects.toThrow('item_type_in_use');
  });

  it('10 in stock; then nothing left but the movements: still refused', async () => {
    const item = await newItem(A, 'stockable');
    await move(A, item, 'opening', 10);
    await expect(save(A, { id: item, item_type: 'service' })).rejects.toThrow('item_type_in_use');
    await move(A, item, 'adjustment', -10);
    await expect(save(A, { id: item, item_type: 'service' })).rejects.toThrow('item_type_in_use');
  });

  it('an item without a type counts as goods', async () => {
    const item = await newItem(A, null);
    await move(A, item, 'opening', 1);
    await expect(save(A, { id: item, item_type: 'service' })).rejects.toThrow('item_type_in_use');
    await save(A, { id: item, item_type: 'stockable' });
    expect(await typeOf(item)).toBe('stockable');
  });

  it('between two types of goods: free, with stock too', async () => {
    const item = await newItem(A, 'stockable');
    await move(A, item, 'opening', 10);
    await save(A, { id: item, item_type: 'consumable' });
    await save(A, { id: item, item_type: 'stockable' });
    expect(await typeOf(item)).toBe('stockable');
  });
});

it('without history: free in both directions', async () => {
  const item = await newItem(A, 'stockable');
  await save(A, { id: item, item_type: 'service' });
  await save(A, { id: item, item_type: 'consumable' });
  expect(await typeOf(item)).toBe('consumable');
});

it('the history of one company never holds the item of another', async () => {
  const mine = await newItem(A, 'stockable');
  const theirs = await newItem(B, 'stockable');
  await move(A, mine, 'opening', 10);
  await save(B, { id: theirs, item_type: 'service' });
  expect(await typeOf(theirs)).toBe('service');
  await expect(save(B, { id: mine, item_type: 'service' })).rejects.toThrow('not_found');
});
