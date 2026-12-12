import type { ledgerEntryGet, ledgerTrialBalance, OpOutput } from '@erp/contract';

export type Entry = OpOutput<typeof ledgerEntryGet>;
export type Trial = OpOutput<typeof ledgerTrialBalance>;
export type Range = { from: string; to: string };
export const base = '/a/comptabilite/';
export const reports = ['journal-cgnc', 'grand-livre-cgnc', 'balance-cgnc', 'cpc-cgnc', 'bilan-cgnc'] as const;
export type Report = typeof reports[number];
export const totals = ['openingDebit', 'openingCredit', 'periodDebit', 'periodCredit', 'closingDebit', 'closingCredit'] as const;

export function trialTotals(rows: Trial) {
  const sums = totals.map((key) => rows.reduce((acc, r) => acc + BigInt(r[key]), 0n));
  return { sums, balanced: sums[0] === sums[1] && sums[2] === sums[3] && sums[4] === sums[5] };
}

export function day(s: string | null) {
  if (!s || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const date = new Date(s + 'T00:00:00Z');
  return Number.isFinite(date.valueOf()) && date.toISOString().startsWith(s) ? s : null;
}

export function reportUrl(report: Report, range: Range, extra: Record<string, string> = {}) {
  return base + report + '?' + new URLSearchParams({ ...range, ...extra }).toString();
}

export function sourcePath(e: Pick<Entry, 'sourceType' | 'sourceId' | 'paymentDirection'> & { entryDate?: string }): string | null {
  const id = e.sourceId;
  if (!id) return null;
  switch (e.sourceType) {
    case 'invoice': return base + 'factures/' + id;
    case 'supplier_invoice': return base + 'factures-fournisseurs/' + id;
    case 'payment':
      if (e.paymentDirection === 'out') return base + 'paiements-fournisseurs/' + id;
      return e.paymentDirection === 'in' ? base + 'paiements/' + id : null;
    case 'pay_run': return '/a/paie/mois?run=' + id;
    case 'vat_return': case 'vat_cash_loss_receipt': return e.entryDate ? base + 'declaration-tva?asOf=' + e.entryDate : null;
    default: return null;
  }
}
