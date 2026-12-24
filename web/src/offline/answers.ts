// Pure rules over the saved copies: what a screen gets when its exact question was never asked with a connection, and how
// work not sent yet shows in the quantities (the server's figures plus what this phone still has to send).
import { attendanceList, attendanceSheetGet, stockCountsGet, stockCountsLines, stockOnHand, type OpInput, type OpOutput, type siteStockCount, type siteStockUse, type stockCountsSaveLines, type stockTransfer, type stockTransferBatch } from '@erp/contract';
import type { Kept } from './engine';

type StockRow = OpOutput<typeof stockOnHand>['rows'][number];
type CountLine = OpOutput<typeof stockCountsLines>['rows'][number];
type Sheet = NonNullable<OpOutput<typeof attendanceSheetGet>>;
type SheetList = OpOutput<typeof attendanceList>;

/** One saved answer. `whole`: every row of a place's stock or of a count sheet, read page by page (warm.ts). */
export interface Copy {
  who: string;
  op: string;
  input: unknown;
  at: number;
  data: unknown;
  whole?: true;
}

export const copyKey = (who: string, op: string, input: unknown): string => `${who}|${op}|${JSON.stringify(input)}`;
export const wholeKey = (who: string, op: string, id: string): string => `${who}|${op}|whole:${id}`;

const fold = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase();

/** The answer worked out from other copies; undefined = the phone does not know. */
export function derive(op: string, input: unknown, copies: readonly Copy[]): unknown {
  const newest = (match: (c: Copy) => boolean) => copies.filter((c) => c.op === op && match(c)).sort((a, b) => b.at - a.at);
  if (op === stockOnHand.name) {
    const q = input as Required<OpInput<typeof stockOnHand>>;
    const [set] = newest((c) => c.whole === true && (c.input as { id: string }).id === q.locationId);
    if (!set || q.search || (q.groupBy && !q.groupKey)) return undefined;
    let rows = set.data as StockRow[];
    if (q.groupKey) rows = rows.filter((r) => (q.groupBy === 'item' ? r.itemId : r.locationId) === q.groupKey!.value);
    if (q.sort?.field === 'expiry') rows = [...rows].sort((a, b) => (a.expiryDate ?? '9999').localeCompare(b.expiryDate ?? '9999'));
    const offset = q.offset ?? 0;
    return { rows: rows.slice(offset, offset + (q.limit ?? rows.length)), total: rows.length, groups: [], totals: null } satisfies OpOutput<typeof stockOnHand>;
  }
  if (op === stockCountsLines.name) {
    const q = input as Required<OpInput<typeof stockCountsLines>>;
    const [set] = newest((c) => c.whole === true && (c.input as { id: string }).id === q.countId);
    if (!set) return undefined;
    const text = q.search ? fold(q.search) : null;
    const rows = (set.data as CountLine[]).filter(
      (l) =>
        (text === null || [l.itemName, l.itemCode, l.batchNumber ?? ''].some((s) => fold(s).includes(text))) &&
        (q.filter === 'all' ||
          (q.filter === 'todo' && l.countedQtyBase === null) ||
          (q.filter === 'counted' && l.countedQtyBase !== null) ||
          (q.filter === 'differences' && l.countedQtyBase !== null && Number(l.differenceQtyBase) !== 0) ||
          (q.filter === 'flagged' && l.costFlagged === true)),
    );
    return { total: rows.length, rows: rows.slice(q.offset, q.offset + q.limit) } satisfies OpOutput<typeof stockCountsLines>;
  }
  if (op === attendanceSheetGet.name) {
    // a day never opened with a connection: an empty roll call with the site's people of the last saved one
    const q = input as OpInput<typeof attendanceSheetGet>;
    const last = newest((c) => (c.input as typeof q).projectId === q.projectId && c.data !== null)[0]?.data as Sheet | undefined;
    if (!last) return undefined;
    return { projectId: q.projectId, workDate: q.workDate, sheet: null, days: [], roster: last.roster, proposals: last.proposals } satisfies Sheet;
  }
  if (op === attendanceList.name) {
    // "the last sheet before this day" asked for another day: the newest saved one that fits
    const q = input as Required<OpInput<typeof attendanceList>>;
    if (q.limit !== 1) return undefined;
    const lists = newest((c) => (c.input as typeof q).projectId === q.projectId);
    if (lists.length === 0) return undefined;
    const rows = lists
      .flatMap((c) => c.data as SheetList)
      .filter((r) => q.to === null || r.workDate <= q.to)
      .sort((a, b) => b.workDate.localeCompare(a.workDate));
    return rows.slice(0, 1) satisfies SheetList;
  }
  return undefined;
}

