// W3-D (GA-07 & GA-08):
//   0745: delivery note source store (create + draft update), stock checks & FEFO per store, BL returns.
//   0746: atomic multi-line internal transfers (20 lines, lots, replay safety, rollback on failure, 1-line kept).
//   0747: app.po_open_on_order() counts confirmed open POs (status = 'sent', minus posted receipts, >= 0/line).
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestDb, type TestDb, type UserCtx } from '../src/testing.js';
import { seedInvoicing, type InvoicingCo } from './fixtures/invoicing.js';
import { expectStockInvariants, levelOf, makeLotItem } from './stock-count-invariants.js';

let t: TestDb;
let L: InvoicingCo;
let B: InvoicingCo;

const admin = <T extends Record<string, unknown>>(sql: string, params: unknown[] = []) => t.asAdmin((q) => q<T>(sql, params));
const val = async <T>(who: UserCtx, sql: string, params: unknown[] = []): Promise<T> => (await t.asUser(who, (q) => q<{ v: T }>(sql, params)))[0]!.v;

async function makeLocation(c: InvoicingCo, name: string, kind: 'warehouse' | 'vehicle' = 'warehouse', active = true): Promise<string> {
  return (await admin<{ id: string }>(
    `INSERT INTO locations (company_id, kind, name, active) VALUES ($1, $2::app.location_kind, $3, $4) RETURNING id::text AS id`,
    [c.co.companyId, kind, name, active],
  ))[0]!.id;
}

async function makeItem(c: InvoicingCo, code: string, name: string, tracksBatches = false): Promise<string> {
  return (await admin<{ id: string }>(
    `INSERT INTO items (company_id, code, name, photo_path, base_unit_id, tracks_batches) VALUES ($1, $2, $3, 'test/p.jpg', $4, $5) RETURNING id::text AS id`,
    [c.co.companyId, code, name, c.cat.piece, tracksBatches],
  ))[0]!.id;
}

async function makeBatch(c: InvoicingCo, itemId: string, batchNumber: string, daysOffset: number | null): Promise<string> {
  return (await admin<{ id: string }>(
    `INSERT INTO batches (company_id, item_id, batch_number, expiry_date)
     VALUES ($1, $2, $3, CASE WHEN $4::int IS NULL THEN NULL ELSE app.today() + $4::int END)
     RETURNING id::text AS id`,
    [c.co.companyId, itemId, batchNumber, daysOffset],
  ))[0]!.id;
}

const receive = (c: InvoicingCo, itemId: string, locationId: string, qty: number, batchId: string | null = null) =>
  t.asUser(c.as('owner'), (q) =>
    q(`SELECT app.post_stock_movement_once(NULL, $1, $2, $3, 'receipt', $4, $5, 'test', NULL)`, [itemId, locationId, batchId, qty, Math.round(qty * 1000)]),
  );

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Grossiste W3D A');
  B = await seedInvoicing(t, 'Grossiste W3D B');
}, 120_000);

afterAll(async () => {
  await t.db.close();
});

