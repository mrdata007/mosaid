// Release-bar API flow tests: SALES
// Covers workflow catalogue gaps for:
//   - Full quote -> order -> delivery -> invoice -> payment end-to-end chain
//   - Partial deliveries & partial payments on one sales order
//   - Credit note without return (commercial) vs credit note WITH stock return
//   - Counter / cash sale (direct invoice + immediate cash payment into register)
//   - Open bugs marked it.fails with strict assertions: #100, #101
// Synthetic Moroccan test values only.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig } from './helpers.js';

let t: TestDb;
let L: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let today = '';
let tillId = '';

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

async function postInvoiceWithCheck(c: InvoicingCo, invoiceId: string, deliverLocationId?: string) {
  const ventes = tok(c, 'ventes');
  const { checkId } = await data<{ checkId: string }>('invoices.request_check', ventes, { invoiceId });
  await data('checks.decide', tok(c, 'checker'), { checkId, approve: true });
  return data<{ number: number }>('invoices.post', ventes, {
    invoiceId,
    ...(deliverLocationId ? { deliverLocationId } : {}),
  });
}

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Grossiste Atlas Ventes (test wholesaler)', { live: true });
  await t.asUser(L.as('owner'), async (q) => {
    await q('SELECT app.set_company_prices_include_vat(false)');
    await q(`SELECT app.post_stock_movement($1, $2, NULL, 'opening', 500, 5000000, 'test', NULL)`, [L.cat.wood, L.cat.warehouse]);
    await q(`SELECT app.post_stock_movement($1, $2, NULL, 'opening', 500, 10000000, 'test', NULL)`, [L.chair, L.cat.warehouse]);
    await q('SELECT app.save_item($1::jsonb)', [JSON.stringify({ id: L.cat.wood, invoice_policy: 'delivery', sale_price_centimes: 20000, sale_vat_rate_bp: 2000 })]);
    await q('SELECT app.save_item($1::jsonb)', [JSON.stringify({ id: L.chair, invoice_policy: 'delivery', sale_price_centimes: 40000, sale_vat_rate_bp: 2000 })]);
  });
  today = (await t.asAdmin((q) => q<{ d: string }>('SELECT app.today()::text AS d')))[0]!.d;
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions });
  await app.ready();
  tillId = (await data<{ id: string }>('cash.create_register', tok(L, 'finance'), { clientEventId: randomUUID(), name: 'Caisse comptoir' })).id;
}, 300_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
});

