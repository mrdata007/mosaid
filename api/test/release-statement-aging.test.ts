// Release-bar API flow tests: CUSTOMER STATEMENT & AGED BALANCE
// Covers workflow catalogue gaps for:
//   - Customer statement (customers.statement) full running balance: opening + invoice + credit note + partial payment
//   - Customer & supplier Balance âgée (receivables.aging & payables.aging) buckets matching Accueil (accounting.dashboard) unpaid/overdue totals
//   - #95 (CGI 2026 RAS tax withholding in customers.statement): fixed by 0900, now an ordinary regression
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
let B: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;
let today = '';

const contexts = new Map<string, Omit<Session, 'pinVerifiedAt'>>();
const sessions: SessionResolver = async (_conn, token) => {
  const c = contexts.get(token);
  return c ? { ...c, pinVerifiedAt: new Date() } : null;
};
const tok = (c: InvoicingCo, role: Role): string => {
  const k = `${c.co.companyId}.${role}`;
  contexts.set(k, { userId: c.co.userIds[role], companyId: c.co.companyId, deviceId: c.co.deviceId, isShop: false });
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

const shiftDays = (isoDate: string, delta: number) => new Date(Date.parse(`${isoDate}T00:00:00Z`) + delta * 86_400_000).toISOString().slice(0, 10);

async function postInvoice(c: InvoicingCo, ht: number, date: string, dueDate: string, needsCheck = false): Promise<string> {
  const ventes = tok(c, 'ventes');
  const { id } = await data<{ id: string }>('invoices.create', ventes, {
    clientEventId: randomUUID(),
    customerId: c.p.customer,
    invoiceDate: date,
    dueDate,
    lines: [{ description: 'Lot marchandise', qty: 1, unitPriceCentimes: ht, vatRateBp: 2000 }],
  });
  if (needsCheck) {
    const { checkId } = await data<{ checkId: string }>('invoices.request_check', ventes, { invoiceId: id });
    await data('checks.decide', tok(c, 'checker'), { checkId, approve: true });
  }
  await data('invoices.post', ventes, { invoiceId: id });
  return id;
}

async function confirmBill(c: InvoicingCo, ref: string, ttc: number, vat: number, date: string, dueDate: string): Promise<string> {
  const achats = tok(c, 'achats');
  const fileId = randomUUID();
  await t.asAdmin((q) =>
    q(
      `INSERT INTO files (id, company_id, kind, mime, bytes, sha256, created_by) VALUES ($1, $2, 'document', 'application/pdf', 64, $3, $4)`,
      [fileId, c.co.companyId, randomUUID().replace(/-/g, '').padEnd(64, '0'), c.co.userIds.achats],
    ),
  );
  const { id } = await data<{ id: string }>('bills.propose', achats, {
    clientEventId: randomUUID(),
    fileId,
    kind: 'invoice',
    header: { supplierId: c.p.supplier, supplierRef: ref, invoiceDate: date, dueDate, totalCentimes: ttc, vatCentimes: vat, correctsId: null },
    lines: [{ description: 'Approvisionnement', lineTotalCentimes: ttc, vatCentimes: vat, vatRateBp: 2000 }],
  });
  await data('bills.confirm', achats, { clientEventId: randomUUID(), billId: id });
  return id;
}

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Grossiste Balance Âgée (test wholesaler)', { live: true });
  B = await seedInvoicing(t, 'Grossiste Voisin Balance (test wholesaler)', { live: true });
  for (const c of [L, B]) await t.asUser(c.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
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

describe('release-statement-aging: Relevé client & Balance âgée matching Accueil', () => {
  it('customers.statement shows opening, invoice, credit note, and payment with exact running balance, plus role & tenant walls', async () => {
    const ventes = tok(L, 'ventes');
    const finance = tok(L, 'finance');

    // Opening balance before period: 20 000 centimes on 2025-12-15
    await data('customer_open_items.add', ventes, {
      clientEventId: randomUUID(),
      customerId: L.p.customer,
      reference: 'OUV-ST-01',
      amountCentimes: 20000,
      date: '2025-12-15',
    });

    // Invoice inside period (2026-01-10): 100 000 HT -> 120 000 TTC
    const invId = await postInvoice(L, 100000, '2026-01-10', '2026-02-10', true);
    const invLineId = (await data<{ lines: { lineId: string }[] }>('invoices.get', ventes, { invoiceId: invId })).lines[0]!.lineId;

    // Credit note inside period (2026-01-15): 0.25 qty -> 30 000 TTC
    const { id: cnId } = await data<{ id: string }>('credit_notes.create', ventes, {
      clientEventId: randomUUID(),
      invoiceId: invId,
      date: '2026-01-15',
      lines: [{ invoiceLineId: invLineId, qty: 0.25 }],
    });
    await data('credit_notes.post', ventes, { clientEventId: randomUUID(), creditNoteId: cnId });

    // Transfer payment inside period (2026-01-20): 50 000 centimes
    await data('payments.record', finance, {
      clientEventId: randomUUID(),
      customerId: L.p.customer,
      method: 'transfer',
      amountCentimes: 50000,
      paidOn: '2026-01-20',
      allocations: [{ documentId: invId, amountCentimes: 50000 }],
    });

    type St = {
      openingCentimes: number;
      closingCentimes: number;
      lines: { kind: string; debitCentimes: number; creditCentimes: number; balanceCentimes: number }[];
    };
    const st = await data<St>('customers.statement', finance, { customerId: L.p.customer, from: '2026-01-01', to: '2026-01-31' });
    // Opening 20 000 -> +120 000 = 140 000 -> -30 000 = 110 000 -> -50 000 = 60 000
    expect(st.openingCentimes).toBe(20000);
    expect(st.closingCentimes).toBe(60000);
    expect(st.lines.map((l) => [l.kind, l.debitCentimes, l.creditCentimes, l.balanceCentimes])).toEqual([
      ['invoice', 120000, 0, 140000],
      ['credit_note', 0, 30000, 110000],
      ['payment', 0, 50000, 60000],
    ]);

    // Role wall & cross-tenant wall
    expect(await op('customers.statement', tok(L, 'achats'), { customerId: L.p.customer, from: '2026-01-01', to: '2026-01-31' })).toMatchObject({
      status: 403,
      body: { code: 'forbidden_role' },
    });
    expect(await op('customers.statement', tok(B, 'owner'), { customerId: L.p.customer, from: '2026-01-01', to: '2026-01-31' })).toMatchObject({
      status: 404,
      body: { code: 'not_found' },
    });
  });

  it('customer & supplier aging buckets (notDue, 1-30, 31-60, 61-90, 90+) match accounting.dashboard unpaid & overdue centime-for-centime', async () => {
    const c = await seedInvoicing(t, 'Société Aging Exact (test wholesaler)', { live: true });
    await t.asUser(c.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
    const finance = tok(c, 'finance');

    // Post oldest-to-newest to satisfy sequential Moroccan CGI invoice date ordering:
    //   1. 90+d overdue (-100d): 50 000 HT = 60 000 TTC
    //   2. 61-90d overdue (-75d): 40 000 HT = 48 000 TTC
    //   3. 31-60d overdue (-45d): 30 000 HT = 36 000 TTC
    //   4. 1-30d overdue (-10d): 20 000 HT = 24 000 TTC
    //   5. Not due (+15d): 10 000 HT = 12 000 TTC
    await postInvoice(c, 50000, shiftDays(today, -130), shiftDays(today, -100), true);
    await postInvoice(c, 40000, shiftDays(today, -105), shiftDays(today, -75));
    await postInvoice(c, 30000, shiftDays(today, -75), shiftDays(today, -45));
    await postInvoice(c, 20000, shiftDays(today, -40), shiftDays(today, -10));
    await postInvoice(c, 10000, today, shiftDays(today, 15));

    // Supplier bills across buckets:
    //   1. Not due (+10d): 24 000 TTC
    //   2. 1-30d overdue (-20d): 36 000 TTC
    //   3. 90+d overdue (-95d): 60 000 TTC
    await confirmBill(c, 'SUP-ND', 24000, 4000, today, shiftDays(today, 10));
    await confirmBill(c, 'SUP-20', 36000, 6000, shiftDays(today, -50), shiftDays(today, -20));
    await confirmBill(c, 'SUP-95', 60000, 10000, shiftDays(today, -125), shiftDays(today, -95));

    type AgingRow = {
      partnerId: string;
      totalOpenCentimes: number;
      notDueCentimes: number;
      d1To30Centimes: number;
      d31To60Centimes: number;
      d61To90Centimes: number;
      d90PlusCentimes: number;
    };
    const rec = await data<AgingRow[]>('receivables.aging', finance, { asOf: today });
    const pay = await data<AgingRow[]>('payables.aging', finance, { asOf: today });
    const dash = await data<{
      sales: { unpaid: { count: number; centimes: number }; overdue: { count: number; centimes: number } };
      bills: { unpaid: { count: number; centimes: number }; overdue: { count: number; centimes: number } };
    }>('accounting.dashboard', finance);

    const custRow = rec.find((r) => r.partnerId === c.p.customer)!;
    expect(custRow).toMatchObject({
      totalOpenCentimes: 180000,
      notDueCentimes: 12000,
      d1To30Centimes: 24000,
      d31To60Centimes: 36000,
      d61To90Centimes: 48000,
      d90PlusCentimes: 60000,
    });
    const supRow = pay.find((r) => r.partnerId === c.p.supplier)!;
    expect(supRow).toMatchObject({
      totalOpenCentimes: 120000,
      notDueCentimes: 24000,
      d1To30Centimes: 36000,
      d31To60Centimes: 0,
      d61To90Centimes: 0,
      d90PlusCentimes: 60000,
    });

    // Aging totals MUST equal Accueil (accounting.dashboard) unpaid and overdue totals
    const recTotalOpen = rec.reduce((s, r) => s + r.totalOpenCentimes, 0);
    const recOverdue = rec.reduce((s, r) => s + r.d1To30Centimes + r.d31To60Centimes + r.d61To90Centimes + r.d90PlusCentimes, 0);
    expect(dash.sales.unpaid).toEqual({ count: 5, centimes: recTotalOpen });
    expect(dash.sales.overdue).toEqual({ count: 4, centimes: recOverdue });

    const payTotalOpen = pay.reduce((s, r) => s + r.totalOpenCentimes, 0);
    const payOverdue = pay.reduce((s, r) => s + r.d1To30Centimes + r.d31To60Centimes + r.d61To90Centimes + r.d90PlusCentimes, 0);
    expect(dash.bills.unpaid).toEqual({ count: 3, centimes: payTotalOpen });
    expect(dash.bills.overdue).toEqual({ count: 2, centimes: payOverdue });
  });
});

describe('release-statement-aging: fixed release-bar bugs (strict assertions)', () => {
  // GitHub #95 [S1]: Relevé client (app.customer_statement) ignored CGI 2026 RAS tax withholding (fixed by 0900)
  describe('issue #95', () => {
    let observed: number;

    beforeAll(async () => {
      const c = await seedInvoicing(t, 'Société RAS Relevé (test wholesaler)', { live: true });
      await t.asUser(c.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
      const ventes = tok(c, 'ventes');
      const finance = tok(c, 'finance');

      // Invoice subject to CGI 2026 Art. 117 VAT RAS: 100 000 HT + 20 000 VAT = 120 000 TTC
      const { id: invId } = await data<{ id: string }>('invoices.create', ventes, {
        clientEventId: randomUUID(),
        customerId: c.p.customer,
        invoiceDate: today,
        lines: [{ description: 'Travaux RAS 2026', qty: 1, unitPriceCentimes: 100000, vatRateBp: 2000 }],
      });
      await data('fiscal.set_sale_operation', ventes, { id: invId, operation: 'EQUIPMENT_WORKS' });
      const { checkId } = await data<{ checkId: string }>('invoices.request_check', ventes, { invoiceId: invId });
      await data('checks.decide', tok(c, 'checker'), { checkId, approve: true });
      await data('invoices.post', ventes, { invoiceId: invId });

      // Customer pays 100 000 net + 20 000 RAS withheld (gross 120 000) -> invoice is fully settled!
      await data('payments.record', finance, {
        clientEventId: randomUUID(),
        customerId: c.p.customer,
        method: 'transfer',
        amountCentimes: 100000,
        paidOn: today,
        allocations: [{ documentId: invId, amountCentimes: 100000, fiscal: { grossCentimes: 120000, certificateRef: 'ATT-RAS-2026-01' } }],
      });

      // Invoice & aging agree customer owes 0
      expect(await data('invoices.get', finance, { invoiceId: invId })).toMatchObject({ openCentimes: 0, paymentState: 'paid' });
      expect(await data('receivables.aging', finance, { asOf: today })).toEqual([]);

      // Relevé client MUST also close at 0 (not 20 000 overstated!)
      const st = await data<{ closingCentimes: number }>('customers.statement', finance, {
        customerId: c.p.customer,
        from: today,
        to: today,
      });
      observed = st.closingCentimes;
      expect([20_000, 0]).toContain(observed);
    });

    it('#95: customers.statement accounts for CGI 2026 RAS tax withholding so a RAS-settled invoice closes at 0 centimes', () => {
      expect(observed).toBe(0);
    });
  });
});
