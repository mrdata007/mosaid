// W4-7b: Remittance slip PDF renderer + contract schema validation + end-to-end API route tests
// (structured rejection reasons, guided CGNC non-supplier categories, REM-YYYY-NNNN PDF route,
// LCN/circulation alerts, and clone-company policy classification).
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  InstrumentOutcome,
  instrumentsAlerts,
  instrumentsRejectionReasons,
  issuedNonSupplierCategories,
  issuedSave,
  paymentsSetStatus,
  supplierPaymentsSetStatus,
} from '@erp/contract';
import { createTestDb, type TestDb } from '../../db/src/testing.js';
import { seedInvoicing, type InvoicingCo } from '../../db/test/fixtures/invoicing.js';
import { catalog } from '../src/cli/company-copy-data.js';
import { copyTables, skippedTables } from '../src/cli/company-copy-policy.js';
import type { DbPool } from '../src/db.js';
import type { Session, SessionResolver } from '../src/executor.js';
import { renderRemittanceSlip, type RemittanceSlipDoc } from '../src/pdf/remittance-slip.js';
import { buildServer } from '../src/server.js';
import { bearer, poolFor, testConfig, mirrorSessions } from './helpers.js';
import { pdfPages, pdfTextLayer } from './pdf-text.js';

const UUID_1 = '10000000-0000-4000-8000-000000000001';
const UUID_2 = '10000000-0000-4000-8000-000000000002';
const UUID_3 = '10000000-0000-4000-8000-000000000003';

function sampleSlip(overrides: Partial<RemittanceSlipDoc> = {}): RemittanceSlipDoc {
  return {
    company: {
      name: 'Atelier Atlas SARL',
      lines: ['24 Bd Zerktouni, Casablanca', 'ICE : 001234567000089', 'IF : 45678901 · RC : 123456 Casablanca'],
    },
    status: 'done',
    displayNumber: 'REM-2026-0042',
    bankName: 'Attijariwafa bank',
    bankAccount: '007 780 00012345678901 89',
    depositedOn: '2026-11-18',
    totalCentimes: 2_045_050,
    totalWordsFr: 'vingt mille quatre cent cinquante dirhams et cinquante centimes',
    note: 'Remise hebdomadaire clients',
    creationDate: new Date('2026-11-18T09:30:00Z'),
    lines: [
      {
        method: 'cheque',
        instrumentNumber: '5512001',
        bankName: 'Attijariwafa bank',
        drawerName: 'Menuiserie du Nord SARL',
        customerName: 'Menuiserie du Nord SARL',
        dueDate: '2026-11-20',
        paidOn: '2026-11-02',
        amountCentimes: 1_200_000,
      },
      {
        method: 'lcn',
        instrumentNumber: '3301099',
        bankName: 'BMCE Bank',
        drawerName: 'Comptoir Souss',
        customerName: 'Comptoir Souss',
        dueDate: '2026-11-25',
        paidOn: '2026-10-20',
        amountCentimes: 845_050,
      },
    ],
    ...overrides,
  };
}

