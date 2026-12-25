// Block C (P1-C stock and production) database tests — migrations 0775–0779:
//   C1 (0775): concurrent non-overlapping zone counts in one store, overlap refused naming the other count,
//              whole-store vs zone blocked both ways, validating zone 1 leaves zone 2 open and correct.
//   C2 (0779): app.my_employee_id() resolves the signed-in user's active employee row.
//   C3 (0776): credit note "Retour en stock" returns to the delivery's store (fallback to default when none),
//              'damaged' unchanged, lot-tracked delivery from store B returns to store B.
//   C4 (0777): app.first_count_progress() separates usable store value from damaged/scrap store value without
//              changing item_costs.
//   C6 (0778): backfill item_catalog_costs from import_refs.data->>'cost_centimes' (insert only, cost > 0).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { approveInvoiceText, createInvoice, postInvoice, seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';
import { expectStockInvariants, levelOf, makeLotItem } from './stock-count-invariants.js';

let t: TestDb;
let L: InvoicingCo;
let storeB = '';
let damagedLoc = '';
let catItem1 = '';
let catItem2 = '';
let catItem3 = '';

const uuid = () => crypto.randomUUID();
const val = async <T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> =>
  (await t.asUser(who, (q) => q<{ v: T }>(sql, params)))[0]!.v;
const admin = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) =>
  t.asAdmin((q) => q<T>(sql, params));
const owner = () => L.as('owner');

const startArea = (who: UserCtx, location: string, area: object | null, itemIds: string[] | null = null, note: string | null = null) =>
  val<string>(who, 'SELECT app.stock_count_start_area_once($1, $2, $3::uuid[], $4, $5::jsonb)::text AS v', [
    uuid(),
    location,
    itemIds,
    note,
    area === null ? null : JSON.stringify(area),
  ]);
const saveLines = (who: UserCtx, count: string, lines: object[]) =>
  t.asUser(who, (q) => q('SELECT app.stock_count_save_lines($1, $2::jsonb)', [count, JSON.stringify(lines)]));
const postCount = (who: UserCtx, count: string) =>
  val<{ posted?: { countId: string; number: number; movements: number }; staleLines?: string[] }>(
    who,
    'SELECT app.stock_count_post_once($1, $2) AS v',
    [uuid(), count],
  );
const cancelCount = (who: UserCtx, count: string) =>
  t.asUser(who, (q) => q('SELECT app.stock_count_cancel($1)', [count]));

async function makeItem(code: string, name: string, category: string | null): Promise<string> {
  return (
    await admin<{ id: string }>(
      `INSERT INTO items (company_id, code, name, photo_path, base_unit_id, category)
       VALUES ($1, $2, $3, 'test/p1c.jpg', $4, $5) RETURNING id::text AS id`,
      [L.co.companyId, code, name, L.cat.piece, category],
    )
  )[0]!.id;
}

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Atelier P1C Stock');
  storeB = (
    await admin<{ id: string }>(
      `INSERT INTO locations (company_id, kind, name, active, is_default)
       VALUES ($1, 'warehouse', 'Dépôt B', true, false) RETURNING id::text AS id`,
      [L.co.companyId],
    )
  )[0]!.id;
  damagedLoc = (
    await admin<{ id: string }>(
      `SELECT id::text FROM locations WHERE company_id = $1 AND kind = 'damaged' AND active ORDER BY created_at LIMIT 1`,
      [L.co.companyId],
    )
  )[0]!.id;
  catItem1 = await makeItem('Z1-001', 'Vis inox 1', 'ZoneA');
  catItem2 = await makeItem('Z2-001', 'Boulon inox 2', 'ZoneB');
  catItem3 = await makeItem('Z1-002', 'Écrou inox 3', 'ZoneA');
}, 120_000);

afterAll(async () => {
  await t.db.close();
});

