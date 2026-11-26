// L3 invented servers (count sheets, supplier returns, lots, stock settings) for the unit tests and Playwright.
// Every answer goes through the op's output schema (fixtureTransport). Invented data only; the stock maths are the
// database's: here only enough to drive the screens (levels per place, the posted receipts of fixtures.ts).
import {
  barcodesList,
  batchesSuggest,
  itemsSetStockSettings,
  stockCountsCancel,
  stockCountsGet,
  stockCountsList,
  stockCountsPost,
  stockCountsRefreshLine,
  stockCountsSaveLines,
  stockCountsStart,
  stockLotsList,
  supplierReturnsCancel,
  supplierReturnsCreate,
  supplierReturnsGet,
  supplierReturnsList,
  supplierReturnsPost,
  supplierReturnsRemaining,
  supplierReturnsUpdate,
  type OpInput,
  type OpOutput,
} from '@erp/contract';
import type { Answer, FixtureEntry } from '../../api/transport';
import { demoReceipts, INV_ITEMS, INV_LOCATIONS, INV_UNITS, invItemId, locId } from './fixtures';

const id = (block: string, n: number) => `00000000-0000-4000-${block}-${String(n).padStart(12, '0')}`;
export const countId = (n: number) => id('8090', n);
const countLineId = (n: number) => id('8091', n);
export const srId = (n: number) => id('8092', n);
const srLineId = (n: number) => id('8093', n);
const lotId = (n: number) => id('8094', n);
const receiptLineId = (receipt: string, position: number) => `${receipt.slice(0, 24)}${String(9000 + position).padStart(12, '0')}`;

const dec = (n: number) => n.toFixed(3);
const data = (d: unknown): Answer => ({ status: 200, body: { data: d } });
const fail = (status: number, code: string): Answer => ({ status, body: { code } });
const itemOf = (itemId: string) => INV_ITEMS.find((i) => i.id === itemId)!;
const unitOf = (itemId: string) => INV_UNITS[itemOf(itemId).unit - 1]!.code;
const locName = (l: string) => INV_LOCATIONS.find((x) => x.id === l)?.name ?? '';
type ListIn = { filters: string[]; offset: number; limit: number };
const page = <R>(rows: R[], q: ListIn) => ({ rows: rows.slice(q.offset, q.offset + q.limit), total: rows.length, groups: [], totals: null });

type Sheet = NonNullable<OpOutput<typeof stockCountsGet>>;
type SheetLine = Sheet['lines'][number];

export interface L3Options {
  /** The first stock_counts.post answers staleLines on the sheet's first line (the stock moved). */
  staleOnce?: boolean;
  /** Without stock_value.view the server sends no values. */
  values?: boolean;
}

