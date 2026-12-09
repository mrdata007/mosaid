// Wholesale G5 (0167): the contract side. Op names, PIN only on done, defaults, bounded inputs.
import { describe, expect, it } from 'vitest';
import { ALL_OPS, DB_CODES, PORTFOLIO_OPS, bankDepositsDone, bankDepositsSave, billsLateList, companySetLateBillDays, instrumentsList } from '../src/index.js';

const ID = '7d1b2c3e-0000-4000-8000-000000000001';

describe('portfolio contract', () => {
  it('12 ops, all in ALL_OPS, none for the shop phone; only bank_deposits.done asks a PIN', () => {
    expect(PORTFOLIO_OPS.length).toBe(12);
    for (const o of PORTFOLIO_OPS) {
      expect(ALL_OPS).toContain(o);
      expect(o.shop).toBe(false);
    }
    // PIN reduction 2026-12-04: a routine cheque deposit asks no PIN
    expect(PORTFOLIO_OPS.filter((o) => o.stepUp || o.pinGate).map((o) => o.name)).toEqual([]);
    expect(new Set(ALL_OPS.map((o) => o.name)).size).toBe(ALL_OPS.length);
    expect(DB_CODES).toContain('instrument_unavailable');
  });

  it('instruments.list defaults to money in, no filter; one direction only', () => {
    expect(instrumentsList.input.parse({})).toEqual({
      direction: 'in',
      statuses: null,
      due: null,
      customerId: null,
      supplierId: null,
      depositable: false,
      asOf: null,
      bankName: null,
      bankAccountId: null,
      minCentimes: null,
      maxCentimes: null,
      issueFrom: null,
      issueTo: null,
      dueFrom: null,
      dueTo: null,
      depositFrom: null,
      depositTo: null,
    });
    expect(instrumentsList.input.safeParse({ direction: 'both' }).success).toBe(false);
    expect(instrumentsList.input.safeParse({ due: 'soon' }).success).toBe(false);
  });

  it('bank_deposits.save / done / late days are bounded', () => {
    expect(bankDepositsSave.input.parse({ paymentIds: [ID], bankName: ' Banque ' })).toEqual({ paymentIds: [ID], bankName: 'Banque' });
    expect(bankDepositsSave.input.safeParse({ paymentIds: Array(501).fill(ID) }).success).toBe(false);
    expect(bankDepositsSave.input.safeParse({ note: 'x'.repeat(501) }).success).toBe(false);
    expect(bankDepositsDone.input.safeParse({ id: ID, depositedOn: '2025-05-10' }).success).toBe(false);
    expect(bankDepositsDone.input.safeParse({ clientEventId: ID, id: ID, depositedOn: '2025-05-10' }).success).toBe(true);
    expect(billsLateList.input.parse({})).toEqual({ asOf: null, from: null });
    expect(companySetLateBillDays.input.safeParse({ firstDays: 0, secondDays: 120 }).success).toBe(false);
    expect(companySetLateBillDays.input.safeParse({ firstDays: 60, secondDays: 120 }).success).toBe(true);
  });
});
