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
