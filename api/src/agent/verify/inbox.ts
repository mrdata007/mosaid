import { InboxItem, z } from '@erp/contract';
import { verifyInvoice } from './invoice.js';

// Only the numeric evidence missing from the legacy inbox projection. If the
// proposal has expired or isn't visible to the caller, check the totals we do
// have. No change of status, retry, draft creation or model call.
const amount = z.number().int().min(0).max(9_999_999_999_999).nullish();
const evidence = z.object({
  ht: amount,
  vat: amount,
  lines: z.array(z.object({
    ht: amount, unit: amount, rate: z.number().int().min(0).max(10000).nullish(), allowed: z.boolean(),
  })).max(200),
});

export function checkedInboxItem(item: unknown, extra: unknown) {
  const doc = InboxItem.parse(item);
  const fields = doc.fields;
  if (!doc.full || doc.hrGate !== 'clear' || doc.class !== 'supplier_invoice' || !fields
      || (doc.external && !doc.acceptedAtLocal)) return doc;
  const parsed = evidence.safeParse(extra);
  const data = parsed.success ? parsed.data : undefined;
  const rates = new Set<number>();
  const lines = fields.lines.map((line, index) => {
    const row = data?.lines.length === fields.lines.length ? data.lines[index] : undefined;
    if (row?.allowed && row.rate != null) rates.add(row.rate);
    return { qty: line.qty, totalCentimes: line.totalCentimes, htCentimes: row?.ht, unitHtCentimes: row?.unit, vatRateBp: row?.rate };
  });
  // 0115 deliberately clears VAT above TTC. Use the retained value only as
  // evidence for the check. Never restore it to the document or the legacy DTO.
  const check = verifyInvoice({
    htCentimes: data?.ht, vatCentimes: fields.vatCentimes ?? data?.vat, totalCentimes: fields.totalCentimes, lines,
  }, rates);
  return { ...doc, arithmetic: { status: check.status, codes: [...new Set(check.issues.map(i => i.code))] } };
}
