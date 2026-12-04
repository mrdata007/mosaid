// Bon de retour (0168) contract: inputs bounded, defaults, step-up on post only, error codes listed.
import { describe, expect, it } from 'vitest';
import { DB_CODES, RETURNS_OPS, deliveryReturnsCancel, deliveryReturnsCreate, deliveryReturnsPost, PDF_DOCUMENT_KINDS } from '../src/index.js';

const ID = '7d1b2c3e-0000-4000-8000-000000000001';

describe('delivery_returns contract', () => {
  it('six ops; only post needs the PIN', () => {
    expect(RETURNS_OPS.map((o) => o.name)).toEqual([
      'delivery_returns.list',
      'delivery_returns.get',
      'delivery_returns.create',
      'delivery_returns.update',
      'delivery_returns.post',
      'delivery_returns.cancel',
    ]);
    // PIN reduction 2026-12-04: posting a return asks no PIN (the credit note is the gated step)
    expect(RETURNS_OPS.filter((o) => o.stepUp || o.pinGate).map((o) => o.name)).toEqual([]);
  });

  it('create: returnTo defaults to stock; qty > 0; reason from the list; clientEventId required', () => {
    const ok = deliveryReturnsCreate.input.parse({ clientEventId: ID, deliveryNoteId: ID, reason: 'refus', lines: [{ deliveryNoteLineId: ID, qty: 2 }] });
    expect(ok).toMatchObject({ returnDate: null, locationId: null, note: null, lines: [{ returnTo: 'stock' }] });
    const bad = (o: object) => deliveryReturnsCreate.input.safeParse({ clientEventId: ID, deliveryNoteId: ID, reason: 'refus', lines: [{ deliveryNoteLineId: ID, qty: 1 }], ...o }).success;
    expect(bad({ lines: [{ deliveryNoteLineId: ID, qty: 0 }] })).toBe(false);
    expect(bad({ lines: [] })).toBe(false);
    expect(bad({ reason: 'colere' })).toBe(false);
    expect(bad({ lines: [{ deliveryNoteLineId: ID, qty: 1, returnTo: 'trash' }] })).toBe(false);
    expect(deliveryReturnsCreate.input.safeParse({ deliveryNoteId: ID, reason: 'refus', lines: [{ deliveryNoteLineId: ID, qty: 1 }] }).success).toBe(false);
    expect(deliveryReturnsPost.input.safeParse({ deliveryReturnId: ID }).success).toBe(false);
    expect(deliveryReturnsCancel.input.safeParse({ clientEventId: ID, deliveryReturnId: ID }).success).toBe(true);
  });

  it('error codes and the PDF kind are listed', () => {
    expect(DB_CODES).toContain('over_returned');
    expect(DB_CODES).toContain('return_invoiced');
    expect(PDF_DOCUMENT_KINDS).toContain('delivery_return');
  });
});
