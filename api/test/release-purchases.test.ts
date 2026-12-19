// Release-bar API flow tests: PURCHASES
// Covers workflow catalogue gaps for:
//   - Site request -> PO -> send -> magasin receipt draft -> achats post -> bill from PO -> confirm -> supplier payment
//   - PO partial receipts & partial billing (remaining qty & status transitions)
//   - Direct supplier bill WITH stock (receiveLocationId without PO/receipt) -> stock & CMUP -> payment
//   - Open bug marked it.fails with strict assertion: #96
// Synthetic Moroccan test values only.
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
let today = '';

const contexts = new Map<string, { ctx: Omit<Session, 'pinVerifiedAt'>; fresh: boolean }>();
const sessions: SessionResolver = async (_conn, token) => {
  const c = contexts.get(token);
  if (!c) return null;
  return { ...c.ctx, pinVerifiedAt: new Date(Date.now() - (c.fresh ? 0 : 61 * 60_000)) };
};
const tok = (c: InvoicingCo, role: Role, fresh = true): string => {
  const k = `${c.co.companyId}.${role}.${fresh}`;
  contexts.set(k, { ctx: { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false }, fresh });
  return k;
};

async function op(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await op(name, token, payload);
  if (r.status !== 200) throw new Error(`${name} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}
const stockQty = async (itemId: string, locationId: string) =>
  (
    await t.asAdmin((q) =>
      q<{ q: string }>('SELECT coalesce(sum(qty_base), 0)::text AS q FROM stock_levels WHERE item_id = $1 AND location_id = $2', [itemId, locationId]),
    )
  )[0]!.q;

async function registerDocFile(c: InvoicingCo): Promise<string> {
  const fileId = randomUUID();
  await t.asAdmin((q) =>
    q(
      `INSERT INTO files (id, company_id, kind, mime, bytes, sha256, created_by) VALUES ($1, $2, 'document', 'application/pdf', 128, $3, $4)`,
      [fileId, c.co.companyId, randomUUID().replace(/-/g, '').padEnd(64, '0'), c.co.userIds.achats],
    ),
  );
  return fileId;
}

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'BTP Atlas Achats (test construction)', { live: true });
  await t.asUser(L.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
  today = (await t.asAdmin((q) => q<{ d: string }>('SELECT app.today()::text AS d')))[0]!.d;
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
}, 300_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
});

describe('release-purchases: end-to-end purchasing flows', () => {
  it('site request -> PO -> send -> magasin receipt draft -> achats post -> supplier bill from PO -> confirm -> supplier payment', async () => {
    const owner = tok(L, 'owner');
    const chief = tok(L, 'chef_chantier');
    const achats = tok(L, 'achats');
    const magasin = tok(L, 'magasin');
    const finance = tok(L, 'finance');

    // Create site and assign chef_chantier
    const { id: siteId } = await data<{ id: string }>('chantiers.create', owner, {
      clientEventId: randomUUID(),
      name: 'Chantier Souss-1',
      siteMode: 'suivi',
      lots: [],
    });
    await data('chantiers.set_members', owner, {
      projectId: siteId,
      members: [{ userId: L.co.userIds.chef_chantier, role: 'chef' }],
    });

    // 1. Chef de chantier drafts site request for 20 WOOD
    const { id: reqId } = await data<{ id: string }>('site_requests.draft', chief, {
      clientEventId: randomUUID(),
      projectId: siteId,
      lines: [{ itemId: L.cat.wood, qty: 20, unitId: L.cat.piece }],
    });

    // 2. Achats converts request to PO (20 x 100 DH HT + 20% VAT = 2 400 DH TTC) and sends PO
    const { id: poId } = await data<{ id: string }>('site_requests.to_purchase_order', achats, {
      clientEventId: randomUUID(),
      requestId: reqId,
      supplierId: L.p.supplier,
      lines: [{ itemId: L.cat.wood, unitId: L.cat.piece, qty: 20, lineTotalCentimes: 240000, vatCentimes: 40000 }],
    });
    expect(await data('site_requests.get', chief, { requestId: reqId })).toMatchObject({ status: 'commande', purchaseOrderId: poId });
    await data('purchase_orders.send', achats, { clientEventId: randomUUID(), purchaseOrderId: poId });
    const poLineId = (await data<{ poLineId: string }[]>('purchase_orders.remaining', achats, { purchaseOrderId: poId }))[0]!.poLineId;

    // 3. Magasin drafts receipt (price-less), cannot post (403); Achats posts with fresh PIN -> stock +20
    const beforeStock = Number(await stockQty(L.cat.wood, L.cat.warehouse));
    const { id: rcId } = await data<{ id: string }>('receipts.draft', magasin, {
      clientEventId: randomUUID(),
      supplierId: L.p.supplier,
      purchaseOrderId: poId,
      lines: [{ itemId: L.cat.wood, unitId: L.cat.piece, qty: 20, poLineId }],
    });
    expect(await op('receipts.post', magasin, { clientEventId: randomUUID(), receiptId: rcId })).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    await data('receipts.post', achats, { clientEventId: randomUUID(), receiptId: rcId });
    expect(Number(await stockQty(L.cat.wood, L.cat.warehouse))).toBe(beforeStock + 20);
    expect(await data('purchase_orders.get', achats, { purchaseOrderId: poId })).toMatchObject({
      receiptStatus: 'full',
      billingStatus: 'to_bill',
    });

    // 4. Achats proposes supplier bill from PO (with scanned doc file) and confirms with PIN
    const fileId = await registerDocFile(L);
    const { id: billId } = await data<{ id: string }>('bills.propose', achats, {
      clientEventId: randomUUID(),
      purchaseOrderId: poId,
      fileId,
      kind: 'invoice',
      header: { supplierId: L.p.supplier, supplierRef: 'FAC-FOU-001', invoiceDate: today, dueDate: null, totalCentimes: null, vatCentimes: null, correctsId: null },
      lines: [],
    });
    // PIN reduction 2026-12-04: confirming a bill asks no PIN (paying it is the gated step)
    await data('bills.confirm', tok(L, 'achats', false), { clientEventId: randomUUID(), billId });
    expect(await data('purchase_orders.get', achats, { purchaseOrderId: poId })).toMatchObject({ billingStatus: 'fully_billed' });
    expect(await data('bills.get', finance, { billId })).toMatchObject({
      status: 'confirmed',
      totalCentimes: 240000,
      openCentimes: 240000,
      paymentState: 'not_paid',
    });

    // 5. Finance pays supplier -> bill paid, payables aging 0
    await data('supplier_payments.record', finance, {
      clientEventId: randomUUID(),
      supplierId: L.p.supplier,
      method: 'transfer',
      amountCentimes: 240000,
      paidOn: today,
      allocations: [{ documentId: billId, amountCentimes: 240000 }],
    });
    expect(await data('bills.get', finance, { billId })).toMatchObject({ openCentimes: 0, paymentState: 'paid' });
    expect(await data('payables.aging', finance, {})).toEqual([]);
  });

  it('PO partial receipts update remaining quantities, receiptStatus (partial -> full), and allow progressive billing', async () => {
    const achats = tok(L, 'achats');
    const beforeStock = Number(await stockQty(L.cat.screw, L.cat.warehouse));

    const { id: poId } = await data<{ id: string }>('purchase_orders.create', achats, {
      clientEventId: randomUUID(),
      supplierId: L.p.supplier,
      lines: [{ itemId: L.cat.screw, unitId: L.cat.piece, qty: 10, lineTotalCentimes: 12000, vatCentimes: 2000 }],
    });
    await data('purchase_orders.send', achats, { clientEventId: randomUUID(), purchaseOrderId: poId });
    const poLineId = (await data<{ poLineId: string }[]>('purchase_orders.remaining', achats, { purchaseOrderId: poId }))[0]!.poLineId;

    // Receive 4 of 10 -> partial
    const { id: r1 } = await data<{ id: string }>('receipts.draft', achats, {
      clientEventId: randomUUID(),
      supplierId: L.p.supplier,
      purchaseOrderId: poId,
      lines: [{ itemId: L.cat.screw, unitId: L.cat.piece, qty: 4, poLineId }],
    });
    await data('receipts.post', achats, { clientEventId: randomUUID(), receiptId: r1 });
    // only the received pieces are in stock; the other 6 stay expected (checked just below)
    expect(Number(await stockQty(L.cat.screw, L.cat.warehouse))).toBe(beforeStock + 4);
    expect(await data('purchase_orders.remaining', achats, { purchaseOrderId: poId })).toEqual([
      expect.objectContaining({ poLineId, orderedQtyBase: '10.000', receivedQtyBase: '4.000', remainingQtyBase: '6.000' }),
    ]);
    expect(await data('purchase_orders.get', achats, { purchaseOrderId: poId })).toMatchObject({
      receiptStatus: 'partial',
      billingStatus: 'to_bill',
    });

    // Bill the first 4
    const f1 = await registerDocFile(L);
    const { id: b1 } = await data<{ id: string }>('bills.propose', achats, {
      clientEventId: randomUUID(),
      purchaseOrderId: poId,
      fileId: f1,
      kind: 'invoice',
      header: { supplierId: L.p.supplier, supplierRef: 'FAC-PART-1', invoiceDate: today, dueDate: null, totalCentimes: null, vatCentimes: null, correctsId: null },
      lines: [],
    });
    await data('bills.confirm', achats, { clientEventId: randomUUID(), billId: b1 });
    expect(await data('bills.get', achats, { billId: b1 })).toMatchObject({ totalCentimes: 4800, status: 'confirmed' });

    // Receive remaining 6 -> full
    const { id: r2 } = await data<{ id: string }>('receipts.draft', achats, {
      clientEventId: randomUUID(),
      supplierId: L.p.supplier,
      purchaseOrderId: poId,
      lines: [{ itemId: L.cat.screw, unitId: L.cat.piece, qty: 6, poLineId }],
    });
    await data('receipts.post', achats, { clientEventId: randomUUID(), receiptId: r2 });
    expect(Number(await stockQty(L.cat.screw, L.cat.warehouse))).toBe(beforeStock + 10);
    expect(await data('purchase_orders.get', achats, { purchaseOrderId: poId })).toMatchObject({
      receiptStatus: 'full',
      billingStatus: 'to_bill',
    });

    // Bill remaining 6 -> fully_billed
    const f2 = await registerDocFile(L);
    const { id: b2 } = await data<{ id: string }>('bills.propose', achats, {
      clientEventId: randomUUID(),
      purchaseOrderId: poId,
      fileId: f2,
      kind: 'invoice',
      header: { supplierId: L.p.supplier, supplierRef: 'FAC-PART-2', invoiceDate: today, dueDate: null, totalCentimes: null, vatCentimes: null, correctsId: null },
      lines: [],
    });
    await data('bills.confirm', achats, { clientEventId: randomUUID(), billId: b2 });
    expect(await data('bills.get', achats, { billId: b2 })).toMatchObject({ totalCentimes: 7200, status: 'confirmed' });
    expect(await data('purchase_orders.get', achats, { purchaseOrderId: poId })).toMatchObject({ billingStatus: 'fully_billed' });
  });

  it('direct supplier bill WITH stock (no PO/receipt) receives stock into chosen store, updates CMUP, and settles on payment', async () => {
    const achats = tok(L, 'achats');
    const finance = tok(L, 'finance');
    const owner = tok(L, 'owner');

    const { id: directItem } = await data<{ id: string }>('items.save', owner, {
      name: 'Ciment Direct CPJ45',
      baseUnitId: L.cat.piece,
    });
    expect(Number(await stockQty(directItem, L.cat.warehouse))).toBe(0);

    // Propose direct bill with 10 pcs @ 120 DH TTC (100 DH HT, 20 DH VAT -> 120 000 TTC, 20 000 VAT)
    const fileId = await registerDocFile(L);
    const { id: billId } = await data<{ id: string }>('bills.propose', achats, {
      clientEventId: randomUUID(),
      fileId,
      kind: 'invoice',
      header: {
        supplierId: L.p.supplier,
        supplierRef: 'FAC-DIRECT-STK',
        invoiceDate: today,
        dueDate: null,
        totalCentimes: 120000,
        vatCentimes: 20000,
        correctsId: null,
      },
      lines: [
        {
          itemId: directItem,
          unitId: L.cat.piece,
          qty: 10,
          lineTotalCentimes: 120000,
          vatCentimes: 20000,
          vatRateBp: 2000,
        },
      ],
    });

    await data('bills.confirm', achats, {
      clientEventId: randomUUID(),
      billId,
      receiveLocationId: L.cat.warehouse,
    });

    // Stock received directly into warehouse, valued HT (100 000 centimes -> 10 000/pc)
    expect(await stockQty(directItem, L.cat.warehouse)).toBe('10.000');
    const byLoc = await data<{ locationId: string; qtyBase: string; valueCentimes: number; unitCostCentimes: number }[]>('stock.by_location', owner, {
      itemIds: [directItem],
    });
    expect(byLoc).toEqual([
      expect.objectContaining({ locationId: L.cat.warehouse, qtyBase: '10.000', valueCentimes: 100000, unitCostCentimes: 10000 }),
    ]);

    // Settle bill with supplier payment
    await data('supplier_payments.record', finance, {
      clientEventId: randomUUID(),
      supplierId: L.p.supplier,
      method: 'transfer',
      amountCentimes: 120000,
      paidOn: today,
      allocations: [{ documentId: billId, amountCentimes: 120000 }],
    });
    expect(await data('bills.get', finance, { billId })).toMatchObject({ openCentimes: 0, paymentState: 'paid' });
  });
});

describe('release-purchases: open release-bar bugs (strict assertions)', () => {
  // GitHub #96 [S2]: PO receipt status and app.po_remaining ignore supplier returns — blocking replacement receipts
  describe('issue #96', () => {
    it('#96: a supplier return reopens purchase_orders.remaining and receiptStatus, and the replacement receipt is accepted', async () => {
      const achats = tok(L, 'achats');
      const { id: poId } = await data<{ id: string }>('purchase_orders.create', achats, {
        clientEventId: randomUUID(),
        supplierId: L.p.supplier,
        lines: [{ itemId: L.cat.wood, unitId: L.cat.piece, qty: 10, lineTotalCentimes: 120000, vatCentimes: 20000 }],
      });
      await data('purchase_orders.send', achats, { clientEventId: randomUUID(), purchaseOrderId: poId });
      const poLineId = (await data<{ poLineId: string }[]>('purchase_orders.remaining', achats, { purchaseOrderId: poId }))[0]!.poLineId;
      const receive = async (qty: number) => {
        const { id } = await data<{ id: string }>('receipts.draft', achats, {
          clientEventId: randomUUID(), supplierId: L.p.supplier, purchaseOrderId: poId,
          lines: [{ itemId: L.cat.wood, unitId: L.cat.piece, qty, poLineId }],
        });
        await data('receipts.post', achats, { clientEventId: randomUUID(), receiptId: id });
        return id;
      };
      const rcId = await receive(10);
      expect(await data('purchase_orders.get', achats, { purchaseOrderId: poId })).toMatchObject({ receiptStatus: 'full' });
      const rlId = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM receipt_lines WHERE receipt_id = $1', [rcId])))[0]!.id;

      // Return 4 for replacement (no credit note)
      const { returnId } = await data<{ returnId: string }>('supplier_returns.create', achats, {
        clientEventId: randomUUID(), receiptId: rcId, lines: [{ receiptLineId: rlId, qtyBase: 4 }],
      });
      await data('supplier_returns.post', achats, { clientEventId: randomUUID(), returnId });

      expect(await data('purchase_orders.remaining', achats, { purchaseOrderId: poId })).toMatchObject([
        { poLineId, receivedQtyBase: '6.000', remainingQtyBase: '4.000', overQtyBase: '0.000' },
      ]);
      const reopened = await data<{ receiptStatus: string; lines: { remainingQtyBase: string; overQtyBase: string }[] }>('purchase_orders.get', achats, { purchaseOrderId: poId });
      expect(reopened.receiptStatus).toBe('partial');
      expect(reopened.lines[0]).toMatchObject({ remainingQtyBase: '4.000', overQtyBase: '0.000' });
      const listed = await data<{ rows: { id: string; receiptStatus: string }[] }>('purchase_orders.list', achats, {});
      expect(listed.rows.find((x) => x.id === poId)?.receiptStatus).toBe('partial');

      // The replacement of 4 is accepted without "over" and closes the order line again
      await receive(4);
      expect(await data('purchase_orders.remaining', achats, { purchaseOrderId: poId })).toMatchObject([
        { receivedQtyBase: '10.000', remainingQtyBase: '0.000', overQtyBase: '0.000' },
      ]);
      expect(await data('purchase_orders.get', achats, { purchaseOrderId: poId })).toMatchObject({ receiptStatus: 'full' });
    });

    it('#96: once a confirmed credit note covers the return, purchase_orders.get / list show the line closed (full)', async () => {
      const achats = tok(L, 'achats');
      const { id: poId } = await data<{ id: string }>('purchase_orders.create', achats, {
        clientEventId: randomUUID(), supplierId: L.p.supplier,
        lines: [{ itemId: L.cat.wood, unitId: L.cat.piece, qty: 10, lineTotalCentimes: 120000, vatCentimes: 20000 }],
      });
      await data('purchase_orders.send', achats, { clientEventId: randomUUID(), purchaseOrderId: poId });
      const poLineId = (await data<{ poLineId: string }[]>('purchase_orders.remaining', achats, { purchaseOrderId: poId }))[0]!.poLineId;
      const { id: rcId } = await data<{ id: string }>('receipts.draft', achats, {
        clientEventId: randomUUID(), supplierId: L.p.supplier, purchaseOrderId: poId,
        lines: [{ itemId: L.cat.wood, unitId: L.cat.piece, qty: 10, poLineId }],
      });
      await data('receipts.post', achats, { clientEventId: randomUUID(), receiptId: rcId });
      const rlId = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM receipt_lines WHERE receipt_id = $1', [rcId])))[0]!.id;
      const asUser = <R>(role: Role, sql: string, params: unknown[]) =>
        t.asUser(L.as(role), (q) => q<{ v: R }>(sql, params)).then((r) => r[0]!.v);
      const inv = await asUser<string>('magasin', `SELECT app.propose_supplier_invoice($1, 'test/f.jpg', NULL, $2::jsonb, $3::jsonb, 'invoice'::app.payable_kind)::text AS v`,
        [randomUUID(), JSON.stringify({ supplier_id: L.p.supplier, supplier_ref: 'F-96API', invoice_date: today, total_centimes: 12000, vat_centimes: 2000 }),
          JSON.stringify([{ item_id: L.cat.wood, unit_id: L.cat.piece, qty: 10, line_total_centimes: 12000, vat_centimes: 2000, vat_rate_bp: 2000, receipt_line_id: rlId }])]);
      await asUser('admin', 'SELECT app.confirm_supplier_invoice($1) AS v', [inv]);
      const { returnId } = await data<{ returnId: string }>('supplier_returns.create', achats, {
        clientEventId: randomUUID(), receiptId: rcId, lines: [{ receiptLineId: rlId, qtyBase: 4 }],
      });
      await data('supplier_returns.post', achats, { clientEventId: randomUUID(), returnId });
      const view = async () => ({
        get: await data<{ receiptStatus: string; lines: { receivedQty: string; remainingQtyBase: string; overQtyBase: string }[] }>('purchase_orders.get', achats, { purchaseOrderId: poId }),
        list: (await data<{ rows: { id: string; receiptStatus: string }[] }>('purchase_orders.list', achats, {})).rows.find((x) => x.id === poId),
      });
      let v = await view();
      expect(v.get.receiptStatus).toBe('partial');
      expect(v.get.lines[0]).toMatchObject({ receivedQty: '6.000', remainingQtyBase: '4.000' });
      expect(v.list?.receiptStatus).toBe('partial');

      const returnLineId = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM supplier_return_lines WHERE supplier_return_id = $1', [returnId])))[0]!.id;
      const cn = await asUser<string>('magasin', `SELECT app.propose_supplier_invoice($1, 'test/f.jpg', NULL, $2::jsonb, $3::jsonb, 'credit_note'::app.payable_kind)::text AS v`,
        [randomUUID(), JSON.stringify({ supplier_id: L.p.supplier, supplier_ref: 'AV-96API', invoice_date: today, total_centimes: 4800, vat_centimes: 800, corrects_id: inv }),
          JSON.stringify([{ item_id: L.cat.wood, unit_id: L.cat.piece, line_total_centimes: 4800, vat_centimes: 800, vat_rate_bp: 2000, return_qty: 4 }])]);
      const cnLine = (await t.asAdmin((q) => q<{ id: string }>('SELECT id::text FROM supplier_invoice_lines WHERE supplier_invoice_id = $1', [cn])))[0]!.id;
      await asUser('achats', 'SELECT app.supplier_return_link_credit_note($1, $2::jsonb) AS v', [cn, JSON.stringify([{ line_id: cnLine, supplier_return_line_id: returnLineId }])]);
      await asUser('admin', 'SELECT app.confirm_supplier_invoice($1) AS v', [cn]);

      v = await view();
      expect(v.get.receiptStatus).toBe('full');
      expect(v.get.lines[0]).toMatchObject({ receivedQty: '10.000', remainingQtyBase: '0.000', overQtyBase: '0.000' });
      expect(v.list?.receiptStatus).toBe('full');
    });
  });
});
