// Release-bar API flow tests: VAT REPORT
// Covers workflow catalogue gaps for:
//   - Debit basis (lines) vs cash/settled basis (settled) with cheque clearing timing & partial payments
//   - Multi-rate VAT (20%, 14%, 10%, 7%, 0% exempt/out-of-scope), customer credit notes, supplier bills, expenses, and opening invoice/bill exclusion
// Synthetic Moroccan test values only.
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../../db/src/seed.js';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import { giveFixtureSupplierTaxId } from '../../db/test/fixtures/ledger-expense.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';

let t: TestDb;
let L: InvoicingCo;
let pool: DbPool;
let app: ReturnType<typeof buildServer>;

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

beforeAll(async () => {
  t = await createTestDb();
  L = await seedInvoicing(t, 'Société TVA Multi-Taux (test wholesaler)', { live: true });
  await t.asUser(L.as('owner'), (q) => q('SELECT app.set_company_prices_include_vat(false)'));
  // Ensure 20%, 14%, 10%, 7%, 0% rates exist for the historical 2025 test period
  await t.asAdmin(async (q) => {
    for (const [bp, label] of [
      [2000, '20 %'],
      [1400, '14 %'],
      [1000, '10 %'],
      [700, '7 %'],
      [0, '0 %'],
    ] as const) {
      await q(
        `INSERT INTO vat_rates (company_id, rate_bp, label, active) VALUES ($1, $2, $3, true)
         ON CONFLICT (company_id, rate_bp) DO UPDATE SET active = true`,
        [L.co.companyId, bp, label],
      );
    }
  });
  pool = poolFor(t, 4);
  app = buildServer({ db: pool, config: testConfig(), sessions: mirrorSessions(sessions) });
  await app.ready();
}, 300_000);

afterAll(async () => {
  await app?.close();
  await pool?.end();
  await t?.db.close();
});

