// Block C (P1-C stock and production) API tests:
//   C1: two disjoint zone counts open together; overlapping zone count returns 409 stock_count_overlap with detail.
//   C2: items.pick returns tracksBatches; employees.faces marks isSelf for signed-in user's employee row.
//   C4: stock.first_count_progress returns usable valueCentimes + damagedValueCentimes (null without stock_value.view).
//   C5: bills.get returns receiptLineId + receiptSourceNumber (BCF-...) per received line vs null when unreceived.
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
let lotItem = '';
let catAItem = '';
let catBItem = '';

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
type Res = { status: number; body: { data?: unknown; code?: string; detail?: string } };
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

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Atelier P1C API');
  lotItem = (
    await sql<{ id: string }>(
      `INSERT INTO items (company_id, code, name, photo_path, base_unit_id, tracks_batches)
       VALUES ($1, 'LOT-PICK', 'Colle lot API', 'test/g.jpg', $2, true) RETURNING id::text AS id`,
      [L.co.companyId, L.cat.piece],
    )
  )[0]!.id;
  catAItem = (
    await sql<{ id: string }>(
      `INSERT INTO items (company_id, code, name, photo_path, base_unit_id, category)
       VALUES ($1, 'ZA-01', 'Planche Zone A', 'test/a.jpg', $2, 'ZoneA') RETURNING id::text AS id`,
      [L.co.companyId, L.cat.piece],
    )
  )[0]!.id;
  catBItem = (
    await sql<{ id: string }>(
      `INSERT INTO items (company_id, code, name, photo_path, base_unit_id, category)
       VALUES ($1, 'ZB-01', 'Planche Zone B', 'test/b.jpg', $2, 'ZoneB') RETURNING id::text AS id`,
      [L.co.companyId, L.cat.piece],
    )
  )[0]!.id;
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
}, 180_000);

afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('Block C API', () => {
  it('C1: two disjoint zone counts stay open; overlapping start returns 409 stock_count_overlap with detail naming the other count', async () => {
    const prod = tok(L, 'production');
    const { countId: c1 } = await data<{ countId: string }>('stock_counts.start', prod, {
      clientEventId: randomUUID(),
      locationId: L.cat.warehouse,
      area: { category: 'ZoneA' },
    });
    const { countId: c2 } = await data<{ countId: string }>('stock_counts.start', prod, {
      clientEventId: randomUUID(),
      locationId: L.cat.warehouse,
      area: { category: 'ZoneB' },
    });
    expect(c1).not.toBe(c2);

    const overlap = await op('stock_counts.start', prod, {
      clientEventId: randomUUID(),
      locationId: L.cat.warehouse,
      area: { search: 'Planche Zone' },
    });
    expect(overlap.status).toBe(409);
    expect(overlap.body.code).toBe('stock_count_overlap');
    expect(overlap.body.detail).toContain('ZoneA');

    await data('stock_counts.cancel', prod, { countId: c1 });
    await data('stock_counts.cancel', prod, { countId: c2 });
    void catAItem;
    void catBItem;
  });

  it('C2: items.pick returns tracksBatches and employees.faces marks isSelf for the signed-in user', async () => {
    const prod = tok(L, 'production');
    const hits = await data<{ id: string; code: string; tracksBatches: boolean }[]>('items.pick', prod, { text: 'Colle lot', limit: 10 });
    expect(hits.find((h) => h.id === lotItem)).toMatchObject({ code: 'LOT-PICK', tracksBatches: true });
    const woodHits = await data<{ id: string; tracksBatches: boolean }[]>('items.pick', prod, { text: 'Planche Zone A', limit: 10 });
    expect(woodHits.find((h) => h.id === catAItem)).toMatchObject({ tracksBatches: false });

    const emp1 = (
      await sql<{ id: string }>(
        `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes, user_id, active)
         VALUES ($1, 'Karim Prod', 'test/k.jpg', 4000, $2, true) RETURNING id::text AS id`,
        [L.co.companyId, L.co.userIds.production],
      )
    )[0]!.id;
    const emp2 = (
      await sql<{ id: string }>(
        `INSERT INTO employees (company_id, display_name, face_photo_path, hourly_cost_centimes, user_id, active)
         VALUES ($1, 'Salma Atelier', 'test/s.jpg', 4000, NULL, true) RETURNING id::text AS id`,
        [L.co.companyId],
      )
    )[0]!.id;

    const prodFaces = await data<{ id: string; isSelf?: boolean }[]>('employees.faces', prod);
    expect(prodFaces.find((f) => f.id === emp1)?.isSelf).toBe(true);
    expect(prodFaces.find((f) => f.id === emp2)?.isSelf).toBe(false);

    // Owner has no linked employee row -> every face has isSelf: false.
    const ownerFaces = await data<{ id: string; isSelf?: boolean }[]>('employees.faces', tok(L, 'owner'));
    expect(ownerFaces.every((f) => f.isSelf === false)).toBe(true);
  });

  it('C4: stock.first_count_progress splits usable valueCentimes and damagedValueCentimes', async () => {
    await t.asUser(L.as('owner'), (q) =>
      q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 10, 50000, 'test', NULL)`, [L.cat.wood, L.cat.warehouse]),
    );
    await t.asUser(L.as('owner'), (q) =>
      q(`SELECT app.scrap_stock_once($1, $2, $3, NULL, 2::numeric, 'Casse')`, [randomUUID(), L.cat.wood, L.cat.warehouse]),
    );

    const prog = await data<{ valueCentimes: number | null; damagedValueCentimes?: number | null }>('stock.first_count_progress', tok(L, 'owner'));
    expect(prog.valueCentimes).toBe(40000);
    expect(prog.damagedValueCentimes).toBe(10000);

    const noVal = await data<{ valueCentimes: number | null; damagedValueCentimes?: number | null }>('stock.first_count_progress', tok(L, 'production'));
    expect(noVal.valueCentimes).toBeNull();
    expect(noVal.damagedValueCentimes).toBeNull();
  });

  it('C5: bills.get returns receiptLineId and receiptSourceNumber (BCF-...) for received lines, null for unreceived lines', async () => {
    const buyer = tok(L, 'achats');
    // Create & send PO -> receive -> create bill from PO.
    const { id: poId } = await data<{ id: string }>('purchase_orders.create', buyer, {
      clientEventId: randomUUID(),
      supplierId: L.p.supplier,
      lines: [{ itemId: L.cat.screw, unitId: L.cat.piece, qty: 5, unitPriceCentimes: 200, vatRateBp: 2000 }],
    });
    await data('purchase_orders.send', buyer, { clientEventId: randomUUID(), purchaseOrderId: poId });
    const po = await data<{ displayNumber: string; lines: { poLineId: string }[] }>('purchase_orders.get', buyer, { purchaseOrderId: poId });
    expect(po.displayNumber).toMatch(/^BCF-\d{4}-\d{4}$/);

    const { id: rcId } = await data<{ id: string }>('receipts.draft', tok(L, 'magasin'), {
      clientEventId: randomUUID(),
      supplierId: L.p.supplier,
      purchaseOrderId: poId,
      lines: [{ itemId: L.cat.screw, unitId: L.cat.piece, qty: 5, poLineId: po.lines[0]!.poLineId }],
    });
    await data('receipts.post', tok(L, 'admin'), { clientEventId: randomUUID(), receiptId: rcId });

    const { id: poBillId } = await data<{ id: string }>('bills.propose', buyer, {
      clientEventId: randomUUID(),
      purchaseOrderId: poId,
      header: { supplierId: L.p.supplier, supplierRef: 'F-PO-1', invoiceDate: '2026-11-20' },
    });
    const poBill = await data<{ lines: { itemId: string | null; receiptLineId?: string | null; receiptSourceNumber?: string | null }[] }>('bills.get', buyer, { billId: poBillId });
    expect(poBill.lines).toHaveLength(1);
    expect(poBill.lines[0]!.itemId).toBe(L.cat.screw);
    expect(poBill.lines[0]!.receiptLineId).toBeTruthy();
    expect(poBill.lines[0]!.receiptSourceNumber).toBe(po.displayNumber);
    expect(poBill.lines[0]).toMatchObject({
      purchaseOrderId: poId, purchaseOrderNumber: po.displayNumber, receiptId: rcId, receiptNumber: expect.stringMatching(/^BRF-\d{4}-\d{4}$/),
    });

    // Direct bill with an item line (no receipt) -> receiptLineId null, receiptSourceNumber null.
    const { id: directBillId } = await data<{ id: string }>('bills.propose', buyer, {
      clientEventId: randomUUID(),
      fileId: null,
      kind: 'invoice',
      header: { supplierId: L.p.supplier, supplierRef: 'F-DIR-1', invoiceDate: '2026-11-20', dueDate: null, totalCentimes: 1200, vatCentimes: 200, correctsId: null },
      lines: [{ itemId: L.cat.screw, unitId: L.cat.piece, description: 'Vis direct', qty: 5, lineTotalCentimes: 1200, vatCentimes: 200, vatRateBp: 2000 }],
    });
    const directBill = await data<{ lines: { itemId: string | null; receiptLineId?: string | null; receiptSourceNumber?: string | null }[] }>('bills.get', buyer, { billId: directBillId });
    expect(directBill.lines[0]!.receiptLineId).toBeNull();
    expect(directBill.lines[0]!.receiptSourceNumber).toBeNull();
    expect(directBill.lines[0]).toMatchObject({ purchaseOrderId: null, purchaseOrderNumber: null, receiptId: null, receiptNumber: null });
  });
});