describe('0745 delivery note source store', () => {
  it('picks source store on create and draft update; stock checks, FEFO lot picking, and BL returns follow it', async () => {
    const store2 = await makeLocation(L, 'Dépôt Marrakech QA');
    const inactive = await makeLocation(L, 'Dépôt fermé', 'warehouse', false);
    const plain = await makeItem(L, 'W3D-PLAIN', 'Vis 4x20');
    const tracked = await makeLotItem(t, L, 'W3D-LOT');

    // Plain item only exists in store2 (0 in default warehouse).
    await receive(L, plain, store2, 10);

    // Tracked item: store1 has lot S1 (expires in 10d); store2 has expired EXP (-3d), soon S2A (20d), later S2B (60d).
    const lotS1 = await makeBatch(L, tracked, 'LOT-S1', 10);
    const lotExp = await makeBatch(L, tracked, 'LOT-EXP', -3);
    const lotS2A = await makeBatch(L, tracked, 'LOT-S2A', 20);
    const lotS2B = await makeBatch(L, tracked, 'LOT-S2B', 60);
    await receive(L, tracked, L.cat.warehouse, 5, lotS1);
    await receive(L, tracked, store2, 5, lotExp);
    await receive(L, tracked, store2, 4, lotS2A);
    await receive(L, tracked, store2, 6, lotS2B);

    // Rejects damaged or inactive store on create.
    await expect(
      val(L.as('ventes'), 'SELECT app.create_delivery_note($1, $2::jsonb, NULL, NULL, $3)', [
        L.p.customer, JSON.stringify([{ item_id: plain, qty: 2 }]), L.cat.damaged,
      ]),
    ).rejects.toThrow('invalid_movement');
    await expect(
      val(L.as('ventes'), 'SELECT app.create_delivery_note($1, $2::jsonb, NULL, NULL, $3)', [
        L.p.customer, JSON.stringify([{ item_id: plain, qty: 2 }]), inactive,
      ]),
    ).rejects.toThrow('invalid_movement');

    // Create draft BL on default store (NULL -> main warehouse).
    const dn = await val<string>(L.as('ventes'), 'SELECT app.create_delivery_note($1, $2::jsonb)::text AS v', [
      L.p.customer,
      JSON.stringify([{ item_id: plain, qty: 6 }, { item_id: tracked, qty: 7 }]),
    ]);

    // Posting on default store fails because plain has 0 there.
    await expect(val(L.as('office'), 'SELECT app.post_delivery_note($1) AS v', [dn])).rejects.toThrow('insufficient_stock');

    // Draft location update rejects damaged, inactive, other company, and unauthorized role.
    await expect(t.asUser(L.as('ventes'), (q) => q('SELECT app.update_delivery_note_location($1, $2)', [dn, L.cat.damaged]))).rejects.toThrow('invalid_movement');
    await expect(t.asUser(L.as('ventes'), (q) => q('SELECT app.update_delivery_note_location($1, $2)', [dn, inactive]))).rejects.toThrow('invalid_movement');
    await expect(t.asUser(B.as('owner'), (q) => q('SELECT app.update_delivery_note_location($1, $2)', [dn, B.cat.warehouse]))).rejects.toThrow('not_found');
    await expect(t.asUser(L.as('worker'), (q) => q('SELECT app.update_delivery_note_location($1, $2)', [dn, store2]))).rejects.toThrow('forbidden_role');

    // Switch draft BL to store2; if store2 is deactivated before post, post_delivery_note refuses with invalid_movement (0407).
    await t.asUser(L.as('ventes'), (q) => q('SELECT app.update_delivery_note_location($1, $2)', [dn, store2]));
    await admin('UPDATE locations SET active = false WHERE id = $1', [store2]);
    await expect(val(L.as('office'), 'SELECT app.post_delivery_note($1) AS v', [dn])).rejects.toThrow('invalid_movement');
    await admin('UPDATE locations SET active = true WHERE id = $1', [store2]);

    const blNo = await val<number>(L.as('office'), 'SELECT app.post_delivery_note($1) AS v', [dn]);
    expect(blNo).toBeGreaterThan(0);

    // Posted BL cannot change source store anymore.
    await expect(t.asUser(L.as('ventes'), (q) => q('SELECT app.update_delivery_note_location($1, $2)', [dn, L.cat.warehouse]))).rejects.toThrow('already_decided');

    // Verify stock deducted from store2 with FEFO (skipped LOT-EXP, took 4 of LOT-S2A + 3 of LOT-S2B), store1 untouched!
    expect(Number(await levelOf(t, plain, store2, null))).toBe(4);
    expect(Number(await levelOf(t, tracked, L.cat.warehouse, lotS1))).toBe(5);
    expect(Number(await levelOf(t, tracked, store2, lotExp))).toBe(5);
    expect(Number(await levelOf(t, tracked, store2, lotS2A))).toBe(0);
    expect(Number(await levelOf(t, tracked, store2, lotS2B))).toBe(3);

    // Verify BL return defaults to store2 and restores stock + batch!
    const dnLines = await admin<{ id: string; item_id: string }>('SELECT id::text, item_id::text FROM delivery_note_lines WHERE delivery_note_id = $1 ORDER BY position', [dn]);
    const br = await val<string>(L.as('ventes'), 'SELECT app.create_delivery_return_once($1, $2, $3::jsonb, $4, NULL, NULL, NULL)::text AS v', [
      crypto.randomUUID(),
      dn,
      JSON.stringify([
        { delivery_note_line_id: dnLines[0]!.id, qty: 2, return_to: 'stock' },
        { delivery_note_line_id: dnLines[1]!.id, qty: 2, return_to: 'stock', batch_id: lotS2A },
      ]),
      'erreur',
    ]);
    await val<number>(L.as('office'), 'SELECT app.post_delivery_return_once($1, $2) AS v', [crypto.randomUUID(), br]);
    expect(Number(await levelOf(t, plain, store2, null))).toBe(6);
    expect(Number(await levelOf(t, tracked, store2, lotS2A))).toBe(2);
    await expectStockInvariants(t, L.co.companyId);
  });
});