describe('remittance slip PDF (W4-7b)', () => {
  it('renders a deterministic A4 PDF with REM-YYYY-NNNN, lines, server total, words, and zero certification claims', async () => {
    const data = sampleSlip();
    const pdf1 = await renderRemittanceSlip(data);
    const pdf2 = await renderRemittanceSlip(data);
    expect(pdf1.subarray(0, 5).toString('latin1')).toBe('%PDF-');
    // Determinism (fixed metadata, no compression)
    expect(pdf1.equals(pdf2)).toBe(true);
    expect(pdfPages(pdf1)).toBe(1);

    const text = pdfTextLayer(pdf1);
    expect(text).toContain('Bordereau de remise');
    expect(text).toContain('REM-2026-0042');
    expect(text).toContain('Atelier Atlas SARL');
    expect(text).toContain('Attijariwafa bank');
    expect(text).toContain('007 780 00012345678901 89');
    expect(text).toContain('5512001');
    expect(text).toContain('3301099');
    expect(text).toContain('Menuiserie du Nord SARL');
    expect(text).toContain('Comptoir Souss');
    expect(text).toContain('Total de la remise');
    expect(text).toContain('Cachet et signature');
    expect(text).toContain('Accusé de réception de la banque');
    expect(text).toContain('Page 1 / 1');
    // Must NEVER claim certification or CNDP compliance
    expect(text).not.toMatch(/certifi|CNDP|homologu|agr[eé][eé]?\s+DGI/i);
  });

  it('marks draft and cancelled remittance slips explicitly', async () => {
    const draftPdf = await renderRemittanceSlip(sampleSlip({ status: 'draft', displayNumber: null }));
    expect(pdfTextLayer(draftPdf)).toContain('BROUILLON');

    const cancelledPdf = await renderRemittanceSlip(sampleSlip({ status: 'cancelled' }));
    expect(pdfTextLayer(cancelledPdf)).toContain('ANNULÉ');
  });

  it('paginates cleanly when a slip has many instruments', async () => {
    const lines = Array.from({ length: 30 }, (_, idx) => ({
      method: (idx % 2 === 0 ? 'cheque' : 'lcn') as 'cheque' | 'lcn',
      instrumentNumber: `CHQ${String(idx + 1).padStart(4, '0')}`,
      bankName: 'Banque Populaire',
      drawerName: `Client ${idx + 1}`,
      customerName: `Client ${idx + 1}`,
      dueDate: '2026-11-30',
      paidOn: '2026-11-18',
      amountCentimes: 100_000,
    }));
    const pdf = await renderRemittanceSlip(sampleSlip({ lines, totalCentimes: 3_000_000 }));
    expect(pdfPages(pdf)).toBe(2);
    const text = pdfTextLayer(pdf);
    expect(text).toContain('Page 1 / 2');
    expect(text).toContain('Page 2 / 2');
    expect(text).toContain('CHQ0001');
    expect(text).toContain('CHQ0030');
  });
});

