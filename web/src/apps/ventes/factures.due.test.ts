import { describe, expect, it } from 'vitest';
import { showDueStrip } from './factures.due';

const base = { kind: 'invoice', status: 'posted', openCentimes: 704000, dueDate: '2026-12-16', overdueDays: null };

describe('showDueStrip', () => {
  it('shows a posted invoice with something owed', () => expect(showDueStrip(base)).toBe(true));
  it('hides a draft, a credit note and a paid invoice', () => {
    expect(showDueStrip({ ...base, status: 'draft' })).toBe(false);
    expect(showDueStrip({ ...base, kind: 'credit_note' })).toBe(false);
    expect(showDueStrip({ ...base, openCentimes: 0 })).toBe(false);
  });
  it('draws nothing without payments.view (open amount null)', () => expect(showDueStrip({ ...base, openCentimes: null })).toBe(false));
});
