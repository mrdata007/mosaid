// BTP-008 / EPI-008 (trade swarm 2026-11-26): the Accueil sales panel.
//   "Ventes HT (DH)"        = invoices.aggregate by month, posted only: invoices minus posted credit notes; openings
//                             (imported balances) left out, by design (the panel says so).
//   "Reste à facturer (DH)" = orders.aggregate notInvoicedHtCentimes: a posted credit note on a fully invoiced
//                             order does NOT re-open it (toInvoiceHtCentimes / orders.list still do: invoicing ceiling).
// The swarm's numbers (Épicerie): 2 bottles of oil at 81,00 DH TTC, 10 % -> HT 147,27; one bottle credited -> 73,64.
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
let month = '';

const contexts = new Map<string, { ctx: Omit<Session, 'pinVerifiedAt'>; fresh: boolean }>();
const sessions: SessionResolver = async (_conn, token) => {
  const c = contexts.get(token);
  return c ? { ...c.ctx, pinVerifiedAt: new Date(Date.now() - (c.fresh ? 0 : 61 * 60_000)) } : null;
};
const tok = (c: InvoicingCo, role: Role): string => {
  const k = `${c.co.companyId}.${role}`;
  contexts.set(k, { ctx: { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false }, fresh: true });
  return k;
};
const data = async <T = Record<string, unknown>>(name: string, token: string, payload: object = {}): Promise<T> => {
  const res = await app.inject({ method: 'POST', url: `/v1/op/${name}`, headers: bearer(token), payload });
  if (res.statusCode !== 200) throw new Error(`${name} ${res.statusCode} ${res.body}`);
  return (res.json() as { data: T }).data;
};

type Agg = { cells: { rowKey: string; htCentimes: number; toInvoiceHtCentimes?: number; notInvoicedHtCentimes?: number }[];
             totals: { htCentimes: number; toInvoiceHtCentimes?: number; notInvoicedHtCentimes?: number } };
const salesHt = async () => (await data<Agg>('invoices.aggregate', tok(L, 'owner'), { rows: 'month', filters: ['posted'] })).cells.find((c) => c.rowKey === month)?.htCentimes ?? 0;
const orders = async () => (await data<Agg>('orders.aggregate', tok(L, 'owner'), { rows: 'month' })).totals;

/** Order (accepted quote) of `qty` oil bottles at 81,00 TTC 10 %, delivered, invoiced and posted -> invoice id. */
async function invoicedOrder(qty: number): Promise<{ inv: string; orderId: string }> {
  const owner = tok(L, 'owner');
  const { id } = await data<{ id: string }>('quotes.create', owner, {
    customerId: L.p.customer,
    lines: [{ itemId: L.cat.wood, qty, unitPriceCentimes: 8100, vatRateBp: 1000 }],
  });
  await data('quotes.send', owner, { quoteId: id });
  const orderId = (await data<{ orderId: string }>('quotes.accept', owner, { quoteId: id })).orderId;
  const { id: dn } = await data<{ id: string }>('deliveries.create', owner, {
    customerId: L.p.customer, lines: [{ itemId: L.cat.wood, qty }], salesOrderId: orderId, locationId: L.cat.warehouse,
  });
  await data('deliveries.post', owner, { deliveryNoteId: dn });
  const { id: inv } = await data<{ id: string }>('invoices.create_from_deliveries', owner, { clientEventId: randomUUID(), deliveryNoteIds: [dn] });
  const { checkId } = await data<{ checkId: string }>('invoices.request_check', owner, { invoiceId: inv });
  await data('checks.decide', tok(L, 'checker'), { checkId, approve: true });
  await data('invoices.post', owner, { invoiceId: inv });
  return { inv, orderId };
}
async function postedCredit(inv: string, qty: number, returnTo?: 'stock' | 'damaged'): Promise<string> {
  const owner = tok(L, 'owner');
  const line = (await data<{ lines: { lineId: string }[] }>('invoices.get', owner, { invoiceId: inv })).lines[0]!.lineId;
  const { id } = await data<{ id: string }>('credit_notes.create', owner, {
    clientEventId: randomUUID(),
    invoiceId: inv,
    lines: [{ invoiceLineId: line, qty, ...(returnTo ? { returnTo } : {}) }],
    date: null,
  });
  await data('credit_notes.post', owner, { clientEventId: randomUUID(), creditNoteId: id });
  return id;
}

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Epicerie Accueil', { live: true });
  await t.asAdmin((q) => q(`INSERT INTO vat_rates (company_id, rate_bp, label) VALUES ($1, 1000, '10 %') ON CONFLICT (company_id, rate_bp) DO NOTHING`, [L.co.companyId]));
  await t.asUser(L.as('owner'), async (q) => {
    await q(`SELECT app.post_stock_movement_once(NULL, $1, $2, NULL, 'receipt', 1000, 1000000, 'test', NULL)`, [L.cat.wood, L.cat.warehouse]);
    await q('SELECT app.save_item($1::jsonb)', [JSON.stringify({ id: L.cat.wood, invoice_policy: 'delivery' })]);
  });
  month = (await t.asUser(L.as('owner'), (q) => q<{ m: string }>(`SELECT to_char(app.today(), 'YYYY-MM') AS m`)))[0]!.m;
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
});

