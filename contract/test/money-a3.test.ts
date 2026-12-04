// Step A3 (0074 / 0075) contract shapes: replay ids required on invoice creation, the widened payment
// status enum, the new money writes are step-up, and the bill proposal defaults.
import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  billsPropose,
  billsUpdate,
  companySetInvoiceNumberFormat,
  companySetInvoicingLive,
  invoicesCreate,
  invoicesCreateFromDeliveries,
  paymentsAllocate,
  paymentsReleaseAllocation,
  paymentsSetStatus,
  supplierPaymentsAllocate,
  supplierPaymentsReleaseAllocation,
  supplierPaymentsSetStatus,
} from '../src/index.js';

const id = () => randomUUID();

describe('A3 contract', () => {
  it('invoices.create and invoices.create_from_deliveries need a clientEventId', () => {
    const line = { description: 'Pose', qty: 1, unitPriceCentimes: 100, vatRateBp: 2000 };
    expect(invoicesCreate.input.safeParse({ customerId: id(), lines: [line] }).success).toBe(false);
    expect(invoicesCreate.input.safeParse({ clientEventId: id(), customerId: id(), lines: [line] }).success).toBe(true);
    expect(invoicesCreateFromDeliveries.input.safeParse({ deliveryNoteIds: [id()] }).success).toBe(false);
    expect(invoicesCreateFromDeliveries.input.safeParse({ clientEventId: id(), deliveryNoteIds: [id()] }).success).toBe(true);
  });

  it('set_status takes deposited / cleared / bounced / cancelled, never recorded', () => {
    for (const op of [paymentsSetStatus, supplierPaymentsSetStatus]) {
      for (const status of ['deposited', 'cleared', 'bounced', 'cancelled']) {
        expect(op.input.safeParse({ clientEventId: id(), paymentId: id(), status, statusOn: '2026-01-15' }).success).toBe(true);
      }
      expect(op.input.safeParse({ clientEventId: id(), paymentId: id(), status: 'recorded', statusOn: '2026-01-15' }).success).toBe(false);
    }
  });

  it('allocate / release / owner switches are step-up; allocate needs a positive whole number of centimes', () => {
    for (const op of [companySetInvoicingLive, companySetInvoiceNumberFormat]) {
      expect(op.stepUp, op.name).toBe(true);
    }
    // PIN reduction 2026-12-04: matching and undoing a match ask no PIN
    for (const op of [paymentsAllocate, supplierPaymentsAllocate, paymentsReleaseAllocation, supplierPaymentsReleaseAllocation]) {
      expect([op.name, op.stepUp, op.pinGate]).toEqual([op.name, false, undefined]);
    }
    const a = { clientEventId: id(), paymentId: id(), documentId: id() };
    expect(paymentsAllocate.input.safeParse({ ...a, amountCentimes: 0 }).success).toBe(false);
    expect(paymentsAllocate.input.safeParse({ ...a, amountCentimes: 10.5 }).success).toBe(false);
    expect(paymentsAllocate.input.safeParse({ ...a, amountCentimes: 1 }).success).toBe(true);
  });

  it('bills.propose: no file by default (sans pièce), kind invoice; bills.update: absent keys stay absent', () => {
    const p = billsPropose.input.parse({ clientEventId: id(), header: { supplierId: id() } });
    expect(p).toMatchObject({ fileId: null, kind: 'invoice', lines: [], header: { supplierRef: null, totalCentimes: null } });
    expect(billsPropose.input.safeParse({ clientEventId: id(), kind: 'opening', header: { supplierId: id() } }).success).toBe(false);
    const u = billsUpdate.input.parse({ billId: id(), header: { supplierRef: 'F-2' } });
    expect(u.header).toEqual({ supplierRef: 'F-2' });
    expect(u.lines).toBeNull();
  });
});
