// Release-bar API flow tests: WHOLESALE PRICE LISTS & WALK-IN COUNTER SALE
// Covers workflow catalogue rows for:
//   - Wholesale price lists HTTP API e2e (packaging tiers, barcodes, price lists & rules, customer overrides,
//     prices.for_line resolution, quote -> order propagation, discount limits, role & tenant walls)
//   - Walk-in Particulier counter sale (customer without ICE -> direct invoice + warehouse stock deduction
//     + immediate cash payment into cash register + official invoice PDF without buyer ICE)
// Synthetic Moroccan test values only.
import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';
import { pdfPieces } from './pdf-text.js';

let t: TestDb;
let L: InvoicingCo;
let B: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let dir = '';
let today = '';
let tillId = '';

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_conn, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tok = (co: InvoicingCo, role: Role): string => {
  const key = `${co.co.companyId}.${role}`;
  contexts.set(key, { userId: co.co.userIds[role], companyId: co.co.companyId, deviceId: co.co.deviceId, isShop: false });
  return key;
};

async function call(name: string, token: string, payload: object = {}) {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  return { status: res.statusCode, body: res.json() as { data?: unknown; code?: string } };
}
async function data<T>(name: string, token: string, payload: object = {}): Promise<T> {
  const r = await call(name, token, payload);
  if (r.status !== 200) throw new Error(`${name} -> ${r.status} ${JSON.stringify(r.body)}`);
  return r.body.data as T;
}
const stockQty = async (itemId: string, locationId: string) =>
  Number(
    (
      await t.asAdmin((q) =>
        q<{ q: string }>('SELECT coalesce(sum(qty_base), 0)::text AS q FROM stock_levels WHERE item_id = $1 AND location_id = $2', [itemId, locationId]),
      )
    )[0]!.q,
  );

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Grossiste Fictif Atlas SARL', { live: true });
  B = await seedInvoicing(t, 'Autre Grossiste Fictif');
  await t.asUser(L.as('owner'), async (q) => {
    await q('SELECT app.set_company_prices_include_vat(false)');
    await q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'opening', 200, 8000000, 'test', NULL)`, [L.chair, L.cat.warehouse]);
  });
  today = (await t.asAdmin((q) => q<{ d: string }>('SELECT app.today()::text AS d')))[0]!.d;
  pool = poolFor(t, 4);
  dir = mkdtempSync(join(tmpdir(), 'erp-rel-wholesale-'));
  app = buildServer({ db: pool, config: testConfig({ filesDir: dir }), sessions: mirrorSessions(sessions) });
  await app.ready();
  tillId = (await data<{ id: string }>('cash.create_register', tok(L, 'finance'), { clientEventId: randomUUID(), name: 'Caisse comptoir fictive' })).id;
}, 300_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

describe('release-wholesale-counter: price lists API & walk-in counter sale', () => {
  it('wholesale price lists API: packaging tiers, list rules, customer price override, prices.for_line resolution, quote to order & discount limit', async () => {
    const ownerL = tok(L, 'owner');
    const adminL = tok(L, 'admin');
    const ventesL = tok(L, 'ventes');
    const checkerL = tok(L, 'checker');
    const ownerB = tok(B, 'owner');

    // Create item with carton packaging & barcodes
    const { id: itemId } = await data<{ id: string }>('items.save', ownerL, {
      name: 'Carreau 60x60 fictif',
      baseUnitId: L.cat.piece,
      salePriceCentimes: 1000,
      saleVatRateBp: 2000,
      weightGrams: 1500,
      packagings: [{ unitId: L.cat.box, factorToBase: 12, label: 'Carton de 12', forPurchase: false }],
      barcodes: [{ code: '6111000009917' }, { code: 'RELBOX0012', unitId: L.cat.box }],
    });
    expect(await data('items.find_by_code', tok(L, 'magasin'), { code: 'RELBOX0012' })).toMatchObject({
      itemId,
      unitId: L.cat.box,
      factorToBase: '12.000000',
    });

    // Create wholesale price list with two carton rules (1 box fixed, 10+ boxes -15 %) and assign to customer
    const { id: listId } = await data<{ id: string }>('price_lists.save', adminL, { name: 'Tarif Grossiste Fictif' });
    await data('price_list_rules.save', adminL, { priceListId: listId, itemId, unitId: L.cat.box, fixedPriceCentimes: 11_000 });
    const { id: tierRuleId } = await data<{ id: string }>('price_list_rules.save', adminL, {
      priceListId: listId,
      itemId,
      unitId: L.cat.box,
      minQty: 10,
      discountBp: 1500,
    });
    await data('customers.set_price_list', adminL, { customerId: L.p.customer, priceListId: listId });

    // Resolve prices across piece, 1 box, and 10 boxes in a single call
    const resolved = await data<{ maxDiscountBp: number; lines: Record<string, unknown>[] }>('prices.for_line', ventesL, {
      customerId: L.p.customer,
      lines: [
        { itemId, qty: 1 },
        { itemId, unitId: L.cat.box, qty: 1 },
        { itemId, unitId: L.cat.box, qty: 10 },
      ],
    });
    expect(resolved.maxDiscountBp).toBe(0);
    expect(resolved.lines[0]).toMatchObject({ priceCentimes: 1000, source: 'item' });
    expect(resolved.lines[1]).toMatchObject({ priceCentimes: 11_000, source: 'rule' });
    expect(resolved.lines[2]).toMatchObject({ priceCentimes: 10_200, listPriceCentimes: 12_000, discountBp: 1500, source: 'rule', priceRuleId: tierRuleId });

    // Quote & order preserve listPrice, discountBp, and priceRuleId
    const { id: quoteId } = await data<{ id: string }>('quotes.create', ventesL, {
      customerId: L.p.customer,
      lines: [
        {
          itemId,
          unitId: L.cat.box,
          qty: 10,
          unitPriceCentimes: 10_200,
          vatRateBp: 2000,
          listPriceCentimes: 12_000,
          discountBp: 1500,
          priceRuleId: tierRuleId,
          priceSource: 'rule',
        },
      ],
    });
    const { orderId } = await data<{ orderId: string }>('quotes.confirm', ventesL, { quoteId });
    expect((await data<{ lines: Record<string, unknown>[] }>('orders.get', ventesL, { orderId })).lines[0]).toMatchObject({
      unitPriceCentimes: 10_200,
      listPriceCentimes: 12_000,
      discountBp: 1500,
      priceRuleId: tierRuleId,
      priceSource: 'rule',
    });

    // Customer-specific price overrides the price list rule
    const { id: overrideId } = await data<{ id: string }>('customer_prices.save', adminL, {
      customerId: L.p.customer,
      itemId,
      unitId: L.cat.box,
      priceCentimes: 9500,
    });
    const overridden = await data<{ lines: { priceCentimes: number; source: string }[] }>('prices.for_line', ventesL, {
      customerId: L.p.customer,
      lines: [{ itemId, unitId: L.cat.box, qty: 10 }],
    });
    expect(overridden.lines[0]).toMatchObject({ priceCentimes: 9500, source: 'customer' });
    await data('customer_prices.delete', adminL, { id: overrideId });

    // Role & tenant walls: ventes cannot write price lists; worker has no sale_prices.view; other company gets 404
    expect((await call('price_lists.save', ventesL, { name: 'Interdit' })).status).toBe(403);
    expect((await call('prices.for_line', tok(L, 'worker'), { customerId: null, lines: [{ itemId, qty: 1 }] })).status).toBe(403);
    expect(await call('prices.for_line', ownerB, { customerId: null, lines: [{ itemId, qty: 1 }] })).toEqual({ status: 404, body: { code: 'not_found' } });
    expect((await data<{ id: string }[]>('price_lists.list', checkerL)).some((x) => x.id === listId)).toBe(true);

    // Owner configures 5 % discount limit for ventes; 5 % allowed, 5.1 % refused
    await data('discount_limits.set', ownerL, { roleId: L.co.roleIds.ventes, maxDiscountBp: 500 });
    await data('quotes.create', ventesL, {
      customerId: L.p.customer,
      lines: [{ itemId, unitId: L.cat.box, qty: 10, unitPriceCentimes: 9690, vatRateBp: 2000 }],
    });
    expect(
      await call('quotes.create', ventesL, {
        customerId: L.p.customer,
        lines: [{ itemId, unitId: L.cat.box, qty: 10, unitPriceCentimes: 9689, vatRateBp: 2000 }],
      }),
    ).toEqual({ status: 400, body: { code: 'discount_over_limit' } });
  });

  it('counter sale (walk-in Particulier): direct invoice without buyer ICE, immediate stock deduction, cash register settlement, and official PDF', async () => {
    const ownerL = tok(L, 'owner');
    const ventesL = tok(L, 'ventes');
    const financeL = tok(L, 'finance');
    const checkerL = tok(L, 'checker');

    // Create walk-in Particulier customer (no ICE) and approve customer check
    const { id: walkInId } = await data<{ id: string }>('customers.create', ownerL, {
      name: 'Mme Salma Comptoir Fictive',
      legal: { isCompany: false, address: '8 avenue Fictive', city: 'Agadir', paymentTermsDays: 0 },
    });
    const waiting = await data<{ id: string }[]>('checks.waiting', checkerL, {});
    for (const check of waiting) {
      await data('checks.decide', checkerL, { checkId: check.id, approve: true });
    }

    const stockBefore = await stockQty(L.chair, L.cat.warehouse);
    const tillBefore = (await data<{ id: string; balanceCentimes: number }[]>('cash.registers', financeL)).find((r) => r.id === tillId)!.balanceCentimes;

    // Direct counter invoice for 3 chairs @ 400 DH HT (1 440 DH TTC), delivered immediately from warehouse
    const { id: invId } = await data<{ id: string }>('invoices.create', ventesL, {
      clientEventId: randomUUID(),
      customerId: walkInId,
      dueDate: today,
      lines: [{ itemId: L.chair, qty: 3, unitPriceCentimes: 40_000, vatRateBp: 2000 }],
    });
    const invCheck = await data<{ checkId: string }>('invoices.request_check', ventesL, { invoiceId: invId });
    await data('checks.decide', checkerL, { checkId: invCheck.checkId, approve: true });
    await data('invoices.post', ventesL, { invoiceId: invId, deliverLocationId: L.cat.warehouse });

    // Immediate cash payment into counter register
    await data('payments.record', financeL, {
      clientEventId: randomUUID(),
      customerId: walkInId,
      method: 'cash',
      amountCentimes: 144_000,
      paidOn: today,
      cashRegisterId: tillId,
      allocations: [{ documentId: invId, amountCentimes: 144_000 }],
    });

    expect(await stockQty(L.chair, L.cat.warehouse)).toBe(stockBefore - 3);
    expect(await data('invoices.get', financeL, { invoiceId: invId })).toMatchObject({ openCentimes: 0, paymentState: 'paid' });
    const tillAfter = (await data<{ id: string; balanceCentimes: number }[]>('cash.registers', financeL)).find((r) => r.id === tillId)!.balanceCentimes;
    expect(tillAfter).toBe(tillBefore + 144_000);

    // Generate official PDF: seller legal mentions present, Particulier buyer has no ICE line
    const pdfCreate = await app.inject({
      method: 'POST',
      url: `/v1/documents/invoice/${invId}/pdf`,
      headers: bearer(ventesL),
    });
    expect(pdfCreate.statusCode, pdfCreate.body).toBe(200);
    const { fileId } = pdfCreate.json() as { fileId: string };
    const pdfGet = await app.inject({ method: 'GET', url: `/v1/files/${fileId}`, headers: bearer(ventesL) });
    expect(pdfGet.statusCode).toBe(200);
    const text = pdfPieces(pdfGet.rawPayload).join('\n');
    expect(text).toContain('Mme Salma Comptoir Fictive');
    expect(text).toContain('8 avenue Fictive');
    expect(text.match(/ICE :/g)?.length).toBe(1); // seller only
  });
});