const qty = (n: number) => (Math.round(n * 1000) / 1000).toFixed(3);

/** The server's (or the saved) quantities with this person's unsent work on top, oldest first. */
export function withKept(op: string, input: unknown, data: unknown, kept: readonly Kept[]): unknown {
  const waiting = kept.filter((k) => k.status === 'waiting');
  if (waiting.length === 0 || !data) return data;
  if (op === stockOnHand.name) {
    const page = data as OpOutput<typeof stockOnHand>;
    return { ...page, rows: page.rows.map((r) => ({ ...r, qtyBase: stockAfter(r, waiting) })) };
  }
  if (op === stockCountsLines.name) {
    const page = data as OpOutput<typeof stockCountsLines>;
    const changes = lineChanges((input as OpInput<typeof stockCountsLines>).countId, waiting);
    return changes.size === 0 ? data : { ...page, rows: page.rows.map((l) => lineAfter(l, changes.get(l.id))) };
  }
  if (op === stockCountsGet.name) {
    const sheet = data as NonNullable<OpOutput<typeof stockCountsGet>>;
    const changes = lineChanges(sheet.id, waiting);
    if (!sheet.summary || changes.size === 0) return data;
    const more = [...changes.values()].filter((c) => c.firstTime).length;
    return { ...sheet, summary: { ...sheet.summary, counted: sheet.summary.counted + more, left: Math.max(0, sheet.summary.left - more) } };
  }
  return data;
}

function stockAfter(row: StockRow, waiting: readonly Kept[]): string {
  let n = Number(row.qtyBase);
  let touched = false;
  const here = (l: { itemId: string; batchId?: string | null }) => l.itemId === row.itemId && (l.batchId ?? null) === row.batchId;
  for (const k of waiting) {
    if (k.op === 'site_stock.use' || k.op === 'site_stock.count') {
      const i = k.input as OpInput<typeof siteStockUse> & OpInput<typeof siteStockCount>;
      if (k.info.locationId !== row.locationId || !here(i)) continue;
      n = k.op === 'site_stock.use' ? n - i.qtyBase : i.countedQtyBase;
      touched = true;
    } else if (k.op === 'stock.transfer' || k.op === 'stock.transfer_batch') {
      const i = k.input as OpInput<typeof stockTransfer> & OpInput<typeof stockTransferBatch>;
      const sign = i.fromLocationId === row.locationId ? -1 : i.toLocationId === row.locationId ? 1 : 0;
      if (sign === 0) continue;
      for (const l of i.lines ?? [i]) {
        if (!here(l)) continue;
        n += sign * l.qtyBase;
        touched = true;
      }
    }
  }
  return touched ? qty(n) : row.qtyBase;
}

type LineChange = OpInput<typeof stockCountsSaveLines>['lines'][number] & { firstTime?: boolean };

function lineChanges(countId: string, waiting: readonly Kept[]): Map<string, LineChange> {
  const out = new Map<string, LineChange>();
  for (const k of waiting) {
    if (k.op !== 'stock_counts.save_lines') continue;
    const i = k.input as OpInput<typeof stockCountsSaveLines>;
    if (i.countId !== countId) continue;
    for (const l of i.lines) {
      if (!l.lineId) continue;
      const before = out.get(l.lineId);
      out.set(l.lineId, { ...before, ...l, firstTime: before?.firstTime ?? (l.countedQtyBase != null && l.seenCountedQtyBase === null) });
    }
  }
  return out;
}

function lineAfter(line: CountLine, change: LineChange | undefined): CountLine {
  if (!change) return line;
  const counted = change.countedQtyBase === undefined ? line.countedQtyBase : change.countedQtyBase === null ? null : qty(change.countedQtyBase);
  return {
    ...line,
    countedQtyBase: counted,
    differenceQtyBase: counted === null ? null : qty(Number(counted) - Number(line.expectedQtyBase)),
    reason: change.reason === undefined ? line.reason : change.reason,
    note: change.note === undefined ? line.note : change.note,
  };
}