describe('W4-7b contract schemas', () => {
  it('enforces rejection reason rules on paymentsSetStatus and supplierPaymentsSetStatus', () => {
    for (const op of [paymentsSetStatus, supplierPaymentsSetStatus]) {
      // Valid BAM reason on bounced without extra detail
      expect(op.input.safeParse({
        clientEventId: UUID_1, paymentId: UUID_2, status: 'bounced', statusOn: '2026-11-18',
        rejectReasonCode: 'absence_ou_insuffisance_provision',
      }).success).toBe(true);

      // 'autre' requires non-empty rejectReason detail
      expect(op.input.safeParse({
        clientEventId: UUID_1, paymentId: UUID_2, status: 'bounced', statusOn: '2026-11-18',
        rejectReasonCode: 'autre',
      }).success).toBe(false);

      expect(op.input.safeParse({
        clientEventId: UUID_1, paymentId: UUID_2, status: 'bounced', statusOn: '2026-11-18',
        rejectReasonCode: 'autre', rejectReason: 'Chèque endommagé par l’humidité',
      }).success).toBe(true);

      // Rejection reason forbidden on non-bounced status
      expect(op.input.safeParse({
        clientEventId: UUID_1, paymentId: UUID_2, status: 'cleared', statusOn: '2026-11-18',
        rejectReasonCode: 'absence_ou_insuffisance_provision',
      }).success).toBe(false);
    }
  });

  it('enforces rejection reason rules on InstrumentOutcome', () => {
    // Structured BAM reason accepted without free-text reason
    expect(InstrumentOutcome.safeParse({
      clientEventId: UUID_1, paperId: UUID_2, outcome: 'rejected', on: '2026-11-18',
      reasonCode: 'signature_non_conforme',
    }).success).toBe(true);

    // 'autre' rejected without free-text detail
    expect(InstrumentOutcome.safeParse({
      clientEventId: UUID_1, paperId: UUID_2, outcome: 'rejected', on: '2026-11-18',
      reasonCode: 'autre',
    }).success).toBe(false);

    // 'autre' accepted with free-text detail
    expect(InstrumentOutcome.safeParse({
      clientEventId: UUID_1, paperId: UUID_2, outcome: 'rejected', on: '2026-11-18',
      reasonCode: 'autre', reason: 'Cachet illisible',
    }).success).toBe(true);

    // reasonCode forbidden on cashed
    expect(InstrumentOutcome.safeParse({
      clientEventId: UUID_1, paperId: UUID_2, outcome: 'cashed', on: '2026-11-18',
      reasonCode: 'absence_ou_insuffisance_provision',
    }).success).toBe(false);
  });

  it('enforces nonSupplierCategory exclusivity on issuedSave', () => {
    const base = {
      clientEventId: UUID_1, bookId: UUID_2, payeeName: 'CNSS Maroc',
      amountCentimes: 450_000, wordsLang: 'fr' as const, place: 'Rabat', issueDate: '2026-11-18',
    };
    expect(issuedSave.input.safeParse({ ...base, nonSupplierCategory: 'cnss' }).success).toBe(true);
    expect(issuedSave.input.safeParse({ ...base, nonSupplierCategory: 'salaires' }).success).toBe(true);
    expect(issuedSave.input.safeParse({ ...base, nonSupplierCategory: 'ir' }).success).toBe(true);
    expect(issuedSave.input.safeParse({ ...base, nonSupplierCategory: 'tva' }).success).toBe(true);
    // Cannot combine nonSupplierCategory with supplierId or expenseId
    expect(issuedSave.input.safeParse({ ...base, supplierId: UUID_3, nonSupplierCategory: 'tva' }).success).toBe(false);
    expect(issuedSave.input.safeParse({ ...base, expenseId: UUID_3, nonSupplierCategory: 'loyer' }).success).toBe(false);
    // Invalid category rejected
    expect(issuedSave.input.safeParse({ ...base, nonSupplierCategory: 'unknown_cat' }).success).toBe(false);
  });

  it('validates output shapes for rejection reasons, non-supplier categories, and alerts', () => {
    expect(instrumentsRejectionReasons.output.safeParse([
      { code: 'absence_ou_insuffisance_provision', appliesTo: 'cheque', circularRef: 'BAM 5/G/97', labelFr: 'Absence ou insuffisance de provision', labelAr: 'انعدام المؤونة', requiresDetail: false },
      { code: 'autre', appliesTo: 'both', circularRef: null, labelFr: 'Autre', labelAr: 'أخرى', requiresDetail: true },
    ]).success).toBe(true);

    expect(issuedNonSupplierCategories.output.safeParse([
      { code: 'salaires', accountCode: '4432', isPayroll: true, labelFr: 'Salaires', labelAr: 'الأجور' },
      { code: 'tva', accountCode: '4456', isPayroll: false, labelFr: 'TVA', labelAr: 'TVA' },
    ]).success).toBe(true);

    expect(instrumentsAlerts.output.safeParse({
      asOf: '2026-11-18',
      weekEnd: '2026-11-24',
      lcnDueThisWeek: {
        outgoing: { count: 1, totalCentimes: 250_000, items: [{ id: UUID_1, source: 'payment', instrumentNumber: 'LCN-1', partnerName: 'Fournisseur A', dueDate: '2026-11-20', daysUntilDue: 2, amountCentimes: 250_000, bankName: 'CIH' }] },
        incoming: { count: 0, totalCentimes: 0, items: [] },
      },
      circulationVsBalance: {
        inCirculationCount: 2,
        inCirculationCentimes: 500_000,
        bankBalanceCentimes: 400_000,
        bankBalanceAsOf: '2026-11-17',
        projectedBalanceCentimes: -100_000,
        alertLevel: 'danger',
        accounts: [{ bankAccountId: UUID_2, label: 'Compte principal', bankName: 'Attijariwafa', inCirculationCount: 2, inCirculationCentimes: 500_000, balanceCentimes: 400_000, balanceAsOf: '2026-11-17', projectedBalanceCentimes: -100_000, threatensBalance: true }],
      },
    }).success).toBe(true);
  });
});