describe('release-sales: core daily sales workflows', () => {
  it('full quote -> order -> delivery -> invoice -> payment flow as ventes, checker, and finance', async () => {
    const ventes = tok(L, 'ventes');
    const finance = tok(L, 'finance');
    const beforeStock = Number(await stockQty(L.cat.wood, L.cat.warehouse));

    // 1. Quote: 5 x 200,00 DH HT @ 20% = 1 000,00 HT, 200,00 TVA, 1 200,00 TTC
    const { id: quoteId } = await data<{ id: string }>('quotes.create', ventes, {
      customerId: L.p.customer,
      lines: [{ itemId: L.cat.wood, qty: 5, unitPriceCentimes: 20000, vatRateBp: 2000 }],
    });
    expect(await data('quotes.get', ventes, { quoteId })).toMatchObject({
      status: 'draft',
      htCentimes: 100000,
      vatCentimes: 20000,
      ttcCentimes: 120000,
    });
    const sent = await data<{ number: number }>('quotes.send', ventes, { quoteId });
    expect(sent.number).toBeGreaterThanOrEqual(1);

    // 2. Accept -> Sales order
    const { orderId } = await data<{ orderId: string }>('quotes.accept', ventes, { quoteId });
    const order = await data<{ id: string; status: string; ttcCentimes: number; lines: { orderLineId: string }[] }>('orders.get', ventes, { orderId });
    expect(order).toMatchObject({ id: orderId, status: 'open', ttcCentimes: 120000 });
    const orderLineId = order.lines[0]!.orderLineId;

    // 3. Delivery note -> post with fresh PIN deducts stock
    const { id: dnId } = await data<{ id: string }>('deliveries.create', ventes, {
      clientEventId: randomUUID(),
      customerId: L.p.customer,
      salesOrderId: orderId,
      locationId: L.cat.warehouse,
      lines: [{ itemId: L.cat.wood, qty: 5, salesOrderLineId: orderLineId }],
    });
    expect(await op('deliveries.post', tok(L, 'ventes', false), { deliveryNoteId: dnId })).toMatchObject({ status: 401, body: { code: 'pin_required' } });
    await data('deliveries.post', ventes, { deliveryNoteId: dnId });
    expect(Number(await stockQty(L.cat.wood, L.cat.warehouse))).toBe(beforeStock - 5);

    // 4. Invoice from delivery -> Checker approves -> post
    const { id: invId } = await data<{ id: string }>('invoices.create_from_deliveries', ventes, {
      clientEventId: randomUUID(),
      deliveryNoteIds: [dnId],
    });
    await postInvoiceWithCheck(L, invId);
    const inv = await data<{ status: string; displayNumber: string; ttcCentimes: number; openCentimes: number; paymentState: string }>(
      'invoices.get',
      finance,
      { invoiceId: invId },
    );
    expect(inv).toMatchObject({ status: 'posted', ttcCentimes: 120000, openCentimes: 120000, paymentState: 'not_paid' });
    expect(inv.displayNumber).toMatch(/^FA-\d{4}-\d{4,}$/);

    // 5. Payment by finance settles invoice -> openCentimes = 0, paymentState = 'paid'
    expect(await op('payments.record', tok(L, 'achats'), {
      clientEventId: randomUUID(),
      customerId: L.p.customer,
      method: 'transfer',
      amountCentimes: 120000,
      paidOn: today,
      allocations: [{ documentId: invId, amountCentimes: 120000 }],
    })).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });

    const { id: payId } = await data<{ id: string }>('payments.record', finance, {
      clientEventId: randomUUID(),
      customerId: L.p.customer,
      method: 'transfer',
      amountCentimes: 120000,
      paidOn: today,
      allocations: [{ documentId: invId, amountCentimes: 120000 }],
    });
    expect(payId).toBeTruthy();

    expect(await data('invoices.get', finance, { invoiceId: invId })).toMatchObject({
      openCentimes: 0,
      paymentState: 'paid',
    });
    const dash = await data<{ sales: { unpaid: { centimes: number } } }>('accounting.dashboard', finance);
    expect(dash.sales.unpaid.centimes).toBe(0);
  });

  it('partial deliveries and partial payments on a single sales order track remaining quantities and balances accurately', async () => {
    const ventes = tok(L, 'ventes');
    const finance = tok(L, 'finance');
    const beforeStock = Number(await stockQty(L.chair, L.cat.warehouse));

    // Order 10 chairs @ 400,00 DH HT (20% VAT) -> 4 000,00 HT / 4 800,00 TTC
    const { id: qId } = await data<{ id: string }>('quotes.create', ventes, {
      customerId: L.p.customer,
      lines: [{ itemId: L.chair, qty: 10, unitPriceCentimes: 40000, vatRateBp: 2000 }],
    });
    await data('quotes.send', ventes, { quoteId: qId });
    const { orderId } = await data<{ orderId: string }>('quotes.accept', ventes, { quoteId: qId });
    const orderLineId = (await data<{ lines: { orderLineId: string }[] }>('orders.get', ventes, { orderId })).lines[0]!.orderLineId;

    // Delivery 1: 4 chairs
    const { id: dn1 } = await data<{ id: string }>('deliveries.create', ventes, {
      clientEventId: randomUUID(),
      customerId: L.p.customer,
      salesOrderId: orderId,
      locationId: L.cat.warehouse,
      lines: [{ itemId: L.chair, qty: 4, salesOrderLineId: orderLineId }],
    });
    await data('deliveries.post', ventes, { deliveryNoteId: dn1 });
    expect(Number(await stockQty(L.chair, L.cat.warehouse))).toBe(beforeStock - 4);
    expect(await data('orders.get', ventes, { orderId })).toMatchObject({
      invoiceStatus: 'to_invoice',
      toInvoiceQty: '4.000',
      toInvoiceHtCentimes: 160000,
    });

    // Invoice 1 for 4 chairs = 192 000 centimes TTC
    const { id: inv1 } = await data<{ id: string }>('invoices.create_from_deliveries', ventes, {
      clientEventId: randomUUID(),
      deliveryNoteIds: [dn1],
    });
    await data('invoices.post', ventes, { invoiceId: inv1 });
    expect(await data('invoices.get', finance, { invoiceId: inv1 })).toMatchObject({ ttcCentimes: 192000, openCentimes: 192000, paymentState: 'not_paid' });

    // Partial payment 1: 92 000 centimes -> paymentState = 'partial', open = 100 000
    await data('payments.record', finance, {
      clientEventId: randomUUID(),
      customerId: L.p.customer,
      method: 'transfer',
      amountCentimes: 92000,
      paidOn: today,
      allocations: [{ documentId: inv1, amountCentimes: 92000 }],
    });
    expect(await data('invoices.get', finance, { invoiceId: inv1 })).toMatchObject({ openCentimes: 100000, paymentState: 'partial' });

    // Delivery 2: remaining 6 chairs -> Invoice 2 = 288 000 centimes TTC
    const { id: dn2 } = await data<{ id: string }>('deliveries.create', ventes, {
      clientEventId: randomUUID(),
      customerId: L.p.customer,
      salesOrderId: orderId,
      locationId: L.cat.warehouse,
      lines: [{ itemId: L.chair, qty: 6, salesOrderLineId: orderLineId }],
    });
    await data('deliveries.post', ventes, { deliveryNoteId: dn2 });
    expect(Number(await stockQty(L.chair, L.cat.warehouse))).toBe(beforeStock - 10);

    const { id: inv2 } = await data<{ id: string }>('invoices.create_from_deliveries', ventes, {
      clientEventId: randomUUID(),
      deliveryNoteIds: [dn2],
    });
    await data('invoices.post', ventes, { invoiceId: inv2 });
    expect(await data('orders.get', ventes, { orderId })).toMatchObject({ invoiceStatus: 'fully_invoiced', toInvoiceQty: '0.000' });

    // Final settlement covering rest of inv1 (100 000) + full inv2 (288 000) = 388 000
    await data('payments.record', finance, {
      clientEventId: randomUUID(),
      customerId: L.p.customer,
      method: 'transfer',
      amountCentimes: 388000,
      paidOn: today,
      allocations: [
        { documentId: inv1, amountCentimes: 100000 },
        { documentId: inv2, amountCentimes: 288000 },
      ],
    });
    expect(await data('invoices.get', finance, { invoiceId: inv1 })).toMatchObject({ openCentimes: 0, paymentState: 'paid' });
    expect(await data('invoices.get', finance, { invoiceId: inv2 })).toMatchObject({ openCentimes: 0, paymentState: 'paid' });
  });

  it('credit notes: commercial credit note keeps stock unchanged; return credit note restores stock and marks invoice credited', async () => {
    const ventes = tok(L, 'ventes');
    const finance = tok(L, 'finance');
    const startStock = Number(await stockQty(L.cat.wood, L.cat.warehouse));

    // Direct invoice delivering 4 WOOD @ 200,00 DH HT (960,00 DH TTC)
    const { id: invId } = await data<{ id: string }>('invoices.create', ventes, {
      clientEventId: randomUUID(),
      customerId: L.p.customer,
      lines: [{ itemId: L.cat.wood, qty: 4, unitPriceCentimes: 20000, vatRateBp: 2000 }],
    });
    await data('invoices.post', ventes, { invoiceId: invId, deliverLocationId: L.cat.warehouse });
    expect(Number(await stockQty(L.cat.wood, L.cat.warehouse))).toBe(startStock - 4);
    const invLineId = (await data<{ lines: { lineId: string }[] }>('invoices.get', ventes, { invoiceId: invId })).lines[0]!.lineId;

    // 1. Commercial credit note (1 unit, NO stock return) -> open drops by 24 000, stock unchanged
    const { id: cnNoReturn } = await data<{ id: string }>('credit_notes.create', ventes, {
      clientEventId: randomUUID(),
      invoiceId: invId,
      lines: [{ invoiceLineId: invLineId, qty: 1 }],
    });
    await data('credit_notes.post', ventes, { clientEventId: randomUUID(), creditNoteId: cnNoReturn });
    expect(Number(await stockQty(L.cat.wood, L.cat.warehouse))).toBe(startStock - 4);
    expect(await data('invoices.get', finance, { invoiceId: invId })).toMatchObject({ openCentimes: 72000, creditCentimes: 0 });

    // 2. Return credit note (remaining 3 units, returnTo: 'stock') -> stock restored +3, invoice credited
    const { id: cnReturn } = await data<{ id: string }>('credit_notes.create', ventes, {
      clientEventId: randomUUID(),
      invoiceId: invId,
      lines: [{ invoiceLineId: invLineId, qty: 3, returnTo: 'stock' }],
    });
    await data('credit_notes.post', ventes, { clientEventId: randomUUID(), creditNoteId: cnReturn });
    expect(Number(await stockQty(L.cat.wood, L.cat.warehouse))).toBe(startStock - 1);
    expect(await data('invoices.get', finance, { invoiceId: invId })).toMatchObject({
      openCentimes: 0,
      creditCentimes: 0,
      paymentState: 'credited',
    });
  });

  it('counter / cash sale: direct invoice with stock delivery + immediate cash payment updates stock, register balance, and invoice status', async () => {
    const ventes = tok(L, 'ventes');
    const finance = tok(L, 'finance');
    const stockBefore = Number(await stockQty(L.chair, L.cat.warehouse));
    const regsBefore = await data<{ id: string; balanceCentimes: number }[]>('cash.registers', finance);
    const tillBefore = regsBefore.find((r) => r.id === tillId)!.balanceCentimes;

    // Counter sale: 2 chairs @ 400,00 DH HT (960,00 DH TTC) delivered from warehouse and paid in cash
    const { id: invId } = await data<{ id: string }>('invoices.create', ventes, {
      clientEventId: randomUUID(),
      customerId: L.p.customer,
      lines: [{ itemId: L.chair, qty: 2, unitPriceCentimes: 40000, vatRateBp: 2000 }],
    });
    await data('invoices.post', ventes, { invoiceId: invId, deliverLocationId: L.cat.warehouse });
    await data('payments.record', finance, {
      clientEventId: randomUUID(),
      customerId: L.p.customer,
      method: 'cash',
      amountCentimes: 96000,
      paidOn: today,
      cashRegisterId: tillId,
      allocations: [{ documentId: invId, amountCentimes: 96000 }],
    });

    expect(Number(await stockQty(L.chair, L.cat.warehouse))).toBe(stockBefore - 2);
    expect(await data('invoices.get', finance, { invoiceId: invId })).toMatchObject({ openCentimes: 0, paymentState: 'paid' });
    const regsAfter = await data<{ id: string; balanceCentimes: number }[]>('cash.registers', finance);
    expect(regsAfter.find((r) => r.id === tillId)!.balanceCentimes).toBe(tillBefore + 96000);
  });
});

