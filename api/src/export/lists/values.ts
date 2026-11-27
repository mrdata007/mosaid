import type { ExportRow } from '../columns.js';

export const number = (r: ExportRow) =>
  r.displayNumber ??
  r.openingRef ??
  (r.number == null ? null : [r.year, String(r.number).padStart(4, '0')].filter(Boolean).join('/'));
export const product = (r: ExportRow) => [r.itemCode ?? r.code, r.itemName ?? r.name].filter(Boolean).join(' ');
export const invoices = (r: ExportRow) =>
  (r.invoices as ExportRow[])
    .map((i) => i.displayNumber)
    .filter(Boolean)
    .join(', ');
export const contact = (r: ExportRow) => r.contactName || r.partnerName || r.customerName;
export const nextActivity = (r: ExportRow) =>
  (r.nextActivity as ExportRow | null)?.summary || (r.nextActivity as ExportRow | null)?.typeName;
export const nextDate = (r: ExportRow) => (r.nextActivity as ExportRow | null)?.dueDate;
export const assignees = (r: ExportRow) => (r.assignees as ExportRow[]).map((a) => a.name ?? a.displayName).join(', ');
export const progress = (r: ExportRow) => (r.progressBp == null ? null : Number(r.progressBp) / 100);
export const followed = (r: ExportRow) => r.followedTenderId != null;
/** Quantity in the damaged location: all minus usable, exact on the 3 decimals the database prints (no float). */
export const damaged = (r: ExportRow) => {
  const milli = (v: unknown) => {
    const [int = '0', frac = ''] = String(v ?? '0').split('.');
    const sign = int.startsWith('-') ? -1n : 1n;
    return sign * (BigInt(int.replace('-', '')) * 1000n + BigInt((frac + '000').slice(0, 3)));
  };
  const d = milli(r.qtyBase) - milli(r.usableQtyBase);
  const abs = d < 0n ? -d : d;
  return (d < 0n ? '-' : '') + (abs / 1000n).toString() + '.' + (abs % 1000n).toString().padStart(3, '0');
};