describe('C1: concurrent non-overlapping zone counts', () => {
  it('two disjoint zone counts stay open together; overlap is refused naming the other count; validating zone 1 leaves zone 2 open and valid', async () => {
    const z1 = await startArea(owner(), L.cat.warehouse, { category: 'ZoneA' });
    const z2 = await startArea(owner(), L.cat.warehouse, { category: 'ZoneB' });
    expect(z1).not.toBe(z2);

    // Overlapping area (search 'inox' hits both ZoneA and ZoneB) -> refused with stock_count_overlap naming ZoneA.
    let err: unknown = null;
    try {
      await startArea(owner(), L.cat.warehouse, { search: 'inox' });
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(Error);
    expect((err as Error).message).toBe('stock_count_overlap');
    expect((err as { detail?: string }).detail).toContain('ZoneA');

    // Adding a found item that is already in z2 into z1 -> refused with stock_count_overlap naming ZoneB.
    let addErr: unknown = null;
    try {
      await saveLines(owner(), z1, [{ item_id: catItem2, counted_qty_base: 2 }]);
    } catch (e) {
      addErr = e;
    }
    expect((addErr as Error).message).toBe('stock_count_overlap');
    expect((addErr as { detail?: string }).detail).toContain('ZoneB');

    // Whole-store count blocked while any zone count is open.
    await expect(startArea(owner(), L.cat.warehouse, null)).rejects.toThrow('invalid_transition');

    // Count and validate zone 1; zone 2 stays draft and intact.
    const z1Lines = await admin<{ id: string; item_id: string }>('SELECT id::text, item_id::text FROM stock_count_lines WHERE count_id = $1', [z1]);
    await saveLines(owner(), z1, [
      { line_id: z1Lines.find((l) => l.item_id === catItem1)!.id, counted_qty_base: 5, unit_cost_centimes: 1000 },
    ]);
    const r1 = await postCount(owner(), z1);
    expect(r1.posted?.movements).toBe(1);
    expect(await levelOf(t, catItem1, L.cat.warehouse)).toBe('5.000');

    const z2Status = (await admin<{ status: string }>('SELECT status FROM stock_counts WHERE id = $1', [z2]))[0]!.status;
    expect(z2Status).toBe('draft');

    // Now count and validate zone 2.
    const z2Lines = await admin<{ id: string; item_id: string }>('SELECT id::text, item_id::text FROM stock_count_lines WHERE count_id = $1', [z2]);
    await saveLines(owner(), z2, [
      { line_id: z2Lines.find((l) => l.item_id === catItem2)!.id, counted_qty_base: 3, unit_cost_centimes: 2000 },
    ]);
    const r2 = await postCount(owner(), z2);
    expect(r2.posted?.movements).toBe(1);
    expect(await levelOf(t, catItem2, L.cat.warehouse)).toBe('3.000');
    await expectStockInvariants(t, L.co.companyId);
  });

  it('whole-store count blocks starting a zone count until cancelled', async () => {
    const whole = await startArea(owner(), L.cat.warehouse, null);
    await expect(startArea(owner(), L.cat.warehouse, { category: 'ZoneA' })).rejects.toThrow('invalid_transition');
    await expect(startArea(owner(), L.cat.warehouse, null, [catItem3])).rejects.toThrow('invalid_transition');
    await cancelCount(owner(), whole);
    const z = await startArea(owner(), L.cat.warehouse, { category: 'ZoneA' });
    await cancelCount(owner(), z);
  });
});

describe('C2: app.my_employee_id()', () => {
  it('returns the signed-in user active employee id, or null when unlinked / archived', async () => {
    const empId = (
      await admin<{ id: string }>(
        `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes, user_id, active)
         VALUES ($1, 'Prod User', 'test/face.jpg', 5000, $2, true) RETURNING id::text AS id`,
        [L.co.companyId, L.co.userIds.production],
      )
    )[0]!.id;
    expect(await val<string | null>(L.as('production'), 'SELECT app.my_employee_id()::text AS v')).toBe(empId);
    expect(await val<string | null>(L.as('owner'), 'SELECT app.my_employee_id()::text AS v')).toBeNull();
    await admin('UPDATE employees SET active = false WHERE id = $1', [empId]);
    expect(await val<string | null>(L.as('production'), 'SELECT app.my_employee_id()::text AS v')).toBeNull();
  });
});

describe('C3: credit note return to original delivery store', () => {
  it('delivered from store B -> credit note return_to=stock restores store B, leaves main store unchanged; damaged keeps damaged store', async () => {
    // Stock wood in both main warehouse and store B.
    await t.asUser(owner(), (q) =>
      q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 10, 100000, 'test', NULL)`, [L.cat.wood, L.cat.warehouse]),
    );
    await t.asUser(owner(), (q) =>
      q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 10, 100000, 'test', NULL)`, [L.cat.wood, storeB]),
    );

    // Order -> deliver 4 from store B -> invoice linked to order -> post invoice.
    const order = await val<string>(
      L.as('ventes'),
      `SELECT app.create_sales_order($1, $2::jsonb)::text AS v`,
      [L.p.customer, JSON.stringify([{ item_id: L.cat.wood, description: 'Bois', unit_id: L.cat.piece, qty: 4, unit_price_centimes: 20000, vat_rate_bp: 2000 }])],
    );
    const ol = (await admin<{ id: string }>('SELECT id::text FROM sales_order_lines WHERE sales_order_id = $1', [order]))[0]!.id;
    const dn = await val<string>(
      L.as('ventes'),
      `SELECT app.create_delivery_note($1, $2::jsonb, $3, NULL, $4)::text AS v`,
      [L.p.customer, JSON.stringify([{ sales_order_line_id: ol, item_id: L.cat.wood, qty: 4 }]), order, storeB],
    );
    await t.asUser(L.as('ventes'), (q) => q('SELECT app.post_delivery_note($1)', [dn]));

    expect(await levelOf(t, L.cat.wood, L.cat.warehouse)).toBe('10.000');
    expect(await levelOf(t, L.cat.wood, storeB)).toBe('6.000');

    const inv = await createInvoice(
      t,
      L.as('office'),
      L.p.customer,
      [{ item_id: L.cat.wood, sales_order_line_id: ol, description: 'Bois', unit_id: L.cat.piece, qty: 4, unit_price_centimes: 20000, vat_rate_bp: 2000 }],
      null,
      order,
    );
    await approveInvoiceText(t, L, inv);
    await postInvoice(t, L.as('office'), inv);
    const il = (await admin<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1', [inv]))[0]!.id;

    // Credit note returning 2 to stock -> store B goes 6 -> 8, main store stays 10.
    const cn1 = await val<string>(
      L.as('office'),
      `SELECT app.create_credit_note_once($1, $2, $3::jsonb, NULL)::text AS v`,
      [uuid(), inv, JSON.stringify([{ invoice_line_id: il, qty: 2, return_to: 'stock' }])],
    );
    await t.asUser(L.as('office'), (q) => q('SELECT app.post_credit_note_once(gen_random_uuid(), $1)', [cn1]));

    expect(await levelOf(t, L.cat.wood, storeB)).toBe('8.000');
    expect(await levelOf(t, L.cat.wood, L.cat.warehouse)).toBe('10.000');

    // Credit note returning 1 to damaged -> damaged store goes 0 -> 1, store B stays 8.
    const cn2 = await val<string>(
      L.as('office'),
      `SELECT app.create_credit_note_once($1, $2, $3::jsonb, NULL)::text AS v`,
      [uuid(), inv, JSON.stringify([{ invoice_line_id: il, qty: 1, return_to: 'damaged' }])],
    );
    await t.asUser(L.as('office'), (q) => q('SELECT app.post_credit_note_once(gen_random_uuid(), $1)', [cn2]));

    expect(await levelOf(t, L.cat.wood, damagedLoc)).toBe('1.000');
    expect(await levelOf(t, L.cat.wood, storeB)).toBe('8.000');
    expect(await levelOf(t, L.cat.wood, L.cat.warehouse)).toBe('10.000');

    // Lot-tracked item delivered from store B -> return goes back to store B in the same lot.
    const glue = await makeLotItem(t, L, 'GLUE-B');
    const lot = (
      await admin<{ id: string }>(
        `INSERT INTO batches (company_id, item_id, batch_number, expiry_date)
         VALUES ($1, $2, 'LOT-B1', '2031-12-31') RETURNING id::text AS id`,
        [L.co.companyId, glue],
      )
    )[0]!.id;
    await t.asUser(owner(), (q) =>
      q(`SELECT app.post_stock_movement_once(NULL, $1, $2, $3, 'receipt', 5, 25000, 'test', NULL)`, [glue, storeB, lot]),
    );
    const o2 = await val<string>(
      L.as('ventes'),
      `SELECT app.create_sales_order($1, $2::jsonb)::text AS v`,
      [L.p.customer, JSON.stringify([{ item_id: glue, description: 'Colle', unit_id: L.cat.piece, qty: 3, unit_price_centimes: 8000, vat_rate_bp: 2000 }])],
    );
    const ol2 = (await admin<{ id: string }>('SELECT id::text FROM sales_order_lines WHERE sales_order_id = $1', [o2]))[0]!.id;
    const dn2 = await val<string>(
      L.as('ventes'),
      `SELECT app.create_delivery_note($1, $2::jsonb, $3, NULL, $4)::text AS v`,
      [L.p.customer, JSON.stringify([{ sales_order_line_id: ol2, item_id: glue, qty: 3 }]), o2, storeB],
    );
    await t.asUser(L.as('ventes'), (q) => q('SELECT app.post_delivery_note($1)', [dn2]));
    const inv2 = await createInvoice(
      t,
      L.as('office'),
      L.p.customer,
      [{ item_id: glue, sales_order_line_id: ol2, description: 'Colle', unit_id: L.cat.piece, qty: 3, unit_price_centimes: 8000, vat_rate_bp: 2000 }],
      null,
      o2,
    );
    await approveInvoiceText(t, L, inv2);
    await postInvoice(t, L.as('office'), inv2);
    const il2 = (await admin<{ id: string }>('SELECT id::text FROM invoice_lines WHERE invoice_id = $1', [inv2]))[0]!.id;
    const cn3 = await val<string>(
      L.as('office'),
      `SELECT app.create_credit_note_once($1, $2, $3::jsonb, NULL)::text AS v`,
      [uuid(), inv2, JSON.stringify([{ invoice_line_id: il2, qty: 2, return_to: 'stock' }])],
    );
    await t.asUser(L.as('office'), (q) => q('SELECT app.post_credit_note_once(gen_random_uuid(), $1)', [cn3]));

    expect(await levelOf(t, glue, storeB, lot)).toBe('4.000');
    expect(await levelOf(t, glue, L.cat.warehouse, lot)).toBe('0.000');
    await expectStockInvariants(t, L.co.companyId);
  });
});

