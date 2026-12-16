import type { VerifyIssue } from '../types.js';

type Amount = number | null;
export interface InvoiceLine {
  qty?: Amount;
  unitHtCentimes?: Amount;
  htCentimes?: Amount;
  vatRateBp?: Amount;
  totalCentimes?: Amount;
}

export interface InvoiceEvidence {
  kind?: 'invoice' | 'credit_note';
  htCentimes?: Amount;
  vatCentimes?: Amount;
  totalCentimes?: Amount;
  lines: readonly InvoiceLine[];
}

export type InvoiceCheck = {
  status: 'valid' | 'incomplete' | 'mismatch';
  issues: VerifyIssue[];
};

// As in 0717/0735: round the extended line HT to one centime, group those
// centimes by rate, then round VAT once per group. Ties round away from zero.
// Credits may be printed as magnitudes or as signed amounts. Never net lines
// of opposite signs or infer an absent HT by subtracting VAT from TTC.
function round(n: bigint, d: bigint): bigint {
  return n < 0n ? -round(-n, d) : (n + d / 2n) / d;
}

function thousandths(value: number): bigint | null {
  const parts = /^(\d{1,15})(?:\.(\d{1,3}))?$/.exec(String(value));
  if (!parts || value <= 0) return null;
  return BigInt(parts[1]!) * 1000n + BigInt((parts[2] ?? '').padEnd(3, '0'));
}

/** allowedRates is the server's app.vat_2026_rate_ok result for these lines. */
export function verifyInvoice(invoice: InvoiceEvidence, allowedRates: ReadonlySet<number>): InvoiceCheck {
  const issues: VerifyIssue[] = [];
  const issue = (code: string, ...path: (number | string)[]) => issues.push({ code, path });
  const credit = invoice.kind === 'credit_note';
  const signed = credit && [invoice.htCentimes, invoice.vatCentimes, invoice.totalCentimes].some(n => n != null && n < 0);
  function amount(n: Amount | undefined, ...path: (number | string)[]): bigint | null {
    if (n == null) {
      issue('missing', ...path);
      return null;
    }
    if (!Number.isSafeInteger(n) || (signed ? n > 0 : n < 0)) {
      issue('invalid_amount', ...path);
      return null;
    }
    return BigInt(n);
  }

  const ht = amount(invoice.htCentimes, 'htCentimes');
  const vat = amount(invoice.vatCentimes, 'vatCentimes');
  const total = amount(invoice.totalCentimes, 'totalCentimes');
  if (vat !== null && total !== null && (ht !== null ? ht + vat !== total : signed ? vat < total : vat > total)) {
    issue('total_mismatch', 'totalCentimes');
  }

  const groups = new Map<number, bigint>();
  let sum = 0n;
  let gross = 0n;
  let allBases = true;
  let allRates = true;
  let allGross = true;
  if (!invoice.lines.length) issue('missing', 'lines');
  for (const [index, line] of invoice.lines.entries()) {
    const base = amount(line.htCentimes, 'lines', index, 'htCentimes');
    const unit = amount(line.unitHtCentimes, 'lines', index, 'unitHtCentimes');
    const qty = line.qty == null ? null : thousandths(line.qty);
    if (qty === null) issue(line.qty == null ? 'missing' : 'invalid_quantity', 'lines', index, 'qty');
    if (qty !== null && unit !== null && base !== null && round(qty * unit, 1000n) !== base) {
      issue('line_mismatch', 'lines', index, 'htCentimes');
    }
    if (base === null) allBases = false;
    else sum += base;
    const rate = line.vatRateBp;
    if (rate == null || !Number.isSafeInteger(rate) || rate < 0 || !allowedRates.has(rate)) {
      issue(rate == null ? 'missing' : 'invalid_rate', 'lines', index, 'vatRateBp');
      allRates = false;
    } else if (base !== null) {
      groups.set(rate, (groups.get(rate) ?? 0n) + base);
    }
    const lineGross = line.totalCentimes == null ? null : amount(line.totalCentimes, 'lines', index, 'totalCentimes');
    if (lineGross === null) allGross = false;
    else gross += lineGross;
  }
  if (invoice.lines.length) {
    if (allBases && ht !== null && ht !== sum) issue('subtotal_mismatch', 'htCentimes');
    if (allGross && total !== null && gross !== total) issue('lines_total_mismatch', 'totalCentimes');
    if (allRates && allBases && vat !== null) {
      let computed = 0n;
      for (const [rate, base] of groups) computed += round(base * BigInt(rate), 10000n);
      if (computed !== vat) issue('vat_mismatch', 'vatCentimes');
    }
  }
  const status = issues.some(i => i.code !== 'missing') ? 'mismatch' : issues.length ? 'incomplete' : 'valid';
  return { status, issues };
}
