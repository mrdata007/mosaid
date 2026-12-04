// Release-bar API flow tests: CHEQUES & LCN PORTFOLIO
// Covers workflow catalogue gaps for:
//   - Customer cheque & LCN in -> deposit slip -> bank clearing (cleared) & bounced (impayé) cheque reopening invoice & aging
//   - Supplier cheque & LCN out -> instruments.list (direction: 'out', 403 ventes) -> clear -> bounce reopening bill & payables aging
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

async function postCustomerInvoice(htCentimes: number, date: string): Promise<string> {
  const ventes = tok(L, 'ventes');
  const { id } = await data<{ id: string }>('invoices.create', ventes, {
    clientEventId: randomUUID(),
    customerId: L.p.customer,
    invoiceDate: date,
    lines: [{ description: 'Fourniture lot', qty: 1, unitPriceCentimes: htCentimes, vatRateBp: 2000 }],
  });
  const { checkId } = await data<{ checkId: string }>('invoices.request_check', ventes, { invoiceId: id });
  await data('checks.decide', tok(L, 'checker'), { checkId, approve: true });
  await data('invoices.post', ventes, { invoiceId: id });
  return id;
}

async function confirmSupplierBill(ref: string, ttcCentimes: number, vatCentimes: number, date: string): Promise<string> {
  const achats = tok(L, 'achats');
  const fileId = randomUUID();
  await t.asAdmin((q) =>
    q(
      `INSERT INTO files (id, company_id, kind, mime, bytes, sha256, created_by) VALUES ($1, $2, 'document', 'application/pdf', 64, $3, $4)`,
      [fileId, L.co.companyId, randomUUID().replace(/-/g, '').padEnd(64, '0'), L.co.userIds.achats],
    ),
  );
  const { id } = await data<{ id: string }>('bills.propose', achats, {
    clientEventId: randomUUID(),
    fileId,
    kind: 'invoice',
    header: { supplierId: L.p.supplier, supplierRef: ref, invoiceDate: date, dueDate: null, totalCentimes: ttcCentimes, vatCentimes, correctsId: null },
    lines: [{ description: 'Approvisionnement', lineTotalCentimes: ttcCentimes, vatCentimes, vatRateBp: 2000 }],
  });
  await data('bills.confirm', achats, { clientEventId: randomUUID(), billId: id });
  return id;
}

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Grossiste Portefeuille (test wholesaler)', { live: true });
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

