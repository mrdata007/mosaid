import { ledgerAccounts, ledgerJournals, ledgerPeriods, type OpOutput } from '@erp/contract';
import type { VerifyIssue } from '../types.js';
import type { ReadOp } from '../tools/erp/shared.js';

export interface JournalEntry {
  journal: string;
  date: string;
  lines: readonly { accountId: string; debit?: number; credit?: number }[];
}

export interface LedgerSnapshot {
  accounts: readonly Pick<OpOutput<typeof ledgerAccounts>[number], 'id' | 'active' | 'isGroup' | 'technical'>[];
  journals: readonly Pick<OpOutput<typeof ledgerJournals>[number], 'code'>[];
  periods: readonly Pick<OpOutput<typeof ledgerPeriods>[number], 'startDate' | 'endDate' | 'status' | 'yearStatus'>[];
}

/** Use one authenticated read transaction for all three company-scoped lists. */
export async function readLedgerSnapshot(read: ReadOp): Promise<LedgerSnapshot> {
  return { accounts: await read(ledgerAccounts, {}), journals: await read(ledgerJournals, {}), periods: await read(ledgerPeriods, {}) };
}

// Manual draft verification only. The existing posting and PIN gates remain authoritative.
export function verifyJournal(entry: JournalEntry, chart: LedgerSnapshot): VerifyIssue[] {
  const issues: VerifyIssue[] = [];
  if (!/^(OD|BQ([1-9][0-9]*)?|AN)$/.test(entry.journal) || !chart.journals.some(j => j.code === entry.journal)) {
    issues.push({ code: 'journal_not_allowed', path: ['journal'] });
  }
  const date = new Date(entry.date + 'T00:00:00Z');
  const periods = chart.periods.filter(p => p.startDate <= entry.date && p.endDate >= entry.date);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== entry.date) {
    issues.push({ code: 'invalid_date', path: ['date'] });
  } else if (periods.length !== 1 || periods[0]?.status !== 'open' || periods[0].yearStatus !== 'open') {
    issues.push({ code: 'period_closed', path: ['date'] });
  }
  if (entry.lines.length < 2 || entry.lines.length > 200) issues.push({ code: 'invalid_lines', path: ['lines'] });
  const postable = new Set(chart.accounts.filter(a => a.active && !a.isGroup && !a.technical).map(a => a.id));
  let balance = 0n;
  for (const [index, line] of entry.lines.entries()) {
    if (!postable.has(line.accountId)) issues.push({ code: 'account_not_postable', path: ['lines', index, 'accountId'] });
    const { debit = 0, credit = 0 } = line;
    if (![debit, credit].every(v => Number.isSafeInteger(v) && v >= 0 && v <= 100_000_000_000_000)
        || (debit > 0) === (credit > 0)) {
      issues.push({ code: 'invalid_amount', path: ['lines', index] });
    } else {
      balance += BigInt(debit) - BigInt(credit);
    }
  }
  if (balance !== 0n) issues.push({ code: 'unbalanced_entry', path: ['lines'] });
  return issues;
}