afterAll(async () => {
  await app.close();
  await pool.end();
  await t.db.close();
});

describe('Accueil sales: Ventes HT net of posted credit notes, Reste à facturer follows D3 credit-note rule', () => {
  it('2 bottles invoiced (147,27 HT): 1 credited WITH return -> both 0; 1 credited WITHOUT return -> 1 to invoice on both', async () => {
    const { inv } = await invoicedOrder(2);
    expect(await salesHt()).toBe(14727);
    expect(await orders()).toMatchObject({ htCentimes: 14727, toInvoiceHtCentimes: 0, notInvoicedHtCentimes: 0 });

    // Credit 1 WITH return to stock: lowers both delivered and invoiced -> neither orders nor Accueil re-opens
    const cnRet = await postedCredit(inv, 1, 'stock');
    expect(await data('invoices.get', tok(L, 'owner'), { invoiceId: cnRet })).toMatchObject({ status: 'posted', htCentimes: 7364, vatCentimes: 736, ttcCentimes: 8100 });
    expect(await salesHt()).toBe(14727 - 7364);
    const afterRet = await orders();
    expect(afterRet.toInvoiceHtCentimes).toBe(0);
    expect(afterRet.notInvoicedHtCentimes).toBe(0);

    // Credit 1 WITHOUT return on another order: lowers invoiced only -> both orders and Accueil re-open 1 bottle
    const { inv: inv2 } = await invoicedOrder(2);
    await postedCredit(inv2, 1);
    const afterNoRet = await orders();
    expect(afterNoRet.toInvoiceHtCentimes).toBe(7364);
    expect(afterNoRet.notInvoicedHtCentimes).toBe(7364);
  });

  it('a delivered order not yet invoiced still counts in Reste à facturer; openings never count in Ventes HT', async () => {
    const owner = tok(L, 'owner');
    const before = (await orders()).notInvoicedHtCentimes ?? 0;
    const salesBefore = await salesHt();
    const { id } = await data<{ id: string }>('quotes.create', owner, { customerId: L.p.customer, lines: [{ itemId: L.cat.wood, qty: 1, unitPriceCentimes: 8100, vatRateBp: 1000 }] });
    await data('quotes.send', owner, { quoteId: id });
    const orderId = (await data<{ orderId: string }>('quotes.accept', owner, { quoteId: id })).orderId;
    const { id: dn } = await data<{ id: string }>('deliveries.create', owner, { customerId: L.p.customer, lines: [{ itemId: L.cat.wood, qty: 1 }], salesOrderId: orderId, locationId: L.cat.warehouse });
    await data('deliveries.post', owner, { deliveryNoteId: dn });
    expect((await orders()).notInvoicedHtCentimes).toBe(before + 7364);
    const today = (await t.asUser(L.as('owner'), (q) => q<{ d: string }>('SELECT app.today()::text AS d')))[0]!.d;
    await data('customer_open_items.add', tok(L, 'ventes'), { clientEventId: randomUUID(), customerId: L.p.customer, reference: `OUV-${randomUUID().slice(0, 6)}`, amountCentimes: 10_831_500, date: today });
    expect(await salesHt()).toBe(salesBefore);
  });
});

describe('FIN-04 (Atelier Bois): fully credited invoice, posted-only footer', () => {
  it('an invoice reversed 100 % by a credit note reads "credited" (not "paid"); a draft invoice is listed but not in the footer', async () => {
    const owner = tok(L, 'owner');
    const { inv } = await invoicedOrder(1);
    await postedCredit(inv, 1);
    expect(await data('invoices.get', owner, { invoiceId: inv })).toMatchObject({ paymentState: 'credited', openCentimes: 0 });
    type Page = { rows: { id: string; status: string; paymentState: string | null; ttcCentimes: number }[]; totals: { htCentimes: number | null; ttcCentimes: number } };
    const listed = await data<Page>('invoices.list', owner, { filters: ['invoices'], limit: 80 });
    expect(listed.rows.find((r) => r.id === inv)?.paymentState).toBe('credited');
    // the 'paid' filter keeps it (nothing left to collect)
    expect((await data<Page>('invoices.list', owner, { filters: ['invoices', 'paid'], limit: 80 })).rows.map((r) => r.id)).toContain(inv);
    // a draft invoice: shown, not summed
    const before = listed.totals;
    const draft = await data<{ id: string }>('invoices.create', tok(L, 'ventes'), {
      clientEventId: randomUUID(), customerId: L.p.customer, lines: [{ description: 'Pose', qty: 1, unitPriceCentimes: 145_000, vatRateBp: 2000 }],
    });
    const after = await data<Page>('invoices.list', owner, { filters: ['invoices'], limit: 80 });
    expect(after.rows.find((r) => r.id === draft.id)?.status).toBe('draft');
    expect(after.totals).toMatchObject({ htCentimes: before.htCentimes, ttcCentimes: before.ttcCentimes });
    const posted = after.rows.filter((r) => r.status === 'posted').reduce((n, r) => n + r.ttcCentimes, 0);
    expect(after.totals.ttcCentimes).toBe(posted);
  });
});