describe('release-sales: delivery returns and discount limits', () => {
  it('#93: refuses posting a Bon de retour on an already-invoiced BL even when a second BL exists on the same order line', async () => {
    const ventes = tok(L, 'ventes');
    const { id: qId } = await data<{ id: string }>('quotes.create', ventes, {
      customerId: L.p.customer,
      lines: [{ itemId: L.cat.wood, qty: 100, unitPriceCentimes: 20000, vatRateBp: 2000 }],
    });
    await data('quotes.send', ventes, { quoteId: qId });
    const { orderId } = await data<{ orderId: string }>('quotes.accept', ventes, { quoteId: qId });
    const orderLineId = (await data<{ lines: { orderLineId: string }[] }>('orders.get', ventes, { orderId })).lines[0]!.orderLineId;

    // Two BLs of 50 each on the same order line
    const makeBl = async () => {
      const { id } = await data<{ id: string }>('deliveries.create', ventes, {
        clientEventId: randomUUID(),
        customerId: L.p.customer,
        salesOrderId: orderId,
        locationId: L.cat.warehouse,
        lines: [{ itemId: L.cat.wood, qty: 50, salesOrderLineId: orderLineId }],
      });
      await data('deliveries.post', ventes, { deliveryNoteId: id });
      return id;
    };
    const dn1 = await makeBl();
    await makeBl();

    // Invoice DN-1 and post it
    const { id: inv1 } = await data<{ id: string }>('invoices.create_from_deliveries', ventes, {
      clientEventId: randomUUID(),
      deliveryNoteIds: [dn1],
    });
    await data('invoices.post', ventes, { invoiceId: inv1 });

    // Attempt a Bon de retour on DN-1 (which is ALREADY invoiced!)
    const dn1LineId = (await data<{ lines: { id: string }[] }>('deliveries.get', ventes, { deliveryNoteId: dn1 })).lines[0]!.id;
    const { id: retId } = await data<{ id: string }>('delivery_returns.create', ventes, {
      clientEventId: randomUUID(),
      deliveryNoteId: dn1,
      reason: 'erreur',
      lines: [{ deliveryNoteLineId: dn1LineId, qty: 10 }],
    });
    const beforeReturn = await stockQty(L.cat.wood, L.cat.warehouse);
    const postRes = await op('delivery_returns.post', ventes, { clientEventId: randomUUID(), deliveryReturnId: retId });
    expect(postRes).toMatchObject({ status: 409, body: { code: 'return_invoiced' } });
    expect(await data('delivery_returns.get', ventes, { deliveryReturnId: retId })).toMatchObject({ status: 'draft' });
    expect(await stockQty(L.cat.wood, L.cat.warehouse)).toBe(beforeReturn);
  });

  // GitHub #100 [S1]: Discount limit bypass in app._check_line_limit after per-line rounding (0716)
  describe('issue #100', () => {
    let response: Awaited<ReturnType<typeof op>>;

    beforeAll(async () => {
      const owner = tok(L, 'owner');
      const ventes = tok(L, 'ventes');
      const { id: cheapItem } = await data<{ id: string }>('items.save', owner, {
        name: 'Rondelle 4mm (test)',
        baseUnitId: L.cat.piece,
        salePriceCentimes: 10,
        saleVatRateBp: 2000,
      });
      await data('discount_limits.set', owner, { roleId: L.co.roleIds.ventes, maxDiscountBp: 0 });
      // Caller asks for 40% discount (discountBp = 4000) while sending rounded unitPriceCentimes = 10 or 6
      const res = await op('quotes.create', ventes, {
        customerId: L.p.customer,
        lines: [
          {
            itemId: cheapItem,
            qty: 1000,
            unitPriceCentimes: 10,
            listPriceCentimes: 10,
            discountBp: 4000,
            priceSource: 'manual',
            vatRateBp: 2000,
          },
        ],
      });
      response = res;
      expect([
        { status: 200, body: { data: { id: expect.any(String) } } },
        { status: 400, body: { code: 'discount_over_limit' } },
      ]).toContainEqual(response);
    });

    it.fails('#100: blocks unauthorized discount on low-unit-price catalog items when caller max_discount_bp is 0', () => {
      expect(response).toEqual({ status: 400, body: { code: 'discount_over_limit' } });
    });
  });

  // GitHub #101 [S2]: Discount limit bypass by duplicating an existing manager-approved line in app._write_quote_lines
  describe('issue #101', () => {
    let response: Awaited<ReturnType<typeof op>>;

    beforeAll(async () => {
      const owner = tok(L, 'owner');
      const ventes = tok(L, 'ventes');
      await data('discount_limits.set', owner, { roleId: L.co.roleIds.ventes, maxDiscountBp: 0 });

      // Owner creates draft quote with 1 deeply discounted line (50% off 20 000 -> 10 000)
      const deepLine = {
        itemId: L.cat.wood,
        qty: 10,
        unitPriceCentimes: 10000,
        listPriceCentimes: 20000,
        discountBp: 5000,
        priceSource: 'manual' as const,
        vatRateBp: 2000,
      };
      const { id: quoteId } = await data<{ id: string }>('quotes.create', owner, {
        customerId: L.p.customer,
        lines: [deepLine],
      });

      // Ventes (maxDiscountBp = 0) tries to duplicate that approved line twice via quotes.update
      const res = await op('quotes.update', ventes, {
        quoteId,
        lines: [deepLine, deepLine],
      });
      response = res;
      expect([
        { status: 200, body: { data: { ok: true } } },
        { status: 400, body: { code: 'discount_over_limit' } },
      ]).toContainEqual(response);
    });

    it.fails('#101: blocks duplicating an existing manager-approved discounted line when caller max_discount_bp is 0', () => {
      expect(response).toEqual({ status: 400, body: { code: 'discount_over_limit' } });
    });
  });
});