describe('release-cheques-lcn: customer & supplier instrument lifecycles', () => {
  it('customer cheque & LCN: receive -> deposit slip (REM-) -> clear (settles & feeds VAT cash basis) and bounce (impayé reopens invoice & aging)', async () => {
    const finance = tok(L, 'finance');
    // Two customer invoices: inv1 (120 000 TTC) paid by cheque CHQ-CLEAR; inv2 (60 000 TTC) paid by cheque CHQ-BOUNCE
    const inv1 = await postCustomerInvoice(100000, '2026-02-01');
    const inv2 = await postCustomerInvoice(50000, '2026-02-02');

    const { id: chqClear } = await data<{ id: string }>('payments.record', finance, {
      clientEventId: randomUUID(),
      customerId: L.p.customer,
      method: 'cheque',
      amountCentimes: 120000,
      paidOn: '2026-02-05',
      instrument: { instrumentNumber: 'CHQ-CLEAR-01', bankName: 'Banque Atlas', drawerName: 'Client 1' },
      allocations: [{ documentId: inv1, amountCentimes: 120000 }],
    });
    const { id: chqBounce } = await data<{ id: string }>('payments.record', finance, {
      clientEventId: randomUUID(),
      customerId: L.p.customer,
      method: 'lcn',
      amountCentimes: 60000,
      paidOn: '2026-02-05',
      instrument: { instrumentNumber: 'LCN-IMP-02', bankName: 'Banque Atlas', drawerName: 'Client 1', dueDate: '2026-02-20' },
      allocations: [{ documentId: inv2, amountCentimes: 60000 }],
    });

    // While recorded (not cleared), aging shows pendingInstrumentsCentimes = 180 000
    const agingBefore = await data<{ partnerId: string; totalOpenCentimes: number; pendingInstrumentsCentimes: number }[]>('receivables.aging', finance, {
      asOf: '2026-02-25',
    });
    expect(agingBefore.find((r) => r.partnerId === L.p.customer)).toMatchObject({
      totalOpenCentimes: 0,
      pendingInstrumentsCentimes: 180000,
    });

    // Group both onto a deposit slip & mark done with fresh PIN
    const { id: slipId } = await data<{ id: string }>('bank_deposits.save', finance, {
      paymentIds: [chqClear, chqBounce],
      bankName: 'Banque Remise Atlas',
    });
    await data('bank_deposits.done', finance, { clientEventId: randomUUID(), id: slipId, depositedOn: '2026-02-10' });
    expect(await data('bank_deposits.get', finance, { id: slipId })).toMatchObject({ status: 'done', displayNumber: 'REM-2026-0001' });

    // Clear chqClear on 2026-02-12 -> inv1 paid; VAT settled summary for Feb 2026 now includes 20 000 centimes collected VAT
    expect(await op('payments.set_status', tok(L, 'finance', false), {
      clientEventId: randomUUID(),
      paymentId: chqClear,
      status: 'cleared',
      statusOn: '2026-02-12',
    })).toMatchObject({ status: 401, body: { code: 'pin_required' } });
    await data('payments.set_status', finance, {
      clientEventId: randomUUID(),
      paymentId: chqClear,
      status: 'cleared',
      statusOn: '2026-02-12',
    });
    expect(await data('payments.get', finance, { paymentId: chqClear })).toMatchObject({ status: 'cleared' });
    expect(await data('invoices.get', finance, { invoiceId: inv1 })).toMatchObject({ openCentimes: 0, paymentState: 'paid' });
    const vatFeb = await data<{ settled: { side: string; vatCentimes: number }[] }>('vat.summary', finance, { year: 2026, month: 2 });
    expect(vatFeb.settled).toContainEqual({ side: 'collected', vatCentimes: 20000 });

    // Bounce chqBounce (impayé) on 2026-02-21 -> releases allocation, reopens inv2 (60 000 open), reflects in aging & exposure
    await data('payments.set_status', finance, {
      clientEventId: randomUUID(),
      paymentId: chqBounce,
      status: 'bounced',
      statusOn: '2026-02-21',
    });
    expect(await data('payments.get', finance, { paymentId: chqBounce })).toMatchObject({ status: 'bounced', allocatedCentimes: 0 });
    expect(await data('invoices.get', finance, { invoiceId: inv2 })).toMatchObject({ openCentimes: 60000, paymentState: 'not_paid' });
    const agingAfter = await data<{ partnerId: string; totalOpenCentimes: number; pendingInstrumentsCentimes: number }[]>('receivables.aging', finance, {
      asOf: '2026-02-25',
    });
    expect(agingAfter.find((r) => r.partnerId === L.p.customer)).toMatchObject({
      totalOpenCentimes: 60000,
      pendingInstrumentsCentimes: 0,
    });
    const exp = await data<{ bouncedCount: number; bouncedCentimes: number }>('customers.exposure', tok(L, 'ventes'), { customerId: L.p.customer });
    expect(exp).toMatchObject({ bouncedCount: 1, bouncedCentimes: 60000 });
  });

  it('supplier cheque & LCN out: issue -> list (403 ventes) -> clear -> bounce reopens supplier bill & payables aging', async () => {
    const finance = tok(L, 'finance');
    const achats = tok(L, 'achats');
    const bill1 = await confirmSupplierBill('FOU-CHQ-1', 120000, 20000, '2026-03-01');
    const bill2 = await confirmSupplierBill('FOU-LCN-2', 84000, 14000, '2026-03-02');

    // Issue supplier cheque for bill1 & supplier LCN for bill2
    const { id: outChq } = await data<{ id: string }>('supplier_payments.record', finance, {
      clientEventId: randomUUID(),
      supplierId: L.p.supplier,
      method: 'cheque',
      amountCentimes: 120000,
      paidOn: '2026-03-03',
      instrument: { instrumentNumber: 'CHQ-OUT-10', bankName: 'Banque Atlas' },
      allocations: [{ documentId: bill1, amountCentimes: 120000 }],
    });
    const { id: outLcn } = await data<{ id: string }>('supplier_payments.record', achats, {
      clientEventId: randomUUID(),
      supplierId: L.p.supplier,
      method: 'lcn',
      amountCentimes: 84000,
      paidOn: '2026-03-03',
      instrument: { instrumentNumber: 'LCN-OUT-20', bankName: 'Banque Atlas', dueDate: '2026-04-30' },
      allocations: [{ documentId: bill2, amountCentimes: 84000 }],
    });

    // Ventes refused on outgoing portfolio (403); achats & finance see both outgoing instruments
    expect(await op('instruments.list', tok(L, 'ventes'), { direction: 'out' })).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    const outList = await data<{ paymentId: string; method: string; status: string }[]>('instruments.list', achats, { direction: 'out' });
    expect(outList.map((r) => [r.paymentId, r.method, r.status]).sort()).toEqual(
      [
        [outChq, 'cheque', 'recorded'],
        [outLcn, 'lcn', 'recorded'],
      ].sort(),
    );

    // Clear supplier cheque -> bill1 remains paid & settled
    await data('supplier_payments.set_status', finance, {
      clientEventId: randomUUID(),
      paymentId: outChq,
      status: 'cleared',
      statusOn: '2026-03-05',
    });
    expect(await data('supplier_payments.get', finance, { paymentId: outChq })).toMatchObject({ status: 'cleared' });
    expect(await data('bills.get', finance, { billId: bill1 })).toMatchObject({ openCentimes: 0, paymentState: 'paid' });

    // Bounce supplier LCN -> releases allocation, reopens bill2 (84 000 open) & payables.aging
    await data('supplier_payments.set_status', finance, {
      clientEventId: randomUUID(),
      paymentId: outLcn,
      status: 'bounced',
      statusOn: '2026-03-10',
    });
    expect(await data('bills.get', finance, { billId: bill2 })).toMatchObject({ openCentimes: 84000, paymentState: 'not_paid' });
    const payAging = await data<{ partnerId: string; totalOpenCentimes: number }[]>('payables.aging', finance, { asOf: today });
    expect(payAging.find((r) => r.partnerId === L.p.supplier)).toMatchObject({ totalOpenCentimes: 84000 });
  });
});
