import type { ledgerAccounts, ledgerOdDrafts, ledgerPostManual, ledgerRules, OpInput, OpOutput } from '@erp/contract';
import { parseMoney } from '../../../views/form/parse';
import { day } from './model';

type Chart = OpOutput<typeof ledgerAccounts>;
type Rules = OpOutput<typeof ledgerRules>;
type Manual = Omit<OpInput<typeof ledgerPostManual>, 'clientEventId'>;
export type DraftLine = { key: number; account: string; debit: string; credit: string; partnerId: string; partner: string };
export const blankLine = (key: number): DraftLine => ({ key, account: '', debit: '', credit: '', partnerId: '', partner: '' });

// Mirror app._ledger_is_control for suggestions only. The database checks the current rules at posting.
export function manualAccounts(chart: Chart, rules: Rules, partners: boolean) {
  const bank = new Set(rules.filter(r => r.key === 'bank').map(r => r.accountId));
  const controls = new Set(rules.filter(r => r.key.startsWith('stock_')
    || ['cash', 'cheques_in_hand', 'cheques_deposited', 'notes_deposited', 'customer_notes', 'supplier_notes'].includes(r.key)
    || (r.key === 'cheques_issued' && !bank.has(r.accountId))).map(r => r.accountId));
  return new Map(chart.filter(a => a.active && !a.isGroup && (partners || !a.partnerKind) && !controls.has(a.id))
    .map(a => [a.code, a]));
}

export type OdSuggestion = OpOutput<typeof ledgerOdDrafts>[number];

export function suggestionLines(draft: OdSuggestion, accounts: ReturnType<typeof manualAccounts>): DraftLine[] | null {
  const resolve = (id: string) => [...accounts.values()].find(a => a.id === id && a.fromTemplate && !a.technical && !a.partnerKind
    && /^(6125[1-4]|6131[1-6])$/.test(a.code));
  const debit = resolve(draft.debitAccountId);
  const credit = resolve(draft.creditAccountId);
  if (!debit || !credit || debit.id === credit.id) return null;
  const digits = String(draft.amountCentimes).padStart(3, '0');
  const value = digits.slice(0, -2) + ',' + digits.slice(-2);
  return [{ ...blankLine(1), account: debit.code, debit: value }, { ...blankLine(2), account: credit.code, credit: value }];
}

export type Draft = { date: string | null; label: string; ref: string; lines: DraftLine[] };
const amount = (s: string) => s.trim() === '' ? 0 : parseMoney(s);
export function manualReview(draft: Draft, accounts: ReturnType<typeof manualAccounts>, today: string, booksStart: string | null) {
  let debit = 0n;
  let credit = 0n;
  const lines: Manual['lines'] = [];
  const issues = draft.lines.map(row => {
    const account = accounts.get(row.account.trim());
    const d = amount(row.debit);
    const c = amount(row.credit);
    if (d !== null) debit += BigInt(d);
    if (c !== null) credit += BigInt(c);
    if (!account) return 'choose';
    if (account.partnerKind && !row.partnerId) return 'pickPartner';
    if (d === null || c === null || (d > 0) === (c > 0) || Math.max(d, c) > 100_000_000_000_000) return 'amount';
    lines.push({
      accountId: account.id, ...(d ? { debit: d } : { credit: c }),
      ...(account.partnerKind === 'customer' ? { customerId: row.partnerId } : {}),
      ...(account.partnerKind === 'supplier' ? { supplierId: row.partnerId } : {}),
    });
    return null;
  });
  const date = day(draft.date);
  const label = draft.label.trim();
  const ref = draft.ref.trim() || null;
  const dateOK = date && date <= today && (!booksStart || date >= booksStart);
  const issue = !dateOK ? 'dateError' : !label || label.length > 200 || (ref && ref.length > 100) ? 'header'
    : issues.some(Boolean) || lines.length < 2 || lines.length > 200 ? 'incomplete'
    : debit !== credit ? 'imbalance' : null;
  const input: Manual | null = !issue && date ? { date, label, ref, journal: 'OD', lines, cashCountId: null } : null;
  return { issues, issue, debit, credit, input };
}
