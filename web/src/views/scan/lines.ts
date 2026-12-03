// Pure rules of a scan on a document's lines (unit-tested): which line takes the scan and by how much.
// - A line of the same item in the unit the code names: + the scanned quantity (1 carton on a carton line).
// - Else a line of the same item in the base unit: + quantity x factor (1 carton of 12 = + 12 pieces).
// - Else an empty line (no item yet) is filled, else a new line is added, in the base unit (the screens' own rule:
//   a new receipt / transfer line is in the item's base unit).
// The last matching line is chosen (the one being worked on, e.g. the lot just typed).
import { parseQty, qtyInput } from '../form/parse';
import type { Option } from '../form/types';
import { milli, type ScanHit } from './resolve';

/** How many base units one unit of the line holds (null / the base unit = 1); null when unknown. */
export function lineFactor(hit: ScanHit, unitId: string | null): number | null {
  if (unitId === null || unitId === hit.baseUnitId) return 1;
  return hit.factors[unitId] ?? null;
}

/**
 * What to add to a line in `unitId` for `qty` scans of the code: the line in the code's own unit takes qty, a line
 * in the base unit takes qty x factor; null otherwise (a piece scanned on a carton line is not 1/12 carton).
 */
export function addedInUnit(hit: ScanHit, unitId: string | null, qty: number): number | null {
  if (unitId !== null && unitId === hit.unitId) return milli(qty);
  return lineFactor(hit, unitId) === 1 ? milli(qty * hit.factor) : null;
}

const qtyOf = (text: string) => parseQty(text) ?? 0;

export interface ScannedLine {
  item: Option | null;
  qty: string;
}

export type ScanIntoResult<L> = { lines: L[]; line: L; total: number; unitId: string | null };

/**
 * Lines with a unit (receipt lines: unitId null = the base unit). `blank(hit)` makes a new line for the item.
 */
export function scanIntoUnitLines<L extends ScannedLine & { unitId: string | null }>(lines: readonly L[], hit: ScanHit, qty: number, blank: () => L): ScanIntoResult<L> {
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i]!;
    if (l.item?.value !== hit.itemId) continue;
    const add = addedInUnit(hit, l.unitId, qty);
    if (add === null) continue;
    const total = milli(qtyOf(l.qty) + add);
    const line = { ...l, qty: qtyInput(total.toFixed(3)) };
    return { lines: lines.map((x, j) => (j === i ? line : x)), line, total, unitId: l.unitId };
  }
  return fillOrAdd(lines, hit, qty, blank, (l) => ({ ...l, unitId: null }));
}

/** Lines always in the base unit (transfer lines). `touch` applies the screen's own rule on a changed quantity. */
export function scanIntoBaseLines<L extends ScannedLine>(lines: readonly L[], hit: ScanHit, qty: number, blank: () => L, touch: (l: L) => L = (l) => l): ScanIntoResult<L> {
  for (let i = lines.length - 1; i >= 0; i--) {
    const l = lines[i]!;
    if (l.item?.value !== hit.itemId) continue;
    const total = milli(qtyOf(l.qty) + qty * hit.factor);
    const line = touch({ ...l, qty: qtyInput(total.toFixed(3)) });
    return { lines: lines.map((x, j) => (j === i ? line : x)), line, total, unitId: null };
  }
  return fillOrAdd(lines, hit, qty, blank, touch);
}

function fillOrAdd<L extends ScannedLine>(lines: readonly L[], hit: ScanHit, qty: number, blank: () => L, shape: (l: L) => L): ScanIntoResult<L> {
  const total = milli(qty * hit.factor);
  const empty = lines.findIndex((l) => l.item === null);
  const base = empty >= 0 ? lines[empty]! : blank();
  const line = shape({ ...base, item: { value: hit.itemId, label: hit.itemName }, qty: qtyInput(total.toFixed(3)) });
  const next = empty >= 0 ? lines.map((x, j) => (j === empty ? line : x)) : [...lines, line];
  return { lines: next, line, total, unitId: null };
}

/**
 * A count sheet (base units only): the line(s) of the scanned item -> what to do. 'add' = the new counted quantity of
 * that line (an uncounted line starts at 0: the scan counts what is in the hand); 'choose' = the item has several
 * lines (lots): the person picks the line; 'missing' = the item is not on the sheet.
 */
export function countScan(
  lines: readonly { id: string; itemId: string; countedQtyBase: string | null }[],
  hit: ScanHit,
  qty: number,
): { kind: 'add'; lineId: string; total: number } | { kind: 'choose' } | { kind: 'missing' } {
  const mine = lines.filter((l) => l.itemId === hit.itemId);
  if (mine.length === 0) return { kind: 'missing' };
  if (mine.length > 1) return { kind: 'choose' };
  const l = mine[0]!;
  return { kind: 'add', lineId: l.id, total: milli((l.countedQtyBase === null ? 0 : Number(l.countedQtyBase)) + qty * hit.factor) };
}

/**
 * A delivery being picked (its lines are read only: nothing is saved, the check stays on this phone). The line of
 * the item that is not complete yet takes the scan, in its own unit; null when the item is not on the note or the
 * units do not convert.
 */
export function pickScan(
  lines: readonly { key: string; itemId: string; unitId: string; qty: string }[],
  picked: Readonly<Record<string, number>>,
  hit: ScanHit,
  qty: number,
): { key: string; picked: number; wanted: number } | null {
  const mine = lines.filter((l) => l.itemId === hit.itemId);
  const open = mine.find((l) => (picked[l.key] ?? 0) < qtyOf(l.qty) && addedInUnit(hit, l.unitId, qty) !== null);
  const line = open ?? mine.find((l) => addedInUnit(hit, l.unitId, qty) !== null);
  if (!line) return null;
  const add = addedInUnit(hit, line.unitId, qty)!;
  return { key: line.key, picked: milli((picked[line.key] ?? 0) + add), wanted: qtyOf(line.qty) };
}