describe('release-vat: debit & cash basis, multi-rate 20/14/10/7/0%, credit notes, supplier VAT, openings excluded', () => {
  it('computes exact multi-rate debit VAT, credit notes, supplier VAT, expenses, excludes openings, and tracks cash-basis VAT by clearing date', async () => {
    const ventes = tok(L, 'ventes');
    const achats = tok(L, 'achats');
    const finance = tok(L, 'finance');
    const admin = tok(L, 'admin');

    // 1. Opening customer invoice & opening supplier bill in May 2025 -> MUST be excluded from VAT report
    await data('customer_open_items.add', ventes, {
      clientEventId: randomUUID(),
      customerId: L.p.customer,
      reference: 'OUV-CLI-01',
      amountCentimes: 500000,
      date: '2025-05-01',
    });
    await data('supplier_open_items.add', achats, {
      clientEventId: randomUUID(),
      supplierId: L.p.supplier,
      reference: 'OUV-FOU-01',
      amountCentimes: 300000,
      date: '2025-05-01',
    });

    // 2. Multi-rate customer invoice dated 2025-05-05:
    //    - 20%: 100 000 HT -> 20 000 VAT
    //    - 14%: 100 000 HT -> 14 000 VAT
    //    - 10%: 100 000 HT -> 10 000 VAT
    //    -  7%: 100 000 HT ->  7 000 VAT
    //    -  0%:  50 000 HT ->      0 VAT (art. 91)
    //    Total HT = 450 000, Total VAT = 51 000, Total TTC = 501 000
    const { id: invId } = await data<{ id: string }>('invoices.create', ventes, {
      clientEventId: randomUUID(),
      customerId: L.p.customer,
      invoiceDate: '2025-05-05',
      lines: [
        { description: 'Prestation 20%', qty: 1, unitPriceCentimes: 100000, vatRateBp: 2000 },
        { description: 'Transport 14%', qty: 1, unitPriceCentimes: 100000, vatRateBp: 1400 },
        { description: 'Service 10%', qty: 1, unitPriceCentimes: 100000, vatRateBp: 1000 },
        { description: 'Produit 7%', qty: 1, unitPriceCentimes: 100000, vatRateBp: 700 },
        { description: 'Export 0%', qty: 1, unitPriceCentimes: 50000, vatRateBp: 0 },
      ],
    });
    const invDraft = await data<{ lines: { lineId: string; vatRateBp: number }[] }>('invoices.get', ventes, { invoiceId: invId });
    const zeroLine = invDraft.lines.find((l) => l.vatRateBp === 0)!;
    const line20 = invDraft.lines.find((l) => l.vatRateBp === 2000)!;
    await data('invoices.update', ventes, {
      invoiceId: invId,
      vatExemptions: [{ lineId: zeroLine.lineId, article: '91', reference: 'EXP-2025-01' }],
    });
    const { checkId } = await data<{ checkId: string }>('invoices.request_check', ventes, { invoiceId: invId });
    await data('checks.decide', tok(L, 'checker'), { checkId, approve: true });
    await data('invoices.post', ventes, { invoiceId: invId });

    // 3. Customer credit note on 50% of the 20% line (0.5 qty -> -50 000 HT / -10 000 VAT) dated 2025-05-12
    const { id: cnId } = await data<{ id: string }>('credit_notes.create', ventes, {
      clientEventId: randomUUID(),
      invoiceId: invId,
      date: '2025-05-12',
      lines: [{ invoiceLineId: line20.lineId, qty: 0.5 }],
    });
    await data('credit_notes.post', ventes, { clientEventId: randomUUID(), creditNoteId: cnId });

    // 4. Confirmed supplier bill dated 2025-05-10: 60 000 TTC (50 000 HT, 10 000 VAT @ 20%)
    const fileId = randomUUID();
    await t.asAdmin((q) =>
      q(
        `INSERT INTO files (id, company_id, kind, mime, bytes, sha256, created_by) VALUES ($1, $2, 'document', 'application/pdf', 64, $3, $4)`,
        [fileId, L.co.companyId, randomUUID().replace(/-/g, '').padEnd(64, '0'), L.co.userIds.achats],
      ),
    );
    const { id: billId } = await data<{ id: string }>('bills.propose', achats, {
      clientEventId: randomUUID(),
      fileId,
      kind: 'invoice',
      header: { supplierId: L.p.supplier, supplierRef: 'TVA-SUP-01', invoiceDate: '2025-05-10', dueDate: null, totalCentimes: 60000, vatCentimes: 10000, correctsId: null },
      lines: [{ description: 'Matière', lineTotalCentimes: 60000, vatCentimes: 10000, vatRateBp: 2000 }],
    });
    await data('bills.confirm', achats, { clientEventId: randomUUID(), billId });

    // 5. Confirmed expense dated 2025-05-15: 11 000 TTC (10 000 HT, 1 000 VAT @ 10%), bought from a supplier with an ICE
    //    and an IF. The same one without a supplier: its VAT is not recoverable, so it is on no line (1599).
    await giveFixtureSupplierTaxId(t, L.p.supplier);
    for (const supplierId of [L.p.supplier, null]) {
      const expId = (
        await t.asUser(L.as('driver'), (q) =>
          q<{ id: string }>(`SELECT app.propose_expense($1, 'test/t.jpg', NULL, '{"total_centimes": 11000, "vat_centimes": 1000}'::jsonb)::text AS id`, [
            randomUUID(),
          ]),
        )
      )[0]!.id;
      await data('expenses.confirm', admin, {
        clientEventId: randomUUID(),
        expenseId: expId,
        fields: { totalCentimes: 11000, vatCentimes: 1000, vatRateBp: 1000, expenseDate: '2025-05-15', paidFrom: 'bank', supplierId },
      });
    }

    // 6. Payments for cash-basis test:
    //    - Supplier bill paid by transfer on 2025-05-20 (60 000 -> deductible cash VAT 10 000 in May)
    //    - Customer invoice paid by cheque received 2025-05-25 for 220 500 (50% of net 441 000 TTC -> 20 500 VAT), cleared on 2025-06-03!
    await data('supplier_payments.record', finance, {
      clientEventId: randomUUID(),
      supplierId: L.p.supplier,
      method: 'transfer',
      amountCentimes: 60000,
      paidOn: '2025-05-20',
      allocations: [{ documentId: billId, amountCentimes: 60000 }],
    });
    const { id: chqId } = await data<{ id: string }>('payments.record', finance, {
      clientEventId: randomUUID(),
      customerId: L.p.customer,
      method: 'cheque',
      amountCentimes: 220500,
      paidOn: '2025-05-25',
      instrument: { instrumentNumber: 'CHQ-VAT-05', bankName: 'Banque Test' },
      allocations: [{ documentId: invId, amountCentimes: 220500 }],
    });
    await data('payments.set_status', finance, {
      clientEventId: randomUUID(),
      paymentId: chqId,
      status: 'cleared',
      statusOn: '2025-06-03',
    });

    // Verify May 2025 VAT report (ventes refused 403; finance reads)
    expect(await op('vat.summary', ventes, { year: 2025, month: 5 })).toMatchObject({ status: 403, body: { code: 'forbidden_role' } });
    type VatSummary = {
      lines: { side: string; source: string; vatRateBp: number | null; baseHtCentimes: number; vatCentimes: number }[];
      settled: { side: string; vatCentimes: number }[];
    };
    const may = await data<VatSummary>('vat.summary', finance, { year: 2025, month: 5 });

    // Debit basis (May): every rate 20/14/10/7/0 present + negative credit note + supplier bill + expense; NO openings
    expect(may.lines).toEqual(
      expect.arrayContaining([
        { side: 'collected', source: 'invoice', vatRateBp: 2000, baseHtCentimes: 100000, vatCentimes: 20000 },
        { side: 'collected', source: 'invoice', vatRateBp: 1400, baseHtCentimes: 100000, vatCentimes: 14000 },
        { side: 'collected', source: 'invoice', vatRateBp: 1000, baseHtCentimes: 100000, vatCentimes: 10000 },
        { side: 'collected', source: 'invoice', vatRateBp: 700, baseHtCentimes: 100000, vatCentimes: 7000 },
        { side: 'collected', source: 'invoice', vatRateBp: 0, baseHtCentimes: 50000, vatCentimes: 0 },
        { side: 'collected', source: 'credit_note', vatRateBp: 2000, baseHtCentimes: -50000, vatCentimes: -10000 },
        { side: 'deductible', source: 'supplier_invoice', vatRateBp: 2000, baseHtCentimes: 50000, vatCentimes: 10000 },
        { side: 'deductible', source: 'expense', vatRateBp: 1000, baseHtCentimes: 10000, vatCentimes: 1000 },
      ]),
    );
    const debitCollected = may.lines.filter((l) => l.side === 'collected').reduce((s, l) => s + l.vatCentimes, 0);
    const debitDeductible = may.lines.filter((l) => l.side === 'deductible').reduce((s, l) => s + l.vatCentimes, 0);
    expect(debitCollected).toBe(41000); // 51 000 - 10 000 credit note
    expect(debitDeductible).toBe(11000); // 10 000 supplier + 1 000 expense

    // Cash basis (May): cheque NOT cleared until June -> collected = 0 (absent), deductible = 10 000 (transfer) + 1 000 (expense) = 11 000
    expect(may.settled.find((s) => s.side === 'collected')?.vatCentimes ?? 0).toBe(0);
    expect(may.settled.find((s) => s.side === 'deductible')?.vatCentimes).toBe(11000);

    // Cash basis (June): cheque cleared 2025-06-03 -> 220 500 is 50% of net invoice (441 000 TTC / 41 000 VAT after -10 000 credit note) -> 20 500 centimes
    const june = await data<VatSummary>('vat.summary', finance, { year: 2025, month: 6 });
    expect(june.lines).toEqual([]);
    expect(june.settled.find((s) => s.side === 'collected')?.vatCentimes).toBe(20500);
  });
});
