// 1618: counts written without internet (REVIEW STOP: stock moves).
//   - site count: the stock moved since the person counted -> 'stale', nothing posted; not moved -> posted; the count
//     equals the stock of now -> accepted; no seen quantity -> as before; a repeat answers the first result
//   - count sheet: the line was counted by someone else meanwhile -> 'value_changed', nothing saved; the same value, or
//     the value seen, or a line without a seen value -> saved
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';

let t: TestDb;
let C: InvoicingCo;
let Z: InvoicingCo;
let site = '';
let store = '';

const uuid = () => crypto.randomUUID();
const val = async <T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> => (await t.asUser(who, (q) => q<{ v: T }>(sql, params)))[0]!.v;
const admin = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(sql, params));
const owner = () => C.as('owner');
const move = (location: string, qty: number) =>
  t.asUser(owner(), (q) => q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', $3, $4, 'test', NULL)`, [C.cat.wood, location, qty, qty * 100]));
const level = async () =>
  Number((await admin<{ q: string }>('SELECT coalesce(sum(qty_base), 0)::text AS q FROM stock_levels WHERE item_id = $1 AND location_id = $2', [C.cat.wood, store]))[0]!.q);
const moves = async () => (await admin<{ n: number }>('SELECT count(*)::int AS n FROM stock_movements WHERE company_id = $1', [C.co.companyId]))[0]!.n;
const count = (counted: number, seen: number | null, event = uuid(), who = owner()) =>
  val<string | null>(who, 'SELECT app.site_stock_count_once($1, $2, $3, NULL, $4, $5::numeric)::text AS v', [event, site, C.cat.wood, counted, seen]);

beforeAll(async () => {
  t = await createTestDb();
  C = await seedInvoicing(t, 'BTP Hors ligne');
  Z = await seedInvoicing(t, 'BTP Voisin');
  await move(C.cat.warehouse, 50);
  site = await val<string>(owner(), `SELECT app.create_chantier_once($1, NULL, 'Villa', NULL, '{}'::jsonb, 'suivi', NULL)::text AS v`, [uuid()]);
  store = (await admin<{ id: string }>('SELECT site_location_id::text AS id FROM chantiers WHERE project_id = $1', [site]))[0]!.id;
  await move(store, 10);
}, 120_000);
afterAll(async () => {
  await t.db.close();
});

describe('site_stock_count_once with the quantity seen', () => {
  it('refuses a count when a delivery came in between; nothing moves', async () => {
    // counted 8 while the phone showed 10; 30 more arrive before the count does
    await move(store, 30);
    const before = await moves();
    const event = uuid();
    await expect(count(8, 10, event)).rejects.toThrow('stale');
    expect(await level()).toBe(40);
    expect(await moves()).toBe(before);
    // the refused event is free again: the recount goes through under a new one or the same one
    expect(await count(38, 40, event)).not.toBeNull();
    expect(await level()).toBe(38);
  });

  it('a repeat answers the first result even though the stock is another one now', async () => {
    const event = uuid();
    const first = await count(37, 38, event);
    await move(store, 5);
    expect(await count(37, 38, event)).toBe(first);
    expect(await level()).toBe(42);
    await expect(count(36, 38, event)).rejects.toThrow('invalid_event');
  });

  it('accepts a count equal to the stock of now, and a count without a seen quantity', async () => {
    expect(await count(42, 7)).toBeNull();
    expect(await count(41, null)).not.toBeNull();
    expect(await level()).toBe(41);
    await val(owner(), 'SELECT app.site_stock_count_once($1, $2, $3, NULL, 40)::text AS v', [uuid(), site, C.cat.wood]);
    expect(await level()).toBe(40);
  });

  it('keeps the walls: another company, no right', async () => {
    await expect(count(1, 1, uuid(), Z.as('owner'))).rejects.toThrow('not_found');
    await expect(count(1, 1, uuid(), C.as('rh'))).rejects.toThrow('forbidden_role');
  });
});

describe('stock_count_save_lines_seen', () => {
  const save = (sheet: string, line: Record<string, unknown>, who = owner()) =>
    t.asUser(who, (q) => q('SELECT app.stock_count_save_lines_seen($1, $2::jsonb)', [sheet, JSON.stringify([line])]));
  const counted = async (id: string) =>
    (await admin<{ v: string | null }>('SELECT counted_qty_base::text AS v FROM stock_count_lines WHERE id = $1', [id]))[0]!.v;

  it('two people on the same line: the second is told, never overwrites', async () => {
    const sheet = await val<string>(owner(), 'SELECT app.stock_count_start_once($1, $2, NULL::uuid[], NULL)::text AS v', [uuid(), C.cat.warehouse]);
    const id = (await admin<{ id: string }>('SELECT id::text AS id FROM stock_count_lines WHERE count_id = $1', [sheet]))[0]!.id;

    await save(sheet, { line_id: id, counted_qty_base: 48, seen_counted_qty_base: null });
    expect(await counted(id)).toBe('48.000');
    await expect(save(sheet, { line_id: id, counted_qty_base: 45, seen_counted_qty_base: null })).rejects.toThrow('value_changed');
    expect(await counted(id)).toBe('48.000');
    // the same save again (the answer was lost), the same number from two people, and a change of what was seen
    await save(sheet, { line_id: id, counted_qty_base: 48, seen_counted_qty_base: null });
    await save(sheet, { line_id: id, counted_qty_base: 45, seen_counted_qty_base: 48 });
    expect(await counted(id)).toBe('45.000');
    // no seen value: as before
    await save(sheet, { line_id: id, counted_qty_base: 46 });
    expect(await counted(id)).toBe('46.000');

    // a seen value makes sense only with a count of a line of the sheet
    await expect(save(sheet, { line_id: id, seen_counted_qty_base: 46 })).rejects.toThrow('invalid_event');
    await expect(save(sheet, { item_id: C.cat.wood, counted_qty_base: 1, seen_counted_qty_base: null })).rejects.toThrow('invalid_event');
    await expect(save(sheet, { line_id: id, counted_qty_base: 1, seen_counted_qty_base: null }, Z.as('owner'))).rejects.toThrow('not_found');
    await expect(save(sheet, { line_id: id, counted_qty_base: 1 }, C.as('rh'))).rejects.toThrow('forbidden_role');

    await t.asUser(owner(), (q) => q('SELECT app.stock_count_cancel($1)', [sheet]));
    await expect(save(sheet, { line_id: id, counted_qty_base: 1, seen_counted_qty_base: null })).rejects.toThrow('already_decided');
  });
});
