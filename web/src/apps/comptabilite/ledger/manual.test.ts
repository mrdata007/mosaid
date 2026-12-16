import { describe, expect, it } from 'vitest';
import { blankLine, manualAccounts, manualReview, suggestionLines, type Draft } from './manual';

const detail = { id: 'd', code: '6111', name: 'TEST', active: true, isGroup: false, technical: false,
  fromTemplate: true, parentId: null, isNonDeductible: false, partnerKind: null };
const chart = [detail, { ...detail, id: 'c', code: '7111' },
  { ...detail, code: '3421', id: 'client', partnerKind: 'customer' as const },
  { ...detail, code: '4411', id: 'vendor', partnerKind: 'supplier' as const }];
const rule = { id: '1', key: 'cash', accountId: 'd', accountCode: '6111', scopeType: null, scopeId: null, vatRateBp: null,
  vatDeductible: true, fromSeed: false };
const accounts = manualAccounts(chart, [], true);
const today = '2026-12-12';
const draft: Draft = {
  date: today, ref: '  OD-1 ', label: ' Écart ',
  lines: [{ ...blankLine(1), account: '6111', debit: '23 662 312,45' }, { ...blankLine(2), account: '7111', credit: '23662312.45' }],
};
const check = (patch: Partial<Draft>) => manualReview({ ...draft, ...patch }, accounts, today, '2026-01-01');
const first = draft.lines[0]!, second = draft.lines[1]!;

describe('OD authoring', () => {
  it('loads only eligible draft accounts and keeps exact centimes for manual review', () => {
    const odChart = [{ ...detail, code: '61254' }, { ...detail, code: '61251', id: 'c' }];
    const od = manualAccounts(odChart, [], true);
    const proposal = { id: 'draft', date: today, debitAccountId: 'd', creditAccountId: 'c', amountCentimes: 1 };
    const lines = suggestionLines(proposal, od)!;
    expect(lines.map(x => [x.account, x.debit, x.credit])).toEqual([['61254', '0,01', ''], ['61251', '', '0,01']]);
    expect(manualReview({ ...draft, lines, label: '' }, od, today, null).input).toBeNull();
    expect(manualReview({ ...draft, lines }, od, today, null).input?.lines).toEqual([
      { accountId: 'd', debit: 1 }, { accountId: 'c', credit: 1 },
    ]);
    expect(suggestionLines(proposal, accounts)).toBeNull();
    expect(suggestionLines(proposal, manualAccounts(odChart, [rule], true))).toBeNull();
    expect(suggestionLines({ ...proposal, debitAccountId: 'other' }, od)).toBeNull();
    expect(suggestionLines({ ...proposal, amountCentimes: 9999999999999 }, od)?.[0]?.debit).toBe('99999999999,99');
  });

  it('matches integer centimes, sends only the populated side, trims the reference and posts by account id', () => {
    expect(check({}).input).toEqual({
      date: today, label: 'Écart', ref: 'OD-1', journal: 'OD', cashCountId: null,
      lines: [{ accountId: 'd', debit: 2366231245 }, { accountId: 'c', credit: 2366231245 }],
    });
    const diff = check({ lines: [first, { ...second, credit: '23662312,44' }] });
    expect(diff.input).toBeNull();
    expect(diff.debit - diff.credit).toBe(1n);
    expect(diff.issue).toBe('imbalance');
  });

  it('totals 200 lines without losing a centime beyond safe integers', () => {
    const lines = Array.from({ length: 100 }, (_, i) => {
      const n = i === 0 ? '999999999999,99' : '1000000000000';
      return [{ ...first, debit: n }, { ...second, credit: n }];
    }).flat();
    expect(check({ lines }).debit).toBe(9999999999999999n);
    expect(check({ lines }).input?.lines).toHaveLength(200);
    expect(check({ lines: [...lines, first, second] }).input).toBeNull();
    expect(check({ lines: [first] }).input).toBeNull();
  });

  it.each(['', '0', '-1', '2,001', '1000000000000,01', 'x'])('rejects invalid positive amounts %s', debit => {
    expect(check({ lines: [{ ...first, debit }, second] }).issues[0]).toBe('amount');
  });

  it('does not post a blank label, inactive code, double-sided amount or invalid day', () => {
    expect(check({ label: ' ' }).input).toBeNull();
    expect(check({ lines: [{ ...first, account: '999' }, second] }).issues[0]).toBe('choose');
    expect(check({ lines: [{ ...first, credit: '1' }, second] }).issues[0]).toBe('amount');
    for (const date of [null, 'invalid', '2025-12-31', '2026-02-29', '2026-12-13']) expect(check({ date }).issue).toBe('dateError');
  });

  it('filters control accounts, inactive and group accounts and checks partner tags', () => {
    expect([...manualAccounts([...chart, { ...detail, id: 'i', code: '1', active: false },
      { ...detail, id: 'g', code: '7', isGroup: true }], [rule], false).keys()]).toEqual(['7111']);
    expect(manualAccounts(chart, [{ ...rule, key: 'stock_raw' }], true).has('6111')).toBe(false);
    const paper = { ...rule, key: 'cheques_issued' };
    expect(manualAccounts(chart, [paper], true).has('6111')).toBe(false);
    expect(manualAccounts(chart, [paper, { ...rule, key: 'bank' }], true).has('6111')).toBe(true);
    expect(check({ lines: [{ ...first, account: '3421' }, second] }).issues[0]).toBe('pickPartner');
    expect(check({ lines: [{ ...first, account: '3421', partnerId: 'a' },
      { ...second, account: '4411', partnerId: 'b' }] }).input?.lines).toEqual([
      { accountId: 'client', customerId: 'a', debit: 2366231245 },
      { accountId: 'vendor', supplierId: 'b', credit: 2366231245 },
    ]);
    expect(check({ lines: [{ ...first, partnerId: 'old' }, second] }).input?.lines[0]).not.toHaveProperty('customerId');
  });
});
