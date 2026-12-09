import { EXPORT_PAGED_OPS, type BatchTx } from '../executor.js';
import { ApiError } from '../errors.js';
import { REGISTRY } from '../registry/index.js';
import type { ExportRow } from './columns.js';
import { ARRAY_LISTS } from './lists/index.js';

export const MAX_ROWS = 50_000;
export function tooLarge(): never {
  throw new ApiError(413, 'export_too_large');
}
export function unavailable(): never {
  throw new ApiError(503, 'export_unavailable');
}
export function read<T>(tx: BatchTx, name: string, params: unknown): Promise<T> {
  const entry = REGISTRY.get(name);
  if (!entry) return unavailable();
  return tx.run(entry, params) as Promise<T>;
}

interface Page {
  rows: ExportRow[];
  total: number;
}
export async function* pages(tx: BatchTx, op: string, query: Record<string, unknown>, limitTotal = true) {
  const entry = REGISTRY.get(op);
  if (!entry) return unavailable();
  if (!entry.op.input.safeParse(query).success) throw new ApiError(400, 'invalid_input');
  if (ARRAY_LISTS.has(op)) {
    // A plain array: one read with the query as the op takes it, then the same row cap.
    const all = (await tx.run(entry, query)) as ExportRow[];
    if (limitTotal && all.length > MAX_ROWS) tooLarge();
    for (const row of all) yield row;
    return;
  }
  // The executor's internal export page (1,000 rows) for the registered paged lists; the public input
  // keeps limit 80 and passes every check as sent. The offset advances by the rows really returned.
  const exportPage = EXPORT_PAGED_OPS.has(op);
  let offset = 0;
  do {
    const page = (await tx.run(entry, { ...query, limit: 80, offset }, { exportPage })) as Page;
    if (limitTotal && page.total > MAX_ROWS) tooLarge();
    for (const row of page.rows) yield row;
    offset += page.rows.length;
    if (offset >= page.total) return;
    if (page.rows.length === 0) unavailable();
  } while (true);
}

export function counted(rows: AsyncIterable<ExportRow> | Iterable<ExportRow>, count: { rows: number }) {
  return (async function* () {
    for await (const row of rows) {
      if (++count.rows > MAX_ROWS) tooLarge();
      yield row;
    }
  })();
}