describe('PR #63 review S4: bon de retour + avoir on a partly invoiced line', () => {
  it('ordered / delivered 10, invoiced 6, 2 given back by a bon de retour, avoir 2 -> Reste à facturer = 4 units (not 2)', async () => {
    const owner = tok(L, 'owner');
    const before = (await orders()).notInvoicedHtCentimes ?? 0;
    const { id: q } = await data<{ id: string }>('quotes.create', owner, { customerId: L.p.customer, lines: [{ itemId: L.cat.wood, qty: 10, unitPriceCentimes: 8100, vatRateBp: 1000 }] });
    await data('quotes.send', owner, { quoteId: q });
    const orderId = (await data<{ orderId: string }>('quotes.accept', owner, { quoteId: q })).orderId;
    const note = async (qty: number) => {
      const { id } = await data<{ id: string }>('deliveries.create', owner, { customerId: L.p.customer, lines: [{ itemId: L.cat.wood, qty }], salesOrderId: orderId, locationId: L.cat.warehouse });
      await data('deliveries.post', owner, { deliveryNoteId: id });
      return id;
    };
    const bl1 = await note(6);
    const bl2 = await note(4);
    const { id: inv } = await data<{ id: string }>('invoices.create_from_deliveries', owner, { clientEventId: randomUUID(), deliveryNoteIds: [bl1] });
    const { checkId } = await data<{ checkId: string }>('invoices.request_check', owner, { invoiceId: inv });
    await data('checks.decide', tok(L, 'checker'), { checkId, approve: true });
    await data('invoices.post', owner, { invoiceId: inv });
    const bl2Line = (await data<{ lines: { id: string }[] }>('deliveries.get', owner, { deliveryNoteId: bl2 })).lines[0]!.id;
    const { id: br } = await data<{ id: string }>('delivery_returns.create', owner, { clientEventId: randomUUID(), deliveryNoteId: bl2, reason: 'refus', lines: [{ deliveryNoteLineId: bl2Line, qty: 2 }] });
    await data('delivery_returns.post', owner, { clientEventId: randomUUID(), deliveryReturnId: br });
    await postedCredit(inv, 2);
    const ht = (await t.asAdmin((x) => x<{ ht: string }>('SELECT ht_centimes::text AS ht FROM sales_order_lines WHERE sales_order_id = $1', [orderId])))[0]!.ht;
    expect(((await orders()).notInvoicedHtCentimes ?? 0) - before).toBe(Math.round((Number(ht) * 4) / 10));
  });
});

describe('GA-15: Reste à facturer counts open confirmed orders even before delivery or with a draft invoice', () => {
  it('an accepted order (invoice_policy=delivery) counts before delivery, keeps counting with a draft invoice, and drops to 0 once posted', async () => {
    const owner = tok(L, 'owner');
    const before = (await orders()).notInvoicedHtCentimes ?? 0;
    const { id: q } = await data<{ id: string }>('quotes.create', owner, {
      customerId: L.p.customer,
      lines: [{ itemId: L.cat.wood, qty: 2, unitPriceCentimes: 8100, vatRateBp: 1000 }],
    });
    await data('quotes.send', owner, { quoteId: q });
    const { orderId } = await data<{ orderId: string }>('quotes.accept', owner, { quoteId: q });
    // Before any delivery: open confirmed order already counts in Reste à facturer (147,27 HT)
    expect(((await orders()).notInvoicedHtCentimes ?? 0) - before).toBe(14727);
    // Deliver and create a DRAFT invoice: still counts until the invoice is posted
    const { id: dn } = await data<{ id: string }>('deliveries.create', owner, {
      customerId: L.p.customer,
      lines: [{ itemId: L.cat.wood, qty: 2 }],
      salesOrderId: orderId,
      locationId: L.cat.warehouse,
    });
    await data('deliveries.post', owner, { deliveryNoteId: dn });
    const { id: inv } = await data<{ id: string }>('invoices.create_from_deliveries', owner, {
      clientEventId: randomUUID(),
      deliveryNoteIds: [dn],
    });
    expect(((await orders()).notInvoicedHtCentimes ?? 0) - before).toBe(14727);
    // Post the invoice: now Reste à facturer returns to before
    const { checkId } = await data<{ checkId: string }>('invoices.request_check', owner, { invoiceId: inv });
    await data('checks.decide', tok(L, 'checker'), { checkId, approve: true });
    await data('invoices.post', owner, { invoiceId: inv });
    expect(((await orders()).notInvoicedHtCentimes ?? 0) - before).toBe(0);
  });
});