/** A count sheet on the main depot with 30 lines (a phone count), and the L3 ops. */
export function l3Server(opts: L3Options = {}) {
  const levels = new Map<string, number>();
  const lvl = (item: string, loc: string, batch: string | null = null) => levels.get(`${item}|${loc}|${batch ?? ''}`) ?? 0;
  const put = (item: string, loc: string, q: number, batch: string | null = null) => levels.set(`${item}|${loc}|${batch ?? ''}`, q);
  put(invItemId(1), locId(1), 320);
  put(invItemId(2), locId(1), 480);
  put(invItemId(3), locId(1), 8);
  put(invItemId(2), locId(2), 12.5);
  const sheets = new Map<string, Sheet>();
  const events = new Map<string, unknown>();
  let nextSheet = 1;
  let nextLine = 1;
  let nextNumber = 7;
  let staleOnce = opts.staleOnce ?? false;
  let clock = Date.UTC(2026, 10, 25, 8, 0);

  function line(item: string, expected: number, batch: { id: string; number: string; expiry: string | null } | null = null, added = false): SheetLine {
    const it = itemOf(item);
    return {
      id: countLineId(nextLine++), itemId: item, itemCode: it.code, itemName: it.name, unitCode: unitOf(item), tracksBatches: batch !== null,
      batchId: batch?.id ?? null, batchNumber: batch?.number ?? null, expiryDate: batch?.expiry ?? null,
      expectedQtyBase: dec(expected), countedQtyBase: null, differenceQtyBase: null, reason: null, note: null, added, stale: false, movementId: null, valueCentimes: null,
    };
  }
  function sheet(location: string, lines: SheetLine[], status: Sheet['status'] = 'draft'): Sheet {
    const s: Sheet = {
      id: countId(nextSheet++), number: null, year: null, displayNumber: null, status, locationId: location, locationName: locName(location), scope: 'all', note: null,
      startedAt: new Date((clock += 60_000)).toISOString(), startedByName: 'Samir', postedAt: null, postedByName: null, cancelledAt: null, lines,
    };
    sheets.set(s.id, s);
    return s;
  }
  // The demo: an open sheet of 30 lines on the second depot (items repeated as lots: a phone count).
  const big: SheetLine[] = [];
  for (let i = 1; i <= 30; i++) {
    const item = invItemId(((i - 1) % 4) + 1);
    big.push(line(item, i, { id: lotId(i), number: `L-${String(i).padStart(3, '0')}`, expiry: `2027-${String(((i - 1) % 12) + 1).padStart(2, '0')}-15` }));
  }
  const demo = sheet(locId(2), big);

  const row = (s: Sheet) => ({
    id: s.id, number: s.number, year: s.year, displayNumber: s.displayNumber, status: s.status, locationId: s.locationId, locationName: s.locationName, scope: s.scope, note: s.note,
    startedAt: s.startedAt, postedAt: s.postedAt, lineCount: s.lines.length, countedCount: s.lines.filter((l) => l.countedQtyBase !== null).length,
    differenceCount: s.lines.filter((l) => l.countedQtyBase !== null && l.countedQtyBase !== l.expectedQtyBase).length,
  });
  const diffOf = (l: SheetLine) => (l.countedQtyBase === null ? null : dec(Number(l.countedQtyBase) - Number(l.expectedQtyBase)));

  // ---- supplier returns on the posted receipt BRF-2026-0041 (500 kg of cement) ----
  const receipts = demoReceipts().filter((r) => r.status === 'posted');
  type Sr = NonNullable<OpOutput<typeof supplierReturnsGet>>;
  const returns = new Map<string, Sr>();
  let nextSr = 1;
  let nextSrLine = 1;
  let nextSrNumber = 3;
  const returnedOf = (rl: string) =>
    [...returns.values()].filter((r) => r.status === 'posted').flatMap((r) => r.lines).filter((l) => l.receiptLineId === rl).reduce((a, l) => a + Number(l.qtyBase), 0);
  function remaining(receiptId: string) {
    const r = receipts.find((x) => x.id === receiptId);
    if (!r) return null;
    return r.lines.map((l) => {
      const rl = receiptLineId(r.id, l.position);
      const it = itemOf(l.itemId!);
      const returned = returnedOf(rl);
      return {
        receiptLineId: rl, position: l.position, itemId: it.id, itemCode: it.code, itemName: it.name, unitCode: unitOf(it.id), tracksBatches: false,
        batchId: null, batchNumber: null, expiryDate: null, receivedQtyBase: l.qty!, returnedQtyBase: dec(returned), remainingQtyBase: dec(Number(l.qty) - returned),
      };
    });
  }
  function srLinesOf(receiptId: string, lines: { receiptLineId: string; qtyBase: number; batchId?: string | null }[]): Sr['lines'] | 'over' | 'missing' {
    const left = remaining(receiptId) ?? [];
    const out: Sr['lines'] = [];
    for (const [i, l] of lines.entries()) {
      const r = left.find((x) => x.receiptLineId === l.receiptLineId);
      if (!r) return 'missing';
      if (l.qtyBase > Number(r.remainingQtyBase)) return 'over';
      out.push({ id: srLineId(nextSrLine++), position: i + 1, receiptLineId: l.receiptLineId, itemId: r.itemId, itemCode: r.itemCode, itemName: r.itemName, unitCode: r.unitCode, batchId: l.batchId ?? null, batchNumber: null, expiryDate: null, qtyBase: dec(l.qtyBase), movementId: null });
    }
    return out;
  }
  const srRow = (r: Sr) => ({
    id: r.id, number: r.number, year: r.year, displayNumber: r.displayNumber, status: r.status, returnDate: r.returnDate, receiptId: r.receiptId, receiptDisplayNumber: r.receiptDisplayNumber,
    supplierId: r.supplierId, supplierName: r.supplierName, locationId: r.locationId, locationName: r.locationName, lineCount: r.lines.length,
  });

  const entries: FixtureEntry[] = [
    { op: stockCountsList, answer: (input) => data(page([...sheets.values()].filter((s) => (input as ListIn).filters.length === 0 || (input as ListIn).filters.includes(s.status)).reverse().map(row), input as ListIn)) },
    { op: stockCountsGet, answer: (input) => {
      const s = sheets.get((input as { countId: string }).countId);
      return data(s ? { ...s, lines: s.lines.map((l) => ({ ...l, differenceQtyBase: diffOf(l) })) } : null);
    } },
    { op: stockCountsStart, answer: (input) => {
      const i = input as OpInput<typeof stockCountsStart>;
      if (events.has(i.clientEventId)) return data(events.get(i.clientEventId));
      if ([...sheets.values()].some((s) => s.locationId === i.locationId && s.status === 'draft')) return fail(409, 'invalid_transition');
      const items = i.itemIds ?? INV_ITEMS.map((x) => x.id as string).filter((x) => lvl(x, i.locationId) > 0);
      const s = sheet(i.locationId, items.map((x) => line(x, lvl(x, i.locationId))));
      s.scope = i.itemIds ? 'chosen' : 'all';
      events.set(i.clientEventId, { countId: s.id });
      return data({ countId: s.id });
    } },
    { op: stockCountsSaveLines, answer: (input) => {
      const i = input as OpInput<typeof stockCountsSaveLines>;
      const s = sheets.get(i.countId);
      if (!s) return fail(404, 'not_found');
      if (s.status !== 'draft') return fail(409, 'already_decided');
      for (const c of i.lines) {
        if (c.lineId) {
          const l = s.lines.find((x) => x.id === c.lineId);
          if (!l) return fail(404, 'not_found');
          if (c.remove) {
            s.lines = s.lines.filter((x) => x !== l);
            continue;
          }
          if (c.countedQtyBase !== undefined) l.countedQtyBase = c.countedQtyBase === null ? null : dec(c.countedQtyBase);
          if (c.reason !== undefined) l.reason = c.reason;
          if (c.note !== undefined) l.note = c.note;
        } else if (c.itemId) {
          const nl = line(c.itemId, lvl(c.itemId, s.locationId), c.batchNumber ? { id: lotId(100 + nextLine), number: c.batchNumber, expiry: c.expiryDate ?? null } : null, true);
          if (c.countedQtyBase !== undefined) nl.countedQtyBase = c.countedQtyBase === null ? null : dec(c.countedQtyBase);
          s.lines.push(nl);
        }
      }
      return data({ ok: true });
    } },
    { op: stockCountsRefreshLine, answer: (input) => {
      const i = input as OpInput<typeof stockCountsRefreshLine>;
      const l = sheets.get(i.countId)?.lines.find((x) => x.id === i.lineId);
      if (!l) return fail(404, 'not_found');
      l.expectedQtyBase = dec(Number(l.expectedQtyBase) + 1);
      l.countedQtyBase = null;
      l.stale = false;
      return data({ expectedQtyBase: l.expectedQtyBase });
    } },
    { op: stockCountsCancel, answer: (input) => {
      const s = sheets.get((input as { countId: string }).countId);
      if (!s) return fail(404, 'not_found');
      if (s.status !== 'draft') return fail(409, s.status === 'posted' ? 'invalid_transition' : 'already_decided');
      s.status = 'cancelled';
      s.cancelledAt = new Date((clock += 60_000)).toISOString();
      return data({ ok: true });
    } },
    { op: stockCountsPost, answer: (input) => {
      const i = input as OpInput<typeof stockCountsPost>;
      if (events.has(i.clientEventId)) return data(events.get(i.clientEventId));
      const s = sheets.get(i.countId);
      if (!s) return fail(404, 'not_found');
      if (s.status !== 'draft') return fail(409, 'already_decided');
      const counted = s.lines.filter((l) => l.countedQtyBase !== null);
      if (counted.length === 0) return fail(400, 'empty_document');
      if (counted.some((l) => l.countedQtyBase !== l.expectedQtyBase && (l.reason === null || (l.reason === 'other' && !l.note)))) return fail(400, 'invalid_input');
      if (staleOnce) {
        staleOnce = false;
        counted[0]!.stale = true;
        return data({ staleLines: [counted[0]!.id] });
      }
      let movements = 0;
      for (const l of counted) {
        const d = Number(l.countedQtyBase) - Number(l.expectedQtyBase);
        if (d !== 0) {
          movements += 1;
          l.movementId = id('8095', movements);
          l.valueCentimes = opts.values ? Math.round(d * 1000) : null;
          put(l.itemId, s.locationId, Number(l.countedQtyBase), l.batchId);
        }
      }
      s.status = 'posted';
      s.number = nextNumber++;
      s.year = 2026;
      s.displayNumber = `INV-2026-${String(s.number).padStart(4, '0')}`;
      s.postedAt = new Date((clock += 60_000)).toISOString();
      s.postedByName = 'Samir';
      const answer = { posted: { countId: s.id, number: s.number, year: 2026, movements } };
      events.set(i.clientEventId, answer);
      return data(answer);
    } },
    { op: itemsSetStockSettings, answer: (input) => {
      const i = input as OpInput<typeof itemsSetStockSettings>;
      return i.tracksBatches && INV_ITEMS.some((x) => x.id === i.itemId && !x.batches) && [...levels.entries()].some(([key, q]) => key.startsWith(i.itemId) && q > 0) ? fail(409, 'invalid_transition') : data({ ok: true });
    } },
    { op: stockLotsList, answer: (input) => {
      const rows = big.slice(0, 6).map((l) => ({
        id: `${l.batchId}:${locId(2)}`, batchId: l.batchId!, itemId: l.itemId, itemCode: l.itemCode, itemName: l.itemName, unitCode: l.unitCode,
        batchNumber: l.batchNumber!, expiryDate: l.expiryDate, expired: l.expiryDate !== null && l.expiryDate < '2026-11-25', locationId: locId(2), locationName: locName(locId(2)), qtyBase: l.expectedQtyBase,
      })).sort((a, b) => (a.expiryDate ?? '9') < (b.expiryDate ?? '9') ? -1 : 1);
      return data(page(rows, input as ListIn));
    } },
    { op: barcodesList, answer: () => data([{ code: '6111000000017', itemId: invItemId(3), itemCode: INV_ITEMS[2].code, itemName: INV_ITEMS[2].name, unitId: null, unitCode: unitOf(invItemId(3)) }]) },
    { op: batchesSuggest, answer: () => data([]) },
    { op: supplierReturnsRemaining, answer: (input) => data(remaining((input as { receiptId: string }).receiptId)) },
    { op: supplierReturnsList, answer: (input) => data(page([...returns.values()].reverse().map(srRow), input as ListIn)) },
    { op: supplierReturnsGet, answer: (input) => data(returns.get((input as { returnId: string }).returnId) ?? null) },
    { op: supplierReturnsCreate, answer: (input) => {
      const i = input as OpInput<typeof supplierReturnsCreate>;
      if (events.has(i.clientEventId)) return data(events.get(i.clientEventId));
      const r = receipts.find((x) => x.id === i.receiptId);
      if (!r) return fail(404, 'not_found');
      const lines = srLinesOf(r.id, i.lines);
      if (lines === 'over') return fail(400, 'over_returned');
      if (lines === 'missing') return fail(404, 'not_found');
      const loc = i.locationId ?? r.locationId!;
      const sr: Sr = {
        id: srId(nextSr++), number: null, year: null, displayNumber: null, status: 'draft', returnDate: '2026-11-25', note: i.note, receiptId: r.id, receiptDisplayNumber: r.displayNumber,
        supplierId: r.supplierId!, supplierName: r.supplierName!, locationId: loc, locationName: locName(loc), createdAt: new Date((clock += 60_000)).toISOString(),
        postedAt: null, cancelledAt: null, cancelReason: null, creditNoteLinked: false, lines,
      };
      returns.set(sr.id, sr);
      events.set(i.clientEventId, { returnId: sr.id });
      return data({ returnId: sr.id });
    } },
    { op: supplierReturnsUpdate, answer: (input) => {
      const i = input as OpInput<typeof supplierReturnsUpdate>;
      const sr = returns.get(i.returnId);
      if (!sr) return fail(404, 'not_found');
      if (sr.status !== 'draft') return fail(409, 'already_decided');
      const lines = srLinesOf(sr.receiptId, i.lines);
      if (lines === 'over') return fail(400, 'over_returned');
      if (lines === 'missing') return fail(404, 'not_found');
      sr.lines = lines;
      sr.note = i.note;
      return data({ ok: true });
    } },
    { op: supplierReturnsPost, answer: (input) => {
      const i = input as OpInput<typeof supplierReturnsPost>;
      if (events.has(i.clientEventId)) return data(events.get(i.clientEventId));
      const sr = returns.get(i.returnId);
      if (!sr) return fail(404, 'not_found');
      if (sr.status !== 'draft') return fail(409, 'already_decided');
      sr.status = 'posted';
      sr.number = nextSrNumber++;
      sr.year = 2026;
      sr.displayNumber = `RTF-2026-${String(sr.number).padStart(4, '0')}`;
      sr.postedAt = new Date((clock += 60_000)).toISOString();
      const answer = { number: sr.number };
      events.set(i.clientEventId, answer);
      return data(answer);
    } },
    { op: supplierReturnsCancel, answer: (input) => {
      const sr = returns.get((input as { returnId: string }).returnId);
      if (!sr) return fail(404, 'not_found');
      if (sr.status === 'cancelled') return fail(409, 'already_decided');
      sr.status = 'cancelled';
      sr.cancelledAt = new Date((clock += 60_000)).toISOString();
      return data({ ok: true });
    } },
  ];
  return { entries, sheets, returns, demoCountId: demo.id, receiptLineId };
}