describe('0746 multi-line internal transfers', () => {
  it('posts a 20-line transfer (incl. lot-tracked items) atomically, is replay-safe, rolls back on error, and keeps 1-line transfers working', async () => {
    const dest = await makeLocation(L, 'Dépôt Agadir W3D');
    const items: { id: string; batchId: string | null }[] = [];
    for (let i = 1; i <= 20; i++) {
      const tracked = i === 5 || i === 15;
      const itemId = await makeItem(L, `TR20-${String(i).padStart(2, '0')}`, `Article Transfert ${i}`, tracked);
      const batchId = tracked ? await makeBatch(L, itemId, `L20-${i}`, 90) : null;
      await receive(L, itemId, L.cat.warehouse, 10, batchId);
      items.push({ id: itemId, batchId });
    }

    const lines = items.map((x, idx) => ({ item_id: x.id, batch_id: x.batchId, qty_base: (idx % 3) + 1 }));
    // Role without stock.post is refused.
    await expect(
      val(L.as('worker'), 'SELECT app.transfer_stock_batch_once($1, $2, $3, $4::jsonb, $5)::text AS v', [
        crypto.randomUUID(), L.cat.warehouse, dest, JSON.stringify(lines.slice(0, 1)), null,
      ]),
    ).rejects.toThrow('forbidden_role');

    const ev = crypto.randomUUID();
    const tid = await val<string>(L.as('office'), 'SELECT app.transfer_stock_batch_once($1, $2, $3, $4::jsonb, $5)::text AS v', [
      ev, L.cat.warehouse, dest, JSON.stringify(lines), 'Chargement camion 20 lignes',
    ]);
    expect(tid).toMatch(/^[0-9a-f-]{36}$/);

    // Replay with same event id & same content returns same id and does not move stock twice.
    const replayTid = await val<string>(L.as('office'), 'SELECT app.transfer_stock_batch_once($1, $2, $3, $4::jsonb, $5)::text AS v', [
      ev, L.cat.warehouse, dest, JSON.stringify(lines), 'Chargement camion 20 lignes',
    ]);
    expect(replayTid).toBe(tid);

    // Same event id with different content -> invalid_event.
    await expect(
      val(L.as('office'), 'SELECT app.transfer_stock_batch_once($1, $2, $3, $4::jsonb, $5)::text AS v', [
        ev, L.cat.warehouse, dest, JSON.stringify(lines.slice(0, 1)), 'Autre',
      ]),
    ).rejects.toThrow('invalid_event');

    // All 20 lines moved once, 20 rows in stock_transfer_lines, 40 rows in stock_movements.
    for (let i = 0; i < 20; i++) {
      const moved = (i % 3) + 1;
      expect(Number(await levelOf(t, items[i]!.id, L.cat.warehouse, items[i]!.batchId))).toBe(10 - moved);
      expect(Number(await levelOf(t, items[i]!.id, dest, items[i]!.batchId))).toBe(moved);
    }
    const lineIds = (await admin<{ id: string }>('SELECT id::text FROM stock_transfer_lines WHERE transfer_id = $1 ORDER BY position', [tid])).map((r) => r.id);
    expect(lineIds).toHaveLength(20);

    // Audit trail (0746 review): 1 insert row for stock_transfers + 20 insert rows for stock_transfer_lines.
    const hdrAudit = await t.asUser(L.as('owner'), (q) =>
      q<{ action: string; user_id: string }>('SELECT action, user_id::text FROM audit_log WHERE table_name = $1 AND row_id = $2', ['stock_transfers', tid]),
    );
    expect(hdrAudit).toEqual([{ action: 'insert', user_id: L.co.userIds.office }]);
    const lineAudit = await t.asUser(L.as('owner'), (q) =>
      q<{ row_id: string; action: string; user_id: string }>(
        'SELECT row_id, action, user_id::text FROM audit_log WHERE table_name = $1 AND row_id = ANY($2::text[])',
        ['stock_transfer_lines', lineIds],
      ),
    );
    expect(lineAudit).toHaveLength(20);
    expect(lineAudit.every((r) => r.action === 'insert' && r.user_id === L.co.userIds.office)).toBe(true);

    // Atomicity: line 2 fails (insufficient_stock) -> line 1 does NOT move.
    const before0 = Number(await levelOf(t, items[0]!.id, L.cat.warehouse, null));
    await expect(
      val(L.as('office'), 'SELECT app.transfer_stock_batch_once($1, $2, $3, $4::jsonb, NULL)::text AS v', [
        crypto.randomUUID(),
        L.cat.warehouse,
        dest,
        JSON.stringify([
          { item_id: items[0]!.id, batch_id: null, qty_base: 1 },
          { item_id: items[1]!.id, batch_id: null, qty_base: 999 },
        ]),
      ]),
    ).rejects.toThrow('insufficient_stock');
    expect(Number(await levelOf(t, items[0]!.id, L.cat.warehouse, null))).toBe(before0);

    // Tracked item without a lot: FEFO picks one since 0755; only a short stock is refused (atomic rollback).
    await expect(
      val(L.as('office'), 'SELECT app.transfer_stock_batch_once($1, $2, $3, $4::jsonb, NULL)::text AS v', [
        crypto.randomUUID(),
        L.cat.warehouse,
        dest,
        JSON.stringify([
          { item_id: items[0]!.id, batch_id: null, qty_base: 1 },
          { item_id: items[4]!.id, batch_id: null, qty_base: 999 },
        ]),
      ]),
    ).rejects.toThrow('insufficient_stock');
    expect(Number(await levelOf(t, items[0]!.id, L.cat.warehouse, null))).toBe(before0);

    // Damaged destination refused (must use stock.scrap).
    await expect(
      val(L.as('office'), 'SELECT app.transfer_stock_batch_once($1, $2, $3, $4::jsonb, NULL)::text AS v', [
        crypto.randomUUID(), L.cat.warehouse, L.cat.damaged, JSON.stringify([{ item_id: items[0]!.id, qty_base: 1 }]),
      ]),
    ).rejects.toThrow('invalid_movement');

    // One-line legacy app.transfer_stock_once still works!
    const singleTid = await val<string>(L.as('office'), 'SELECT app.transfer_stock_once($1, $2, $3, $4, NULL, $5)::text AS v', [
      crypto.randomUUID(), items[0]!.id, L.cat.warehouse, dest, 1,
    ]);
    expect(singleTid).toMatch(/^[0-9a-f-]{36}$/);
    expect(Number(await levelOf(t, items[0]!.id, L.cat.warehouse, null))).toBe(before0 - 1);
    await expectStockInvariants(t, L.co.companyId);
  });
});

