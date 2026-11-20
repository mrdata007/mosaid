// The ONLY file that imports read-excel-file (plan D1): swapping the library later touches this
// file alone. Runs inside the parser worker (xlsx-worker.ts), on the clean ZIP made by
// xlsx-safe.ts, never on the raw upload.
import { readSheet } from 'read-excel-file/node';
import type { ImportCell } from '@erp/contract';

function isoDay(d: Date): string | null {
  if (Number.isNaN(d.getTime())) return null;
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, '0');
  const day = String(d.getUTCDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function toCell(v: unknown): ImportCell {
  if (v === null || v === undefined) return null;
  if (typeof v === 'string' || typeof v === 'boolean') return v;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (v instanceof Date) return isoDay(v);
  return null;
}

/**
 * One sheet as rows of plain cells. Formulas are not evaluated: the value Excel saved is read
 * (a formula with no saved value reads as null). Date cells -> 'YYYY-MM-DD'.
 */
export async function readCleanSheet(zip: Buffer, sheet: string): Promise<ImportCell[][]> {
  const data = await readSheet(zip, sheet);
  return (data as unknown[][]).map((row) => row.map(toCell));
}