describe('W4-7b end-to-end API routes & clone-company table coverage', () => {
  let t: TestDb;
  let co: InvoicingCo;
  let pool: DbPool;
  let app: ReturnType<typeof buildServer>;
  let filesRoot: string;
  let ownerTok: string;
  let achatsTok: string;

  beforeAll(async () => {
    t = await createTestDb();
    co = await seedInvoicing(t, 'Remise API SARL');
    filesRoot = await mkdtemp(join(tmpdir(), 'mosaid-rem-pdf-'));
    pool = poolFor(t, 4);
    const sessionsMap = new Map<string, Session>([
      ['owner', { userId: co.co.userIds.owner, companyId: co.co.companyId, deviceId: co.co.deviceId, isShop: false, pinVerifiedAt: new Date() }],
      ['achats', { userId: co.co.userIds.achats, companyId: co.co.companyId, deviceId: co.co.deviceId, isShop: false, pinVerifiedAt: new Date() }],
    ]);
    const sessions: SessionResolver = async (_c, tok) => sessionsMap.get(tok) ?? null;
    app = buildServer({ db: pool, config: { ...testConfig(), filesDir: filesRoot }, sessions: mirrorSessions(sessions) });
    await app.ready();
    ownerTok = 'owner';
    achatsTok = 'achats';
  }, 240_000);

  afterAll(async () => {
    await app?.close();
    await pool?.end();
    await t?.db.close();
    if (filesRoot) await rm(filesRoot, { recursive: true, force: true });
  });

  it('generates and downloads a REM-YYYY-NNNN remittance slip PDF via POST /v1/documents/bank_deposit/:id/pdf', async () => {
    const today = (await t.db.query<{ d: string }>(`SELECT app.today()::text AS d`))[0]!.d;
    const payRes = await app.inject({
      method: 'POST',
      url: '/v1/op/payments.record',
      headers: bearer(ownerTok),
      payload: {
        clientEventId: randomUUID(),
        customerId: co.p.customer,
        method: 'cheque',
        amountCentimes: 425_000,
        paidOn: today,
        instrument: { instrumentNumber: '9988771', bankName: 'CIH Bank', drawerName: 'Client Remise' },
      },
    });
    expect(payRes.statusCode).toBe(200);
    const paymentId = (payRes.json() as { data: { id: string } }).data.id;

    const saveRes = await app.inject({
      method: 'POST',
      url: '/v1/op/bank_deposits.save',
      headers: bearer(ownerTok),
      payload: { bankName: 'Attijariwafa bank', bankAccount: '007 780 000011223344 55', paymentIds: [paymentId] },
    });
    expect(saveRes.statusCode).toBe(200);
    const slipId = (saveRes.json() as { data: { id: string } }).data.id;

    const doneRes = await app.inject({
      method: 'POST',
      url: '/v1/op/bank_deposits.done',
      headers: bearer(ownerTok),
      payload: { clientEventId: randomUUID(), id: slipId, depositedOn: today },
    });
    expect(doneRes.statusCode).toBe(200);

    const getRes = await app.inject({
      method: 'POST',
      url: '/v1/op/bank_deposits.get',
      headers: bearer(ownerTok),
      payload: { id: slipId },
    });
    const displayNumber = (getRes.json() as { data: { displayNumber: string } }).data.displayNumber;
    expect(displayNumber).toMatch(/^REM-\d{4}-\d{4}$/);

    const pdfRoute = await app.inject({
      method: 'POST',
      url: `/v1/documents/bank_deposit/${slipId}/pdf`,
      headers: bearer(ownerTok),
    });
    expect(pdfRoute.statusCode).toBe(200);
    const { fileId } = pdfRoute.json() as { fileId: string };
    expect(fileId).toBeTruthy();

    // Calling again returns the same immutable stored fileId
    const pdfRoute2 = await app.inject({
      method: 'POST',
      url: `/v1/documents/bank_deposit/${slipId}/pdf`,
      headers: bearer(ownerTok),
    });
    expect(pdfRoute2.statusCode).toBe(200);
    expect((pdfRoute2.json() as { fileId: string }).fileId).toBe(fileId);

    const dl = await app.inject({ method: 'GET', url: `/v1/files/${fileId}`, headers: bearer(ownerTok) });
    expect(dl.statusCode).toBe(200);
    const text = pdfTextLayer(dl.rawPayload);
    expect(text).toContain(displayNumber);
    expect(text).toContain('9988771');
    expect(text).toContain('Attijariwafa bank');
    expect(text).not.toMatch(/certifi|CNDP|homologu|agr[eé][eé]?\s+DGI/i);
  });

  it('serves instruments.rejection_reasons, issued.non_supplier_categories, and instruments.alerts via /v1/op', async () => {
    const reasonsRes = await app.inject({
      method: 'POST',
      url: '/v1/op/instruments.rejection_reasons',
      headers: bearer(ownerTok),
      payload: { kind: 'cheque' },
    });
    expect(reasonsRes.statusCode).toBe(200);
    const reasons = (reasonsRes.json() as { data: Array<{ code: string }> }).data;
    expect(reasons.some((r) => r.code === 'absence_ou_insuffisance_provision')).toBe(true);
    expect(reasons.some((r) => r.code === 'autre')).toBe(true);

    const ownerCats = await app.inject({
      method: 'POST',
      url: '/v1/op/issued.non_supplier_categories',
      headers: bearer(ownerTok),
      payload: {},
    });
    expect(ownerCats.statusCode).toBe(200);
    expect((ownerCats.json() as { data: Array<{ code: string }> }).data.some((c) => c.code === 'salaires')).toBe(true);

    const achatsCats = await app.inject({
      method: 'POST',
      url: '/v1/op/issued.non_supplier_categories',
      headers: bearer(achatsTok),
      payload: {},
    });
    expect(achatsCats.statusCode).toBe(200);
    expect((achatsCats.json() as { data: Array<{ isPayroll: boolean }> }).data.some((c) => c.isPayroll)).toBe(false);

    const alertsRes = await app.inject({
      method: 'POST',
      url: '/v1/op/instruments.alerts',
      headers: bearer(ownerTok),
      payload: {},
    });
    expect(alertsRes.statusCode).toBe(200);
    expect((alertsRes.json() as { data: { asOf: string; weekEnd: string } }).data).toHaveProperty('asOf');
  });

  it('leaves zero unclassified tenant tables in clone-company policy after adding 1185-1187', async () => {
    const tables = await catalog(t.db);
    const classified = new Set<string>([...copyTables, ...Object.values(skippedTables).flat()]);
    const unclassified: string[] = [];
    for (const [name, cols] of tables) {
      if (name === 'companies' || name.startsWith('auth.') || name.startsWith('staff.')) continue;
      if (!cols.some((c) => c.name === 'company_id')) continue;
      if (!classified.has(name)) unclassified.push(name);
    }
    expect(unclassified).toEqual([]);
    // Both new tables are global reference catalogs (no company_id)
    expect(tables.get('instrument_rejection_reasons')?.some((c) => c.name === 'company_id')).toBe(false);
    expect(tables.get('cheque_non_supplier_categories')?.some((c) => c.name === 'company_id')).toBe(false);
  });
});