describe('0747 reorder counts open confirmed POs', () => {
  it('app.po_open_on_order counts sent POs minus posted receipts (floored at 0/line), excludes draft/closed/cancelled', async () => {
    const sku = await makeItem(L, 'REORD-01', 'Boulon M10');
    await admin('UPDATE items SET min_qty_base = 100 WHERE id = $1', [sku]);
    await receive(L, sku, L.cat.warehouse, 51);

    const makePo = async (qty: number, action: 'draft' | 'sent' | 'closed' | 'cancelled') => {
      const po = await val<string>(L.as('admin'), 'SELECT app.create_purchase_order($1, $2::jsonb)::text AS v', [
        L.p.supplier,
        JSON.stringify([{ item_id: sku, unit_id: L.cat.piece, qty, line_total_centimes: qty * 1000, vat_centimes: 0 }]),
      ]);
      if (action !== 'draft') await val(L.as('admin'), 'SELECT app.send_purchase_order($1) AS v', [po]);
      if (action === 'closed') await t.asUser(L.as('admin'), (q) => q('SELECT app.close_purchase_order($1)', [po]));
      if (action === 'cancelled') await t.asUser(L.as('admin'), (q) => q('SELECT app.cancel_purchase_order($1)', [po]));
      const lineId = (await admin<{ id: string }>('SELECT id::text FROM purchase_order_lines WHERE purchase_order_id = $1', [po]))[0]!.id;
      return { po, lineId };
    };

    const onOrder = async (role: 'owner' | 'magasin' = 'magasin') => {
      const rows = await t.asUser(L.as(role), (q) => q<{ item_id: string; on_order_qty_base: string }>('SELECT item_id::text, on_order_qty_base::text FROM app.po_open_on_order()'));
      return Number(rows.find((r) => r.item_id === sku)?.on_order_qty_base ?? 0);
    };

    // Draft, closed, cancelled POs are ignored.
    await makePo(40, 'draft');
    await makePo(50, 'closed');
    await makePo(60, 'cancelled');
    expect(await onOrder()).toBe(0);

    // Confirmed open PO for 60 -> 60 on order (visible to magasin without purchases.view!).
    const po1 = await makePo(60, 'sent');
    expect(await onOrder('magasin')).toBe(60);

    // Draft receipt does not reduce on-order qty until posted.
    const rc = await val<string>(L.as('admin'), 'SELECT app.draft_receipt($1, $2, NULL, NULL, $3::jsonb, $4)::text AS v', [
      crypto.randomUUID(), L.p.supplier, JSON.stringify([{ item_id: sku, unit_id: L.cat.piece, qty: 20, po_line_id: po1.lineId }]), po1.po,
    ]);
    expect(await onOrder()).toBe(60);

    // Posting partial receipt (20 of 60) reduces on-order to 40.
    await val(L.as('admin'), 'SELECT app.post_receipt_once($1, $2, false) AS v', [crypto.randomUUID(), rc]);
    expect(await onOrder()).toBe(40);

    // Second open PO (15) + over-receipt on PO1 (50 more -> 70 received on 60 ordered): PO1 floors at 0, total = 15.
    await makePo(15, 'sent');
    const rcOver = await val<string>(L.as('admin'), 'SELECT app.draft_receipt($1, $2, NULL, NULL, $3::jsonb, $4)::text AS v', [
      crypto.randomUUID(), L.p.supplier, JSON.stringify([{ item_id: sku, unit_id: L.cat.piece, qty: 50, po_line_id: po1.lineId }]), po1.po,
    ]);
    await val(L.as('admin'), 'SELECT app.post_receipt_once($1, $2, true) AS v', [crypto.randomUUID(), rcOver]);
    expect(await onOrder()).toBe(15);

    // Worker role is refused (same permission rule as stock.reorder).
    await expect(t.asUser(L.as('worker'), (q) => q('SELECT * FROM app.po_open_on_order()'))).rejects.toThrow('forbidden_role');
  });
});