describe('C4: first_count_progress separates usable vs damaged stock value', () => {
  it('excludes damaged store value from valueCentimes and reports it in damagedValueCentimes without touching item_costs', async () => {
    const icBefore = (
      await admin<{ total: string }>('SELECT coalesce(sum(total_value_centimes), 0)::text AS total FROM item_costs WHERE company_id = $1', [L.co.companyId])
    )[0]!.total;
    const prog = await val<{ valueCentimes: number | null; damagedValueCentimes: number | null }>(
      owner(),
      'SELECT app.first_count_progress() AS v',
    );
    // From C3 above, 1 unit of wood (CMUP 10000 centimes) is in the damaged store!
    expect(prog.damagedValueCentimes).toBe(10000);
    expect(prog.valueCentimes).toBe(Number(icBefore) - 10000);
    // item_costs unchanged
    const icAfter = (
      await admin<{ total: string }>('SELECT coalesce(sum(total_value_centimes), 0)::text AS total FROM item_costs WHERE company_id = $1', [L.co.companyId])
    )[0]!.total;
    expect(icAfter).toBe(icBefore);
    // Without stock_value.view -> both null
    const keeperProg = await val<{ valueCentimes: number | null; damagedValueCentimes: number | null }>(
      L.as('production'),
      'SELECT app.first_count_progress() AS v',
    );
    expect(keeperProg.valueCentimes).toBeNull();
    expect(keeperProg.damagedValueCentimes).toBeNull();
  });
});

