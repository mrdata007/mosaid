// MP3 contract: shapes of the contracts / décomptes ops (no database).
import { describe, expect, it } from 'vitest';
import {
  ALL_OPS,
  CONTRACTS_OPS,
  ContractsQuery,
  contractsGet,
  decomptesCreateInvoice,
  decomptesGet,
  decomptesRecordApproved,
  decomptesSave,
  holdbacksList,
  paymentClocksSave,
  publicPaymentsList,
  serviceOrdersSave,
} from '../src/index.js';

const id = '11111111-1111-4111-8111-111111111111';
const id2 = '22222222-2222-4222-8222-222222222222';

const totals = { worksHt: 8_000_000, revisionHt: 0, ht: 8_000_000, vat: 1_600_000, ttc: 9_600_000, retenue: 960_000, penalty: 0, advance: 0, withholding: 0, other: 0, net: 8_640_000 };
const side = { cumulative: totals, period: totals };

describe('contracts ops', () => {
  it('are all registered once, with unique names', () => {
    const names = CONTRACTS_OPS.map((o) => o.name);
    expect(new Set(names).size).toBe(names.length);
    expect(names).toHaveLength(38);
    for (const o of CONTRACTS_OPS) expect(ALL_OPS).toContain(o);
    expect(new Set(ALL_OPS.map((o) => o.name)).size).toBe(ALL_OPS.length);
  });

  it('money-touching contract ops need the PIN (incl. contracts.holdback_release, ledger Task 14)', () => {
    // PIN reduction 2026-12-04: recording the buyer's figures and making the DRAFT invoice ask no PIN
    expect(CONTRACTS_OPS.filter((o) => o.stepUp).map((o) => o.name).sort()).toEqual([
      'amendments.approve',
      'contracts.holdback_release',
    ]);
    expect(CONTRACTS_OPS.some((o) => o.pinGate)).toBe(false);
    expect(CONTRACTS_OPS.some((o) => o.shop)).toBe(false);
  });

  it('create_invoice: clientEventId required, invoiceDate defaults to null, extra keys refused', () => {
    expect(decomptesCreateInvoice.input.parse({ clientEventId: id, decompteId: id2 })).toEqual({ clientEventId: id, decompteId: id2, invoiceDate: null });
    expect(decomptesCreateInvoice.input.safeParse({ decompteId: id2 }).success).toBe(false);
    expect(decomptesCreateInvoice.input.safeParse({ clientEventId: id, decompteId: id2, invoiceDate: '2026-3-1' }).success).toBe(false);
    expect(decomptesCreateInvoice.input.safeParse({ clientEventId: id, decompteId: id2, x: 1 }).success).toBe(false);
    expect(decomptesCreateInvoice.output.parse({ invoiceId: id })).toEqual({ invoiceId: id });
  });

  it('contracts.list: defaults fill in, anything outside the enums is refused', () => {
    expect(ContractsQuery.parse({})).toMatchObject({ filters: [], groupBy: null, sort: { field: 'created', dir: 'desc' }, limit: 80 });
    expect(ContractsQuery.safeParse({ filters: ['en_cours', 'late'] }).success).toBe(true);
    expect(ContractsQuery.safeParse({ filters: ['drop'] }).success).toBe(false);
  });

  it('contracts.get: null, or the full header', () => {
    expect(contractsGet.output.parse(null)).toBeNull();
    const row = {
      id, number: 'M-001', object: 'Route', nature: 'travaux', clientKind: 'public', direction: 'sale', customerId: id, customerName: 'Commune', tenderId: null, lotIds: [], projectId: id, driveFolderId: null,
      status: 'en_cours', resiliationNote: null, approvalNotifiedOn: '2026-01-05', executionDays: 90,
      terms: { termSet: null, cautionDefinitiveBp: 300, cautionDefinitiveDays: 20, retenueBp: 1000, retenueCapBp: 700, retenueBasis: 'ttc', retenueReplacedByCaution: false, penaltyPerDayMillionths: 1000, penaltyCapBp: 800, paymentDays: 60, guaranteeMonths: 12, revisable: null, revisionFormula: null, advanceTerms: null, revisionVatRateBp: null, paymentDecree: true },
      termsRev: 1, termsCheckState: 'approved', termsCheckRedo: false,
      amounts: { initialHtCentimes: 29_000_000, initialVatCentimes: 5_800_000, initialTtcCentimes: 34_800_000, currentTtcCentimes: 34_800_000, invoicedTtcCentimes: 0 },
      deadline: { startOn: '2026-01-15', plannedEndOn: '2026-05-09', stoppedDays: 10, extensionDays: 15, daysLate: 0 },
      decompteCount: 0, invoiceCount: 0, guaranteeCount: 1, documentCount: 0, rev: 1, canManage: true, canPost: false, createdAt: '2026-01-05T00:00:00Z',
    };
    expect(contractsGet.output.safeParse(row).success).toBe(true);
    expect(contractsGet.output.safeParse({ ...row, extra: 1 }).success).toBe(false);
    expect(contractsGet.output.safeParse({ ...row, terms: { ...row.terms, retenueBp: undefined } }).success).toBe(false);
  });

  it('decomptes.get carries the whole comparison; the buyer side may be null', () => {
    const d = {
      id, contractId: id, contractNumber: 'M-001', clientKind: 'public', number: 1, kind: 'provisoire', status: 'propose', attachementId: null, periodTo: '2026-02-28',
      penaltyDaysOurs: 0, buyerApprovedOn: null, buyerNetCumCentimes: null, buyerDocumentId: null, invoiceId: null, rev: 2, checkState: 'none', checkRedo: false,
      lines: [{ priceLineId: id, priceNo: '1', designation: 'Terrassement', unit: 'm3', unitPriceCentimes: 5000, vatRateBp: 2000, qtyCumOurs: 400, qtyCumBuyer: null, htOurs: 2_000_000, htBuyer: null, gap: false }],
      adjustments: [{ id: null, code: 'retenue_garantie', label: 'Retenue de garantie', sign: -1, basis: 'rule', amountCumOurs: 960_000, amountCumBuyer: null, gap: false }],
      ours: side, buyer: null, retenueCapReached: false, penaltyCapReached: false, buyerNetMatches: null, termsComplete: true, canEdit: false, canManage: true, canPost: false,
    };
    expect(decomptesGet.output.safeParse(d).success).toBe(true);
    expect(decomptesGet.output.safeParse({ ...d, buyer: side, buyerNetMatches: true }).success).toBe(true);
    expect(decomptesGet.output.safeParse({ ...d, lines: [{ ...d.lines[0], gap: undefined }] }).success).toBe(false);
    expect(decomptesGet.output.safeParse({ ...d, ours: { cumulative: totals } }).success).toBe(false);
  });

  it('decomptes.save: quantities are non-negative numbers, adjustments have a known code and a sign', () => {
    expect(decomptesSave.input.safeParse({ decompteId: id, lines: [{ priceLineId: id2, qtyCumOurs: 12.5 }] }).success).toBe(true);
    expect(decomptesSave.input.safeParse({ decompteId: id, lines: [{ priceLineId: id2, qtyCumOurs: -1 }] }).success).toBe(false);
    expect(decomptesSave.input.safeParse({ decompteId: id, adjustments: [{ code: 'revision_prix', label: 'Révision', sign: 1, amountCumOursCentimes: 5000 }] }).success).toBe(true);
    expect(decomptesSave.input.safeParse({ decompteId: id, adjustments: [{ code: 'x', label: 'a', sign: 1, amountCumOursCentimes: 1 }] }).success).toBe(false);
    expect(decomptesSave.input.safeParse({ decompteId: id, adjustments: [{ code: 'autre', label: 'a', sign: 0, amountCumOursCentimes: 1 }] }).success).toBe(false);
    expect(decomptesRecordApproved.input.safeParse({ decompteId: id, approvedOn: '2026-03-01', buyerNetCumCentimes: 8_640_000 }).success).toBe(true);
  });

  it('money is integer centimes (a float is refused)', () => {
    expect(decomptesRecordApproved.input.safeParse({ decompteId: id, approvedOn: '2026-03-01', buyerNetCumCentimes: 10.5 }).success).toBe(false);
  });

  it('public_payments.list rows and defaults', () => {
    expect(publicPaymentsList.input.parse({})).toEqual({ contractId: null, state: 'all', offset: 0, limit: 80 });
    const row = { decompteId: id, contractId: id, contractNumber: 'M-001', decompteNumber: 1, invoiceId: null, invoiceNumber: null, baseCentimes: 8_640_000, filedOn: '2026-01-18', serviceFaitOn: '2026-02-18', dueOn: '2026-03-20', paidOn: null, daysLate: 0, interestCentimes: null, missingQuarters: ['2026-Q2'], clientKind: 'public' };
    expect(publicPaymentsList.output.safeParse({ rows: [row], total: 1 }).success).toBe(true);
    expect(publicPaymentsList.output.safeParse({ rows: [{ ...row, missingQuarters: ['2026-Q5'] }], total: 1 }).success).toBe(false);
  });

  it('holdbacks.list, payment_clocks.save, service_orders.save', () => {
    expect(holdbacksList.input.parse({})).toMatchObject({ state: 'all', contractId: null });
    expect(paymentClocksSave.input.parse({ decompteId: id, filedOn: '2026-01-18' })).toMatchObject({ serviceFaitOn: null, suspensions: [] });
    expect(serviceOrdersSave.input.safeParse({ clientEventId: id, contractId: id2, fields: { kind: 'prolongation', notifiedOn: '2026-03-01', days: 15 } }).success).toBe(true);
    expect(serviceOrdersSave.input.safeParse({ clientEventId: id, contractId: id2, fields: { kind: 'bogus' } }).success).toBe(false);
  });
});