describe('C6: migration 0778 backfills item_catalog_costs from import_refs', () => {
  it('copies positive cost_centimes where absent, never overwrites existing catalogue costs, skips 0 / null', async () => {
    const iNew = await makeItem('OD-001', 'Produit Odoo coût', null);
    const iExisting = await makeItem('OD-002', 'Produit déjà valorisé', null);
    const iZero = await makeItem('OD-003', 'Produit coût zéro', null);
    const iNull = await makeItem('OD-004', 'Produit sans coût', null);
    const iMulti = await makeItem('OD-005', 'Produit réimporté', null);

    await admin(
      `INSERT INTO item_catalog_costs (company_id, item_id, cost_centimes) VALUES ($1, $2, 999)`,
      [L.co.companyId, iExisting],
    );
    await admin(
      `INSERT INTO import_refs (company_id, source, entity, external_ref, target_id, data, imported_by, imported_at) VALUES
       ($1, 'odoo', 'product', 'p1', $2, '{"cost_centimes": 1500}'::jsonb, $7, '2026-11-01T10:00:00Z'),
       ($1, 'odoo', 'product', 'p2', $3, '{"cost_centimes": 2500}'::jsonb, $7, '2026-11-01T10:00:00Z'),
       ($1, 'odoo', 'product', 'p3', $4, '{"cost_centimes": 0}'::jsonb, $7, '2026-11-01T10:00:00Z'),
       ($1, 'odoo', 'product', 'p4', $5, '{"cost_centimes": null}'::jsonb, $7, '2026-11-01T10:00:00Z'),
       ($1, 'odoo', 'product', 'p5a', $6, '{"cost_centimes": 1100}'::jsonb, $7, '2026-11-01T10:00:00Z'),
       ($1, 'odoo', 'product', 'p5b', $6, '{"cost_centimes": 1800}'::jsonb, $7, '2026-11-02T10:00:00Z')`,
      [L.co.companyId, iNew, iExisting, iZero, iNull, iMulti, L.co.userIds.owner],
    );

    const migrationSql = readFileSync(join(import.meta.dirname, '..', 'migrations', '0778_backfill_odoo_catalog_costs.sql'), 'utf8');
    await t.db.exec(migrationSql);

    const rows = await admin<{ item_id: string; cost: string }>(
      `SELECT item_id::text, cost_centimes::text AS cost FROM item_catalog_costs
        WHERE company_id = $1 AND item_id = ANY($2::uuid[]) ORDER BY item_id`,
      [L.co.companyId, [iNew, iExisting, iZero, iNull, iMulti]],
    );
    const byId = Object.fromEntries(rows.map((r) => [r.item_id, Number(r.cost)]));
    expect(byId).toEqual({
      [iNew]: 1500,
      [iExisting]: 999,
      [iMulti]: 1800,
    });
  });
});
